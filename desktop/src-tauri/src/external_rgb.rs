//! Music mode on external keyboards and mice (OpenRGB). Port of desktop/external-rgb.js.
//!
//! Runs `python -m rog_monitor.openrgb_music` and hands it the music engine's frames,
//! one JSON line each. The helper paints only the external devices OpenRGB already
//! drives and restores them when its stdin closes. Nothing here talks to a device.
//! Frames go at most every MIN_GAP_MS, only when they change, and are dropped while
//! the writer is busy (a slow helper never piles frames up).

use crate::ctx::Ctx;
use crate::music::MusicFrame;
use serde_json::{json, Value};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

pub const MIN_GAP_MS: f64 = 30.0;
const STOP_WAIT: Duration = Duration::from_millis(2000);

/// Same line as frameLine() in external-rgb.js (hex colours only, at most 16).
pub fn frame_line(colours: &[String], brightness: &str) -> Option<String> {
    let colours: Vec<String> = colours
        .iter()
        .take(16)
        .map(|c| c.trim_start_matches('#').to_ascii_lowercase())
        .filter(|c| c.len() == 6 && c.chars().all(|ch| ch.is_ascii_hexdigit()))
        .collect();
    if colours.is_empty() {
        return None;
    }
    let brightness = if ["low", "med", "high"].contains(&brightness) { brightness } else { "high" };
    Some(format!("{}\n", json!({"colours": colours, "brightness": brightness})))
}

/// The helper's first stdout line, as the window gets it (music-external).
pub fn parse_status(line: &str) -> Value {
    match serde_json::from_str::<Value>(line.trim()) {
        Ok(v) if v.get("ok").and_then(Value::as_bool) == Some(true) => {
            let devices: Vec<Value> = v
                .get("devices")
                .and_then(Value::as_array)
                .map(|a| a.iter().take(16).map(|d| Value::String(d.as_str().map(str::to_string).unwrap_or_else(|| d.to_string()))).collect())
                .unwrap_or_default();
            json!({"ok": true, "devices": devices})
        }
        Ok(v) => {
            let reason = v.get("reason").and_then(Value::as_str).unwrap_or("openrgb_error");
            json!({"ok": false, "reason": reason})
        }
        Err(_) => json!({"ok": false, "reason": "openrgb_error"}),
    }
}

/// Cadence and de-duplication, separate from the process so it can be tested.
#[derive(Default)]
pub struct Gate {
    last_line: Option<String>,
    last_at: Option<f64>,
}

impl Gate {
    pub fn admit(&mut self, line: &str, ts: f64) -> bool {
        if self.last_line.as_deref() == Some(line) {
            return false;
        }
        if self.last_at.is_some_and(|t| ts - t < MIN_GAP_MS) {
            return false;
        }
        self.last_line = Some(line.to_string());
        self.last_at = Some(ts);
        true
    }
}

pub struct ExternalRgb {
    ok: Arc<Mutex<bool>>,
    gate: Mutex<Gate>,
    tx: Mutex<Option<mpsc::Sender<String>>>,
    writer: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl ExternalRgb {
    pub fn spawn(ctx: &Ctx, on_status: Arc<dyn Fn(Value) + Send + Sync>) -> Arc<Self> {
        let me = Arc::new(ExternalRgb { ok: Arc::new(Mutex::new(false)), gate: Mutex::new(Gate::default()), tx: Mutex::new(None), writer: Mutex::new(None) });
        let child = Command::new(&ctx.python)
            .args(["-m", "rog_monitor.openrgb_music"])
            .current_dir(&ctx.repo)
            .env_clear()
            .envs(&ctx.py_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn();
        let mut child = match child {
            Ok(c) => c,
            Err(_) => {
                on_status(json!({"ok": false, "reason": "spawn_failed"}));
                return me;
            }
        };
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            on_status(json!({"ok": false, "reason": "spawn_failed"}));
            return me;
        };
        let ok = me.ok.clone();
        tokio::spawn(async move {
            let mut line = String::new();
            let mut reader = BufReader::new(stdout);
            let status = match reader.read_line(&mut line).await {
                Ok(n) if n > 0 => parse_status(&line),
                _ => json!({"ok": false, "reason": "openrgb_error"}),
            };
            *ok.lock().unwrap() = status["ok"] == json!(true);
            on_status(status);
            // Keep reading (and discarding) so the helper never blocks on a full pipe.
            let mut sink = String::new();
            while matches!(reader.read_line(&mut sink).await, Ok(n) if n > 0) {
                sink.clear();
            }
        });
        let (tx, mut rx) = mpsc::channel::<String>(2);
        let writer = tokio::spawn(async move {
            while let Some(line) = rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
            }
            drop(stdin); // EOF: the helper restores the devices
            if tokio::time::timeout(STOP_WAIT, child.wait()).await.is_err() {
                let _ = child.start_kill();
            }
        });
        *me.tx.lock().unwrap() = Some(tx);
        *me.writer.lock().unwrap() = Some(writer);
        me
    }

    /// Hands a frame to the helper when it is useful; never waits.
    pub fn send(&self, frame: &MusicFrame, ts: f64) -> bool {
        if !*self.ok.lock().unwrap() {
            return false;
        }
        let Some(line) = frame_line(&frame.colours, frame.brightness) else { return false };
        let tx = self.tx.lock().unwrap();
        let Some(tx) = tx.as_ref() else { return false };
        if tx.capacity() == 0 || !self.gate.lock().unwrap().admit(&line, ts) {
            return false;
        }
        tx.try_send(line).is_ok()
    }

    /// Closes the helper's stdin (it restores the devices) and waits for it a little.
    pub async fn stop(&self) {
        self.tx.lock().unwrap().take();
        let writer = self.writer.lock().unwrap().take();
        if let Some(w) = writer {
            let _ = tokio::time::timeout(STOP_WAIT + Duration::from_millis(200), w).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn frame_line_matches_external_rgb_js() {
        assert_eq!(frame_line(&s(&["#FF0000"]), "high").unwrap(), "{\"colours\":[\"ff0000\"],\"brightness\":\"high\"}\n");
        assert_eq!(frame_line(&s(&["00ff00", "nothex", "0000ff"]), "weird").unwrap(), "{\"colours\":[\"00ff00\",\"0000ff\"],\"brightness\":\"high\"}\n");
        assert_eq!(frame_line(&s(&["zz"]), "low"), None);
        let many = vec!["ffffff".to_string(); 40];
        let v: Value = serde_json::from_str(&frame_line(&many, "low").unwrap()).unwrap();
        assert_eq!(v["colours"].as_array().unwrap().len(), 16);
    }

    #[test]
    fn status_line_like_js() {
        assert_eq!(parse_status("{\"ok\":true,\"devices\":[\"USB keyboard\"]}\n"), json!({"ok": true, "devices": ["USB keyboard"]}));
        assert_eq!(parse_status("{\"ok\":false,\"reason\":\"no_devices\"}"), json!({"ok": false, "reason": "no_devices"}));
        assert_eq!(parse_status("garbage"), json!({"ok": false, "reason": "openrgb_error"}));
    }

    #[test]
    fn gate_drops_repeats_and_frames_that_come_too_soon() {
        let mut g = Gate::default();
        assert!(g.admit("a", 0.0));
        assert!(!g.admit("a", 100.0));
        assert!(!g.admit("b", MIN_GAP_MS - 1.0));
        assert!(g.admit("b", MIN_GAP_MS));
    }
}
