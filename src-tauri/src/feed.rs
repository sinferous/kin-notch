// Kin link: listens to Kin's local event feed (Kin's src/main/kin/notch/kin-notch-feed.ts).
// Kin writes its port and a fresh token to %LOCALAPPDATA%\Kin\notch-feed.json at each start.
// One thread connects, reads server-sent events and passes each one to the page as `kin`.
// With Kin closed it checks the file every few seconds; music and eyes work without Kin.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const RETRY: Duration = Duration::from_secs(4);
/// A single event line longer than this is dropped (alerts are a title and a line of text).
const MAX_LINE: usize = 16 * 1024;

#[derive(Deserialize)]
struct FeedFile {
    port: u16,
    token: String,
}

/// One feed event for the page: `alert`, `agent` or `voice`, with its JSON text.
#[derive(Serialize, Clone)]
struct KinEvent {
    event: String,
    data: String,
}

/// Kin sends its agent line once at connect and then only on change. The thread can connect
/// before the page listens, so the last line and the link state are kept for `refresh`.
static LINKED: AtomicBool = AtomicBool::new(false);
static LAST_AGENT: Mutex<Option<KinEvent>> = Mutex::new(None);

fn set_linked(app: &AppHandle, on: bool) {
    LINKED.store(on, Ordering::SeqCst);
    if !on {
        *LAST_AGENT.lock().unwrap_or_else(|e| e.into_inner()) = None;
        crate::fullscreen::set_voice(app, false);
    }
    let _ = app.emit("kin-link", on);
}

/// The page asks for the link state and the last agent line once its listeners are ready.
pub fn refresh(app: &AppHandle) {
    let _ = app.emit("kin-link", LINKED.load(Ordering::SeqCst));
    let last = LAST_AGENT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(ev) = last {
        let _ = app.emit("kin", ev);
    }
}

/// Where Kin writes the feed: %LOCALAPPDATA%\Kin on Windows, ~/Library/Application Support/Kin on macOS.
fn feed_path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let home = PathBuf::from(std::env::var_os("HOME")?);
        return Some(home.join("Library").join("Application Support").join("Kin").join("notch-feed.json"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Kin").join("notch-feed.json"))
    }
}

fn feed_file() -> Option<FeedFile> {
    let text = std::fs::read_to_string(feed_path()?).ok()?;
    serde_json::from_str(&text).ok()
}

fn connect(f: &FeedFile) -> std::io::Result<TcpStream> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, f.port));
    TcpStream::connect_timeout(&addr, Duration::from_secs(2))
}

pub fn start(app: AppHandle) {
    let _ = thread::Builder::new().name("kin-notch-feed".into()).spawn(move || {
        let mut linked = false;
        loop {
            if let Some(f) = feed_file() {
                if let Ok(stream) = connect(&f) {
                    let _ = listen(&app, stream, &f.token, &mut linked);
                }
            }
            if linked {
                linked = false;
                set_linked(&app, false);
            }
            thread::sleep(RETRY);
        }
    });
}

fn listen(app: &AppHandle, mut stream: TcpStream, token: &str, linked: &mut bool) -> std::io::Result<()> {
    write!(stream, "GET /events HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nAccept: text/event-stream\r\n\r\n")?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    if !line.starts_with("HTTP/1.1 200") {
        return Ok(()); // an old file from a Kin that is gone, or a wrong token: retry later
    }
    // Skip the headers. Node sends the body chunked: the chunk-size lines are not SSE fields,
    // so they are ignored below with every other line that is not `event:` or `data:`.
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 || line.trim_end().is_empty() {
            break;
        }
    }
    *linked = true;
    set_linked(app, true);
    let (mut event, mut data) = (String::new(), String::new());
    loop {
        line.clear();
        let n = (&mut reader).take(MAX_LINE as u64).read_line(&mut line)?;
        if n == 0 {
            return Ok(()); // Kin closed
        }
        let l = line.trim_end_matches(['\r', '\n']);
        if let Some(v) = l.strip_prefix("event: ") {
            event = v.to_string();
        } else if let Some(v) = l.strip_prefix("data: ") {
            data = v.to_string();
        } else if l.is_empty() && !event.is_empty() {
            let ev = KinEvent { event: std::mem::take(&mut event), data: std::mem::take(&mut data) };
            if ev.event == "agent" {
                *LAST_AGENT.lock().unwrap_or_else(|e| e.into_inner()) = Some(ev.clone());
            }
            if ev.event == "voice" {
                // The user talks to Kin: they must see it, also over a fullscreen app.
                crate::fullscreen::set_voice(app, voice_shows(&ev.data));
            }
            let _ = app.emit("kin", ev);
        }
    }
}

/// True for every voice state but `idle`.
fn voice_shows(data: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(data)
        .ok()
        .and_then(|v| v.get("phase").and_then(|p| p.as_str()).map(|p| p != "idle"))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::voice_shows;

    #[test]
    fn voice_shows_until_idle() {
        assert!(voice_shows(r#"{"phase":"listening","chat":"Site","text":""}"#));
        assert!(voice_shows(r#"{"phase":"sent"}"#));
        assert!(!voice_shows(r#"{"phase":"idle"}"#));
        assert!(!voice_shows("{}"));
        assert!(!voice_shows("not json"));
    }
}

/// Asks Kin to show something: `reminders`, `meeting` (with its key) or `app`.
pub fn open(what: &str, key: Option<&str>) -> Result<(), String> {
    let f = feed_file().ok_or("Kin is not running")?;
    let body = serde_json::json!({ "what": what, "key": key }).to_string();
    let mut s = connect(&f).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok();
    write!(
        s,
        "POST /open HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        f.token,
        body.len()
    )
    .map_err(|e| e.to_string())?;
    let mut status = String::new();
    BufReader::new(s).read_line(&mut status).map_err(|e| e.to_string())?;
    if status.starts_with("HTTP/1.1 204") { Ok(()) } else { Err(status.trim().to_string()) }
}
