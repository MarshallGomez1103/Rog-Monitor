//! Client for the resident root helper (scripts/rog-helperd.py), same as desktop/helper-client.js.
//!
//! One JSON line out, one JSON line back. `None` means the daemon could not be used (no
//! socket, or the connection failed before the request went out): the caller then runs the
//! same helper through pkexec. A polkit "no" is an answer and is returned as is.

use crate::util::RunOut;
use serde_json::{json, Value};
use std::time::Duration;

pub const SOCKET_PATH: &str = "/run/rog-monitor/helper.sock";
/// Same set as the daemon's HELPERS and the polkit policy's auth_admin_keep actions.
pub const DAEMON_HELPERS: [&str; 3] = ["rog-ctl.sh", "apply-power-control.sh", "apply-gpu-clocks.sh"];
const MAX_REPLY: usize = 4 * 1024 * 1024;

/// Whether this action may go through the daemon. The fan path (`rog-ctl.sh fans-restart`)
/// stays on pkexec, exactly as before.
pub fn eligible(name: &str, args: &[String]) -> bool {
    DAEMON_HELPERS.contains(&name) && !(name == "rog-ctl.sh" && args.first().map(String::as_str) == Some("fans-restart"))
}

/// The daemon's reply as a RunOut, or None if it is not a reply.
pub fn to_result(reply: &Value) -> Option<RunOut> {
    let obj = reply.as_object()?;
    let text = |k: &str| obj.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    Some(RunOut { ok: obj.get("ok") == Some(&json!(true)), out: text("out"), err: text("err") })
}

#[cfg(unix)]
fn request_blocking(path: &str, name: &str, args: &[String], timeout: Duration) -> Option<RunOut> {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::unix::net::UnixStream;
    let meta = std::fs::metadata(path).ok()?;
    {
        use std::os::unix::fs::FileTypeExt;
        if !meta.file_type().is_socket() {
            return None;
        }
    }
    let mut sock = UnixStream::connect(path).ok()?;
    let line = json!({"helper": name, "args": args}).to_string() + "\n";
    if sock.write_all(line.as_bytes()).is_err() {
        // nothing reached the daemon in full: pkexec may run it
        return None;
    }
    let fail = |e: &str| Some(RunOut { ok: false, out: String::new(), err: e.to_string() });
    let _ = sock.set_read_timeout(Some(timeout));
    let mut reply = String::new();
    let mut reader = BufReader::new(sock.take(MAX_REPLY as u64));
    match reader.read_line(&mut reply) {
        Ok(0) => fail("helper closed the connection"),
        Ok(_) if !reply.ends_with('\n') => fail("helper reply too large"),
        Ok(_) => match serde_json::from_str::<Value>(reply.trim_end()) {
            Ok(v) => to_result(&v).or_else(|| fail("bad helper reply")),
            Err(_) => fail("bad helper reply"),
        },
        Err(_) => fail("helper timed out"),
    }
}

#[cfg(not(unix))]
fn request_blocking(_path: &str, _name: &str, _args: &[String], _timeout: Duration) -> Option<RunOut> {
    None
}

/// Runs `name args` through the daemon. A password prompt can take a while, so the read
/// timeout is the action's own plus two minutes.
pub async fn request(name: &str, args: &[String], timeout_ms: u64) -> Option<RunOut> {
    request_at(SOCKET_PATH, name, args, timeout_ms).await
}

pub async fn request_at(path: &str, name: &str, args: &[String], timeout_ms: u64) -> Option<RunOut> {
    if !eligible(name, args) {
        return None;
    }
    let (path, name, args) = (path.to_string(), name.to_string(), args.to_vec());
    let timeout = Duration::from_millis(timeout_ms.saturating_add(120_000));
    tokio::task::spawn_blocking(move || request_blocking(&path, &name, &args, timeout)).await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sv(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_the_three_helpers_and_never_the_fan_path() {
        assert!(eligible("rog-ctl.sh", &sv(&["battery-limit", "80"])));
        assert!(eligible("apply-power-control.sh", &sv(&["pl1", "80"])));
        assert!(!eligible("rog-ctl.sh", &sv(&["fans-restart"])));
        assert!(!eligible("calibrate-fans.sh", &[]));
        assert!(!eligible("rog-monitor-safe-mode.sh", &sv(&["uninstall"])));
    }

    #[test]
    fn reply_mapping() {
        let r = to_result(&json!({"ok": true, "code": 0, "out": "x", "err": ""})).unwrap();
        assert!(r.ok && r.out == "x");
        let r = to_result(&json!({"ok": false, "denied": "dismissed", "err": "not authorized (dismissed)"})).unwrap();
        assert!(!r.ok && r.err.contains("dismissed"));
        assert!(to_result(&json!([1])).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn talks_to_a_socket_and_falls_back_without_one() {
        use std::io::{BufRead, BufReader, Write};
        use std::os::unix::net::UnixListener;
        let dir = std::env::temp_dir().join(format!("rog-helperd-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("helper.sock");
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut c, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(c.try_clone().unwrap()).read_line(&mut line).unwrap();
            let req: Value = serde_json::from_str(line.trim()).unwrap();
            assert_eq!(req["helper"], "rog-ctl.sh");
            assert_eq!(req["args"], json!(["battery-limit", "80"]));
            c.write_all(b"{\"ok\":true,\"code\":0,\"out\":\"limit=80\",\"err\":\"\"}\n").unwrap();
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let p = path.to_str().unwrap().to_string();
        let r = rt.block_on(request_at(&p, "rog-ctl.sh", &sv(&["battery-limit", "80"]), 1000)).unwrap();
        server.join().unwrap();
        assert!(r.ok && r.out == "limit=80");
        let missing = dir.join("none.sock");
        assert!(rt.block_on(request_at(missing.to_str().unwrap(), "rog-ctl.sh", &sv(&["battery-limit", "80"]), 1000)).is_none());
        let _ = std::fs::remove_file(&path);
    }
}
