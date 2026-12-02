mod config;
mod diagnostics;
mod hardware;
mod logging;
mod secrets;
mod sidecar;

use diagnostics::export_diagnostics;
use sidecar::{
    get_app_info, get_settings, get_sidecar_credentials, get_sidecar_status,
    get_system_snapshot, save_settings, set_secret, shutdown_sidecar, SidecarState,
};
use secrets::{delete_secret, has_secret};
use tauri::{Manager, State};

fn main() {
    tauri::Builder::default()
        .manage(SidecarState::new())
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            get_settings,
            save_settings,
            set_secret,
            has_secret,
            delete_secret,
            get_sidecar_status,
            restart_sidecar_cmd,
            get_sidecar_credentials,
            get_system_snapshot,
            export_diagnostics,
        ])
        .setup(|app| {
            let app_dir = config::app_data_dir()?;
            let log_dir = app_dir.join("logs");
            logging::init_logging(&log_dir);
            logging::log("info", "NOXXIN desktop native host starting");

            build_tray(app)?;

            Ok(())
        })
        .on_main_event(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                if let Some(state) = app.try_state::<SidecarState>() {
                    shutdown_sidecar(state.inner());
                }
            }
        })
        .run(tauri::generate_context!())
}

fn build_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let menu = tauri::menu::MenuBuilder::new(app)
        .item(&tauri::menu::MenuItemBuilder::new("Show NOXXIN").id("show").build(app)?)
        .item(&tauri::menu::MenuItemBuilder::new("Sidecar Status").id("status").build(app)?)
        .separator()
        .item(&tauri::menu::MenuItemBuilder::new("Quit").id("quit").build(app)?)
        .build()?;

    tauri::tray::TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, event| {
            let app = app.app_handle();
            match event.id.as_ref() {
                "show" => {
                    if let Some(win) = app.get_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
                "status" => {
                    let _ = app.emit_all("tray::sidecar-status", serde_json::Value::Null);
                }
                "quit" => {
                    if let Some(state) = app.try_state::<SidecarState>() {
                        shutdown_sidecar(state.inner());
                    }
                    app.exit(0);
                }
                _ => {}
            }
        })
        .build(app)?;

    Ok(())
}

#[tauri::command(name = "restart_sidecar")]
async fn restart_sidecar_cmd(
    app: tauri::AppHandle,
    state: State<'_, SidecarState>,
) -> Result<(), String> {
    sidecar::restart_sidecar(app, state.inner().clone())
}
