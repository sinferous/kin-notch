// Start at Windows login (tauri-plugin-autostart: the HKCU Run key).
// On by default; the tray's "Start at login" turns it off, and that choice is kept in a marker
// file. A dev build (an exe under `target\`) never registers itself, so the Run key only ever
// points at the installed app.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;

fn off_marker(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("no-start-at-login"))
}

fn is_dev_build() -> bool {
    std::env::current_exe()
        .map(|p| p.components().any(|c| c.as_os_str().eq_ignore_ascii_case("target")))
        .unwrap_or(true)
}

/// Whether the user wants the notch to start at login.
pub fn wanted(app: &AppHandle) -> bool {
    !off_marker(app).is_some_and(|m| m.exists())
}

/// At start-up: make the Run key match the user's choice (and the current install path).
pub fn sync(app: &AppHandle) {
    if is_dev_build() {
        return;
    }
    let launcher = app.autolaunch();
    let _ = if wanted(app) { launcher.enable() } else { launcher.disable() };
}

/// Tray checkbox.
pub fn set(app: &AppHandle, on: bool) {
    if let Some(m) = off_marker(app) {
        if on {
            let _ = std::fs::remove_file(&m);
        } else {
            if let Some(dir) = m.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(&m, b"");
        }
    }
    sync(app);
}
