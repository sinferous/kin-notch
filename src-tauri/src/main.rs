// Kin Notch: the Rust core. Places a transparent, always-on-top window at the
// top centre of the main monitor, lets clicks through everywhere except the pill, and owns
// the tray icon. tauri.conf.json makes the window non-focusable (WS_EX_NOACTIVATE) and keeps
// it off the taskbar, which also keeps it out of Alt+Tab.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod hit;
mod feed;
mod fullscreen;
mod login;
mod media;
mod water;

use std::sync::{Arc, Mutex};

use hit::HitRect;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, PhysicalPosition, WebviewWindow};

/// The pill's rectangle in CSS pixels relative to the window, as the front end reports it.
#[tauri::command]
fn set_hit_rect(state: tauri::State<'_, Arc<Mutex<HitRect>>>, x: f64, y: f64, w: f64, h: f64) {
    if let Ok(mut r) = state.lock() {
        *r = HitRect { x, y, w, h };
    }
}

/// What the cursor thread saw last, and the hit rect it uses. For tests.
#[tauri::command]
fn hit_debug(state: tauri::State<'_, Arc<Mutex<HitRect>>>) -> String {
    let rect = state.lock().map(|r| *r).unwrap_or_default();
    let last = hit::LAST.lock().map(|l| *l).unwrap_or_default();
    format!("ticks={} cursor=({:.0},{:.0}) over={} rect={:?}", last.0, last.1, last.2, last.3, rect)
}

/// Top centre of the primary monitor. Runs twice because moving to a monitor with another
/// scale factor changes the window's physical size.
fn place_top_centre(win: &WebviewWindow) -> tauri::Result<()> {
    let Some(mon) = win.primary_monitor()? else {
        return Ok(());
    };
    for _ in 0..2 {
        let size = win.outer_size()?;
        let x = mon.position().x + (mon.size().width as i32 - size.width as i32) / 2;
        win.set_position(PhysicalPosition::new(x, mon.position().y))?;
    }
    Ok(())
}

/// Show the notch and tell the page (the eyes wake up with a stretch).
pub(crate) fn show_notch(win: &WebviewWindow) {
    let _ = place_top_centre(win);
    let _ = win.show();
    let _ = win.emit("shown", ());
}

/// The page calls this once its first frame is drawn.
#[tauri::command]
fn ready(window: WebviewWindow) {
    if !window.is_visible().unwrap_or(false) {
        show_notch(&window);
    }
}

/// The tray's water items: Some(minutes) for Off (0) and the presets, None for "Custom…".
struct WaterMenu(Vec<(Option<u32>, CheckMenuItem<tauri::Wry>)>);

/// Ticks the item that matches `minutes`; "Custom…" shows the value when it is not a preset.
fn sync_water_menu(app: &tauri::AppHandle, minutes: u32) {
    let Some(menu) = app.try_state::<WaterMenu>() else { return };
    let custom = minutes != 0 && !water::PRESETS.contains(&minutes);
    for (m, item) in &menu.0 {
        let _ = match m {
            Some(m) => item.set_checked(*m == minutes),
            None => {
                let _ = item.set_text(if custom { format!("Custom… ({minutes} min)") } else { "Custom…".into() });
                item.set_checked(custom)
            }
        };
    }
}

/// Saves a new interval, updates the tray ticks and tells the page.
fn apply_water(app: &tauri::AppHandle, minutes: u32) -> u32 {
    let minutes = water::save(app, minutes);
    sync_water_menu(app, minutes);
    water::announce(app, minutes);
    minutes
}

/// Minutes between water reminders (0 = off).
#[tauri::command]
fn water_get(app: tauri::AppHandle) -> u32 {
    water::get(&app)
}

/// From the Custom window: save, apply and close it.
#[tauri::command]
fn water_set(app: tauri::AppHandle, minutes: u32) -> u32 {
    let m = apply_water(&app, minutes);
    water::close_custom(&app);
    m
}

#[tauri::command]
fn water_close(app: tauri::AppHandle) {
    water::close_custom(&app);
}

fn build_tray(app: &tauri::App, win: WebviewWindow) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Hide notch", true, None::<&str>)?;
    // Water reminder: presets plus Custom…; ticks follow the saved value.
    let water_now = water::get(app.handle());
    let mut water_items: Vec<(Option<u32>, CheckMenuItem<tauri::Wry>)> = Vec::new();
    for (m, label) in [(0, "Off".to_string())]
        .into_iter()
        .chain(water::PRESETS.iter().map(|m| (*m, format!("Every {m} min"))))
    {
        let item = CheckMenuItem::with_id(app, format!("water:{m}"), label, true, m == water_now, None::<&str>)?;
        water_items.push((Some(m), item));
    }
    let custom_item = CheckMenuItem::with_id(app, "water:custom", "Custom…", true, false, None::<&str>)?;
    water_items.push((None, custom_item));
    let water_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        water_items.iter().map(|(_, i)| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
    let water_menu = Submenu::with_items(app, "Water reminder", true, &water_refs)?;
    app.manage(WaterMenu(water_items));
    sync_water_menu(app.handle(), water_now);
    let quit = MenuItem::with_id(app, "quit", "Quit Kin Notch", true, None::<&str>)?;
    let login = CheckMenuItem::with_id(app, "login", "Start at login", true, login::wanted(app.handle()), None::<&str>)?;
    // Test triggers until music and Kin are wired in; each sends a "debug" event to the page.
    let test = Submenu::with_items(
        app,
        "Test",
        true,
        &[
            &MenuItem::with_id(app, "debug:alert", "Alert", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:card", "Open / close card", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:agent-working", "Agent working", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:agent-waiting", "Agent waiting", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:agent-done", "Agent done", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:agent-clear", "Agent clear", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:agent-word", "Agent: next word", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:water", "Water reminder now", true, None::<&str>)?,
        ],
    )?;
    // Every eye behaviour, so each can be checked on its own (step 4).
    let eyes = Submenu::with_items(
        app,
        "Test eyes",
        true,
        &[
            &MenuItem::with_id(app, "debug:eyes-blink", "Blink", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-wink", "Wink", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-surprised", "Surprised", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-happy", "Happy squint", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-shy", "Shy (pink blush)", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-glance", "Glance at alert", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-look-around", "Look around (bored)", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-thinking", "Working moves on / off", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-ponder", "Work: ponder", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-read", "Work: read", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-focus", "Work: focus", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-roll", "Work: roll", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-idea", "Work: idea", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-stir", "Work: stir", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-scan", "Work: scan", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-mull", "Work: mull", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:work-peek", "Work: peek", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-bob", "Music bob on / off", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-sleepy", "Sleepy", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-asleep", "Asleep (z)", true, None::<&str>)?,
            &MenuItem::with_id(app, "debug:eyes-wake", "Wake up", true, None::<&str>)?,
        ],
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&toggle, &water_menu, &login, &test, &eyes, &sep, &quit])?;
    let icon = app
        .default_window_icon()
        .cloned()
        .expect("bundle icon missing");
    TrayIconBuilder::with_id("kin-notch")
        .icon(icon)
        .tooltip("Kin Notch")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "toggle" => {
                // The user's choice; a fullscreen app can still hide a notch the user shows.
                let hide = !fullscreen::user_hidden();
                fullscreen::set_user_hidden(&win, hide);
                let _ = toggle.set_text(if hide { "Show notch" } else { "Hide notch" });
            }
            "login" => login::set(app, login.is_checked().unwrap_or(true)),
            "quit" => app.exit(0),
            "water:custom" => {
                // Clicking toggled the tick; put the ticks back until a value is saved.
                sync_water_menu(app, water::get(app));
                water::open_custom(app);
            }
            id if id.starts_with("water:") => {
                if let Ok(m) = id["water:".len()..].parse::<u32>() {
                    apply_water(app, m);
                }
            }
            id => {
                if let Some(name) = id.strip_prefix("debug:") {
                    let _ = win.emit("debug", name);
                }
            }
        })
        .build(app)?;
    Ok(())
}

/// Music buttons: "previous", "toggle" or "next". Async, so the WinRT wait runs off the UI thread.
#[tauri::command]
async fn media_cmd(cmd: String) -> Result<(), String> {
    media::control(&cmd)
}

/// The page asks for the current track (with cover) once its listener is ready.
#[tauri::command]
fn media_refresh() {
    media::refresh();
}

/// A click on a Kin alert: Kin shows the reminders, the meeting, or its window.
#[tauri::command]
async fn kin_open(what: String, key: Option<String>) -> Result<(), String> {
    feed::open(&what, key.as_deref())
}

fn main() {
    let rect = Arc::new(Mutex::new(HitRect::default()));
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .manage(rect.clone())
        .invoke_handler(tauri::generate_handler![
            set_hit_rect,
            ready,
            hit_debug,
            media_cmd,
            media_refresh,
            kin_open,
            water_get,
            water_set,
            water_close
        ])
        .setup(move |app| {
            // Menu-bar only on macOS: no Dock icon, the notch and tray stay.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let win = app
                .get_webview_window("notch")
                .expect("notch window missing from tauri.conf.json");
            place_top_centre(&win)?;
            hit::set_click_through(&win, true);
            // Shown by `ready` from the page; this is the fallback if the page never calls it.
            let fallback = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                if !fallback.is_visible().unwrap_or(true) {
                    show_notch(&fallback);
                }
            });
            hit::watch_cursor(&win, rect.clone());
            fullscreen::watch(&win);
            media::start(app.handle().clone());
            feed::start(app.handle().clone());
            login::sync(app.handle());
            build_tray(app, win)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Kin Notch failed to start");
}
