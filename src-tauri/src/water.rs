// Water reminder: minutes between reminders (0 = off), kept in app_config_dir/water.json.
// The page counts the time (it knows idle and lock state) and shows the reminder; Rust only
// keeps the setting, drives the tray ticks and opens the small "Custom" window.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const DEFAULT: u32 = 30;
pub const MAX: u32 = 240;
/// Tray presets (minutes). Anything else counts as "Custom".
pub const PRESETS: [u32; 4] = [15, 30, 45, 60];

#[derive(Serialize, Deserialize)]
struct Saved {
    minutes: u32,
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("water.json"))
}

/// The saved interval in minutes, or the default on first run or a bad file.
pub fn get(app: &AppHandle) -> u32 {
    file(app)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| serde_json::from_str::<Saved>(&t).ok())
        .map(|s| s.minutes.min(MAX))
        .unwrap_or(DEFAULT)
}

/// Saves the interval (clamped to 0..=MAX) and returns what was saved.
pub fn save(app: &AppHandle, minutes: u32) -> u32 {
    let minutes = minutes.min(MAX);
    if let Some(f) = file(app) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(text) = serde_json::to_string(&Saved { minutes }) {
            let _ = std::fs::write(f, text);
        }
    }
    minutes
}

/// Tells the notch page the new interval.
pub fn announce(app: &AppHandle, minutes: u32) {
    if let Some(win) = app.get_webview_window("notch") {
        let _ = win.emit("water", minutes);
    }
}

/// Opens (or focuses) the small window with a minutes box.
pub fn open_custom(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("water") {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "water", WebviewUrl::App("water.html".into()))
        .title("Water reminder")
        .inner_size(320.0, 190.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .center()
        .focused(true)
        .build();
}

pub fn close_custom(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("water") {
        let _ = w.close();
    }
}
