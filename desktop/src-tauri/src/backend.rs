//! Supervisor del backend Python (`python -m rog_monitor --json-stream`), port de
//! desktop/backend-bridge.js: arranque, respawn, pausa SIGSTOP/SIGCONT con la ventana oculta
//! (0 % CPU en bandeja), watchdog y parada limpia.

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
    // SAFETY: kill(2) con un pid propio; no toca memoria.
    unsafe { libc::kill(pid, sig) == 0 }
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

    /// Un proceso en SIGSTOP no atiende SIGTERM hasta reanudarse: siempre SIGCONT antes.
    fn terminate(pid: i32) {
        signal(pid, libc::SIGCONT);
        signal(pid, libc::SIGTERM);
    }

    fn spawn_child(self: &Arc<Self>) {
        // Se puede llamar desde el hilo de GTK (setup, eventos de ventana): entra al runtime
        // de Tauri para que tokio::process y los lectores tengan reactor.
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

        // stderr -> registro local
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
                    return; // proceso reemplazado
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
            // EOF: esperar la salida real del proceso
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

    /// Caída del backend: avisa y programa el respawn, pero solo si aún hay ventana.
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

    /// Reinicio explícito (recargar config, actualizar dependencias) o por watchdog.
    pub fn restart(self: &Arc<Self>) {
        let old = {
            let mut s = self.st.lock().unwrap();
            s.grace_pending = false;
            s.stopped = false;
            s.generation += 1; // invalida lectores y respawns del proceso viejo
            s.pid.take()
        };
        if let Some(pid) = old {
            Self::terminate(pid);
        }
        self.spawn_child();
    }

    /// Parada limpia (salir de la app): sin respawn.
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
        if signal(pid, if next { libc::SIGSTOP } else { libc::SIGCONT }) {
            s.paused = next;
            if !next {
                s.last_stats_at = Instant::now();
            }
        }
    }

    /// Ahorro de energía: con la ventana oculta y sin overlay, SIGSTOP; al volver, SIGCONT.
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

    /// Cubre el caso en que el SIGCONT nunca llegó porque el gestor de ventanas no emitió el
    /// evento: con silencio > STALE cuando el backend debería correr, SIGCONT y, si tras GRACE
    /// sigue sin datos, matar y respawnear.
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
        signal(pid, libc::SIGCONT);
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
