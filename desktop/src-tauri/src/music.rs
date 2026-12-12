//! Modo música del teclado Aura (port de startMusicMode/applyMusicFrame de main.js):
//! captura el monitor del sink por defecto (nunca el micrófono), mide el pico de cada bloque
//! y mueve el brillo por D-Bus (~20 ms) y el color, cuantizado, con rog_monitor.aura.

use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Value};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};

use crate::ctx::Ctx;
use crate::util::{run_app, run_json_module, sv, which};

// ---------- aura-color.js ----------
fn hex_to_rgb(hex: &str) -> (f64, f64, f64) {
    let clean = hex.replace('#', "");
    let part = |a: usize| clean.get(a..a + 2).and_then(|s| i64::from_str_radix(s, 16).ok()).unwrap_or(0) as f64;
    (part(0), part(2), part(4))
}

fn rgb_to_hex(r: f64, g: f64, b: f64) -> String {
    [r, g, b].iter().map(|n| format!("{:02x}", n.round().clamp(0.0, 255.0) as u8)).collect()
}

pub fn brighten(hex: &str, factor: f64) -> String {
    let (r, g, b) = hex_to_rgb(if hex.is_empty() { "ff5500" } else { hex });
    let lerp = |a: f64, b: f64, t: f64| a + (b - a) * t;
    rgb_to_hex(lerp(r, 255.0, factor), lerp(g, 255.0, factor * 0.55), lerp(b, 255.0, factor * 0.2))
}

/// Nivel 0..1 -> (brillo, color). Nunca 'off' en silencio: el teclado se vería roto.
pub fn frame_for(level: f64, base_colour: &str) -> (&'static str, String) {
    let colour = brighten(base_colour, ((level * 5.0).round() / 5.0 * 1.4).min(1.0));
    let brightness = if level < 0.05 {
        "low"
    } else if level < 0.15 {
        "med"
    } else {
        "high"
    };
    (brightness, colour)
}

/// Pico normalizado de un bloque PCM s16le.
pub fn peak_s16le(buf: &[u8]) -> f64 {
    buf.chunks_exact(2).map(|c| (i16::from_le_bytes([c[0], c[1]]) as f64).abs() / 32768.0).fold(0.0, f64::max)
}

/// [cmd, args] de la primera herramienta de captura, siempre del monitor del sink.
pub fn pick_capture(has: impl Fn(&str) -> bool, sink: Option<&str>) -> Option<(String, Vec<String>)> {
    let props = ["-P", "{ stream.capture.sink = true }"];
    let fmt = ["--rate", "22050", "--channels", "1", "--format", "s16"];
    if let Some(s) = sink {
        if has("pw-record") {
            let mut a = sv(&props);
            a.extend(sv(&["--target", s]));
            a.extend(sv(&fmt));
            a.extend(sv(&["--raw", "-"]));
            return Some(("pw-record".into(), a));
        }
        if has("pw-cat") {
            let mut a = sv(&["--record", "--raw"]);
            a.extend(sv(&props));
            a.extend(sv(&["--target", s]));
            a.extend(sv(&fmt));
            a.push("-".into());
            return Some(("pw-cat".into(), a));
        }
    }
    if has("parec") {
        let dev = sink.map(|s| format!("{s}.monitor")).unwrap_or_else(|| "@DEFAULT_MONITOR@".into());
        return Some(("parec".into(), sv(&["--raw", "--rate=22050", "--format=s16le", "--channels=1", &format!("--device={dev}")])));
    }
    None
}

#[derive(Default)]
struct Frame {
    active: bool,
    base: Option<Value>,
    last_brightness: Option<&'static str>,
    last_colour: Option<String>,
    last_apply: Option<Instant>,
    applying: bool,
    generation: u64,
}

pub struct Music {
    st: Mutex<Frame>,
    child: Mutex<Option<Child>>,
    aura_path: Mutex<Option<String>>,
}

impl Default for Music {
    fn default() -> Self {
        Music { st: Mutex::new(Frame::default()), child: Mutex::new(None), aura_path: Mutex::new(None) }
    }
}

fn brightness_num(b: &str) -> u8 {
    match b {
        "off" => 0,
        "low" => 1,
        "med" => 2,
        _ => 3,
    }
}

impl Music {
    async fn aura_dbus_path(&self, ctx: &Ctx) -> String {
        if let Some(p) = self.aura_path.lock().unwrap().clone() {
            return p;
        }
        let res = run_app(ctx, "busctl", &sv(&["--system", "tree", "xyz.ljones.Asusd"]), 3000).await;
        let found = res
            .out
            .find("/xyz/ljones/aura/")
            .map(|i| res.out[i..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '/').collect::<String>());
        let p = found.unwrap_or_default();
        *self.aura_path.lock().unwrap() = Some(p.clone());
        p
    }

    async fn apply_frame(self: &Arc<Self>, ctx: &Ctx, level: f64) {
        let (brightness, colour, base) = {
            let mut s = self.st.lock().unwrap();
            let Some(base) = s.base.clone().filter(|_| s.active) else { return };
            if s.applying || s.last_apply.is_some_and(|t| t.elapsed().as_millis() < 90) {
                return;
            }
            let base_colour = base.get("colour").and_then(Value::as_str).filter(|c| !c.is_empty()).unwrap_or("ff5500").to_string();
            let (b, c) = frame_for(level, &base_colour);
            if Some(b) == s.last_brightness && Some(&c) == s.last_colour.as_ref() {
                return;
            }
            s.applying = true;
            s.last_apply = Some(Instant::now());
            (b, c, base)
        };
        let path = self.aura_dbus_path(ctx).await;
        let last_b = self.st.lock().unwrap().last_brightness;
        if Some(brightness) != last_b && !path.is_empty() {
            let args =
                sv(&["--system", "set-property", "xyz.ljones.Asusd", &path, "xyz.ljones.Aura", "Brightness", "u", &brightness_num(brightness).to_string()]);
            if run_app(ctx, "busctl", &args, 3000).await.ok {
                self.st.lock().unwrap().last_brightness = Some(brightness);
            }
        }
        let last_c = self.st.lock().unwrap().last_colour.clone();
        if Some(&colour) != last_c.as_ref() {
            let mut payload = base.as_object().cloned().unwrap_or_default();
            payload.insert("effect".into(), json!("static"));
            payload.insert("brightness".into(), json!(brightness));
            payload.insert("colour".into(), json!(colour));
            let res = run_json_module(ctx, "rog_monitor.aura", &sv(&["apply", "--json", &Value::Object(payload).to_string()]), 8000).await;
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                let mut s = self.st.lock().unwrap();
                s.last_brightness = Some(brightness);
                s.last_colour = Some(colour);
            }
        }
        self.st.lock().unwrap().applying = false;
    }

    /// `on_stop` avisa a la ventana (music-stopped) cuando la captura termina sola.
    pub async fn start(self: &Arc<Self>, ctx: Arc<Ctx>, base: Value, on_stop: Arc<dyn Fn() + Send + Sync>) -> Value {
        self.stop(&ctx, false).await;
        let sink = run_app(&ctx, "pactl", &sv(&["get-default-sink"]), 3000).await;
        let sink = (sink.ok && !sink.out.is_empty()).then_some(sink.out);
        let Some((cmd, args)) = pick_capture(|b| which(&ctx, b).is_some(), sink.as_deref()) else {
            return json!({"ok": false, "err": "No encontré pw-record, pw-cat ni parec para capturar el audio del sistema."});
        };
        let mut child = match Command::new(&cmd)
            .args(&args)
            .env_clear()
            .envs(&ctx.app_env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
        {
            Ok(c) => c,
            Err(e) => return json!({"ok": false, "err": format!("No pude abrir la fuente de audio ({cmd}): {e}")}),
        };
        let mut stdout = child.stdout.take().unwrap();
        let generation = {
            let mut s = self.st.lock().unwrap();
            s.generation += 1;
            *s = Frame { active: true, base: Some(base), generation: s.generation, ..Frame::default() };
            s.generation
        };
        *self.child.lock().unwrap() = Some(child);
        let me = self.clone();
        tokio::spawn(async move {
            let mut buf: Vec<u8> = Vec::with_capacity(8192);
            let mut chunk = [0u8; 4096];
            loop {
                match stdout.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&chunk[..n]);
                        if buf.len() < 4096 {
                            continue;
                        }
                        let peak = peak_s16le(&buf[..buf.len() - buf.len() % 2]);
                        buf.clear();
                        let (m, c) = (me.clone(), ctx.clone());
                        tokio::spawn(async move { m.apply_frame(&c, peak).await });
                    }
                }
            }
            let mut s = me.st.lock().unwrap();
            if s.generation == generation {
                s.active = false;
                drop(s);
                me.child.lock().unwrap().take();
                on_stop();
            }
        });
        json!({"ok": true, "active": true})
    }

    pub async fn stop(&self, ctx: &Ctx, restore: bool) -> Value {
        let child = self.child.lock().unwrap().take();
        if let Some(mut c) = child {
            if let Some(pid) = c.id() {
                // SAFETY: kill(2) a nuestro propio hijo.
                unsafe { libc::kill(pid as i32, libc::SIGTERM) };
            }
            let _ = tokio::time::timeout(std::time::Duration::from_millis(500), c.wait()).await;
        }
        let previous = {
            let mut s = self.st.lock().unwrap();
            s.active = false;
            s.generation += 1;
            s.base.clone()
        };
        if restore {
            if let Some(prev) = previous {
                run_json_module(ctx, "rog_monitor.aura", &sv(&["apply", "--json", &prev.to_string()]), 10000).await;
            }
        }
        json!({"ok": true, "active": false})
    }

    pub fn kill_now(&self) {
        if let Some(c) = self.child.lock().unwrap().as_ref() {
            if let Some(pid) = c.id() {
                // SAFETY: kill(2) a nuestro propio hijo al salir.
                unsafe { libc::kill(pid as i32, libc::SIGTERM) };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_match_aura_color_js() {
        // valores calculados con desktop/aura-color.js
        assert_eq!(brighten("ff5500", 0.0), "ff5500");
        assert_eq!(brighten("ff5500", 1.0), "ffb333");
        assert_eq!(brighten("#000000", 0.5), "80461a");
        assert_eq!(brighten("123456", 0.28), "54535f");
    }

    #[test]
    fn frames_and_peaks() {
        assert_eq!(frame_for(0.0, "ff5500").0, "low");
        assert_eq!(frame_for(0.1, "ff5500").0, "med");
        assert_eq!(frame_for(0.9, "ff5500").0, "high");
        let pcm: Vec<u8> = [0i16, 16384, -32768].iter().flat_map(|s| s.to_le_bytes()).collect();
        assert_eq!(peak_s16le(&pcm), 1.0);
    }

    #[test]
    fn capture_never_uses_the_microphone() {
        let all = |_: &str| true;
        let (cmd, args) = pick_capture(all, Some("alsa_output.pci")).unwrap();
        assert_eq!(cmd, "pw-record");
        assert!(args.windows(2).any(|w| w == ["--target", "alsa_output.pci"]));
        assert!(args.contains(&"{ stream.capture.sink = true }".to_string()));
        let (cmd, args) = pick_capture(|b| b == "parec", None).unwrap();
        assert_eq!(cmd, "parec");
        assert!(args.contains(&"--device=@DEFAULT_MONITOR@".to_string()));
        assert!(pick_capture(|b| b == "pw-record", None).is_none());
    }
}
