//! On-demand disk space usage (WizTree-style view), a port of disk-usage-runner.js.
//!
//! The scan runs natively (`disk_scan`, the same walk and result as `rog_monitor.disk_usage`)
//! on its own low-priority threads: the telemetry stream never waits. Here: folder validation,
//! one scan at a time, progress forwarded to the renderer ('disk-usage-progress') and the result
//! at the end ('disk-usage-done'). Cancel stops the walk and still sends the partial tree.
//! Items are only ever moved to the trash, one at a time, after the user confirms
//! (`rog_monitor.disk_trash`, which re-checks every rule).

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::ctx::Ctx;
use crate::disk_scan::{Limits, Scanner};

pub const VIRTUAL_ROOTS: [&str; 4] = ["/proc", "/sys", "/dev", "/run"];
/// Real disks inside a virtual root: udisks mounts them at /run/media/<user>/<label>.
pub const REAL_UNDER_VIRTUAL: [&str; 1] = ["/run/media"];
const MAX_PATH_LENGTH: usize = 4096;

fn under(p: &str, roots: &[&str]) -> bool {
    roots.iter().any(|v| p == *v || p.starts_with(&format!("{v}/")))
}

pub fn is_virtual(p: &str) -> bool {
    !under(p, &REAL_UNDER_VIRTUAL) && under(p, &VIRTUAL_ROOTS)
}

/// Node's path.normalize for absolute paths: removes `.`, resolves `..` and double slashes.
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Prefix(pre) => out.push(pre.as_os_str()),
            Component::RootDir => out.push(c.as_os_str()),
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(s) => out.push(s),
            Component::CurDir => {}
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from("/")
    } else {
        out
    }
}

/// Validates the chosen folder: text, absolute, no NUL, exists and is a directory. The root
/// symlink is resolved ONCE with realpath; links inside are not followed.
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

/// Progress for the renderer: only bounded numbers and the current path (plain text).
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

/// What is sent in 'disk-usage-done' depending on how the scanner ended (Electron's finish()).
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

struct Job {
    id: u64,
    cancel: Arc<AtomicBool>,
}

pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[derive(Default)]
pub struct DiskScan {
    current: Mutex<Option<Job>>,
    next_id: Mutex<u64>,
    /// Folders of the finished scans (every disk is on screen at once): the only places
    /// items can be looked at or trashed from.
    roots: Mutex<Vec<String>>,
}

/// Arguments for `rog_monitor.disk_trash`, or the reason to refuse before spawning it.
pub fn trash_args(input: &Value, root: Option<&str>) -> Result<Vec<String>, &'static str> {
    let target = if input.is_object() { &input["path"] } else { input };
    let Some(p) = target.as_str().filter(|s| !s.is_empty()) else { return Err("invalid_path") };
    if p.len() > MAX_PATH_LENGTH || p.contains('\0') {
        return Err("invalid_path");
    }
    let Some(root) = root else { return Err("no_scan") };
    Ok(vec!["--root".into(), root.to_string(), "--path".into(), p.to_string()])
}

/// The deepest scanned folder that holds `p`, if any.
fn root_of<'a>(roots: &'a [String], p: &str) -> Option<&'a str> {
    let path = Path::new(p);
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return None;
    }
    roots
        .iter()
        .filter(|r| path.starts_with(r) && path != Path::new(r))
        .max_by_key(|r| r.len())
        .map(String::as_str)
}

/// Which of these paths, inside a scanned folder, are gone. lstat only: "no access" is not "missing".
fn check_paths(input: &Value, roots: &[String]) -> Value {
    let Some(paths) = input["paths"].as_array() else { return json!({"ok": false, "reason": "invalid_path"}) };
    if roots.is_empty() {
        return json!({"ok": false, "reason": "no_scan"});
    }
    let gone = |p: &&str| {
        std::fs::symlink_metadata(p).is_err_and(|e| {
            // 20 = ENOTDIR: a folder above it became a file
            e.kind() == std::io::ErrorKind::NotFound || (cfg!(unix) && e.raw_os_error() == Some(20))
        })
    };
    let missing: Vec<&str> = paths
        .iter()
        .take(300)
        .filter_map(Value::as_str)
        .filter(|p| p.len() <= MAX_PATH_LENGTH && !p.contains('\0') && root_of(roots, p).is_some())
        .filter(gone)
        .collect();
    json!({"ok": true, "missing": missing})
}

impl DiskScan {
    pub fn start(self: &Arc<Self>, _ctx: &Ctx, input: &Value, emit: Emit) -> Value {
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
        let cancel = Arc::new(AtomicBool::new(false));
        *cur = Some(Job { id, cancel: cancel.clone() });
        drop(cur);

        let me = self.clone();
        let root = path.clone();
        let spawned = std::thread::Builder::new().name("disk-scan".into()).spawn(move || {
            crate::disk_scan::lower_priority();
            let progress_emit = emit.clone();
            let progress = move |m: Value| progress_emit("disk-usage-progress", clean_progress(&m, id));
            let outcome = Scanner::new(Limits::default(), cancel.clone(), Some(&progress)).scan(&root);
            let cancelled = cancel.load(Ordering::Relaxed);
            let payload = match outcome {
                Ok(result) => {
                    if let Some(r) = result["root"].as_str() {
                        let mut roots = me.roots.lock().unwrap();
                        if !roots.iter().any(|known| known == r) {
                            roots.push(r.to_string());
                        }
                    }
                    done_payload(id, cancelled, Some(result), None, "", None)
                }
                Err(e) => done_payload(id, cancelled, None, Some(json!({"reason": e.reason, "err": e.err})), "", None),
            };
            {
                let mut cur = me.current.lock().unwrap();
                if cur.as_ref().map(|j| j.id) == Some(id) {
                    *cur = None;
                }
            }
            emit("disk-usage-done", payload);
        });
        if let Err(e) = spawned {
            *self.current.lock().unwrap() = None;
            return json!({"ok": false, "reason": "spawn_failed", "err": e.to_string()});
        }
        json!({"ok": true, "id": id, "path": path.to_string_lossy()})
    }

    /// The walk stops at its next check and still sends the partial tree.
    pub fn cancel(self: &Arc<Self>) -> Value {
        let cur = self.current.lock().unwrap();
        let Some(job) = cur.as_ref() else { return json!({"ok": false, "reason": "idle"}) };
        job.cancel.store(true, Ordering::Relaxed);
        json!({"ok": true, "id": job.id})
    }

    /// The scanned folder that holds the path of a trash or reveal request.
    pub fn root_for(&self, input: &Value) -> Option<String> {
        let target = if input.is_object() { &input["path"] } else { input };
        root_of(&self.roots.lock().unwrap(), target.as_str()?).map(str::to_string)
    }

    pub fn check(&self, input: &Value) -> Value {
        let roots = self.roots.lock().unwrap().clone();
        check_paths(input, &roots)
    }

    /// On app exit: the scan stops reading the disk.
    pub fn kill_now(&self) {
        if let Some(j) = self.current.lock().unwrap().as_ref() {
            j.cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trash_needs_a_path_and_a_finished_scan() {
        assert_eq!(trash_args(&json!({"path": ""}), Some("/home/u")), Err("invalid_path"));
        assert_eq!(trash_args(&json!({"path": 3}), Some("/home/u")), Err("invalid_path"));
        assert_eq!(trash_args(&json!({"path": "/home/u/a\0b"}), Some("/home/u")), Err("invalid_path"));
        assert_eq!(trash_args(&json!({"path": "/home/u/a"}), None), Err("no_scan"));
        assert_eq!(trash_args(&json!({"path": "/home/u/a"}), Some("/home/u")).unwrap(), vec!["--root", "/home/u", "--path", "/home/u/a"]);
        assert!(trash_args(&json!("/home/u/a"), Some("/home/u")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn check_looks_only_inside_the_scanned_folders() {
        let dir = std::env::temp_dir().join(format!("rog-du-check-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("here"), "x").unwrap();
        let root = dir.to_string_lossy().into_owned();
        let at = |name: &str| format!("{root}/{name}");
        let asked = json!({"paths": [at("here"), at("gone"), at("here/below"), at("../gone"), "/elsewhere/gone", 5]});
        let reply = check_paths(&asked, std::slice::from_ref(&root));
        assert_eq!(reply["missing"], json!([at("gone"), at("here/below")]));
        assert_eq!(check_paths(&asked, &[])["ok"], false);
        assert_eq!(check_paths(&json!({"paths": "x"}), std::slice::from_ref(&root))["ok"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn virtual_roots() {
        assert!(is_virtual("/proc"));
        assert!(is_virtual("/sys/class"));
        assert!(!is_virtual("/process"));
        assert!(!is_virtual("/home"));
        assert!(is_virtual("/run/user/1000"));
        assert!(!is_virtual("/run/media"));
        assert!(!is_virtual("/run/media/me/Data"));
        assert!(is_virtual("/run/mediaX"));
    }

    #[test]
    fn validate() {
        assert_eq!(validate_scan_path(&json!(null)), Err("invalid_path"));
        assert_eq!(validate_scan_path(&json!("")), Err("invalid_path"));
        assert_eq!(validate_scan_path(&json!("a\0b")), Err("invalid_path"));
        assert_eq!(validate_scan_path(&json!("relativa/x")), Err("not_absolute"));
        #[cfg(unix)]
        assert_eq!(validate_scan_path(&json!("/no/existe/rog-xyz")), Err("missing"));
        #[cfg(target_os = "linux")]
        assert_eq!(validate_scan_path(&json!("/proc")), Err("virtual_fs"));
        let dir = std::env::temp_dir().join(format!("rog-du-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("f.txt"), "x").unwrap();
        assert_eq!(validate_scan_path(&json!(dir.join("f.txt").to_string_lossy())), Err("not_directory"));
        #[cfg(unix)]
        {
            let dotted = format!("{}/sub/..", dir.to_string_lossy());
            assert_eq!(validate_scan_path(&json!(dotted)).unwrap(), std::fs::canonicalize(&dir).unwrap());
        }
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
