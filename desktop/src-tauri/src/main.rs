#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod diagnostics;
mod hardware;
mod logging;
mod secrets;
mod sidecar;

use sidecar::{shutdown_sidecar, SidecarState};
use tauri::{Emitter, Manager};

fn main() {
    let builder = tauri::Builder::default()
        .manage(SidecarState::new())
        .invoke_handler(tauri::generate_handler![
            sidecar::get_app_info,
            sidecar::get_settings,
            sidecar::save_settings,
            sidecar::set_secret,
            sidecar::has_secret,
            sidecar::delete_secret_cmd,
            sidecar::get_sidecar_status,
            sidecar::restart_sidecar,
            sidecar::get_sidecar_credentials,
            sidecar::get_system_snapshot,
            diagnostics::export_diagnostics,
        ])
        .setup(|app| {
            let app_dir = config::app_data_dir()?;
            let log_dir = app_dir.join("logs");
            logging::init_logging(&log_dir.join("noxxin-desktop.log"));
            logging::log("info", "NOXXIN desktop native host starting");

            build_tray(app.handle())?;

            let app_handle = app.handle().clone();
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                *state.starting.lock().unwrap() = true;
            }
            std::thread::spawn(move || {
                sidecar::auto_start_sidecar(&app_handle);
            });

            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("failed to build NOXXIN AI desktop host");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                shutdown_sidecar(state.inner());
            }
        }
    });
}

fn build_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let menu = tauri::menu::MenuBuilder::new(app)
        .item(&tauri::menu::MenuItemBuilder::new("Show NOXXIN").id("show").build(app)?)
        .item(&tauri::menu::MenuItemBuilder::new("Sidecar Status").id("status").build(app)?)
        .separator()
        .item(&tauri::menu::MenuItemBuilder::new("Quit").id("quit").build(app)?)
        .build()?;

    let mut tray = tauri::tray::TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(true);

    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }

    tray.on_menu_event(move |app, event| {
        match event.id().as_ref() {
            "show" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            "status" => {
                let _ = app.emit("tray::sidecar-status", ());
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
