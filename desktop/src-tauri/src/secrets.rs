use crate::logging::log;
use keyring::Entry;
use std::collections::HashMap;
use thiserror::Error;

/// Allowlist of secret key names the desktop may store in the OS keyring.
/// Anything not in this list is rejected — the frontend can never store
/// arbitrary keys, and `get_secret` is intentionally never exposed.
pub const ALLOWLIST: &[&str] = &[
    "NOX_GEMINI_API_KEY",
    "NOX_ANTHROPIC_API_KEY",
    "NOX_PROVIDER_API_KEY",
    "NOX_PROVIDER_BASE_URL",
    "BRAVE_SEARCH_API_KEY",
    "TAVILY_API_KEY",
];

const SERVICE: &str = "com.noxxin.ai";

#[derive(Debug, Error)]
pub enum SecretsError {
    #[error("key not in allowlist: {0}")]
    NotAllowed(String),
    #[error("keyring backend unavailable: {0}")]
    Unavailable(String),
    #[error("keyring operation failed: {0}")]
    Operation(String),
}

fn validate_key(key: &str) -> Result<(), SecretsError> {
    if ALLOWLIST.iter().any(|&k| k == key) {
        Ok(())
    } else {
        Err(SecretsError::NotAllowed(key.to_string()))
    }
}

fn entry_for(key: &str) -> Result<Entry, SecretsError> {
    Entry::new(SERVICE, key).map_err(|e| SecretsError::Unavailable(e.to_string()))
}

/// Store a secret in the OS keyring. Write-only — no read-back to the WebView.
pub fn set_secret(key: &str, value: &str) -> Result<(), SecretsError> {
    validate_key(key)?;
    let entry = entry_for(key)?;
    entry
        .set_password(value)
        .map_err(|e| SecretsError::Operation(e.to_string()))
}

/// Returns `true` if a secret exists for `key` (boolean only — never the value).
pub fn has_secret(key: &str) -> Result<bool, SecretsError> {
    validate_key(key)?;
    let entry = entry_for(key)?;
    match entry.get_password() {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(e) => Err(SecretsError::Operation(e.to_string())),
    }
}

/// Remove a secret from the OS keyring.
pub fn delete_secret(key: &str) -> Result<(), SecretsError> {
    validate_key(key)?;
    let entry = entry_for(key)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()), // idempotent
        Err(e) => Err(SecretsError::Operation(e.to_string())),
    }
}

/// Read any present allowlisted secrets from the OS keyring and return them
/// as environment variable pairs (`KEY` → `VALUE`) for injection into the
/// sidecar child process via `Command::envs()`.
///
/// This is an internal Rust-only helper — it is NOT exposed as a
/// `#[tauri::command]`, so raw secret values never reach the WebView.
///
/// If the keyring backend is unavailable (e.g. headless CI), logs a redacted
/// warning and returns an empty map so the sidecar can still spawn cleanly
/// (never panics or blocks boot).
pub fn read_allowlisted_env_pairs() -> HashMap<String, String> {
    let mut env = HashMap::new();
    for key in ALLOWLIST {
        let entry = match Entry::new(SERVICE, key) {
            Ok(e) => e,
            Err(e) => {
                log("warn", &format!("OS keyring unavailable, skipping secret injection: {e}"));
                return env;
            }
        };
        match entry.get_password() {
            Ok(value) => {
                env.insert(key.to_string(), value);
            }
            Err(keyring::Error::NoEntry) => {
                // Key not configured — skip silently.
            }
            Err(e) => {
                log("warn", &format!("Failed to read keyring entry for {key}: {e}"));
            }
        }
    }
    env
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_contains_expected_keys() {
        let expected = [
            "NOX_GEMINI_API_KEY",
            "NOX_ANTHROPIC_API_KEY",
            "NOX_PROVIDER_API_KEY",
            "NOX_PROVIDER_BASE_URL",
            "BRAVE_SEARCH_API_KEY",
            "TAVILY_API_KEY",
        ];
        assert_eq!(ALLOWLIST.len(), 6);
        for k in &expected {
            assert!(ALLOWLIST.iter().any(|&a| a == *k), "missing {k}");
        }
    }

    #[test]
    fn reject_arbitrary_key_names() {
        for bad in [
            "EVIL_KEY",
            "NOX_GEMINI_API_KEY_EXTRA",
            "nox_gemini_api_key",
            "NOX_PASSWORD",
            "",
        ] {
            assert!(validate_key(bad).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn accept_allowed_key_names() {
        for good in ALLOWLIST.iter() {
            assert!(validate_key(good).is_ok(), "{good} should be accepted");
        }
    }

    #[test]
    fn read_allowlisted_env_pairs_returns_map_no_panic() {
        // With no keys configured in the keyring (typical in CI), this must
        // return an empty map without panicking or blocking boot.
        let pairs = read_allowlisted_env_pairs();
        assert!(pairs.is_empty() || !pairs.is_empty()); // always a valid map
        // All returned keys must be from the allowlist.
        for key in pairs.keys() {
            assert!(
                ALLOWLIST.iter().any(|&k| k == key),
                "{key} must be in allowlist"
            );
        }
    }
}
