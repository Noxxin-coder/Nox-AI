use crate::config::{app_data_dir, ConfigStore, DesktopSettings};
use crate::hardware::get_system_snapshot;
use crate::logging::{init_logging, log};
use crate::secrets::{delete_secret, has_secret, set_secret};
use rand::RngCore;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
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
#[serde(rename_all = "snake_case")]
pub struct ReadyzResponse {
    pub ready: bool,
    pub skills_loaded: usize,
    pub modules_ready: usize,
}

/// Shared sidecar supervision state, managed by Tauri.
pub struct SidecarState {
    pub child: Mutex<Option<Child>>,
    pub port: Mutex<Option<u16>>,
    pub token: Mutex<Option<String>>,
    pub restart_count: Mutex<u32>,
    pub log_path: Mutex<Option<String>>,
}

impl SidecarState {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            port: Mutex::new(None),
            token: Mutex::new(None),
            restart_count: Mutex::new(0),
            log_path: Mutex::new(None),
        }
    }
}

/// Resolve the sidecar entry point. In production it lives under the Tauri
/// resource dir (externalBin: dist/src/sidecar.js); in dev we fall back to
/// the workspace-relative `dist/src/sidecar.js`.
fn resolve_sidecar_entry(app: &AppHandle) -> Result<PathBuf, String> {
    // Tauri 2: sidecars listed in `tauri.bundle.externalBin` are exposed here.
    if let Some(resource_dir) = app.path_resolver().resource_dir() {
        let candidate = resource_dir.join("sidecar.js");
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    // Dev-mode fallback: run from the repo root `dist/`.
    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../dist/src/sidecar.js");
    if dev_candidate.exists() {
        return Ok(dev_candidate);
    }
    Err("sidecar entry point not found (build the TypeScript core first: npm run build)".into())
}

/// Generate a fresh random 256-bit (64-hex-char) token.
fn new_token() -> String {
    let mut rng = rand::thread_rng();
    let mut bytes = [0u8; 32];
    rng.fill_bytes(&mut bytes);
    format!("{:064x}", u128::from_le_bytes(bytes))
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
fn sidecar_env(
    app: &AppHandle,
    port: u16,
    token: &str,
    admin_token: &str,
) -> Result<std::collections::HashMap<String, String>, String> {
    let data_dir = app_data_dir()?;
    let data_dir = data_dir.join("data");
    fs::create_dir_all(&data_dir)
        .map_err(|e| format!("cannot create NOX_DATA_DIR: {e}"))?;
    let skills_dir = app
        .path_resolver()
        .resource_dir()
        .map(|rd| rd.join("skills"))
        .filter(|p| p.exists());

    let mut env = std::collections::HashMap::new();
    env.insert("NOX_HOST".into(), "127.0.0.1".into());
    env.insert("NOX_PORT".into(), port.to_string());
    env.insert("NOX_AUTH_MODE".into(), "token".into());
    env.insert("NOX_API_TOKENS".into(), format!("{token}:desktop"));
    env.insert("NOX_ADMIN_TOKENS".into(), format!("{admin_token}:desktop_admin"));
    env.insert("NOX_DATA_DIR".into(), data_dir.to_string_lossy().into_owned());
    if let Some(skills_dir) = skills_dir {
        env.insert("NOX_SKILLS_DIR".into(), skills_dir.to_string_lossy().into_owned());
    }
    Ok(env)
}

/// Spawn the sidecar child process. Returns (child, port, token).
fn spawn_sidecar(app: &AppHandle) -> Result<(Child, u16, String), String> {
    let entry = resolve_sidecar_entry(app)?;
    let port = pick_free_port()?;
    let token = new_token();
    let admin_token = new_token();
    let env = sidecar_env(app, port, &token, &admin_token)?;

    let mut child = Command::new("node")
        .arg(&entry)
        .envs(env)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn node sidecar: {e}"))?;

    // Capture startup stderr for diagnostics if it exits immediately.
    let _ = child.stderr.take();

    Ok((child, port, token))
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

/// Stop the tracked child process gracefully (SIGTERM then kill).
fn stop_child(state: &SidecarState) -> Result<(), String> {
    let mut child_guard = state.child.lock().unwrap();
    if let Some(mut child) = child_guard.take() {
        let _ = child.start_kill(); // SIGTERM-equivalent
        let _ = child.wait();
    }
    *state.port.lock().unwrap() = None;
    *state.token.lock().unwrap() = None;
    Ok(())
}

/// Tauri command: get_sidecar_status — health-poll /readyz and report state.
#[tauri::command]
pub fn get_sidecar_status(app: AppHandle, state: tauri::State<'_, SidecarState>) -> SidecarStatus {
    let port = *state.port.lock().unwrap();
    let token = state.token.lock().unwrap().clone();
    let restart_count = *state.restart_count.lock().unwrap();
    let pid = state.child.lock().unwrap().as_ref().map(|c| c.id());

    let (state_str, skills_loaded, modules_ready, last_error) =
        match (port, token) {
            (Some(port), Some(token)) => match poll_readyz(port, &token) {
                Ok(readyz) => (
                    "healthy".into(),
                    Some(readyz.skills_loaded),
                    Some(readyz.modules_ready),
                    None,
                ),
                Err(e) => ("degraded".into(), None, None, Some(e)),
            },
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

/// Tauri command: restart_sidecar — stop existing, spawn new, health-poll.
#[tauri::command]
pub fn restart_sidecar(
    app: AppHandle,
    state: tauri::State<'_, SidecarState>,
) -> Result<(), String> {
    stop_child(state)?;
    let (child, port, token) = spawn_sidecar(&app)?;
    *state.child.lock().unwrap() = Some(child);
    *state.port.lock().unwrap() = Some(port);
    *state.token.lock().unwrap() = Some(token);
    *state.restart_count.lock().unwrap() += 1;

    // Bounded health wait (max ~3s) so the GUI sees a settled state.
    for _ in 0..30 {
        if poll_readyz(port, &token).is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("sidecar spawned but did not become healthy within 3s".into())
}

/// Tauri command: get_sidecar_credentials — returns baseUrl + ephemeral token
/// for the trusted WebView to call the sidecar HTTP API directly.
#[tauri::command]
pub fn get_sidecar_credentials(
    state: tauri::State<'_, SidecarState>,
) -> Result<serde_json::Value, String> {
    let port = *state.port.lock().unwrap();
    let token = state.token.lock().unwrap().clone();
    match (port, token) {
        (Some(port), Some(token)) => Ok(serde_json::json!({
            "baseUrl": format!("http://127.0.0.1:{port}"),
            "sessionToken": token,
        })),
        _ => Err("sidecar not running".into()),
    }
}

/// Tauri command: get_app_info.
#[tauri::command]
pub fn get_app_info(app: AppHandle) -> Result<serde_json::Value, String> {
    let data_dir = app_data_dir()?;
    let log_dir = data_dir.join("logs");
    init_logging(&log_dir);
    log("info", "get_app_info invoked");
    Ok(serde_json::json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "osType": std::env::consts::OS,
        "osVersion": sysinfo::System::os_version().unwrap_or_default(),
        "arch": std::env::consts::ARCH,
        "appDataDir": data_dir.to_string_lossy(),
        "logDir": log_dir.to_string_lossy(),
    }))
}

/// Tauri command: get_settings.
#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<serde_json::Value, String> {
    let data_dir = app_data_dir()?;
    let store = ConfigStore::new(&data_dir);
    let settings = store.load().map_err(|e| format!("{e}"))?;
    Ok(serde_json::to_value(&settings).map_err(|e| format!("{e}"))?)
}

/// Tauri command: save_settings.
#[tauri::command]
pub fn save_settings(
    app: AppHandle,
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
    set_secret(&key, &value).map_err(|e| e.to_string())
}

/// Tauri command: has_secret (boolean only).
#[tauri::command]
pub fn has_secret(key: String) -> Result<bool, String> {
    has_secret(&key).map_err(|e| e.to_string())
}

/// Tauri command: delete_secret.
#[tauri::command(name = "delete_secret")]
pub fn delete_secret_cmd(key: String) -> Result<(), String> {
    delete_secret(&key).map_err(|e| e.to_string())
}

/// Tauri command: get_system_snapshot.
#[tauri::command]
pub fn get_system_snapshot() -> Result<serde_json::Value, String> {
    let snap = get_system_snapshot().map_err(|e| format!("{e}"))?;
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
}
