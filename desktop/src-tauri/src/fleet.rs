//! The "Servers" view's data (port of desktop/fleet-stream.js).
//!
//! One `python -m rog_monitor --fleet-json` process, only while the view is open. It owns
//! every SSH link; this side checks the shape of each JSON line, hands it to the window
//! ("fleet-update") and writes the two commands it knows. Closing stdin stops the links.

use crate::ctx::Ctx;
use serde_json::{json, Value};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

pub const MAX_LINE: usize = 4 * 1024 * 1024;
pub const MAX_SERVERS: usize = 500;
const STOP_WAIT: Duration = Duration::from_millis(3000);

pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// One stdout line -> the frame the window gets (same as parseFrame in fleet-stream.js).
pub fn parse_frame(line: &str) -> Option<Value> {
    if line.is_empty() || line.len() > MAX_LINE {
        return None;
    }
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    if v.get("schema").and_then(Value::as_i64) != Some(1) {
        return None;
    }
    let servers: Vec<Value> = v
        .get("servers")?
        .as_array()?
        .iter()
        .filter(|s| s.get("alias").is_some_and(Value::is_string) && s.get("state").is_some_and(Value::is_string))
        .take(MAX_SERVERS)
        .cloned()
        .collect();
    let t = v.get("t").and_then(Value::as_f64).map(Value::from).unwrap_or(Value::Null);
    Some(json!({"schema": 1, "t": t, "servers": servers}))
}

/// A stdin command line, or None when it is not one of ours (same as commandLine).
pub fn command_line(cmd: &str, alias: &str) -> Option<String> {
    if !["retry", "silence"].contains(&cmd) || alias.is_empty() || alias.chars().count() > 64 {
        return None;
    }
    Some(format!("{}\n", json!({"cmd": cmd, "alias": alias})))
}

#[derive(Default)]
pub struct FleetStream {
    tx: Mutex<Option<mpsc::Sender<String>>>,
}

impl FleetStream {
    pub fn running(&self) -> bool {
        self.tx.lock().unwrap().is_some()
    }

    pub fn start(self: &Arc<Self>, ctx: &Ctx, emit: Emit) -> Value {
        if self.running() {
            return json!({"ok": true, "already": true});
        }
        let mut cmd = Command::new(&ctx.python);
        crate::platform::no_window(&mut cmd);
        cmd.args(["-m", "rog_monitor", "--fleet-json", "--interval", "2"])
            .current_dir(&ctx.repo)
            .env_clear()
            .envs(&ctx.py_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                emit("fleet-state", json!({"running": false, "reason": "spawn_failed"}));
                return json!({"ok": false, "reason": "spawn_failed"});
            }
        };
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return json!({"ok": false, "reason": "spawn_failed"});
        };
        let (tx, mut rx) = mpsc::channel::<String>(8);
        *self.tx.lock().unwrap() = Some(tx.clone());
        let emit_out = emit.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            while matches!(reader.read_line(&mut line).await, Ok(n) if n > 0) {
                if let Some(frame) = parse_frame(&line) {
                    emit_out("fleet-update", frame);
                }
                line.clear();
            }
        });
        let me = self.clone();
        tokio::spawn(async move {
            while let Some(l) = rx.recv().await {
                if stdin.write_all(l.as_bytes()).await.is_err() {
                    break;
                }
            }
            drop(stdin); // EOF: the Python side stops every link
            let code = match tokio::time::timeout(STOP_WAIT, child.wait()).await {
                Ok(Ok(s)) => s.code(),
                _ => {
                    let _ = child.start_kill();
                    None
                }
            };
            let mut slot = me.tx.lock().unwrap();
            if slot.as_ref().is_some_and(|t| t.same_channel(&tx)) {
                *slot = None;
            }
            drop(slot);
            emit("fleet-state", json!({"running": false, "reason": "stopped", "code": code}));
        });
        json!({"ok": true})
    }

    pub fn stop(&self) -> Value {
        // Dropping the last sender ends the writer task, which closes stdin.
        self.tx.lock().unwrap().take();
        json!({"ok": true})
    }

    pub fn send(&self, payload: &Value) -> Value {
        let cmd = payload.get("cmd").and_then(Value::as_str).unwrap_or("");
        let alias = payload.get("alias").and_then(Value::as_str).unwrap_or("");
        let Some(line) = command_line(cmd, alias) else {
            return json!({"ok": false, "reason": "invalid"});
        };
        match self.tx.lock().unwrap().as_ref() {
            Some(tx) if tx.try_send(line).is_ok() => json!({"ok": true}),
            _ => json!({"ok": false, "reason": "not_running"}),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_are_checked() {
        assert!(parse_frame("").is_none());
        assert!(parse_frame("nope").is_none());
        assert!(parse_frame(r#"{"schema":2,"servers":[]}"#).is_none());
        assert!(parse_frame(r#"{"schema":1}"#).is_none());
        let f = parse_frame(r#"{"schema":1,"t":5,"servers":[{"alias":"a","state":"online"},{"alias":1},"x"]}"#).unwrap();
        assert_eq!(f["servers"].as_array().unwrap().len(), 1);
        assert_eq!(f["t"], json!(5.0));
    }

    #[test]
    fn only_two_commands_exist() {
        assert_eq!(command_line("retry", "Casa").unwrap(), "{\"cmd\":\"retry\",\"alias\":\"Casa\"}\n"); // same bytes as fleet-stream.js
        assert!(command_line("silence", "Casa").is_some());
        assert!(command_line("rm", "Casa").is_none());
        assert!(command_line("retry", "").is_none());
        assert!(command_line("retry", &"x".repeat(65)).is_none());
    }

    #[test]
    fn send_without_a_process_says_so() {
        let s = FleetStream::default();
        assert_eq!(s.send(&json!({"cmd": "retry", "alias": "a"}))["reason"], "not_running");
        assert_eq!(s.send(&json!({"cmd": "x", "alias": "a"}))["reason"], "invalid");
        assert_eq!(s.stop()["ok"], true);
    }
}
