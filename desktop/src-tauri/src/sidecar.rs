use crate::config::{app_data_dir, ConfigStore, DesktopSettings};
use crate::logging::{init_logging, log, redact};
use crate::secrets::read_allowlisted_env_pairs;
use rand::RngCore;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub state: String,
    pub port: Option<u16>,
    pub skills_loaded: Option<usize>,
    pub modules_ready: Option<usize>,
    pub pid: Option<u32>,
    pub restart_count: u32,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyzResponse {
    pub ready: bool,
    pub skills_loaded: usize,
    pub modules_ready: usize,
}

/// Shared sidecar supervision state, managed by Tauri.
pub struct SidecarState {
    pub child: Mutex<Option<Child>>,
    pub stdin: Mutex<Option<std::process::ChildStdin>>,
    pub port: Mutex<Option<u16>>,
    pub token: Mutex<Option<String>>,
    pub restart_count: Mutex<u32>,
    pub log_path: Mutex<Option<String>>,
    pub starting: Mutex<bool>,
    pub last_error: Mutex<Option<String>>,
    pub stderr_tail: Arc<Mutex<Vec<String>>>,
    pub startup_lock: Mutex<()>,
}

impl SidecarState {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            port: Mutex::new(None),
            token: Mutex::new(None),
            restart_count: Mutex::new(0),
            log_path: Mutex::new(None),
            starting: Mutex::new(false),
            last_error: Mutex::new(None),
            stderr_tail: Arc::new(Mutex::new(Vec::new())),
            startup_lock: Mutex::new(()),
        }
    }
}

fn format_stderr_tail(tail: &Arc<Mutex<Vec<String>>>) -> Option<String> {
    let lines = tail.lock().unwrap();
    if lines.is_empty() {
        None
    } else {
        Some(lines.join(" | "))
    }
}

/// Resolve bundled Node.js runtime first so end users NEVER require system Node.js.
/// Order:
///   1. `NOX_NODE_BIN` explicit override (if file exists)
///   2. Bundled `runtime/node[.exe]` inside Tauri `resource_dir` (`sidecar/runtime` or `resources/sidecar/runtime`)
///   3. Staged dev `resources/sidecar/runtime/node[.exe]` under `CARGO_MANIFEST_DIR`
///   4. System `node` binary on `PATH`
fn resolve_node_executable_from_dirs(resource_dir: Option<PathBuf>, dev_root: Option<PathBuf>) -> PathBuf {
    if let Ok(explicit) = std::env::var("NOX_NODE_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return p;
            }
        }
    }

    let node_exe = if cfg!(windows) { "node.exe" } else { "node" };

    if let Some(rd) = resource_dir {
        let candidates = [
            rd.join("sidecar").join("runtime").join(node_exe),
            rd.join("resources").join("sidecar").join("runtime").join(node_exe),
            rd.join("runtime").join(node_exe),
        ];
        for cand in candidates {
            if cand.is_file() {
                return cand;
            }
        }
    }

    if let Some(root) = dev_root {
        let staged_dev = root.join("resources").join("sidecar").join("runtime").join(node_exe);
        if staged_dev.is_file() {
            return staged_dev;
        }
    }

    PathBuf::from(node_exe)
}

fn resolve_node_executable(app: &AppHandle) -> PathBuf {
    let rd = app.path().resource_dir().ok();
    let dev_root = Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    resolve_node_executable_from_dirs(rd, dev_root)
}

/// Resolve the sidecar entry point.
/// Priority:
///   1. `NOX_SIDECAR_ENTRY` explicit override (if file exists)
///   2. Tauri bundled resource dir (`sidecar/dist/src/sidecar.js` or `resources/sidecar/dist/src/sidecar.js`)
///   3. Dev-mode fallback (`../../dist/src/sidecar.js`)
fn resolve_sidecar_entry(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("NOX_SIDECAR_ENTRY") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Ok(p);
            }
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidates = [
            resource_dir.join("sidecar").join("dist").join("src").join("sidecar.js"),
            resource_dir.join("resources").join("sidecar").join("dist").join("src").join("sidecar.js"),
            resource_dir.join("sidecar.js"),
        ];
        for candidate in candidates {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    // Dev-mode fallback: run from the repo root `dist/`.
    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../dist/src/sidecar.js");
    if dev_candidate.is_file() {
        return Ok(dev_candidate);
    }
    Err("sidecar entry point not found (build the TypeScript core first: npm run build)".into())
}

/// Generate a fresh random 256-bit (64-hex-char) token.
fn new_token() -> String {
    let mut rng = rand::thread_rng();
    let mut bytes = [0u8; 32];
    rng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Pick a free loopback port by binding:0, then drop the listener.
fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("cannot bind loopback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("cannot read assigned port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Build the child-process environment for the sidecar (secrets never on CLI).
/// Merges any present OS Keyring allowlisted secrets into the env so provider
/// keys reach the sidecar without being written to disk or passed on the CLI.
fn sidecar_env(
    app: &AppHandle,
    port: u16,
    token: &str,
    admin_token: &str,
    entry: &Path,
) -> Result<HashMap<String, String>, String> {
    let data_dir = app_data_dir()?;
    let data_dir = data_dir.join("data");
    fs::create_dir_all(&data_dir)
        .map_err(|e| format!("cannot create NOX_DATA_DIR: {e}"))?;
    let entry_sibling_skills = entry
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .map(|root| root.join("skills"))
        .filter(|p| p.is_dir());
    let skills_dir = app
        .path()
        .resource_dir()
        .ok()
        .and_then(|rd| {
            let candidates = [
                rd.join("sidecar").join("skills"),
                rd.join("resources").join("sidecar").join("skills"),
            ];
            candidates.into_iter().find(|p| p.is_dir())
        })
        .or(entry_sibling_skills)
        .or_else(|| {
            // Dev-mode fallback: repo root skills/
            let dev_skills = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../skills");
            if dev_skills.is_dir() {
                Some(dev_skills)
            } else {
                None
            }
        });

    // Internal Rust-only keyring read — raw secrets never reach the WebView.
    let keyring_env = read_allowlisted_env_pairs();
    if !keyring_env.is_empty() {
        log("info", &format!("Injected {} keyring secret(s) into sidecar env", keyring_env.len()));
    }

    let mut env = HashMap::new();
    env.insert("NOX_HOST".into(), "127.0.0.1".into());
    env.insert("NOX_PORT".into(), port.to_string());
    env.insert("NOX_AUTH_MODE".into(), "token".into());
    env.insert("NOX_API_TOKENS".into(), format!("{token}:desktop"));
    env.insert("NOX_ADMIN_TOKENS".into(), format!("{admin_token}:desktop_admin"));
    env.insert("NOX_DATA_DIR".into(), data_dir.to_string_lossy().into_owned());
    // Opt the sidecar into stdin-EOF graceful shutdown on Windows.
    env.insert("NOX_SIDECAR_STDIN_SHUTDOWN".into(), "1".into());
    if let Some(skills_dir) = skills_dir {
        env.insert("NOX_SKILLS_DIR".into(), skills_dir.to_string_lossy().into_owned());
    }
    // Merge keyring secrets (never logged, never on CLI).
    for (k, v) in keyring_env {
        env.insert(k, v);
    }
    Ok(env)
}

/// Spawn the sidecar child process. Returns (child, port, token, stdin).
fn spawn_sidecar(
    app: &AppHandle,
    stderr_tail: Arc<Mutex<Vec<String>>>,
) -> Result<(Child, u16, String, Option<std::process::ChildStdin>), String> {
    let node_bin = resolve_node_executable(app);
    let entry = resolve_sidecar_entry(app)?;
    let port = pick_free_port()?;
    let token = new_token();
    let admin_token = new_token();
    let env = sidecar_env(app, port, &token, &admin_token, &entry)?;

    log(
        "info",
        &format!(
            "spawning sidecar port={} node={} entry={}",
            port,
            node_bin.display(),
            entry.display()
        ),
    );

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&entry)
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(sidecar_root) = entry
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .filter(|p| p.is_dir())
    {
        cmd.current_dir(sidecar_root);
    } else if let Ok(app_dir) = app_data_dir() {
        if app_dir.is_dir() {
            cmd.current_dir(app_dir);
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            redact(&format!(
                "Node.js runtime not found ({}). Reinstall NOXXIN AI (bundled Node runtime), install Node.js 22+, or set NOX_NODE_BIN.",
                node_bin.display()
            ))
        } else {
            redact(&format!("failed to spawn node sidecar ({}): {e}", node_bin.display()))
        }
    })?;

    // Drain stdout so the child never blocks on a full OS pipe buffer.
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for _ in reader.lines().map_while(Result::ok) {}
        });
    }

    // Capture startup & runtime stderr lines (redacted) for diagnostics and error reporting.
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let clean = redact(trimmed);
                log("warn", &format!("sidecar stderr: {clean}"));
                let mut buf = stderr_tail.lock().unwrap();
                if buf.len() >= 12 {
                    buf.remove(0);
                }
                buf.push(clean);
            }
        });
    }

    // Retain the stdin handle so the Rust host can drop it (closing the pipe)
    // to trigger the sidecar's stdin-EOF graceful shutdown on Windows.
    let stdin = child.stdin.take();

    Ok((child, port, token, stdin))
}

/// Health-poll the sidecar `/readyz` endpoint.
fn poll_readyz(port: u16, token: &str) -> Result<ReadyzResponse, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|e| format!("http client error: {e}"))?;
    let url = format!("http://127.0.0.1:{port}/readyz");
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .map_err(|e| format!("readyz request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("readyz returned HTTP {}", resp.status()));
    }
    resp.json::<ReadyzResponse>()
        .map_err(|e| format!("readyz parse error: {e}"))
}

/// Stop the tracked child process gracefully.
///
/// On Windows, `Child::kill()` does not send POSIX SIGTERM. Instead we close
/// the piped stdin handle, which triggers the sidecar's stdin-EOF shutdown
/// path (opt-in via `NOX_SIDECAR_STDIN_SHUTDOWN=1`). We wait up to 5 seconds
/// polling `try_wait()`, and only call `child.kill()` if the child does not
/// exit cleanly in time — guaranteeing zero orphan `node.exe` processes.
fn stop_child(state: &SidecarState) -> Result<(), String> {
    // Close the piped stdin handle → sidecar receives EOF → graceful shutdown.
    {
        let mut stdin_guard = state.stdin.lock().unwrap();
        if let Some(stdin) = stdin_guard.take() {
            drop(stdin);
        }
    }

    let mut child_guard = state.child.lock().unwrap();
    if let Some(mut child) = child_guard.take() {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(_status)) => break, // exited cleanly
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break; // timeout — fall through to kill
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(_) => break,
            }
        }
        // Force-kill only if still alive after the graceful window.
        let _ = child.kill();
        let _ = child.wait();
    }
    *state.port.lock().unwrap() = None;
    *state.token.lock().unwrap() = None;
    Ok(())
}

/// Tauri command: get_sidecar_status — health-poll /readyz and report state.
#[tauri::command]
pub fn get_sidecar_status(_app: AppHandle, state: tauri::State<'_, SidecarState>) -> SidecarStatus {
    let starting = *state.starting.lock().unwrap();
    let mut stored_error = state.last_error.lock().unwrap().clone();

    // Detect unexpected child exit so status reports "error" immediately with stderr.
    let pid = {
        let mut child_guard = state.child.lock().unwrap();
        let mut crashed = false;
        let mut exit_desc = String::new();
        if let Some(child) = child_guard.as_mut() {
            if let Ok(Some(exit_status)) = child.try_wait() {
                crashed = true;
                exit_desc = format!("sidecar exited ({exit_status})");
            }
        }
        if crashed {
            *child_guard = None;
            *state.stdin.lock().unwrap() = None;
            *state.port.lock().unwrap() = None;
            *state.token.lock().unwrap() = None;
            let tail = format_stderr_tail(&state.stderr_tail);
            let msg = match tail {
                Some(t) => redact(&format!("{exit_desc}: {t}")),
                None => exit_desc,
            };
            *state.last_error.lock().unwrap() = Some(msg.clone());
            stored_error = Some(msg);
            None
        } else {
            child_guard.as_ref().map(|c| c.id())
        }
    };

    let port = *state.port.lock().unwrap();
    let token = state.token.lock().unwrap().clone();
    let restart_count = *state.restart_count.lock().unwrap();

    let (state_str, skills_loaded, modules_ready, last_error) = match (port, token) {
        (Some(port), Some(token)) => match poll_readyz(port, &token) {
            Ok(readyz) => (
                "healthy".into(),
                Some(readyz.skills_loaded),
                Some(readyz.modules_ready),
                None,
            ),
            Err(_) if starting => ("starting".into(), None, None, None),
            Err(e) => {
                let tail = format_stderr_tail(&state.stderr_tail);
                let msg = match tail {
                    Some(t) => redact(&format!("{e} ({t})")),
                    None => redact(&e),
                };
                ("degraded".into(), None, None, Some(msg))
            }
        },
        _ if starting => ("starting".into(), None, None, None),
        _ if stored_error.is_some() => ("error".into(), None, None, stored_error),
        _ => ("stopped".into(), None, None, None),
    };

    SidecarStatus {
        state: state_str,
        port,
        skills_loaded,
        modules_ready,
        pid,
        restart_count,
        last_error,
    }
}

pub(crate) fn restart_sidecar_inner(
    app: &AppHandle,
    state: &SidecarState,
) -> Result<(), String> {
    let _startup = state.startup_lock.lock().unwrap();
    *state.starting.lock().unwrap() = true;
    *state.last_error.lock().unwrap() = None;
    state.stderr_tail.lock().unwrap().clear();

    let res = do_restart_sidecar(app, state);
    *state.starting.lock().unwrap() = false;
    res
}

fn do_restart_sidecar(app: &AppHandle, state: &SidecarState) -> Result<(), String> {
    stop_child(state)?;
    let (child, port, token, stdin) = match spawn_sidecar(app, Arc::clone(&state.stderr_tail)) {
        Ok(spawned) => spawned,
        Err(e) => {
            let clean = redact(&e);
            *state.last_error.lock().unwrap() = Some(clean.clone());
            log("error", &format!("sidecar spawn failed: {clean}"));
            return Err(clean);
        }
    };
    *state.child.lock().unwrap() = Some(child);
    *state.stdin.lock().unwrap() = stdin;
    *state.port.lock().unwrap() = Some(port);
    *state.token.lock().unwrap() = Some(token.clone());
    *state.restart_count.lock().unwrap() += 1;

    // Bounded health wait (max 15s) with early crash detection.
    for _ in 0..100 {
        {
            let mut child_guard = state.child.lock().unwrap();
            if let Some(child) = child_guard.as_mut() {
                if let Ok(Some(status)) = child.try_wait() {
                    *child_guard = None;
                    *state.stdin.lock().unwrap() = None;
                    *state.port.lock().unwrap() = None;
                    *state.token.lock().unwrap() = None;
                    drop(child_guard);
                    std::thread::sleep(Duration::from_millis(80));
                    let tail = format_stderr_tail(&state.stderr_tail);
                    let msg = match tail {
                        Some(t) => redact(&format!("sidecar exited early ({status}): {t}")),
                        None => format!("sidecar exited early ({status})"),
                    };
                    *state.last_error.lock().unwrap() = Some(msg.clone());
                    log("error", &msg);
                    return Err(msg);
                }
            }
        }
        if poll_readyz(port, &token).is_ok() {
            *state.last_error.lock().unwrap() = None;
            log("info", &format!("sidecar healthy on 127.0.0.1:{port}"));
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    let tail = format_stderr_tail(&state.stderr_tail);
    let msg = match tail {
        Some(t) => redact(&format!("sidecar spawned but did not become healthy within 15s: {t}")),
        None => "sidecar spawned but did not become healthy within 15s".into(),
    };
    *state.last_error.lock().unwrap() = Some(msg.clone());
    log("error", &msg);
    Err(msg)
}

/// Auto-start the managed AI sidecar during application boot.
pub fn auto_start_sidecar(app: &AppHandle) {
    if let Some(state) = app.try_state::<SidecarState>() {
        log("info", "auto-starting bundled AI sidecar");
        if let Err(e) = restart_sidecar_inner(app, state.inner()) {
            log("error", &format!("initial sidecar startup failed: {e}"));
        }
    }
}

/// Tauri command: restart_sidecar — stop existing, spawn new, health-poll.
#[tauri::command(async)]
pub fn restart_sidecar(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
) -> Result<(), String> {
    restart_sidecar_inner(&app, state.inner())
}

/// Tauri command: get_sidecar_credentials — returns baseUrl + ephemeral token
/// for the trusted WebView to call the sidecar HTTP API directly.
#[tauri::command]
pub fn get_sidecar_credentials(
    state: tauri::State<'_, SidecarState>,
) -> Result<serde_json::Value, String> {
    let starting = *state.starting.lock().unwrap();
    let stored_error = state.last_error.lock().unwrap().clone();
    let port = *state.port.lock().unwrap();
    let token = state.token.lock().unwrap().clone();

    if starting {
        return Err("sidecar starting — initializing local runtime".into());
    }

    match (port, token) {
        (Some(port), Some(token)) => Ok(serde_json::json!({
            "baseUrl": format!("http://127.0.0.1:{port}"),
            "sessionToken": token,
        })),
        _ => match stored_error {
            Some(err) => Err(redact(&err)),
            None => Err("sidecar not running".into()),
        },
    }
}

/// Tauri command: get_app_info.
#[tauri::command]
pub fn get_app_info(_app: AppHandle) -> Result<serde_json::Value, String> {
    let data_dir = app_data_dir()?;
    let log_dir = data_dir.join("logs");
    init_logging(&log_dir.join("noxxin-desktop.log"));
    log("info", "get_app_info invoked");
    Ok(serde_json::json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "tauriVersion": "2",
        "osType": std::env::consts::OS,
        "osVersion": sysinfo::System::os_version().unwrap_or_default(),
        "arch": std::env::consts::ARCH,
        "appDataDir": data_dir.to_string_lossy(),
        "logDir": log_dir.to_string_lossy(),
    }))
}

/// Tauri command: get_settings.
#[tauri::command]
pub fn get_settings(_app: AppHandle) -> Result<serde_json::Value, String> {
    let data_dir = app_data_dir()?;
    let store = ConfigStore::new(&data_dir);
    let settings = store.load().map_err(|e| format!("{e}"))?;
    Ok(serde_json::to_value(&settings).map_err(|e| format!("{e}"))?)
}

/// Tauri command: save_settings.
#[tauri::command]
pub fn save_settings(
    _app: AppHandle,
    settings: DesktopSettings,
) -> Result<(), String> {
    let data_dir = app_data_dir()?;
    let store = ConfigStore::new(&data_dir);
    store.save(&settings).map_err(|e| format!("{e}"))?;
    Ok(())
}

/// Tauri command: set_secret (write-only).
#[tauri::command]
pub fn set_secret(key: String, value: String) -> Result<(), String> {
    crate::secrets::set_secret(&key, &value).map_err(|e| e.to_string())
}

/// Tauri command: has_secret (boolean only).
#[tauri::command]
pub fn has_secret(key: String) -> Result<bool, String> {
    crate::secrets::has_secret(&key).map_err(|e| e.to_string())
}

/// Tauri command: delete_secret.
#[tauri::command(rename = "delete_secret")]
pub fn delete_secret_cmd(key: String) -> Result<(), String> {
    crate::secrets::delete_secret(&key).map_err(|e| e.to_string())
}

/// Tauri command: get_system_snapshot.
#[tauri::command]
pub fn get_system_snapshot() -> Result<serde_json::Value, String> {
    let snap = crate::hardware::get_system_snapshot().map_err(|e| format!("{e}"))?;
    Ok(serde_json::to_value(&snap).map_err(|e| format!("{e}"))?)
}

/// Gracefully shut down the tracked sidecar. Called on app exit.
pub fn shutdown_sidecar(state: &SidecarState) {
    if let Err(e) = stop_child(state) {
        log("error", &format!("sidecar shutdown error: {e}"));
    } else {
        log("info", "sidecar shut down cleanly");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_unique_per_launch() {
        let a = new_token();
        let b = new_token();
        assert_ne!(a, b);
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn pick_free_port_returns_valid_loopback_port() {
        let port = pick_free_port().expect("should bind a free loopback port");
        assert!(port > 0 && port <= 65535);
        // The port should be free immediately after (listener dropped).
        assert!(TcpListener::bind(format!("127.0.0.1:{port}")).is_ok());
    }

    #[test]
    fn bundled_node_is_preferred_over_system_path() {
        let dir = std::env::temp_dir().join(format!("nox-bundled-node-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let runtime_dir = dir.join("sidecar").join("runtime");
        fs::create_dir_all(&runtime_dir).unwrap();
        let exe = if cfg!(windows) { "node.exe" } else { "node" };
        let bundled = runtime_dir.join(exe);
        fs::write(&bundled, b"stub").unwrap();
        let resolved = resolve_node_executable_from_dirs(Some(dir.clone()), None);
        assert_eq!(resolved, bundled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn readyz_and_status_use_camelcase_json() {
        let readyz_json = r#"{"ready":true,"skillsLoaded":10,"modulesReady":9}"#;
        let parsed: ReadyzResponse = serde_json::from_str(readyz_json).expect("camelCase readyz must deserialize");
        assert!(parsed.ready);
        assert_eq!(parsed.skills_loaded, 10);
        assert_eq!(parsed.modules_ready, 9);

        let status = SidecarStatus {
            state: "healthy".into(),
            port: Some(4317),
            skills_loaded: Some(10),
            modules_ready: Some(9),
            pid: Some(1234),
            restart_count: 1,
            last_error: None,
        };
        let v = serde_json::to_value(&status).unwrap();
        assert_eq!(v["skillsLoaded"], 10);
        assert_eq!(v["modulesReady"], 9);
        assert_eq!(v["restartCount"], 1);
    }

    #[test]
    fn live_spawn_healthz_readyz_stdin_drop_shutdown() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let entry = manifest_dir.join("../../dist/src/sidecar.js");
        if !entry.exists() {
            eprintln!("skip: dist/src/sidecar.js not built (run npm run build first)");
            return;
        }
        let skills_dir = manifest_dir.join("../../skills");

        let data_dir = std::env::temp_dir().join(format!(
            "nox-sidecar-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&data_dir);
        fs::create_dir_all(&data_dir).unwrap();

        let test_port = pick_free_port().expect("free port");
        let test_token = "test-sidecar-token-abc123";
        let node_bin = resolve_node_executable_from_dirs(None, Some(manifest_dir));

        let mut cmd = Command::new(&node_bin);
        cmd.arg(&entry)
            .env("NOX_HOST", "127.0.0.1")
            .env("NOX_PORT", test_port.to_string())
            .env("NOX_AUTH_MODE", "token")
            .env("NOX_API_TOKENS", format!("{test_token}:desktop"))
            .env("NOX_ADMIN_TOKENS", "test-admin:desktop_admin")
            .env("NOX_DATA_DIR", &data_dir)
            .env("NOX_SIDECAR_STDIN_SHUTDOWN", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if skills_dir.is_dir() {
            cmd.env("NOX_SKILLS_DIR", &skills_dir);
        }
        let mut child = cmd.spawn().expect("failed to spawn sidecar");

        let stdin = child.stdin.take().expect("stdin should be piped");

        // Poll /readyz until healthy or timeout (~15s on slower CI runners).
        let client = Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .expect("http client");
        let url = format!("http://127.0.0.1:{test_port}/readyz");
        let mut readyz_ok = false;
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            match client
                .get(&url)
                .header("Authorization", format!("Bearer {test_token}"))
                .send()
            {
                Ok(resp) if resp.status().is_success() => {
                    readyz_ok = true;
                    break;
                }
                _ => {
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
        }
        assert!(
            readyz_ok,
            "sidecar /readyz did not return 200 within timeout"
        );

        // Close stdin pipe → triggers stdin-EOF graceful shutdown.
        drop(stdin);

        // Wait for clean exit (exit code 0).
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut exited_cleanly = false;
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(status)) => {
                    exited_cleanly = status.success();
                    break;
                }
                Ok(None) => {
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(_) => break,
            }
        }
        assert!(
            exited_cleanly,
            "sidecar did not exit cleanly (code 0) after stdin EOF"
        );

        // Cleanup temp data dir.
        let _ = fs::remove_dir_all(&data_dir);
    }
}
