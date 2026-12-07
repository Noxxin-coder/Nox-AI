use crate::config::{app_data_dir, ConfigStore, DesktopSettings};
use crate::logging::log;
use crate::sidecar::{get_sidecar_status, SidecarState};
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

/// Redacted diagnostics payload returned to the caller.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsExport {
    pub file_path: String,
    pub size_bytes: u64,
    pub redacted_count: usize,
    pub generated_at: String,
}

/// Internal diagnostics data structure (before redaction).
#[derive(Debug, Clone, Serialize)]
struct DiagnosticsData {
    app_version: String,
    os_type: String,
    os_version: String,
    arch: String,
    release_channel: String,
    sidecar_status: SidecarStatus,
    hardware: serde_json::Value,
    recent_logs: Vec<String>,
    generated_at: String,
}

/// Sidecar status for diagnostics (mirrors SidecarStatus but owned).
#[derive(Debug, Clone, Serialize)]
struct SidecarStatus {
    state: String,
    port: Option<u16>,
    skills_loaded: Option<usize>,
    modules_ready: Option<usize>,
    pid: Option<u32>,
    restart_count: u32,
    last_error: Option<String>,
}

/// Secret key names to redact from key=value / JSON diagnostics output.
const REDACT_KEYS: &[&str] = &[
    "NOX_API_TOKENS",
    "NOX_ADMIN_TOKENS",
    "NOX_GEMINI_API_KEY",
    "NOX_ANTHROPIC_API_KEY",
    "NOX_PROVIDER_API_KEY",
    "NOX_PROVIDER_BASE_URL",
    "NOX_SOVEREIGN_CLOUD_KEY",
    "NOX_SOVEREIGN_CLOUD_URL",
    "BRAVE_SEARCH_API_KEY",
    "TAVILY_API_KEY",
    "sessionToken",
    "token",
    "authorization",
];

fn replace_with_count(out: &mut String, re: &regex::Regex, replacement: &str) -> usize {
    let matches = re.find_iter(out).count();
    if matches > 0 {
        *out = re.replace_all(out, replacement).into_owned();
    }
    matches
}

/// Redact sensitive values from a string.
/// Returns (redacted_string, count_of_redactions).
fn redact_secrets(input: &str) -> (String, usize) {
    let mut out = input.to_string();
    let mut count = 0;

    // 1. Redact all Bearer tokens
    if let Ok(bearer_re) = regex::Regex::new(r"Bearer\s+[^\s,\x22\}\r\n]+") {
        let m = bearer_re
            .find_iter(&out)
            .filter(|mat| !mat.as_str().ends_with("[REDACTED]"))
            .count();
        if m > 0 {
            out = bearer_re.replace_all(&out, "Bearer [REDACTED]").into_owned();
            count += m;
        }
    }

    // 2. Redact bare OpenAI/Anthropic sk- keys & Google AIza keys
    if let Ok(sk_re) = regex::Regex::new(r"\bsk-[A-Za-z0-9_-]{20,}\b") {
        count += replace_with_count(&mut out, &sk_re, "[REDACTED]");
    }
    if let Ok(aiza_re) = regex::Regex::new(r"\bAIza[A-Za-z0-9_-]{20,}\b") {
        count += replace_with_count(&mut out, &aiza_re, "[REDACTED]");
    }

    // 3. Redact key=value, key: value, and "key": "value" patterns
    for key in REDACT_KEYS {
        let escaped = regex::escape(key);
        if let Ok(kv_re) = regex::Regex::new(&format!(r"(\b{escaped}=|\b{escaped}:\s*)[^\s,\x22\}}\r\n&]+")) {
            let m = kv_re
                .find_iter(&out)
                .filter(|mat| !mat.as_str().ends_with("[REDACTED]"))
                .count();
            if m > 0 {
                out = kv_re.replace_all(&out, "${1}[REDACTED]").into_owned();
                count += m;
            }
        }
        if let Ok(json_re) = regex::Regex::new(&format!(r#"(\x22{escaped}\x22\s*:\s*\x22)[^\x22\r\n]*(\x22)"#)) {
            let m = json_re
                .captures_iter(&out)
                .filter(|c| c.get(0).map(|x| !x.as_str().contains("[REDACTED]")).unwrap_or(false))
                .count();
            if m > 0 {
                out = json_re.replace_all(&out, "${1}[REDACTED]${2}").into_owned();
                count += m;
            }
        }
    }

    // 4. Redact remaining 32+ hex character strings (likely tokens)
    if let Ok(hex_re) = regex::Regex::new(r"\b[0-9a-fA-F]{32,}\b") {
        count += replace_with_count(&mut out, &hex_re, "[REDACTED]");
    }

    (out, count)
}

/// Read the last N lines from a file.
fn read_last_lines(path: &Path, max_lines: usize) -> Vec<String> {
    if !path.exists() {
        return Vec::new();
    }
    let content = fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = content.lines().collect();
    if lines.len() <= max_lines {
        lines.iter().map(|s| s.to_string()).collect()
    } else {
        lines[lines.len() - max_lines..].iter().map(|s| s.to_string()).collect()
    }
}

/// Tauri command: export_diagnostics — collect and redact diagnostics, write to file.
/// Marked `async` (runs on Tokio's blocking pool) because `get_sidecar_status` uses `reqwest::blocking`.
#[tauri::command(async)]
pub fn export_diagnostics(
    app: AppHandle,
    state: State<'_, SidecarState>,
) -> Result<DiagnosticsExport, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    // Get sidecar status
    let sidecar_status = get_sidecar_status(app.clone(), state.clone());
    let sidecar_status = SidecarStatus {
        state: sidecar_status.state,
        port: sidecar_status.port,
        skills_loaded: sidecar_status.skills_loaded,
        modules_ready: sidecar_status.modules_ready,
        pid: sidecar_status.pid,
        restart_count: sidecar_status.restart_count,
        last_error: sidecar_status.last_error,
    };

    // Get hardware snapshot
    let hardware = crate::hardware::get_system_snapshot()
        .map(|s| serde_json::to_value(s).unwrap_or(serde_json::json!({})))
        .unwrap_or(serde_json::json!({}));

    // Get recent logs
    let data_dir = app_data_dir().map_err(|e| format!("app_data_dir: {e}"))?;
    let log_path = data_dir.join("logs").join("noxxin-desktop.log");
    let recent_logs = read_last_lines(&log_path, 200);

    // Get settings for release channel
    let store = ConfigStore::new(&data_dir);
    let settings = store.load().unwrap_or_else(|_| DesktopSettings::default());
    let release_channel = settings.release_channel;

    // Build diagnostics data
    let data = DiagnosticsData {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os_type: std::env::consts::OS.to_string(),
        os_version: sysinfo::System::os_version().unwrap_or_default(),
        arch: std::env::consts::ARCH.to_string(),
        release_channel,
        sidecar_status,
        hardware,
        recent_logs,
        generated_at: chrono::Utc::now().to_rfc3339(),
    };

    // Serialize and redact
    let json = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("serialization failed: {e}"))?;
    let (redacted, redacted_count) = redact_secrets(&json);

    // Write to diagnostics directory
    let diag_dir = data_dir.join("diagnostics");
    fs::create_dir_all(&diag_dir).map_err(|e| format!("create diagnostics dir: {e}"))?;

    let filename = format!("noxxin-diagnostics-{}.json", timestamp);
    let file_path = diag_dir.join(&filename);
    fs::write(&file_path, &redacted).map_err(|e| format!("write diagnostics file: {e}"))?;

    let size = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);

    log("info", &format!("Diagnostics exported to {} ({} bytes, {} redactions)", file_path.display(), size, redacted_count));

    Ok(DiagnosticsExport {
        file_path: file_path.to_string_lossy().to_string(),
        size_bytes: size,
        redacted_count,
        generated_at: chrono::Utc::now().to_rfc3339(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_redact_bearer_token() {
        let input = "Authorization: Bearer abc123def456ghi789";
        let (out, count) = redact_secrets(input);
        assert!(!out.contains("abc123def456ghi789"));
        assert!(out.contains("[REDACTED]"));
        assert!(count >= 1);
    }

    #[test]
    fn test_redact_sk_key() {
        let input = "sk-abcdefghijklmnopqrstuvwxyz123456";
        let (out, count) = redact_secrets(input);
        assert!(!out.contains("sk-abcdefghijklmnopqrstuvwxyz123456"));
        assert!(out.contains("[REDACTED]"));
        assert!(count >= 1);
    }

    #[test]
    fn test_redact_ai_key() {
        let input = "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456";
        let (out, count) = redact_secrets(input);
        assert!(!out.contains("AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456"));
        assert!(out.contains("[REDACTED]"));
        assert!(count >= 1);
    }

    #[test]
    fn test_redact_32_hex() {
        let input = "token=abcdef1234567890abcdef1234567890";
        let (out, count) = redact_secrets(input);
        assert!(!out.contains("abcdef1234567890abcdef1234567890"));
        assert!(out.contains("[REDACTED]"));
        assert!(count >= 1);
    }

    #[test]
    fn test_redact_env_vars() {
        let input = "NOX_API_TOKENS=secret123 NOX_GEMINI_API_KEY=gemkey";
        let (out, count) = redact_secrets(input);
        assert!(!out.contains("secret123"));
        assert!(!out.contains("gemkey"));
        assert!(out.contains("[REDACTED]"));
        assert!(count >= 2);
    }

    #[test]
    fn test_redact_preserves_non_secrets() {
        let input = "readyz returned HTTP 200 skillsLoaded=10 modulesReady=9";
        let (out, count) = redact_secrets(input);
        assert_eq!(out, input);
        assert_eq!(count, 0);
    }

    #[test]
    fn test_redact_json_style() {
        let input = "{\"sessionToken\":\"tok123\",\"port\":4317}";
        let (out, count) = redact_secrets(input);
        assert!(!out.contains("tok123"));
        assert!(out.contains("4317")); // non-secret preserved
        assert!(count >= 1);
    }
}