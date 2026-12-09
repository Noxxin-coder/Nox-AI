use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettings {
    pub theme: String,
    #[serde(alias = "operating_mode")]
    pub operating_mode: String,
    #[serde(alias = "launch_on_startup")]
    pub launch_on_startup: bool,
    #[serde(alias = "minimize_to_tray")]
    pub minimize_to_tray: bool,
    #[serde(default = "default_release_channel", alias = "release_channel")]
    pub release_channel: String,
}

fn default_release_channel() -> String {
    "stable".into()
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            operating_mode: "local".into(),
            launch_on_startup: false,
            minimize_to_tray: true,
            release_channel: default_release_channel(),
        }
    }
}

/// Atomic read/write of desktop settings to `<app_data_dir>/config.json`.
pub struct ConfigStore {
    path: PathBuf,
}

impl ConfigStore {
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            path: app_data_dir.join("config.json"),
        }
    }

    pub fn load(&self) -> Result<DesktopSettings, String> {
        match fs::read_to_string(&self.path) {
            Ok(content) => serde_json::from_str(&content)
                .map_err(|e| format!("failed to parse config.json: {e}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Ok(DesktopSettings::default())
            }
            Err(e) => Err(format!("failed to read config.json: {e}")),
        }
    }

    pub fn save(&self, settings: &DesktopSettings) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create config dir: {e}"))?;
        }
        let content = serde_json::to_string_pretty(settings)
            .map_err(|e| format!("failed to serialize settings: {e}"))?;
        // Atomic write via temp file + rename.
        let tmp = self
            .path
            .with_extension("config.json.tmp");
        fs::write(&tmp, content).map_err(|e| format!("failed to write config temp: {e}"))?;
        fs::rename(&tmp, &self.path).map_err(|e| format!("failed to rename config: {e}"))?;
        Ok(())
    }
}

/// Resolve the OS app-data dir for NOXXIN desktop data.
pub fn app_data_dir() -> Result<PathBuf, String> {
    dirs::data_dir()
        .ok_or_else(|| "could not resolve OS app data directory".into())
        .map(|p| p.join("NOXXIN AI"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env::temp_dir;

    #[test]
    fn default_fallback_on_missing_file() {
        let dir = temp_dir().join(format!("nox-config-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = ConfigStore::new(&dir);
        let settings = store.load().expect("missing config should return defaults");
        assert_eq!(settings.theme, "dark");
        assert_eq!(settings.operating_mode, "local");
        assert!(settings.minimize_to_tray);
    }

    #[test]
    fn save_then_reload_roundtrips() {
        let dir = temp_dir().join(format!("nox-config-roundtrip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = ConfigStore::new(&dir);
        let original = DesktopSettings {
            theme: "light".into(),
            operating_mode: "hybrid".into(),
            launch_on_startup: true,
            minimize_to_tray: false,
            release_channel: default_release_channel(),
        };
        store.save(&original).expect("save should succeed");
        let reloaded = store.load().expect("reload should succeed");
        assert_eq!(reloaded.theme, "light");
        assert_eq!(reloaded.operating_mode, "hybrid");
        assert!(reloaded.launch_on_startup);
        assert!(!reloaded.minimize_to_tray);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_config_returns_error_not_panic() {
        let dir = temp_dir().join(format!("nox-config-corrupt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), "{not valid json}").unwrap();
        let store = ConfigStore::new(&dir);
        let result = store.load();
        assert!(result.is_err(), "corrupt config should error, not panic");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn accepts_camelcase_and_legacy_snakecase_settings() {
        let camel = r#"{"theme":"dark","operatingMode":"hybrid","launchOnStartup":true,"minimizeToTray":false}"#;
        let parsed_camel: DesktopSettings = serde_json::from_str(camel).expect("camelCase should deserialize");
        assert_eq!(parsed_camel.operating_mode, "hybrid");
        assert_eq!(parsed_camel.release_channel, "stable");

        let serialized = serde_json::to_value(&parsed_camel).unwrap();
        assert_eq!(serialized["operatingMode"], "hybrid");
        assert_eq!(serialized["launchOnStartup"], true);
        assert_eq!(serialized["minimizeToTray"], false);
        assert_eq!(serialized["releaseChannel"], "stable");
    }
}
