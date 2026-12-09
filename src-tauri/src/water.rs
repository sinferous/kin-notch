// Water reminder: minutes between reminders (0 = off), kept in app_config_dir/water.json.
// The page counts the time (it knows idle and lock state) and shows the reminder; Rust only
// keeps the setting and drives the tray ticks.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

pub const DEFAULT: u32 = 30;
pub const MAX: u32 = 240;
/// Tray presets (minutes).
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

