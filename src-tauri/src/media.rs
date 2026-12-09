// Music: reads the current Windows media session (Spotify, a browser tab, any player that shows
// in the Windows media flyout) and controls it, through the same API as Kin's PowerShell helper
// (GlobalSystemMediaTransportControlsSessionManager), called straight from Rust.
// Event-driven: WinRT change events wake one worker thread; nothing is polled.

use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// What the page shows. Sent as the `media` event after every change.
#[derive(Serialize, Clone, Default)]
pub struct Media {
    /// False when no app has a media session: the page shows "Nothing playing".
    has_session: bool,
    title: String,
    artist: String,
    playing: bool,
    position_ms: i64,
    duration_ms: i64,
    /// Unix time in ms at which `position_ms` was true; the page extrapolates while playing.
    updated_ms: i64,
    /// `data:` URL of the cover. Sent once per track (None means "unchanged" for the same
    /// track and "no cover" for a new one), so the page never gets the bytes twice.
    cover: Option<String>,
}

/// Wakes the worker: `true` also resends the cover (the page asks for this after it loads).
static WAKE: OnceLock<Mutex<Sender<bool>>> = OnceLock::new();

pub fn refresh() {
    if let Some(tx) = WAKE.get() {
        if let Ok(tx) = tx.lock() {
            let _ = tx.send(true);
        }
    }
}

#[cfg(windows)]
pub fn start(app: AppHandle) {
    let (tx, rx) = mpsc::channel::<bool>();
    let _ = WAKE.set(Mutex::new(tx.clone()));
    let _ = thread::Builder::new().name("kin-notch-media".into()).spawn(move || {
        if let Err(e) = win::run(&app, tx, rx) {
            eprintln!("kin-notch media: {e}");
        }
    });
}

#[cfg(target_os = "macos")]
pub fn start(app: AppHandle) {
    mac::start(app);
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn start(_app: AppHandle) {}

/// Previous, play/pause or next on the current session.
#[cfg(windows)]
pub fn control(cmd: &str) -> Result<(), String> {
    win::control(cmd).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub fn control(cmd: &str) -> Result<(), String> {
    mac::control(cmd)
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn control(_cmd: &str) -> Result<(), String> {
    Err("music controls need Windows or macOS".into())
}

/// macOS: Spotify and Music through their own scripting, then Chrome or Safari through the
/// active tab's media element. Polls every 2 s with osascript and emits `media` on change.
/// Browser control needs "Allow JavaScript from Apple Events" (Chrome) or the same
/// setting in Safari's Develop menu. Previous/next are not possible in a browser tab.
#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::process::Command;
    use std::sync::mpsc::Receiver;
    use std::time::{SystemTime, UNIX_EPOCH};

    const POLL: Duration = Duration::from_secs(2);

    /// Shared JXA helpers: the active tab of the first window of Chrome or Safari.
    const TAB_JS: &str = r#"
  function browserTab(n) {
    var se = Application("System Events");
    if (se.processes.whose({ name: n }).length === 0) return null;
    var app = Application(n);
    if (app.windows.length === 0) return null;
    return { app: app, tab: n === "Safari" ? app.windows[0].currentTab() : app.windows[0].activeTab() };
  }
  function tabJs(b, js) {
    return b.app.name() === "Safari" ? b.app.doJavaScript(js, { in: b.tab }) : b.tab.execute({ javascript: js });
  }
"#;

    /// Read script: JSON {none:true} or {none:false, title, artist, playing, pos, dur} (ms).
    fn read_script() -> String {
        format!(
            r#"(function () {{
  {TAB_JS}
  var se = Application("System Events");
  var out = {{ none: true }};
  ["Spotify", "Music"].forEach(function (n) {{
    if (!out.none || se.processes.whose({{ name: n }}).length === 0) return;
    var app = Application(n);
    var st = app.playerState();
    if (st === "stopped") return;
    var t = app.currentTrack;
    out = {{ none: false, title: t.name(), artist: t.artist(), playing: st === "playing",
      pos: app.playerPosition() * 1000, dur: n === "Spotify" ? t.duration() : t.duration() * 1000 }};
  }});
  ["Google Chrome", "Safari"].forEach(function (n) {{
    if (!out.none) return;
    try {{
      var b = browserTab(n);
      if (!b) return;
      var r = tabJs(b, "(function(){{var m=document.querySelector('video,audio');if(!m)return '';return JSON.stringify({{p:!m.paused,pos:m.currentTime*1000,dur:(m.duration||0)*1000,t:document.title}});}})()");
      if (!r) return;
      var d = JSON.parse(r);
      out = {{ none: false, title: d.t, artist: "", playing: d.p, pos: d.pos, dur: d.dur }};
    }} catch (e) {{}}
  }});
  return JSON.stringify(out);
}})()"#
        )
    }

    /// Control script for "previous", "toggle" or "next" (the caller checks the value).
    fn control_script(cmd: &str) -> String {
        let (native, web) = match cmd {
            "previous" => ("previousTrack", "unsupported"),
            "next" => ("nextTrack", "unsupported"),
            _ => ("playpause", "toggle"),
        };
        format!(
            r#"(function () {{
  {TAB_JS}
  var se = Application("System Events");
  var done = "";
  ["Spotify", "Music"].forEach(function (n) {{
    if (done || se.processes.whose({{ name: n }}).length === 0) return;
    var app = Application(n);
    if (app.playerState() === "stopped") return;
    app[{native:?}]();
    done = "ok";
  }});
  ["Google Chrome", "Safari"].forEach(function (n) {{
    if (done) return;
    var b = browserTab(n);
    if (!b) return;
    var r = tabJs(b, "(function(){{var m=document.querySelector('video,audio');if(!m)return '';if('{web}'==='unsupported')return 'unsupported';m.paused?m.play():m.pause();return 'ok';}})()");
    if (r) done = r;
  }});
  return done || "none";
}})()"#
        )
    }

    fn osa(script: &str) -> Result<String, String> {
        let out = Command::new("osascript")
            .args(["-l", "JavaScript", "-e", script])
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    fn now_ms() -> i64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
    }

    fn read() -> Result<Media, String> {
        let text = osa(&read_script())?;
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if v["none"].as_bool().unwrap_or(true) {
            return Ok(Media::default());
        }
        Ok(Media {
            has_session: true,
            title: v["title"].as_str().unwrap_or("").to_string(),
            artist: v["artist"].as_str().unwrap_or("").to_string(),
            playing: v["playing"].as_bool().unwrap_or(false),
            position_ms: v["pos"].as_f64().unwrap_or(0.0) as i64,
            duration_ms: v["dur"].as_f64().unwrap_or(0.0) as i64,
            updated_ms: now_ms(),
            cover: None,
        })
    }

    pub fn start(app: AppHandle) {
        let (tx, rx) = mpsc::channel::<bool>();
        let _ = WAKE.set(Mutex::new(tx));
        let _ = thread::Builder::new().name("kin-notch-media".into()).spawn(move || run(&app, rx));
    }

    fn run(app: &AppHandle, rx: Receiver<bool>) {
        let mut last = String::new();
        let mut beats: u32 = 0;
        let mut forced = true;
        loop {
            let m = read().unwrap_or_else(|e| {
                eprintln!("kin-notch media: {e}");
                Media::default()
            });
            let key = format!("{}|{}|{}|{}|{}", m.has_session, m.title, m.artist, m.playing, m.duration_ms);
            beats = beats.wrapping_add(1);
            // Send on a change, on a refresh request, and every 10 s to resync the position.
            if forced || key != last || beats % 5 == 0 {
                let _ = app.emit("media", m);
                last = key;
            }
            forced = matches!(rx.recv_timeout(POLL), Ok(_));
        }
    }

    pub fn control(cmd: &str) -> Result<(), String> {
        let cmd = match cmd {
            "previous" | "toggle" | "next" => cmd,
            _ => return Err("unknown music command".into()),
        };
        match osa(&control_script(cmd))?.as_str() {
            "unsupported" => Err("this browser tab cannot skip; play/pause works".into()),
            _ => Ok(()),
        }
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::sync::mpsc::Receiver;
    use windows::core::{Interface, Result};
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapTransform,
        ColorManagementMode, ExifOrientationMode,
    };
    use windows::Storage::Streams::{
        DataReader, IRandomAccessStream, IRandomAccessStreamReference, InMemoryRandomAccessStream,
    };
    use windows_future::IAsyncOperation;

    /// 100 ns ticks between 1601-01-01 (Windows DateTime) and 1970-01-01 (Unix time).
    const EPOCH_DIFF: i64 = 116_444_736_000_000_000;
    /// Covers larger than this are skipped (they are normally 300 px JPEGs, about 30 KB).
    const MAX_COVER: u64 = 20_000_000;
    /// Covers are shrunk so their short side is this many pixels (2× the 44 px cover in the
    /// pill) before the page gets them. A full-size cover decoded in WebView2 costs megabytes.
    const COVER_PX: u32 = 96;

    /// The session we listen to, with its event tokens, so they can be removed on a switch.
    struct Watched {
        id: String,
        session: Session,
        tokens: [i64; 3],
    }

    impl Drop for Watched {
        fn drop(&mut self) {
            let _ = self.session.RemoveMediaPropertiesChanged(self.tokens[0]);
            let _ = self.session.RemovePlaybackInfoChanged(self.tokens[1]);
            let _ = self.session.RemoveTimelinePropertiesChanged(self.tokens[2]);
        }
    }

    pub fn run(app: &AppHandle, tx: Sender<bool>, rx: Receiver<bool>) -> Result<()> {
        let mgr = Manager::RequestAsync()?.join()?;
        let t = tx.clone();
        mgr.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
            let _ = t.send(false);
            Ok(())
        }))?;
        let mut watched: Option<Watched> = None;
        // Track key and whether its cover was sent, so the cover goes out once per track.
        let mut sent: (String, bool) = (String::new(), false);
        let _ = tx.send(false);
        while let Ok(mut force) = rx.recv() {
            // Players fire several events per change: let them settle, then read once.
            thread::sleep(Duration::from_millis(120));
            while let Ok(f) = rx.try_recv() {
                force |= f;
            }
            if force {
                sent = (String::new(), false);
            }
            let session = mgr.GetCurrentSession().ok();
            let id = session
                .as_ref()
                .and_then(|s| s.SourceAppUserModelId().ok())
                .map(|h| h.to_string())
                .unwrap_or_default();
            if watched.as_ref().map(|w| w.id.as_str()) != session.as_ref().map(|_| id.as_str()) {
                watched = None; // removes the old handlers
                if let Some(s) = &session {
                    watched = watch(s, &id, &tx).ok();
                }
            }
            let _ = app.emit("media", read(session.as_ref(), &mut sent));
        }
        Ok(())
    }

    fn watch(s: &Session, id: &str, tx: &Sender<bool>) -> Result<Watched> {
        let (a, b, c) = (tx.clone(), tx.clone(), tx.clone());
        let tokens = [
            s.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = a.send(false);
                Ok(())
            }))?,
            s.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                let _ = b.send(false);
                Ok(())
            }))?,
            s.TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = c.send(false);
                Ok(())
            }))?,
        ];
        Ok(Watched { id: id.to_string(), session: s.clone(), tokens })
    }

    fn read(s: Option<&Session>, sent: &mut (String, bool)) -> Media {
        let Some(s) = s else {
            *sent = (String::new(), false);
            return Media::default();
        };
        let mut m = Media { has_session: true, ..Media::default() };
        if let Ok(p) = s.TryGetMediaPropertiesAsync().and_then(|op| op.join()) {
            m.title = p.Title().map(|h| h.to_string()).unwrap_or_default();
            m.artist = p.Artist().map(|h| h.to_string()).unwrap_or_default();
            let key = format!("{}\u{1}{}", m.title, m.artist);
            if key != sent.0 {
                *sent = (key, false);
            }
            if !sent.1 {
                m.cover = p.Thumbnail().and_then(|t| cover(&t)).ok();
                sent.1 = m.cover.is_some();
            }
        }
        if let Ok(info) = s.GetPlaybackInfo() {
            m.playing = info.PlaybackStatus().map(|st| st == Status::Playing).unwrap_or(false);
        }
        if let Ok(t) = s.GetTimelineProperties() {
            let ms = |ts: windows::Foundation::TimeSpan| ts.Duration / 10_000;
            let start = t.StartTime().map(ms).unwrap_or(0);
            m.position_ms = t.Position().map(ms).unwrap_or(0) - start;
            m.duration_ms = t.EndTime().map(ms).unwrap_or(0) - start;
            m.updated_ms = t.LastUpdatedTime().map(|d| (d.UniversalTime - EPOCH_DIFF) / 10_000).unwrap_or(0);
        }
        m
    }

    /// The cover as a small PNG `data:` URL: decoded and scaled down here, then encoded again.
    fn cover(r: &IRandomAccessStreamReference) -> Result<String> {
        let stream = r.OpenReadAsync()?.join()?;
        let size = stream.Size()?;
        if size == 0 || size > MAX_COVER {
            return Err(windows::core::Error::from(windows::Win32::Foundation::E_FAIL));
        }
        let dec = BitmapDecoder::CreateAsync(&stream.cast::<IRandomAccessStream>()?)?.join()?;
        let (w, h) = (dec.PixelWidth()?.max(1), dec.PixelHeight()?.max(1));
        let k = (COVER_PX as f64 / w.min(h) as f64).min(1.0);
        let t = BitmapTransform::new()?;
        t.SetScaledWidth(((w as f64 * k).round() as u32).max(1))?;
        t.SetScaledHeight(((h as f64 * k).round() as u32).max(1))?;
        t.SetInterpolationMode(BitmapInterpolationMode::Fant)?;
        let bmp = dec
            .GetSoftwareBitmapTransformedAsync(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Premultiplied,
                &t,
                ExifOrientationMode::RespectExifOrientation,
                ColorManagementMode::DoNotColorManage,
            )?
            .join()?;
        let out = InMemoryRandomAccessStream::new()?;
        let enc = BitmapEncoder::CreateAsync(BitmapEncoder::PngEncoderId()?, &out)?.join()?;
        enc.SetSoftwareBitmap(&bmp)?;
        enc.FlushAsync()?.join()?;
        let len = out.Size()? as u32;
        let reader = DataReader::CreateDataReader(&out.GetInputStreamAt(0)?)?;
        reader.LoadAsync(len)?.cast::<IAsyncOperation<u32>>()?.join()?;
        let mut buf = vec![0u8; len as usize];
        reader.ReadBytes(&mut buf)?;
        Ok(format!("data:image/png;base64,{}", base64(&buf)))
    }

    pub fn control(cmd: &str) -> Result<()> {
        let mgr = Manager::RequestAsync()?.join()?;
        let s = mgr.GetCurrentSession()?;
        let op = match cmd {
            "previous" => s.TrySkipPreviousAsync()?,
            "next" => s.TrySkipNextAsync()?,
            _ => s.TryTogglePlayPauseAsync()?,
        };
        op.join()?;
        Ok(())
    }

    fn base64(data: &[u8]) -> String {
        const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
        for c in data.chunks(3) {
            let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
            out.push(T[(n >> 18) as usize & 63] as char);
            out.push(T[(n >> 12) as usize & 63] as char);
            out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
            out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
        }
        out
    }
}
