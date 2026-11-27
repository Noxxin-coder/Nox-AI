use keyring::Keyring;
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

fn keyring_backend() -> Result<Keyring, SecretsError> {
    Keyring::new(SERVICE, "nox-ai-desktop")
        .map_err(|e| SecretsError::Unavailable(e.to_string()))
}

/// Store a secret in the OS keyring. Write-only — no read-back to the WebView.
pub fn set_secret(key: &str, value: &str) -> Result<(), SecretsError> {
    validate_key(key)?;
    let backend = keyring_backend()?;
    backend
        .set_password(key, value)
        .map_err(|e| SecretsError::Operation(e.to_string()))
}

/// Returns `true` if a secret exists for `key` (boolean only — never the value).
pub fn has_secret(key: &str) -> Result<bool, SecretsError> {
    validate_key(key)?;
    let backend = keyring_backend()?;
    match backend.get_password(key) {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(e) => Err(SecretsError::Operation(e.to_string())),
    }
}

/// Remove a secret from the OS keyring.
pub fn delete_secret(key: &str) -> Result<(), SecretsError> {
    validate_key(key)?;
    let backend = keyring_backend()?;
    match backend.delete_password(key) {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()), // idempotent
        Err(e) => Err(SecretsError::Operation(e.to_string())),
    }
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
}
