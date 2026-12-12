//! Utilidades compartidas: ejecutar procesos con plazo, módulos Python one-shot, escritura
//! atómica y el registro local de errores (equivalentes de run/runJsonModule/fsutil en main.js).

use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::ctx::Ctx;

/// Salida de un proceso: misma forma que `{ok, out, err}` de main.js.
#[derive(Debug, Clone, Default)]
pub struct RunOut {
    pub ok: bool,
    pub out: String,
    pub err: String,
}

impl RunOut {
    pub fn to_json(&self) -> Value {
        json!({"ok": self.ok, "out": self.out, "err": self.err})
    }
}

/// Tope de stdout para módulos one-shot (sesiones de juego largas: ~1,2 MB por 100 min).
pub const MODULE_MAX_BUFFER: usize = 16 * 1024 * 1024;

/// Ejecuta `cmd args` con plazo, sin shell. stdout/stderr recortados como hace execFile.
pub async fn run(cmd: &str, args: &[String], timeout_ms: u64, env: &HashMap<String, String>, cwd: &Path) -> RunOut {
    let mut c = Command::new(cmd);
    c.args(args).env_clear().envs(env).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => return RunOut { ok: false, out: String::new(), err: format!("{cmd}: {e}") },
    };
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let read_out = async move {
        let mut buf = Vec::new();
        let mut chunk = vec![0u8; 65536]; // en el heap: un array de 64 KB dentro del future desborda la pila en debug
        loop {
            match so.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if buf.len() + n > MODULE_MAX_BUFFER {
                        return (buf, true);
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
            }
        }
        (buf, false)
    };
    let read_err = async move {
        let mut buf = Vec::new();
        let _ = se.read_to_end(&mut buf).await;
        buf
    };
    let work = async {
        let ((out, overflow), err) = tokio::join!(read_out, read_err);
        let status = child.wait().await;
        (out, overflow, err, status)
    };
    match tokio::time::timeout(Duration::from_millis(timeout_ms), work).await {
        Ok((out, overflow, err, status)) => {
            let out = String::from_utf8_lossy(&out).trim().to_string();
            let mut err = String::from_utf8_lossy(&err).trim().to_string();
            let ok = !overflow && status.as_ref().map(|s| s.success()).unwrap_or(false);
            if overflow {
                err = format!("stdout maxBuffer length exceeded {err}").trim().to_string();
            } else if !ok && err.is_empty() {
                err = match status {
                    Ok(s) => format!("Command failed: {cmd} ({s})"),
                    Err(e) => e.to_string(),
                };
            }
            RunOut { ok, out, err }
        }
        Err(_) => RunOut { ok: false, out: String::new(), err: format!("Command timed out: {cmd} ({timeout_ms} ms)") },
    }
}

pub fn sv(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

pub async fn run_app(ctx: &Ctx, cmd: &str, args: &[String], timeout_ms: u64) -> RunOut {
    run(cmd, args, timeout_ms, &ctx.app_env, &ctx.repo).await
}

pub async fn run_python_module(ctx: &Ctx, module: &str, args: &[String], timeout_ms: u64) -> RunOut {
    let mut argv = vec!["-m".to_string(), module.to_string()];
    argv.extend(args.iter().cloned());
    run(&ctx.python, &argv, timeout_ms, &ctx.py_env, &ctx.repo).await
}

/// Módulo Python que responde un JSON en stdout (mismo contrato que runJsonModule).
pub async fn run_json_module(ctx: &Ctx, module: &str, args: &[String], timeout_ms: u64) -> Value {
    let res = run_python_module(ctx, module, args, timeout_ms).await;
    if !res.ok {
        return res.to_json();
    }
    let text = if res.out.is_empty() { "{}" } else { res.out.as_str() };
    match serde_json::from_str::<Value>(text) {
        Ok(v) => v,
        Err(e) => json!({"ok": false, "err": format!("respuesta inválida de {module}: {e}")}),
    }
}

/// Escritura atómica: tmp en el mismo directorio + fsync + rename (fsutil.writeAtomic).
pub fn write_atomic(file: &Path, data: &[u8], mode: Option<u32>) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let dir = file.parent().unwrap_or(Path::new("."));
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    let res = (|| {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        if let Some(m) = mode {
            opts.mode(m);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, file)
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

pub fn write_json_pretty(file: &Path, v: &Value) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut text = serde_json::to_string_pretty(v).unwrap_or_else(|_| "{}".into());
    text.push('\n');
    write_atomic(file, text.as_bytes(), None)
}

/// Lee un JSON objeto; cualquier fallo -> objeto vacío (como `readAppConfig`).
pub fn read_json_object(file: &Path) -> Map<String, Value> {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

pub fn now_iso() -> String {
    // UTC ISO-8601 sin dependencias externas.
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    iso_from_millis(secs as i64)
}

pub fn iso_from_millis(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // Algoritmo civil_from_days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}.{millis:03}Z")
}

pub fn epoch_secs() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// Registro local (errors.jsonl): nunca debe romper la app.
pub fn append_error_log(ctx: &Ctx, kind: &str, payload: Value) {
    let _ = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(&ctx.data_dir)?;
        let mut entry = Map::new();
        entry.insert("ts".into(), json!(now_iso()));
        entry.insert("appVersion".into(), json!(ctx.version));
        entry.insert("kind".into(), json!(kind));
        entry.insert("host".into(), json!(hostname()));
        entry.insert("platform".into(), json!(format!("linux {}", kernel_release())));
        entry.insert("shell".into(), json!("tauri"));
        if let Value::Object(p) = payload {
            for (k, v) in p {
                entry.insert(k, v);
            }
        }
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(ctx.error_log())?;
        writeln!(f, "{}", Value::Object(entry))
    })();
}

pub fn read_error_log_tail(ctx: &Ctx, max_lines: usize) -> String {
    match std::fs::read_to_string(ctx.error_log()) {
        Ok(t) => {
            let lines: Vec<&str> = t.split('\n').filter(|l| !l.is_empty()).collect();
            let start = lines.len().saturating_sub(max_lines);
            lines[start..].join("\n")
        }
        Err(_) => String::new(),
    }
}

pub fn hostname() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname").map(|s| s.trim().to_string()).unwrap_or_default()
}

pub fn kernel_release() -> String {
    std::fs::read_to_string("/proc/sys/kernel/osrelease").map(|s| s.trim().to_string()).unwrap_or_default()
}

/// `which` sin proceso: busca un ejecutable en el PATH dado.
pub fn which_in(bin: &str, path: &str) -> Option<String> {
    use std::os::unix::fs::PermissionsExt;
    path.split(':').filter(|d| !d.is_empty()).map(|d| Path::new(d).join(bin)).find_map(|p| {
        let md = std::fs::metadata(&p).ok()?;
        (md.is_file() && md.permissions().mode() & 0o111 != 0).then(|| p.to_string_lossy().into_owned())
    })
}

pub fn which(ctx: &Ctx, bin: &str) -> Option<String> {
    which_in(bin, ctx.app_env.get("PATH").map(String::as_str).unwrap_or(""))
}

pub fn err(msg: impl Into<String>) -> Value {
    json!({"ok": false, "err": msg.into()})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_dates() {
        assert_eq!(iso_from_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_millis(1_765_510_101_123), "2025-12-12T03:28:21.123Z");
        assert_eq!(iso_from_millis(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn atomic_write_replaces_whole_file() {
        let dir = std::env::temp_dir().join(format!("rogatomic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.json");
        write_atomic(&f, b"one", None).unwrap();
        write_atomic(&f, b"two", Some(0o600)).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "two");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no quedan temporales");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn run_reports_timeout_and_exit() {
        let env: HashMap<String, String> = std::env::vars().collect();
        let r = run("sh", &sv(&["-c", "echo hi; exit 0"]), 5000, &env, Path::new("/")).await;
        assert!(r.ok);
        assert_eq!(r.out, "hi");
        let r = run("sh", &sv(&["-c", "echo boom >&2; exit 3"]), 5000, &env, Path::new("/")).await;
        assert!(!r.ok);
        assert_eq!(r.err, "boom");
        let r = run("sleep", &sv(&["5"]), 200, &env, Path::new("/")).await;
        assert!(!r.ok && r.err.contains("timed out"));
        let r = run("/no/such/bin", &[], 200, &env, Path::new("/")).await;
        assert!(!r.ok);
    }
}
