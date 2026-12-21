//! Supervisor of the Python backend (`python -m rog_monitor --json-stream`), a port of
//! desktop/backend-bridge.js: start-up, respawn, SIGSTOP/SIGCONT pause while the window is hidden
//! (0 % CPU in the tray), watchdog and clean stop.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::telemetry::{Accept, NdjsonParser, TelemetryDecoder, DEFAULT_MAX_BUFFER};

const MAX_LOGGED_BAD_LINES: usize = 5;
const RESPAWN_DELAY: Duration = Duration::from_millis(3000);
const WATCHDOG_INTERVAL: Duration = Duration::from_millis(5000);
const STALE: Duration = Duration::from_millis(5000);
const GRACE: Duration = Duration::from_millis(3000);

pub enum Event {
    Stats(Map<String, Value>),
    Down(Option<i32>),
    Reconnecting,
    Error(&'static str, Value),
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;
pub type Probe = Arc<dyn Fn() -> bool + Send + Sync>;

struct State {
    pid: Option<i32>,
    generation: u64,
    paused: bool,
    main_visible: bool,
    last_stats_at: Instant,
    stats_count: u64,
    last_temp_limits: Option<Value>,
    grace_pending: bool,
    stopped: bool,
    watchdog: bool,
}

pub struct Bridge {
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    sink: Sink,
    has_window: Probe,
    overlay_needed: Probe,
    st: Mutex<State>,
}

fn signal(pid: i32, sig: i32) -> bool {
    crate::platform::kill(pid, sig) == 0
}

fn should_respawn(same_generation: bool, stopped: bool, has_pid: bool) -> bool {
    same_generation && !stopped && !has_pid
}

fn should_watchdog_pause(main_visible: bool, overlay_needed: bool) -> bool {
    !(main_visible || overlay_needed)
}

fn parse_backend_chunk(parser: &mut NdjsonParser, decoder: &mut TelemetryDecoder, bad_logged: &mut usize, chunk: &[u8]) -> Vec<Event> {
    let mut events = Vec::new();
    let r = parser.feed(chunk);
    if r.overflow {
        events.push(Event::Error("backend-overflow", json!({"maxBuffer": parser.max_buffer})));
    }
    for b in r.bad {
        if *bad_logged < MAX_LOGGED_BAD_LINES {
            *bad_logged += 1;
            events.push(Event::Error("backend-bad-line", json!({"message": b})));
        }
    }
    for frame in r.frames {
        let Some(msg) = frame else {
            decoder.invalidate();
            events.push(Event::Reconnecting);
            continue;
        };
        let known_v2 =
            msg.get("schema").and_then(Value::as_i64) == Some(2) && matches!(msg.get("type").and_then(Value::as_str), Some("snapshot" | "delta"));
        match decoder.accept(msg) {
            Accept::Stats(stats) => events.push(Event::Stats(stats)),
            Accept::Invalid | Accept::Ignored => {
                if known_v2 {
                    events.push(Event::Reconnecting);
                }
            }
        }
    }
    events
}

impl Bridge {
    pub fn new(command: String, args: Vec<String>, env: HashMap<String, String>, sink: Sink, has_window: Probe, overlay_needed: Probe) -> Arc<Self> {
        Arc::new(Bridge {
            command,
            args,
            env,
            sink,
            has_window,
            overlay_needed,
            st: Mutex::new(State {
                pid: None,
                generation: 0,
                paused: false,
                main_visible: true,
                last_stats_at: Instant::now(),
                stats_count: 0,
                last_temp_limits: None,
                grace_pending: false,
                stopped: false,
                watchdog: false,
            }),
        })
    }

    pub fn last_temp_limits(&self) -> Option<Value> {
        self.st.lock().unwrap().last_temp_limits.clone()
    }

    pub fn start(self: &Arc<Self>) {
        {
            let mut s = self.st.lock().unwrap();
            s.stopped = false;
            if s.pid.is_some() {
                return;
            }
        }
        self.spawn_child();
    }

    /// A process in SIGSTOP does not handle SIGTERM until it resumes: always SIGCONT first.
    fn terminate(pid: i32) {
        signal(pid, crate::platform::SIGCONT);
        signal(pid, crate::platform::SIGTERM);
    }

    fn spawn_child(self: &Arc<Self>) {
        // Can be called from the GTK thread (setup, window events): enters the Tauri
        // runtime so that tokio::process and the readers have a reactor.
        let rt = tauri::async_runtime::handle();
        let _guard = rt.inner().enter();
        let generation = {
            let mut s = self.st.lock().unwrap();
            s.generation += 1;
            s.last_stats_at = Instant::now();
            s.paused = false;
            s.generation
        };
        let mut cmd = Command::new(&self.command);
        cmd.args(&self.args).env_clear().envs(&self.env).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        crate::platform::no_window(&mut cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                (self.sink)(Event::Error("backend-spawn-error", json!({"message": e.to_string()})));
                self.st.lock().unwrap().pid = None;
                self.after_down(None, generation);
                return;
            }
        };
        let pid = child.id().map(|p| p as i32);
        self.st.lock().unwrap().pid = pid;
        let mut stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();

        // stderr -> local log
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut buf = [0u8; 8192];
            loop {
                match stderr.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if me.st.lock().unwrap().generation != generation {
                            break;
                        }
                        let text = String::from_utf8_lossy(&buf[..n]).trim().to_string();
                        if !text.is_empty() {
                            eprintln!("[backend] {text}");
                            (me.sink)(Event::Error("backend-stderr", json!({"message": text})));
                        }
                    }
                }
            }
        });

        // stdout -> NDJSON -> snapshots
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut parser = NdjsonParser::new(DEFAULT_MAX_BUFFER);
            let mut decoder = TelemetryDecoder::new();
            let mut bad_logged = 0usize;
            let mut buf = vec![0u8; 65536];
            loop {
                let n = match stdout.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                if me.st.lock().unwrap().generation != generation {
                    return; // process replaced
                }
                for ev in parse_backend_chunk(&mut parser, &mut decoder, &mut bad_logged, &buf[..n]) {
                    if let Event::Stats(ref stats) = ev {
                        let mut s = me.st.lock().unwrap();
                        s.last_stats_at = Instant::now();
                        s.stats_count += 1;
                        if let Some(l) = stats.get("limits") {
                            s.last_temp_limits = Some(l.clone());
                        }
                    }
                    (me.sink)(ev);
                }
            }
            // EOF: wait for the real exit of the process
            let code = child.wait().await.ok().and_then(|s| s.code());
            let same = {
                let mut s = me.st.lock().unwrap();
                let same = s.generation == generation && !s.stopped;
                if same {
                    s.pid = None;
                }
                same
            };
            if same {
                eprintln!("[backend] exited {code:?}");
                (me.sink)(Event::Error("backend-exit", json!({"code": code})));
                me.after_down(code, generation);
            }
        });
    }

    /// Backend crash: notifies and schedules the respawn, but only if there is still a window.
    fn after_down(self: &Arc<Self>, code: Option<i32>, generation: u64) {
        self.st.lock().unwrap().paused = false;
        if !(self.has_window)() {
            return;
        }
        (self.sink)(Event::Down(code));
        (self.sink)(Event::Reconnecting);
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(RESPAWN_DELAY).await;
            let go = {
                let s = me.st.lock().unwrap();
                should_respawn(s.generation == generation, s.stopped, s.pid.is_some())
            };
            if go {
                me.restart();
            }
        });
    }

    /// Explicit restart (reload config, update dependencies) or by the watchdog.
    pub fn restart(self: &Arc<Self>) {
        let old = {
            let mut s = self.st.lock().unwrap();
            s.grace_pending = false;
            s.stopped = false;
            s.generation += 1; // invalidates readers and respawns of the old process
            s.pid.take()
        };
        if let Some(pid) = old {
            Self::terminate(pid);
        }
        self.spawn_child();
    }

    /// Clean stop (quitting the app): no respawn.
    pub fn stop(&self) {
        let old = {
            let mut s = self.st.lock().unwrap();
            s.stopped = true;
            s.generation += 1;
            s.paused = false;
            s.grace_pending = false;
            s.pid.take()
        };
        if let Some(pid) = old {
            Self::terminate(pid);
        }
    }

    fn set_paused(&self, next: bool) {
        let mut s = self.st.lock().unwrap();
        let Some(pid) = s.pid else { return };
        if s.paused == next {
            return;
        }
        if signal(pid, if next { crate::platform::SIGSTOP } else { crate::platform::SIGCONT }) {
            s.paused = next;
            if !next {
                s.last_stats_at = Instant::now();
            }
        }
    }

    /// Power saving: with the window hidden and no overlay, SIGSTOP; on return, SIGCONT.
    pub fn update_power(&self) {
        let visible = self.st.lock().unwrap().main_visible;
        self.set_paused(should_watchdog_pause(visible, (self.overlay_needed)()));
    }

    pub fn set_main_visible(&self, visible: bool) {
        self.st.lock().unwrap().main_visible = visible;
        self.update_power();
    }

    pub fn start_watchdog(self: &Arc<Self>) {
        {
            let mut s = self.st.lock().unwrap();
            if s.watchdog {
                return;
            }
            s.watchdog = true;
        }
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut tick = tokio::time::interval(WATCHDOG_INTERVAL);
            tick.tick().await;
            loop {
                tick.tick().await;
                if me.st.lock().unwrap().stopped {
                    continue;
                }
                me.watchdog_tick();
            }
        });
    }

    /// Covers the case where the SIGCONT never arrived because the window manager did not emit the
    /// event: with silence > STALE when the backend should be running, SIGCONT and, if after GRACE
    /// there is still no data, kill and respawn.
    fn watchdog_tick(self: &Arc<Self>) {
        if should_watchdog_pause(self.st.lock().unwrap().main_visible, (self.overlay_needed)()) {
            return;
        }
        let (pid, paused, grace, stale) = {
            let s = self.st.lock().unwrap();
            (s.pid, s.paused, s.grace_pending, s.last_stats_at.elapsed())
        };
        let Some(pid) = pid else { return };
        if grace {
            return;
        }
        if paused {
            (self.sink)(Event::Error("watchdog-force-cont", json!({})));
            self.set_paused(false);
            return;
        }
        if stale < STALE {
            return;
        }
        (self.sink)(Event::Error("watchdog-stale", json!({"staleMs": stale.as_millis() as u64})));
        if (self.has_window)() {
            (self.sink)(Event::Reconnecting);
        }
        signal(pid, crate::platform::SIGCONT);
        let snap = {
            let mut s = self.st.lock().unwrap();
            s.paused = false;
            s.grace_pending = true;
            s.stats_count
        };
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(GRACE).await;
            let respawn = {
                let mut s = me.st.lock().unwrap();
                if !s.grace_pending {
                    return;
                }
                s.grace_pending = false;
                s.stats_count == snap && !s.stopped
            };
            if respawn {
                (me.sink)(Event::Error("watchdog-respawn", json!({})));
                me.restart();
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_bridge() -> Arc<Bridge> {
        Bridge::new(
            "python3".into(),
            vec![],
            HashMap::new(),
            Arc::new(|_| {}),
            Arc::new(|| true),
            Arc::new(|| false),
        )
    }

    #[test]
    fn respawn_and_pause_rules() {
        assert!(should_respawn(true, false, false));
        assert!(!should_respawn(false, false, false));
        assert!(!should_respawn(true, true, false));
        assert!(!should_respawn(true, false, true));

        assert!(should_watchdog_pause(false, false));
        assert!(!should_watchdog_pause(true, false));
        assert!(!should_watchdog_pause(false, true));
        assert!(!should_watchdog_pause(true, true));
    }

    #[test]
    fn bridge_pure_state_methods_without_pid() {
        let b = test_bridge();
        assert!(b.last_temp_limits().is_none());

        b.set_main_visible(false);
        {
            let s = b.st.lock().unwrap();
            assert!(!s.main_visible);
            assert!(!s.paused);
        }
        b.set_main_visible(true);
        assert!(b.st.lock().unwrap().main_visible);

        b.stop();
        let s = b.st.lock().unwrap();
        assert!(s.stopped);
        assert_eq!(s.generation, 1);
        assert!(!s.paused);
        assert!(!s.grace_pending);
    }

    #[test]
    fn parse_chunk_handles_schema_1_and_2() {
        let mut p = NdjsonParser::new(DEFAULT_MAX_BUFFER);
        let mut d = TelemetryDecoder::new();
        let mut bad = 0;

        let legacy = b"{\"schema\":1,\"cpu\":{\"usage\":12}}\n";
        let evs = parse_backend_chunk(&mut p, &mut d, &mut bad, legacy);
        assert_eq!(evs.len(), 1);
        assert!(matches!(&evs[0], Event::Stats(s) if s["cpu"]["usage"] == 12));
        assert_eq!(bad, 0);

        let v2 = concat!(
            r#"{"schema":2,"type":"snapshot","stream":"s","seq":0,"data":{"schema":1,"series":{"cpu_temp":[40,41]}}}"#,
            "\n",
            r#"{"schema":2,"type":"delta","stream":"s","seq":1,"data":{"schema":1},"series":{"cpu_temp":{"drop":1,"append":[42]}}}"#,
            "\n",
            r#"{"schema":2,"type":"delta","stream":"s","seq":3,"data":{"schema":1},"series":{}}"#,
            "\n",
            r#"{"schema":2,"type":"delta","stream":"s","seq":4,"data":{"schema":1},"series":{}}"#,
            "\n",
            r#"{"schema":3,"type":"snapshot"}"#,
            "\n",
            r#"{"schema":2,"type":"heartbeat"}"#,
            "\n"
        );
        let evs = parse_backend_chunk(&mut p, &mut d, &mut bad, v2.as_bytes());
        assert_eq!(evs.len(), 4);
        assert!(matches!(&evs[0], Event::Stats(s) if s["series"]["cpu_temp"] == json!([40, 41])));
        assert!(matches!(&evs[1], Event::Stats(s) if s["series"]["cpu_temp"] == json!([41, 42])));
        assert!(matches!(&evs[2], Event::Reconnecting));
        assert!(matches!(&evs[3], Event::Reconnecting));
    }

    #[test]
    fn parse_chunk_handles_malformed_and_caps_bad_line_logs() {
        let mut p = NdjsonParser::new(DEFAULT_MAX_BUFFER);
        let mut d = TelemetryDecoder::new();
        let mut bad = 0;

        let mut input = String::new();
        input.push_str("[1,2]\n");
        for _ in 0..=MAX_LOGGED_BAD_LINES {
            input.push_str("not-json\n");
        }
        let evs = parse_backend_chunk(&mut p, &mut d, &mut bad, input.as_bytes());
        let bad_errors = evs.iter().filter(|e| matches!(e, Event::Error("backend-bad-line", _))).count();
        let reconnects = evs.iter().filter(|e| matches!(e, Event::Reconnecting)).count();
        assert_eq!(bad, MAX_LOGGED_BAD_LINES);
        assert_eq!(bad_errors, MAX_LOGGED_BAD_LINES);
        assert_eq!(reconnects, MAX_LOGGED_BAD_LINES + 2);
    }

    #[test]
    fn parse_chunk_handles_overflow_and_recovers() {
        let mut p = NdjsonParser::new(16);
        let mut d = TelemetryDecoder::new();
        let mut bad = 0;

        let evs = parse_backend_chunk(&mut p, &mut d, &mut bad, b"{\"x\":\"0123456789abcdef");
        assert_eq!(evs.len(), 2);
        assert!(matches!(&evs[0], Event::Error("backend-overflow", v) if v["maxBuffer"] == 16));
        assert!(matches!(&evs[1], Event::Reconnecting));

        let evs = parse_backend_chunk(&mut p, &mut d, &mut bad, b"tail\"}\n{\"ok\":1}\n");
        assert_eq!(evs.len(), 1);
        assert!(matches!(&evs[0], Event::Stats(s) if s["ok"] == 1));
    }
}
