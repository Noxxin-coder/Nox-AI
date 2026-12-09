use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::OnceLock;
use std::time::SystemTime;

// Keys whose values must never be written to the log in plaintext.
const REDACT_KEYS: &[&str] = &[
    "NOX_API_TOKENS",
    "NOX_ADMIN_TOKENS",
    "NOX_GEMINI_API_KEY",
    "NOX_ANTHROPIC_API_KEY",
    "NOX_PROVIDER_API_KEY",
    "NOX_PROVIDER_BASE_URL",
    "NOX_SOVEREIGN_CLOUD_KEY",
    "BRAVE_SEARCH_API_KEY",
    "TAVILY_API_KEY",
    "sessionToken",
    "token",
    "authorization",
];

/// Redact values associated with sensitive keys from a log message.
/// Handles `KEY=VALUE`, `"key":"value"`, `key: value`, and `Bearer <token>` forms.
pub fn redact(message: &str) -> String {
    let mut out = message.to_string();
    // Redact Bearer tokens (removing the token itself)
    let mut pos = 0;
    while let Some(idx) = out[pos..].find("Bearer ") {
        let start = pos + idx + "Bearer ".len();
        let end = out[start..]
            .char_indices()
            .find(|(_, c)| matches!(c, ',' | '}' | '"' | '\n' | '\r' | ' '))
            .map(|(i, _)| start + i)
            .unwrap_or(out.len());
        if end > start {
            out.replace_range(start..end, "[REDACTED]");
            pos = start + "[REDACTED]".len();
        } else {
            pos = end;
        }
    }
    for key in REDACT_KEYS {
        let kv_patterns = [format!("{}=", key), format!("{}: ", key)];
        for pat in &kv_patterns {
            let mut search_pos = 0;
            while let Some(idx) = out[search_pos..].find(pat) {
                let start = search_pos + idx + pat.len();
                let end = out[start..]
                    .char_indices()
                    .find(|(_, c)| matches!(c, ',' | '}' | '"' | '\n' | '\r' | ' '))
                    .map(|(i, _)| start + i)
                    .unwrap_or(out.len());
                if end > start {
                    out.replace_range(start..end, "[REDACTED]");
                    search_pos = start + "[REDACTED]".len();
                } else {
                    search_pos = end;
                }
            }
        }
        let json_pat = format!("\"{}\":\"", key);
        let mut search_pos = 0;
        while let Some(idx) = out[search_pos..].find(&json_pat) {
            let start = search_pos + idx + json_pat.len();
            if let Some(rel_end) = out[start..].find('"') {
                let end = start + rel_end;
                out.replace_range(start..end, "[REDACTED]");
                search_pos = start + "[REDACTED]".len() + 1;
            } else {
                break;
            }
        }
    }
    out
}

/// Append a single redacted, timestamped log line to `log_path`.
pub fn append_log_entry(log_path: &Path, level: &str, message: &str) -> std::io::Result<()> {
    if let Some(parent) = log_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default();
    let line = format!("[{}] [{}] {}\n", stamp, level, redact(message));
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)?;
    file.write_all(line.as_bytes())?;
    Ok(())
}

/// Global log path, initialized by `init_logging`.
static LOG_PATH: OnceLock<Option<String>> = OnceLock::new();

/// Initialize the global log path. Called once during Tauri setup.
pub fn init_logging(log_path: &Path) {
    if let Some(s) = log_path.to_str() {
        let _ = LOG_PATH.set(Some(s.to_string()));
    }
}

/// Log at `level` to the configured log file (redacted). No-op if uninitialized.
pub fn log(level: &str, message: &str) {
    if let Some(path) = LOG_PATH.get().and_then(|p| p.as_deref()) {
        let _ = append_log_entry(Path::new(path), level, message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_bearer_tokens() {
        let msg = "GET /readyz Authorization: Bearer abc123def456";
        let out = redact(msg);
        assert!(!out.contains("abc123def456"));
        assert!(out.contains("Bearer [REDACTED]"));
    }

    #[test]
    fn redacts_env_var_style_secrets() {
        let msg = "NOX_API_TOKENS=supersecret NOX_GEMINI_API_KEY=gemsk";
        let out = redact(msg);
        assert!(!out.contains("supersecret"));
        assert!(!out.contains("gemsk"));
        assert!(out.contains("[REDACTED]"));
    }

    #[test]
    fn redacts_json_style_secrets() {
        let msg = "{\"sessionToken\":\"tok123\",\"port\":4317}";
        let out = redact(msg);
        assert!(!out.contains("tok123"));
        assert!(out.contains("4317")); // non-secret preserved
    }

    #[test]
    fn redact_leaves_non_secrets_intact() {
        let msg = "readyz returned HTTP 200 skillsLoaded=10";
        assert_eq!(redact(msg), msg);
    }
}
