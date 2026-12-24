// Fullscreen hide: while a fullscreen app runs on the notch's screen (a video, a game, a
// presentation), the notch hides; it comes back with its wake-up stretch when that ends.
// One light check every 2 s, in its own thread (it keeps running while the notch is hidden,
// so it sees the fullscreen app close).
//
// Fullscreen means: Windows says a Direct3D game or presentation mode runs, or the front
// window covers the whole primary monitor (taskbar included) and has no title bar. That second
// test catches browser fullscreen video, F11 and borderless games, but not a maximized window,
// which keeps its title bar even when the taskbar auto-hides.

use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager, WebviewWindow};

const EVERY: Duration = Duration::from_secs(2);

/// The user hid the notch from the tray.
static USER_HIDDEN: AtomicBool = AtomicBool::new(false);
/// A fullscreen app runs on the notch's screen.
static FULLSCREEN: AtomicBool = AtomicBool::new(false);
/// The user talks to Kin with the voice key: the notch shows, whatever the other two say.
static VOICE: AtomicBool = AtomicBool::new(false);

pub fn user_hidden() -> bool {
    USER_HIDDEN.load(Ordering::Relaxed)
}

/// Tray "Hide notch" / "Show notch".
pub fn set_user_hidden(win: &WebviewWindow, hidden: bool) {
    USER_HIDDEN.store(hidden, Ordering::Relaxed);
    sync(win);
}

/// Kin's feed: voice starts or ends.
pub fn set_voice(app: &AppHandle, on: bool) {
    if on != VOICE.swap(on, Ordering::Relaxed) {
        if let Some(win) = app.get_webview_window("notch") {
            sync(&win);
        }
    }
}

/// Show or hide the window to match the flags.
fn sync(win: &WebviewWindow) {
    let want = VOICE.load(Ordering::Relaxed)
        || (!USER_HIDDEN.load(Ordering::Relaxed) && !FULLSCREEN.load(Ordering::Relaxed));
    let visible = win.is_visible().unwrap_or(true);
    if want && !visible {
        crate::show_notch(win);
    } else if !want && visible {
        let _ = win.hide();
    }
}

pub fn watch(win: &WebviewWindow) {
    let Some(own) = crate::hit::raw_hwnd(win) else { return };
    let win = win.clone();
    thread::Builder::new()
        .name("kin-notch-fullscreen".into())
        .spawn(move || loop {
            thread::sleep(EVERY);
            let now = win32::fullscreen(own);
            if now != FULLSCREEN.swap(now, Ordering::Relaxed) {
                sync(&win);
            }
        })
        .expect("fullscreen thread");
}

#[cfg(windows)]
mod win32 {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL,
        MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowLongW, IsWindowVisible, GWL_STYLE, WS_CAPTION,
    };

    pub fn fullscreen(own: isize) -> bool {
        unsafe {
            if let Ok(s) = SHQueryUserNotificationState() {
                if s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE {
                    return true;
                }
            }
            covers_primary(GetForegroundWindow(), own)
        }
    }

    unsafe fn covers_primary(fg: HWND, own: isize) -> bool {
        if fg.0.is_null() || fg.0 as isize == own || !IsWindowVisible(fg).as_bool() {
            return false;
        }
        // The desktop itself covers the monitor and has no title bar.
        let mut class = [0u16; 32];
        let n = GetClassNameW(fg, &mut class).max(0) as usize;
        let class = String::from_utf16_lossy(&class[..n]);
        if class == "Progman" || class == "WorkerW" {
            return false;
        }
        let style = GetWindowLongW(fg, GWL_STYLE) as u32;
        if style & WS_CAPTION.0 == WS_CAPTION.0 {
            return false;
        }
        let primary = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        if MonitorFromWindow(fg, MONITOR_DEFAULTTONULL) != primary {
            return false;
        }
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(primary, &mut info).as_bool() {
            return false;
        }
        // The visible frame (DWM bounds leave out the invisible resize borders).
        let mut r = RECT::default();
        if DwmGetWindowAttribute(
            fg,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut r as *mut RECT as *mut _,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_err()
        {
            return false;
        }
        let m = info.rcMonitor;
        r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom
    }
}

#[cfg(not(windows))]
mod win32 {
    pub fn fullscreen(_own: isize) -> bool {
        false
    }
}
