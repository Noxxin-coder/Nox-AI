use sysinfo::System;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSnapshot {
    pub cpu_cores: usize,
    pub cpu_usage_percent: f32,
    pub total_ram_mib: u64,
    pub used_ram_mib: u64,
    pub os_name: String,
    pub os_version: String,
    pub host_name: String,
}

pub fn get_system_snapshot() -> Result<SystemSnapshot, String> {
    let mut sys = System::new_all();
    sys.refresh_cpu_all();
    sys.refresh_memory();

    // Brief calibration delay so CPU usage isn't 0 on first call.
    std::thread::sleep(std::time::Duration::from_millis(100));
    sys.refresh_cpu_all();

    let cpu_cores = sys.cpus().len().max(1);
    let cpu_usage = sys.global_cpu_usage();
    let total_ram = sys.total_memory() / 1_048_576;
    let used_ram = sys.used_memory() / 1_048_576;

    let os_name = System::name().unwrap_or_else(|| "Unknown".into());
    let os_version = System::os_version().unwrap_or_else(|| "Unknown".into());
    let host_name = System::host_name().unwrap_or_else(|| "Unknown".into());

    Ok(SystemSnapshot {
        cpu_cores,
        cpu_usage_percent: cpu_usage,
        total_ram_mib: total_ram,
        used_ram_mib: used_ram,
        os_name,
        os_version,
        host_name,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_has_nonzero_cpu_and_ram() {
        let snap = get_system_snapshot().expect("sysinfo should work");
        assert!(snap.cpu_cores > 0, "cpu_cores should be > 0");
        assert!(
            snap.total_ram_mib > 0,
            "total_ram_mib should be > 0 (got {})",
            snap.total_ram_mib
        );
        assert!(!snap.os_name.is_empty());
        assert!(!snap.host_name.is_empty());
    }
}
