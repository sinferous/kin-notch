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

#[cfg(not(windows))]
pub fn start(_app: AppHandle) {}

/// Previous, play/pause or next on the current session.
#[cfg(windows)]
pub fn control(cmd: &str) -> Result<(), String> {
    win::control(cmd).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
pub fn control(_cmd: &str) -> Result<(), String> {
    Err("music controls need Windows".into())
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
