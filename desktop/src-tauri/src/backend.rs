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
                let r = parser.feed(&buf[..n]);
                if r.overflow {
                    (me.sink)(Event::Error("backend-overflow", json!({"maxBuffer": DEFAULT_MAX_BUFFER})));
                }
                for b in r.bad {
                    if bad_logged < MAX_LOGGED_BAD_LINES {
                        bad_logged += 1;
                        (me.sink)(Event::Error("backend-bad-line", json!({"message": b})));
                    }
                }
                for frame in r.frames {
                    let Some(msg) = frame else {
                        decoder.invalidate();
                        (me.sink)(Event::Reconnecting);
                        continue;
                    };
                    let known_v2 =
                        msg.get("schema").and_then(Value::as_i64) == Some(2) && matches!(msg.get("type").and_then(Value::as_str), Some("snapshot" | "delta"));
                    match decoder.accept(msg) {
                        Accept::Stats(stats) => {
                            {
                                let mut s = me.st.lock().unwrap();
                                s.last_stats_at = Instant::now();
                                s.stats_count += 1;
                                if let Some(l) = stats.get("limits") {
                                    s.last_temp_limits = Some(l.clone());
                                }
                            }
                            (me.sink)(Event::Stats(stats));
                        }
                        Accept::Invalid | Accept::Ignored => {
                            if known_v2 {
                                (me.sink)(Event::Reconnecting);
                            }
                        }
                    }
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
                s.generation == generation && !s.stopped && s.pid.is_none()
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
        self.set_paused(!(visible || (self.overlay_needed)()));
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
        let should_run = self.st.lock().unwrap().main_visible || (self.overlay_needed)();
        if !should_run {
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
