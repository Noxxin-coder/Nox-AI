use crate::config::{app_data_dir, ConfigStore, DesktopSettings};
use crate::logging::log;
use crate::sidecar::{get_sidecar_status, SidecarState};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

/// Redacted diagnostics payload returned to the caller.
#[derive(Debug, Clone, Serialize)]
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

/// Secret patterns to redact from log output.
const REDACT_PATTERNS: &[&str] = &[
    "Bearer ",
    "sk-",
    "AIza",
    "NOX_API_TOKENS",
    "NOX_ADMIN_TOKENS",
    "NOX_GEMINI_API_KEY",
    "NOX_ANTHROPIC_API_KEY",
    "NOX_PROVIDER_API_KEY",
    "NOX_PROVIDER_BASE_URL",
    "BRAVE_SEARCH_API_KEY",
    "TAVILY_API_KEY",
    "sessionToken",
    "token",
    "authorization",
];

/// Redact sensitive values from a string.
/// Returns (redacted_string, count_of_redactions).
fn redact_secrets(input: &str) -> (String, usize) {
    let mut out = input.to_string();
    let mut count = 0;

    // Redact Bearer tokens
    if let Some(idx) = out.find("Bearer ") {
        let start = idx + "Bearer ".len();
        let end = out[start..]
            .char_indices()
            .find(|(_, c)| matches!(c, ' ' | '\n' | '\r' | ',' | '}' | '"'))
            .map(|(i, _)| start + i)
            .unwrap_or(out.len());
        if end > start {
            out.replace_range(start..end, "[REDACTED]");
            count += 1;
        }
    }

    // Redact key=value patterns
    for key in REDACT_PATTERNS {
        let key_eq = format!("{}=", key);
        let key_colon = format!("{}: ", key);
        let key_json = format!("\"{}\"", key);

        for pattern in [key_eq, key_colon, key_json] {
            let mut search_start = 0;
            while let Some(idx) = out[search_start..].find(&pattern) {
                let abs_idx = search_start + idx;
                let value_start = abs_idx + pattern.len();
                let value_end = out[value_start..]
                    .char_indices()
                    .find(|(_, c)| matches!(c, ' ' | '\n' | '\r' | ',' | '}' | '"' | '&'))
                    .map(|(i, _)| value_start + i)
                    .unwrap_or(out.len());
                if value_end > value_start {
                    out.replace_range(value_start..value_end, "[REDACTED]");
                    count += 1;
                    search_start = value_start + "[REDACTED]".len();
                } else {
                    search_start = value_end;
                }
            }
        }
    }

    // Redact 32+ hex character strings (likely tokens)
    let hex_regex = regex::Regex::new(r"\b[0-9a-fA-F]{32,}\b").unwrap();
    out = hex_regex.replace_all(&out, "[REDACTED]").to_string();
    // Count hex redactions approximately
    count += hex_regex.find_iter(input).count();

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
#[tauri::command]
pub async fn export_diagnostics(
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
    let release_channel = settings.release_channel.unwrap_or_else(|| "stable".into());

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