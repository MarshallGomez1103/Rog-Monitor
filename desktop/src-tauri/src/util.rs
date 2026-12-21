//! Shared utilities: running processes with a deadline, one-shot Python modules, atomic
//! writes and the local error log (equivalents of run/runJsonModule/fsutil in main.js).

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::ctx::Ctx;

/// Output of a process: same shape as `{ok, out, err}` in main.js.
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

/// stdout cap for one-shot modules (long game sessions: ~1.2 MB per 100 min).
pub const MODULE_MAX_BUFFER: usize = 16 * 1024 * 1024;

/// Runs `cmd args` with a deadline, no shell, like `run()` in main.js (Node's execFile):
/// stdout/stderr are trimmed like String.prototype.trim, a failure without stderr reads
/// `Error: Command failed: <cmd> <args>`, and the deadline sends SIGTERM (Node's killSignal)
/// and keeps what was read so far.
pub async fn run(cmd: &str, args: &[String], timeout_ms: u64, env: &HashMap<String, String>, cwd: &Path) -> RunOut {
    run_with_kill(cmd, args, timeout_ms, env, cwd, sys_kill).await
}

/// kill(2) on the pid of a child we spawned and have not reaped yet: 0, or the errno.
fn sys_kill(pid: i32, sig: i32) -> i32 {
    crate::platform::kill(pid, sig)
}

/// [`run`] with the kill(2) used at the deadline (tests stand in a child that cannot be signalled).
pub async fn run_with_kill(cmd: &str, args: &[String], timeout_ms: u64, env: &HashMap<String, String>, cwd: &Path, kill: fn(i32, i32) -> i32) -> RunOut {
    let mut c = Command::new(cmd);
    crate::platform::no_window(&mut c);
    c.args(args).env_clear().envs(env).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => return RunOut { ok: false, out: String::new(), err: format!("Error: spawn {cmd} {}", errno_code(&e)) },
    };
    let so_buf = Arc::new(Mutex::new((Vec::new(), false)));
    let se_buf = Arc::new(Mutex::new(Vec::new()));
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let so_w = so_buf.clone();
    let read_out = async move {
        let mut chunk = vec![0u8; 65536]; // on the heap: a 64 KB array inside the future overflows the stack in debug
        loop {
            match so.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut b = so_w.lock().unwrap();
                    if b.0.len() + n > MODULE_MAX_BUFFER {
                        b.1 = true;
                        break;
                    }
                    b.0.extend_from_slice(&chunk[..n]);
                }
            }
        }
    };
    let se_w = se_buf.clone();
    let read_err = async move {
        let mut chunk = vec![0u8; 16384];
        loop {
            match se.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => se_w.lock().unwrap().extend_from_slice(&chunk[..n]),
            }
        }
    };
    let work = async {
        tokio::join!(read_out, read_err);
        child.wait().await
    };
    let status = tokio::time::timeout(Duration::from_millis(timeout_ms), work).await;
    let status = match status {
        Ok(st) => st,
        Err(_) => {
            // execFile's kill(): stop reading, then SIGTERM. A child that ignores SIGTERM would keep
            // Node waiting forever; here it gets SIGKILL after a grace period instead.
            let errno = child.id().map_or(0, |pid| kill(pid as i32, libc::SIGTERM));
            if errno != 0 && errno != libc::ESRCH {
                // ChildProcess.kill() emits 'error' (a pkexec child that runs as root answers
                // EPERM): execFile's errorhandler calls back at once with `Error: kill EPERM` and
                // what was read so far; the child is left running, as Node leaves it.
                let out = String::from_utf8_lossy(&so_buf.lock().unwrap().0).into_owned();
                let stderr = String::from_utf8_lossy(&se_buf.lock().unwrap()).into_owned();
                let code = errno_info(errno).map_or_else(|| format!("Unknown system error {}", -errno), |(c, _)| c.to_string());
                let err = if stderr.is_empty() { format!("Error: kill {code}") } else { crate::js::trim(&stderr).to_string() };
                return RunOut { ok: false, out: crate::js::trim(&out).to_string(), err };
            }
            // Node then reports whatever the exit was: a child that handles SIGTERM and exits 0
            // counts as success, as in execFile's exithandler.
            match tokio::time::timeout(Duration::from_millis(KILL_GRACE_MS), child.wait()).await {
                Ok(st) => st,
                Err(_) => {
                    let _ = child.start_kill();
                    child.wait().await
                }
            }
        }
    };
    let (out, overflow) = {
        let b = so_buf.lock().unwrap();
        (String::from_utf8_lossy(&b.0).into_owned(), b.1)
    };
    let stderr = String::from_utf8_lossy(&se_buf.lock().unwrap()).into_owned();
    let exited_ok = matches!(&status, Ok(s) if s.success());
    if overflow {
        let e = format!("stdout maxBuffer length exceeded {}", crate::js::trim(&stderr));
        return RunOut { ok: false, out: crate::js::trim(&out).to_string(), err: crate::js::trim(&e).to_string() };
    }
    exec_result(cmd, args, exited_ok, &out, &stderr)
}

/// SIGTERM → SIGKILL grace when a command outlives its deadline.
pub const KILL_GRACE_MS: u64 = 5000;

/// The `{ok, out, err}` that main.js `run()` builds from execFile's callback:
/// `err = (stderr || String(error)).trim()`, where a failed command's error is
/// `Error: Command failed: <cmd> <args>\n<stderr>`.
pub fn exec_result(cmd: &str, args: &[String], ok: bool, stdout: &str, stderr: &str) -> RunOut {
    let out = crate::js::trim(stdout).to_string();
    let err = if !stderr.is_empty() {
        crate::js::trim(stderr).to_string()
    } else if ok {
        String::new()
    } else {
        let mut line = cmd.to_string();
        if !args.is_empty() {
            line.push(' ');
            line.push_str(&args.join(" "));
        }
        crate::js::trim(&format!("Error: Command failed: {line}\n")).to_string()
    };
    RunOut { ok, out, err }
}

/// Node's errno code (`ENOENT`, `EACCES`, …) for an OS error.
pub fn errno_code(e: &std::io::Error) -> String {
    e.raw_os_error().and_then(errno_info).map(|(code, _)| code.to_string()).unwrap_or_else(|| e.to_string())
}

/// libuv's name and message for an errno, as Node prints them in fs errors.
pub fn errno_info(errno: i32) -> Option<(&'static str, &'static str)> {
    Some(match errno {
        libc::E2BIG => ("E2BIG", "argument list too long"),
        libc::EACCES => ("EACCES", "permission denied"),
        libc::EAGAIN => ("EAGAIN", "resource temporarily unavailable"),
        libc::EBADF => ("EBADF", "bad file descriptor"),
        libc::EBUSY => ("EBUSY", "resource busy or locked"),
        #[cfg(unix)]
        libc::EDQUOT => ("EDQUOT", "disk quota exceeded"),
        libc::EEXIST => ("EEXIST", "file already exists"),
        libc::EFAULT => ("EFAULT", "bad address in system call argument"),
        libc::EFBIG => ("EFBIG", "file too large"),
        libc::EINTR => ("EINTR", "interrupted system call"),
        libc::EINVAL => ("EINVAL", "invalid argument"),
        libc::EIO => ("EIO", "i/o error"),
        libc::EISDIR => ("EISDIR", "illegal operation on a directory"),
        libc::ELOOP => ("ELOOP", "too many symbolic links encountered"),
        libc::EMFILE => ("EMFILE", "too many open files"),
        libc::EMLINK => ("EMLINK", "too many links"),
        libc::ENAMETOOLONG => ("ENAMETOOLONG", "name too long"),
        libc::ENFILE => ("ENFILE", "file table overflow"),
        libc::ENODEV => ("ENODEV", "no such device"),
        libc::ENOENT => ("ENOENT", "no such file or directory"),
        libc::ENOMEM => ("ENOMEM", "not enough memory"),
        libc::ENOSPC => ("ENOSPC", "no space left on device"),
        libc::ENOSYS => ("ENOSYS", "function not implemented"),
        libc::ENOTDIR => ("ENOTDIR", "not a directory"),
        libc::ENOTEMPTY => ("ENOTEMPTY", "directory not empty"),
        libc::ENXIO => ("ENXIO", "no such device or address"),
        libc::EPERM => ("EPERM", "operation not permitted"),
        libc::EROFS => ("EROFS", "read-only file system"),
        libc::ESPIPE => ("ESPIPE", "invalid seek"),
        libc::ESRCH => ("ESRCH", "no such process"),
        libc::ETIMEDOUT => ("ETIMEDOUT", "connection timed out"),
        libc::ETXTBSY => ("ETXTBSY", "text file is busy"),
        libc::EXDEV => ("EXDEV", "cross-device link not permitted"),
        _ => return None,
    })
}

/// Node's fs error message: `CODE: description, syscall 'path' -> 'dest'`.
pub fn node_fs_error(e: &std::io::Error, syscall: &str, path: Option<&Path>, dest: Option<&Path>) -> String {
    let Some((code, desc)) = e.raw_os_error().and_then(errno_info) else { return e.to_string() };
    let mut m = format!("{code}: {desc}, {syscall}");
    if let Some(p) = path {
        m.push_str(&format!(" '{}'", p.display()));
    }
    if let Some(d) = dest {
        m.push_str(&format!(" -> '{}'", d.display()));
    }
    m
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

/// Python module that answers with JSON on stdout (same contract as runJsonModule).
pub async fn run_json_module(ctx: &Ctx, module: &str, args: &[String], timeout_ms: u64) -> Value {
    let res = run_python_module(ctx, module, args, timeout_ms).await;
    if !res.ok {
        return res.to_json();
    }
    let text = if res.out.is_empty() { "{}" } else { res.out.as_str() };
    match serde_json::from_str::<Value>(text) {
        Ok(v) => v,
        Err(e) => json!({"ok": false, "err": crate::messages::msg("backend_bad_reply", &[("module", module), ("err", &e.to_string())])}),
    }
}

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Temporary sibling for an atomic write. Unique per write (pid + counter), so two writes of
/// the same file at the same time never share a temporary file.
pub fn unique_tmp(file: &Path) -> PathBuf {
    let dir = file.parent().unwrap_or(Path::new("."));
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    dir.join(format!(".{name}.{}.{}.tmp", std::process::id(), TMP_SEQ.fetch_add(1, AtomicOrdering::Relaxed)))
}

/// An atomic write that failed, with the step that failed (Node names it in its message).
#[derive(Debug)]
pub struct WriteError {
    pub error: std::io::Error,
    /// `open`, `write`, `fsync`, `close` or `rename`.
    pub syscall: &'static str,
    pub tmp: PathBuf,
}

impl WriteError {
    /// The message Node would give (`EISDIR: illegal operation on a directory, rename '…' -> '…'`).
    pub fn node_message(&self, file: &Path) -> String {
        match self.syscall {
            "open" => node_fs_error(&self.error, "open", Some(&self.tmp), None),
            "rename" => node_fs_error(&self.error, "rename", Some(&self.tmp), Some(file)),
            other => node_fs_error(&self.error, other, None, None),
        }
    }
}

/// Atomic write: unique tmp in the same directory + fsync + rename (fsutil.writeAtomic).
pub fn write_atomic_steps(file: &Path, data: &[u8], mode: Option<u32>) -> Result<(), WriteError> {
    let tmp = unique_tmp(file);
    let fail = |error: std::io::Error, syscall: &'static str, tmp: &Path| WriteError { error, syscall, tmp: tmp.to_path_buf() };
    let res = (|| {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        if let Some(m) = mode {
            std::os::unix::fs::OpenOptionsExt::mode(&mut opts, m);
        }
        #[cfg(windows)]
        let _ = mode; // no Unix permission bits on Windows
        let mut f = opts.open(&tmp).map_err(|e| fail(e, "open", &tmp))?;
        f.write_all(data).map_err(|e| fail(e, "write", &tmp))?;
        f.sync_all().map_err(|e| fail(e, "fsync", &tmp))?;
        drop(f);
        std::fs::rename(&tmp, file).map_err(|e| fail(e, "rename", &tmp))
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

/// Atomic write: tmp in the same directory + fsync + rename (fsutil.writeAtomic).
pub fn write_atomic(file: &Path, data: &[u8], mode: Option<u32>) -> std::io::Result<()> {
    write_atomic_steps(file, data, mode).map_err(|e| e.error)
}

/// `JSON.stringify(v, null, 2) + "\n"` written atomically (creates the directory).
pub fn write_json_pretty(file: &Path, v: &Value) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut text = crate::js::stringify_pretty(&crate::js::normalize(v.clone()));
    text.push('\n');
    write_atomic(file, text.as_bytes(), None)
}

/// Reads a JSON object; any failure -> empty object (like `readAppConfig`).
pub fn read_json_object(file: &Path) -> Map<String, Value> {
    std::fs::read(file)
        .ok()
        .and_then(|b| crate::js::parse(&b))
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default()
}

pub fn now_iso() -> String {
    // UTC ISO-8601 without external dependencies.
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    iso_from_millis(secs as i64)
}

pub fn iso_from_millis(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // civil_from_days algorithm (Howard Hinnant).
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

/// Local log (errors.jsonl): must never break the app.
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

/// `which` without a process: looks for an executable in the given PATH.
#[cfg(unix)]
pub fn which_in(bin: &str, path: &str) -> Option<String> {
    use std::os::unix::fs::PermissionsExt;
    path.split(':').filter(|d| !d.is_empty()).map(|d| Path::new(d).join(bin)).find_map(|p| {
        let md = std::fs::metadata(&p).ok()?;
        (md.is_file() && md.permissions().mode() & 0o111 != 0).then(|| p.to_string_lossy().into_owned())
    })
}

/// Windows: PATH is `;`-separated and programs end in .exe (or .cmd/.bat).
#[cfg(windows)]
pub fn which_in(bin: &str, path: &str) -> Option<String> {
    path.split(';').filter(|d| !d.is_empty()).find_map(|d| {
        ["", ".exe", ".cmd", ".bat"].iter().map(|ext| Path::new(d).join(format!("{bin}{ext}"))).find(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned())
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
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temporary files left");
        assert_ne!(unique_tmp(&f), unique_tmp(&f), "one temporary name per write");
        let e = write_atomic_steps(&dir, b"x", None).unwrap_err();
        assert_eq!(e.syscall, "rename");
        #[cfg(unix)]
        assert!(e.node_message(&dir).starts_with("EISDIR: illegal operation on a directory, rename '"), "{}", e.node_message(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_reports_timeout_and_exit() {
        let env: HashMap<String, String> = std::env::vars().collect();
        let r = run("sh", &sv(&["-c", "echo hi; exit 0"]), 5000, &env, Path::new("/")).await;
        assert!(r.ok);
        assert_eq!(r.out, "hi");
        let r = run("sh", &sv(&["-c", "echo boom >&2; exit 3"]), 5000, &env, Path::new("/")).await;
        assert!(!r.ok);
        assert_eq!(r.err, "boom");
        // Node: no stderr -> String(error); the deadline sends SIGTERM and keeps partial stdout.
        let r = run("sh", &sv(&["-c", "exit 4"]), 5000, &env, Path::new("/")).await;
        assert_eq!(r.err, "Error: Command failed: sh -c exit 4");
        let r = run("sh", &sv(&["-c", "echo part; exec sleep 5"]), 400, &env, Path::new("/")).await;
        assert!(!r.ok);
        assert_eq!((r.out.as_str(), r.err.as_str()), ("part", "Error: Command failed: sh -c echo part; exec sleep 5"));
        let mark = std::env::temp_dir().join(format!("rogterm-{}", std::process::id()));
        let script = format!("trap 'echo got-term > {}; exit 0' TERM; while :; do sleep 0.05; done", mark.display());
        let r = run("sh", &sv(&["-c", &script]), 400, &env, Path::new("/")).await;
        assert!(r.ok, "exit 0 after SIGTERM is a success for execFile");
        assert_eq!(std::fs::read_to_string(&mark).unwrap_or_default().trim(), "got-term", "SIGTERM, like Node's default killSignal");
        let _ = std::fs::remove_file(&mark);
        let r = run("/no/such/bin", &[], 200, &env, Path::new("/")).await;
        assert_eq!((r.ok, r.err.as_str()), (false, "Error: spawn /no/such/bin ENOENT"));
    }

    /// A pkexec child runs as root: kill(2) from the user answers EPERM. Node's execFile then
    /// calls back at the deadline with `Error: kill EPERM` (or the stderr read so far) and
    /// leaves the child running; it never waits for it.
    #[cfg(unix)]
    #[tokio::test]
    async fn deadline_with_a_child_that_cannot_be_signalled() {
        fn eperm(_: i32, _: i32) -> i32 {
            libc::EPERM
        }
        fn esrch(_: i32, _: i32) -> i32 {
            libc::ESRCH
        }
        let env: HashMap<String, String> = std::env::vars().collect();
        let t = std::time::Instant::now();
        let r = run_with_kill("sh", &sv(&["-c", "echo partial; exec sleep 5"]), 300, &env, Path::new("/"), eperm).await;
        assert!(t.elapsed() < Duration::from_millis(1500), "returns at the deadline: {:?}", t.elapsed());
        assert_eq!((r.ok, r.out.as_str(), r.err.as_str()), (false, "partial", "Error: kill EPERM"));
        let r = run_with_kill("sh", &sv(&["-c", "echo ' oops ' >&2; exec sleep 5"]), 300, &env, Path::new("/"), eperm).await;
        assert_eq!((r.ok, r.err.as_str()), (false, "oops"), "stderr wins over String(err), as in run()");
        assert!(t.elapsed() < Duration::from_millis(3000));
        // ESRCH ("already dead") is ignored by Node: it waits for the exit as usual (stdout is
        // already closed, so the late echo dies of SIGPIPE: a failed command)
        let r = run_with_kill("sh", &sv(&["-c", "sleep 0.6; echo done"]), 200, &env, Path::new("/"), esrch).await;
        assert_eq!((r.ok, r.out.as_str(), r.err.as_str()), (false, "", "Error: Command failed: sh -c sleep 0.6; echo done"));
        let r = run_with_kill("sh", &sv(&["-c", "sleep 0.6"]), 200, &env, Path::new("/"), esrch).await;
        assert!(r.ok, "a clean exit after the deadline is a success for execFile");
    }
}
