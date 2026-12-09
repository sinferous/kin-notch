// Click-through: the window covers more than the pill, so it ignores the mouse except while
// the notch is engaged. It engages only when the cursor rests on the pill for REST (moving
// less than REST_PX), so a quick click on a tab or button under the pill goes to that window. A light thread polls the cursor with plain Win32 calls (no
// round trips to the event loop) and flips the window only when the answer changes.
// The same thread feeds the eyes: cursor position when it moves, and every 2 s the input
// idle time and whether the PC is locked. Nothing is polled while the notch is hidden.

use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, WebviewWindow};

/// Sent to the page every 2 s: seconds since the last keyboard or mouse input, and lock state.
#[derive(Serialize, Clone, Copy)]
struct Activity {
    idle: u32,
    locked: bool,
}

#[derive(Default, Clone, Copy, Debug)]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

const POLL: Duration = Duration::from_millis(30);
/// How long the cursor rests on the pill before the notch catches the mouse and opens.
const REST: Duration = Duration::from_millis(400);
/// Moving more than this (CSS px) restarts the rest.
const REST_PX: f64 = 4.0;
/// Activity is sent every this many polls (about 2 s).
const ACTIVITY_EVERY: u64 = 66;

/// Last values the cursor thread saw, for the `hit_debug` command: ticks, cursor x/y, over.
pub static LAST: Mutex<(u64, f64, f64, bool)> = Mutex::new((0, 0.0, 0.0, false));

#[cfg(windows)]
mod win32 {
    use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT};
    use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_ACCESS_FLAGS, DESKTOP_CONTROL_FLAGS};
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetWindowLongPtrW, GetWindowRect, IsWindowVisible, SetLayeredWindowAttributes,
        GWL_EXSTYLE, LWA_ALPHA, WS_EX_LAYERED,
    };

    pub fn hwnd(raw: isize) -> HWND {
        HWND(raw as _)
    }

    /// Click-through makes the window WS_EX_LAYERED. A layered window is not drawn until its
    /// layered attributes are set, and Tauri does not set them, so set full opacity here.
    pub fn fix_layered(raw: isize) {
        let h = hwnd(raw);
        unsafe {
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            if ex & WS_EX_LAYERED.0 != 0 {
                let _ = SetLayeredWindowAttributes(h, COLORREF(0), 255, LWA_ALPHA);
            }
        }
    }

    /// Seconds since the last keyboard or mouse input in this session.
    pub fn idle_secs() -> u32 {
        let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        unsafe {
            if GetLastInputInfo(&mut info).as_bool() {
                GetTickCount().wrapping_sub(info.dwTime) / 1000
            } else {
                0
            }
        }
    }

    /// The input desktop cannot be opened while the PC is locked (or on a secure desktop).
    pub fn is_locked() -> bool {
        const DESKTOP_SWITCHDESKTOP: u32 = 0x0100;
        unsafe {
            match OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(DESKTOP_SWITCHDESKTOP)) {
                Ok(d) => {
                    let _ = CloseDesktop(d);
                    false
                }
                Err(_) => true,
            }
        }
    }

    /// Cursor position relative to the window, in CSS pixels. None when hidden.
    pub fn cursor_in_window(raw: isize) -> Option<(f64, f64)> {
        let h = hwnd(raw);
        unsafe {
            if !IsWindowVisible(h).as_bool() {
                return None;
            }
            let mut p = POINT::default();
            GetCursorPos(&mut p).ok()?;
            let mut r = RECT::default();
            GetWindowRect(h, &mut r).ok()?;
            let scale = GetDpiForWindow(h).max(96) as f64 / 96.0;
            Some(((p.x - r.left) as f64 / scale, (p.y - r.top) as f64 / scale))
        }
    }
}

pub fn raw_hwnd(win: &WebviewWindow) -> Option<isize> {
    #[cfg(windows)]
    {
        win.hwnd().ok().map(|h| h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = win;
        None
    }
}

/// Cursor position relative to the window, in CSS pixels. None when hidden.
#[cfg(windows)]
fn cursor_pos(_win: &WebviewWindow, raw: Option<isize>) -> Option<(f64, f64)> {
    win32::cursor_in_window(raw?)
}

/// macOS (and other non-Windows): Tauri's own cursor and window position.
#[cfg(not(windows))]
fn cursor_pos(win: &WebviewWindow, _raw: Option<isize>) -> Option<(f64, f64)> {
    if !win.is_visible().ok()? {
        return None;
    }
    let p = win.cursor_position().ok()?;
    let o = win.outer_position().ok()?;
    let scale = win.scale_factor().ok()?.max(1.0);
    Some(((p.x - o.x as f64) / scale, (p.y - o.y as f64) / scale))
}

/// Idle time and lock state. Not available on macOS yet: idle 0 s, never locked.
#[cfg(not(windows))]
mod win32 {
    pub fn idle_secs() -> u32 {
        0
    }
    pub fn is_locked() -> bool {
        false
    }
}

/// Turn click-through on or off. The layered fix runs on the UI thread after Tauri's own
/// style change, so it always sees the final style.
pub fn set_click_through(win: &WebviewWindow, on: bool) {
    let _ = win.set_ignore_cursor_events(on);
    #[cfg(windows)]
    if let Some(raw) = raw_hwnd(win) {
        let _ = win.run_on_main_thread(move || win32::fix_layered(raw));
    }
}

/// Smallest look change (of -1..1) worth sending. The page snaps the gaze to a 0.25 grid,
/// so changes much smaller than that would be dropped there anyway.
const LOOK_STEP: f64 = 0.1;
/// Least polls between cursor events (120 ms). The page moves the eyes at most every 600 ms,
/// so it only needs a recent position, not every one.
const CURSOR_EVERY: u64 = 4;

/// Look direction from the pill centre, scaled like the page's eyes (full at 240 px away).
fn look_dir(cx: f64, cy: f64, rect: &Arc<Mutex<HitRect>>) -> (f64, f64) {
    let r = rect.lock().map(|r| *r).unwrap_or_default();
    let (vx, vy) = (cx - (r.x + r.w / 2.0), cy - (r.y + r.h / 2.0));
    let d = vx.hypot(vy).max(1.0);
    let k = (d / 240.0).min(1.0);
    (vx / d * k, vy / d * k)
}

pub fn watch_cursor(win: &WebviewWindow, rect: Arc<Mutex<HitRect>>) {
    let raw = raw_hwnd(win);
    let win = win.clone();
    thread::Builder::new()
        .name("kin-notch-cursor".into())
        .spawn(move || {
            let mut over = false;
            // Where and when the cursor started resting on the pill (None: not on it).
            let mut rest: Option<(f64, f64, Instant)> = None;
            let mut tick: u64 = 0;
            let mut last_look = (f64::NAN, f64::NAN);
            let mut last_emit: u64 = 0;
            loop {
                thread::sleep(POLL);
                tick += 1;
                if let Ok(mut l) = LAST.lock() {
                    l.0 = tick;
                }
                let Some((cx, cy)) = cursor_pos(&win, raw) else {
                    continue;
                };
                // Eyes follow the cursor: send it only when the look direction (as the page
                // computes it, from the pill centre) changes enough to see. A mouse far from
                // the notch moves the eyes very little, so most moves send nothing.
                let look = look_dir(cx, cy, &rect);
                let changed = (look.0 - last_look.0).abs() > LOOK_STEP || (look.1 - last_look.1).abs() > LOOK_STEP;
                if changed && tick - last_emit >= CURSOR_EVERY {
                    last_look = look;
                    last_emit = tick;
                    let _ = win.emit("cursor", (cx, cy));
                }
                if tick % ACTIVITY_EVERY == 0 {
                    let a = Activity { idle: win32::idle_secs(), locked: win32::is_locked() };
                    let _ = win.emit("activity", a);
                }
                let r = match rect.lock() {
                    Ok(r) => *r,
                    Err(_) => continue,
                };
                let inside = cx >= r.x && cx < r.x + r.w && cy >= r.y && cy < r.y + r.h;
                let now_over = if !inside {
                    rest = None;
                    false
                } else if over {
                    true
                } else {
                    match rest {
                        Some((rx, ry, since)) if (cx - rx).hypot(cy - ry) <= REST_PX => since.elapsed() >= REST,
                        _ => {
                            rest = Some((cx, cy, Instant::now()));
                            false
                        }
                    }
                };
                if let Ok(mut l) = LAST.lock() {
                    (l.1, l.2, l.3) = (cx, cy, now_over);
                }
                if now_over != over {
                    over = now_over;
                    set_click_through(&win, !over);
                    // The front end opens and closes the pill on this.
                    let _ = win.emit("pointer", over);
                }
            }
        })
        .expect("cursor thread");
}
