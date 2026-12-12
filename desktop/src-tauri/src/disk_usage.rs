//! Uso de espacio en disco bajo demanda (vista tipo WizTree), port de disk-usage-runner.js.
//!
//! El escáner es `python -m rog_monitor.disk_usage` en un proceso APARTE: el stream de
//! telemetría nunca espera. Aquí: validación de la carpeta (sin shell), un escaneo a la vez,
//! progreso NDJSON reenviado al renderer ('disk-usage-progress') y el resultado al terminar
//! ('disk-usage-done'). Cancelar = SIGTERM (el escáner aún imprime el árbol parcial) y SIGKILL
//! si no sale a tiempo. Nunca borra nada.

use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

use crate::ctx::Ctx;

pub const VIRTUAL_ROOTS: [&str; 4] = ["/proc", "/sys", "/dev", "/run"];
const MAX_PATH_LENGTH: usize = 4096;
/// El árbol recortado pesa < 1 MB; una línea mayor se descarta (como el parser NDJSON de Electron).
const RESULT_MAX_LINE: usize = 32 * 1024 * 1024;
const KILL_GRACE: Duration = Duration::from_millis(3000);
/// El escáner corta solo a los 120 s; esto es la red de seguridad.
const HARD_TIMEOUT: Duration = Duration::from_millis(180_000);

pub fn is_virtual(p: &str) -> bool {
    VIRTUAL_ROOTS.iter().any(|v| p == *v || p.starts_with(&format!("{v}/")))
}

/// path.normalize de Node para rutas absolutas: quita `.`, resuelve `..` y barras dobles.
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::from("/");
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(s) => out.push(s),
            _ => {}
        }
    }
    out
}

/// Valida la carpeta elegida: texto, absoluta, sin NUL, existe y es un directorio. El enlace
/// simbólico de la raíz se resuelve UNA vez con realpath; dentro no se siguen.
pub fn validate_scan_path(input: &Value) -> Result<PathBuf, &'static str> {
    let Some(raw) = input.as_str().filter(|s| !s.is_empty()) else { return Err("invalid_path") };
    if raw.len() > MAX_PATH_LENGTH || raw.contains('\0') {
        return Err("invalid_path");
    }
    let p = Path::new(raw);
    if !p.is_absolute() {
        return Err("not_absolute");
    }
    let real = std::fs::canonicalize(normalize(p)).map_err(|_| "missing")?;
    let meta = std::fs::metadata(&real).map_err(|_| "missing")?;
    if !meta.is_dir() {
        return Err("not_directory");
    }
    if is_virtual(&real.to_string_lossy()) {
        return Err("virtual_fs");
    }
    Ok(real)
}

/// Progreso para el renderer: solo números acotados y la ruta actual (texto plano).
pub fn clean_progress(msg: &Value, id: u64) -> Value {
    let num = |k: &str| msg[k].as_f64().filter(|v| v.is_finite() && *v >= 0.0).map(|v| json!(v)).unwrap_or(json!(0));
    let current: String = msg["current"].as_str().map(|s| s.chars().take(1024).collect()).unwrap_or_default();
    json!({
        "id": id,
        "entries": num("entries"), "bytes": num("bytes"), "files": num("files"), "dirs": num("dirs"),
        "errors": num("errors"), "elapsed_s": num("elapsed_s"),
        "current": current,
    })
}

/// Lo que se manda en 'disk-usage-done' según cómo terminó el escáner (finish() de Electron).
pub fn done_payload(id: u64, cancelled: bool, result: Option<Value>, error: Option<Value>, stderr: &str, code: Option<i32>) -> Value {
    if let Some(r) = result {
        return json!({"id": id, "ok": true, "cancelled": cancelled, "result": r});
    }
    if let Some(e) = error {
        let reason = e["reason"].as_str().filter(|s| !s.is_empty()).unwrap_or("scan_error").to_string();
        let err = match &e["err"] {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        return json!({"id": id, "ok": false, "reason": reason, "err": err});
    }
    let tail: String = {
        let n = stderr.chars().count();
        stderr.chars().skip(n.saturating_sub(400)).collect()
    };
    let err = if !tail.is_empty() { tail } else { code.map(|c| format!("exit {c}")).unwrap_or_default() };
    json!({
        "id": id, "ok": false, "cancelled": cancelled,
        "reason": if cancelled { "cancelled" } else { "crashed" },
        "err": err,
    })
}

/// Clasifica una línea NDJSON del escáner.
pub enum Line {
    Progress(Value),
    Result(Value),
    Error(Value),
    Other,
}

pub fn classify(line: &str) -> Line {
    let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { return Line::Other };
    match msg["type"].as_str() {
        Some("progress") => Line::Progress(msg),
        Some("result") if msg["ok"] == json!(true) && !msg["tree"].is_null() => Line::Result(msg),
        Some("error") => Line::Error(msg),
        _ => Line::Other,
    }
}

struct Job {
    id: u64,
    pid: Option<u32>,
    cancelled: bool,
}

pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[derive(Default)]
pub struct DiskScan {
    current: Mutex<Option<Job>>,
    next_id: Mutex<u64>,
}

fn signal(pid: Option<u32>, sig: i32) {
    if let Some(pid) = pid {
        // SAFETY: kill(2) a nuestro propio hijo; si ya salió, ESRCH y no pasa nada.
        unsafe { libc::kill(pid as i32, sig) };
    }
}

impl DiskScan {
    pub fn start(self: &Arc<Self>, ctx: &Ctx, input: &Value, emit: Emit) -> Value {
        let mut cur = self.current.lock().unwrap();
        if cur.is_some() {
            return json!({"ok": false, "reason": "busy"});
        }
        let path = match validate_scan_path(input) {
            Ok(p) => p,
            Err(reason) => return json!({"ok": false, "reason": reason}),
        };
        let id = {
            let mut n = self.next_id.lock().unwrap();
            *n += 1;
            *n
        };
        // argv sin shell: la ruta viaja como un argumento más, nunca se interpreta
        let spawned = Command::new(&ctx.python)
            .args(["-m", "rog_monitor.disk_usage", "--root"])
            .arg(&path)
            .current_dir(&ctx.repo)
            .env_clear()
            .envs(&ctx.py_env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn();
        let mut child = match spawned {
            Ok(c) => c,
            Err(e) => return json!({"ok": false, "reason": "spawn_failed", "err": e.to_string()}),
        };
        *cur = Some(Job { id, pid: child.id(), cancelled: false });
        drop(cur);

        let me = self.clone();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        tokio::spawn(async move {
            let stderr_task = tokio::spawn(async move {
                let mut buf = Vec::new();
                if let Some(mut e) = stderr {
                    let _ = e.read_to_end(&mut buf).await;
                }
                let s = String::from_utf8_lossy(&buf).into_owned();
                let n = s.chars().count();
                s.chars().skip(n.saturating_sub(4000)).collect::<String>()
            });
            let (mut result, mut error) = (None, None);
            if let Some(out) = stdout {
                let mut reader = BufReader::new(out);
                let mut line = Vec::new();
                loop {
                    line.clear();
                    match reader.read_until(b'\n', &mut line).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                    if line.len() > RESULT_MAX_LINE {
                        eprintln!("[disk-usage] línea demasiado grande; descartada");
                        continue;
                    }
                    match classify(&String::from_utf8_lossy(&line)) {
                        Line::Progress(m) => emit("disk-usage-progress", clean_progress(&m, id)),
                        Line::Result(m) => result = Some(m),
                        Line::Error(m) => error = Some(m),
                        Line::Other => {}
                    }
                }
            }
            let code = match tokio::time::timeout(HARD_TIMEOUT, child.wait()).await {
                Ok(Ok(st)) => st.code(),
                Ok(Err(_)) => None,
                Err(_) => {
                    // red de seguridad: como cancel() y, si no sale, SIGKILL
                    me.cancel();
                    match tokio::time::timeout(KILL_GRACE, child.wait()).await {
                        Ok(Ok(st)) => st.code(),
                        _ => {
                            let _ = child.start_kill();
                            child.wait().await.ok().and_then(|s| s.code())
                        }
                    }
                }
            };
            let stderr_text = stderr_task.await.unwrap_or_default();
            let cancelled = {
                let mut cur = me.current.lock().unwrap();
                let c = cur.as_ref().map(|j| j.cancelled).unwrap_or(false);
                if cur.as_ref().map(|j| j.id) == Some(id) {
                    *cur = None;
                }
                c
            };
            emit("disk-usage-done", done_payload(id, cancelled, result, error, &stderr_text, code));
        });
        json!({"ok": true, "id": id, "path": path.to_string_lossy()})
    }

    /// SIGTERM: el escáner corta y aún imprime el árbol parcial. Si no sale en KILL_GRACE, SIGKILL.
    pub fn cancel(self: &Arc<Self>) -> Value {
        let mut cur = self.current.lock().unwrap();
        let Some(job) = cur.as_mut() else { return json!({"ok": false, "reason": "idle"}) };
        if job.cancelled {
            return json!({"ok": true, "id": job.id});
        }
        job.cancelled = true;
        let (id, pid) = (job.id, job.pid);
        drop(cur);
        signal(pid, libc::SIGTERM);
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(KILL_GRACE).await;
            let still = me.current.lock().unwrap().as_ref().map(|j| j.id) == Some(id);
            if still {
                signal(pid, libc::SIGKILL);
            }
        });
        json!({"ok": true, "id": id})
    }

    /// Al salir de la app: nada de escáneres huérfanos.
    pub fn kill_now(&self) {
        if let Some(j) = self.current.lock().unwrap().as_ref() {
            signal(j.pid, libc::SIGKILL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_roots() {
        assert!(is_virtual("/proc"));
        assert!(is_virtual("/sys/class"));
        assert!(!is_virtual("/process"));
        assert!(!is_virtual("/home"));
    }

    #[test]
    fn validate() {
        assert_eq!(validate_scan_path(&json!(null)), Err("invalid_path"));
        assert_eq!(validate_scan_path(&json!("")), Err("invalid_path"));
        assert_eq!(validate_scan_path(&json!("a\0b")), Err("invalid_path"));
        assert_eq!(validate_scan_path(&json!("relativa/x")), Err("not_absolute"));
        assert_eq!(validate_scan_path(&json!("/no/existe/rog-xyz")), Err("missing"));
        assert_eq!(validate_scan_path(&json!("/proc")), Err("virtual_fs"));
        let dir = std::env::temp_dir().join(format!("rog-du-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("f.txt"), "x").unwrap();
        assert_eq!(validate_scan_path(&json!(dir.join("f.txt").to_string_lossy())), Err("not_directory"));
        let dotted = format!("{}/sub/..", dir.to_string_lossy());
        assert_eq!(validate_scan_path(&json!(dotted)).unwrap(), std::fs::canonicalize(&dir).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn progress_is_clean() {
        let p = clean_progress(&json!({"entries": 5, "bytes": -3, "files": "x", "current": "/a", "evil": 1}), 7);
        assert_eq!(p["id"], 7);
        assert_eq!(p["entries"], json!(5.0));
        assert_eq!(p["bytes"], json!(0));
        assert_eq!(p["files"], json!(0));
        assert_eq!(p["current"], "/a");
        assert!(p.get("evil").is_none());
        let long = "x".repeat(2000);
        assert_eq!(clean_progress(&json!({"current": long}), 1)["current"].as_str().unwrap().len(), 1024);
    }

    #[test]
    fn classify_lines() {
        assert!(matches!(classify(r#"{"type":"progress","entries":1}"#), Line::Progress(_)));
        assert!(matches!(classify(r#"{"type":"result","ok":true,"tree":{}}"#), Line::Result(_)));
        assert!(matches!(classify(r#"{"type":"result","ok":true}"#), Line::Other));
        assert!(matches!(classify(r#"{"type":"error","reason":"x"}"#), Line::Error(_)));
        assert!(matches!(classify("no json"), Line::Other));
    }

    #[test]
    fn done_payloads() {
        let ok = done_payload(1, false, Some(json!({"tree": {}})), None, "", Some(0));
        assert_eq!(ok["ok"], true);
        let e = done_payload(2, false, None, Some(json!({"reason": "permission"})), "", Some(1));
        assert_eq!((e["reason"].as_str(), e["err"].as_str()), (Some("permission"), Some("")));
        let c = done_payload(3, true, None, None, "", Some(-1));
        assert_eq!(c["reason"], "cancelled");
        assert_eq!(c["err"], "exit -1");
        let crash = done_payload(4, false, None, None, &"e".repeat(500), None);
        assert_eq!(crash["reason"], "crashed");
        assert_eq!(crash["err"].as_str().unwrap().len(), 400);
    }
}
