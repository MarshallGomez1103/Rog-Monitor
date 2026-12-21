//! Paths, environment and app version (equivalent to the header of desktop/main.js).
//!
//! In development the repo root is `desktop/src-tauri/../..`. Packaged (AppImage/deb/rpm),
//! the Python core, the scripts and VERSION travel as Tauri resources. `ROG_REPO` lets you
//! point to another copy of the repo without recompiling.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::privb;

/// User directories: they are APPENDED to the end of PATH, never at the start (a
/// planted ~/.local/bin/git or /python3 must not win over /usr/bin).
#[cfg(unix)]
fn user_path_dirs(home: &Path) -> Vec<String> {
    vec![
        home.join(".local/bin").to_string_lossy().into_owned(),
        home.join(".linuxbrew/bin").to_string_lossy().into_owned(),
        home.join(".linuxbrew/sbin").to_string_lossy().into_owned(),
        "/home/linuxbrew/.linuxbrew/bin".into(),
        "/home/linuxbrew/.linuxbrew/sbin".into(),
    ]
}

#[derive(Clone, Debug)]
pub struct Ctx {
    pub repo: PathBuf,
    pub python: String,
    pub home: PathBuf,
    pub version: String,
    /// Environment for unprivileged processes (PATH with the system first).
    pub app_env: HashMap<String, String>,
    /// Same as app_env + PYTHONPATH=<repo>/src.
    pub py_env: HashMap<String, String>,
    /// Environment for pkexec: the app environment with PATH set to the system directories
    /// (pkexec cleans the environment anyway).
    pub priv_env: HashMap<String, String>,
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
}

fn has_core(dir: &Path) -> bool {
    dir.join("src/rog_monitor/__init__.py").is_file()
}

fn resolve_repo_with(env_val: Option<PathBuf>, resource_dir: Option<PathBuf>) -> PathBuf {
    if let Some(p) = env_val {
        if has_core(&p) {
            return p;
        }
    }
    if let Some(r) = resource_dir {
        if has_core(&r) {
            return r;
        }
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    dev.canonicalize().unwrap_or(dev)
}

/// Root of the repo/resources: ROG_REPO > packaged resources > development tree.
pub fn resolve_repo(resource_dir: Option<PathBuf>) -> PathBuf {
    resolve_repo_with(std::env::var("ROG_REPO").ok().map(PathBuf::from), resource_dir)
}

pub fn read_version(repo: &Path) -> String {
    match std::fs::read_to_string(repo.join("VERSION")) {
        Ok(v) if !v.trim().is_empty() => v.trim().to_string(),
        _ => "0.0.0-dev".to_string(),
    }
}

impl Ctx {
    pub fn new(resource_dir: Option<PathBuf>) -> Self {
        let repo = resolve_repo(resource_dir);
        #[cfg(unix)]
        let (home, python, app_env, config_dir, data_dir) = {
            let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
            let venv = repo.join(".venv/bin/python");
            let python = if venv.exists() { venv.to_string_lossy().into_owned() } else { "python3".to_string() };
            let mut app_env: HashMap<String, String> = std::env::vars().collect();
            let path = privb::build_path(app_env.get("PATH").map(String::as_str).unwrap_or(""), &user_path_dirs(&home));
            app_env.insert("PATH".into(), path);
            let (config_dir, data_dir) = (home.join(".config/rog-monitor"), home.join(".local/share/rog-monitor"));
            (home, python, app_env, config_dir, data_dir)
        };
        // Windows: the PATH stays as it is (`;`-separated), Python is the repo's venv or the
        // `python` on PATH, and the folders are the ones rog_monitor.config uses there
        // (%APPDATA% and %LOCALAPPDATA%).
        #[cfg(windows)]
        let (home, python, app_env, config_dir, data_dir) = {
            let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
            let home = var("USERPROFILE").unwrap_or_else(|| PathBuf::from("C:\\"));
            let venv = repo.join(".venv").join("Scripts").join("python.exe");
            let python = if venv.exists() { venv.to_string_lossy().into_owned() } else { "python".to_string() };
            let app_env: HashMap<String, String> = std::env::vars().collect();
            let config_dir = var("APPDATA").unwrap_or_else(|| home.join("AppData").join("Roaming")).join("rog-monitor");
            let data_dir = var("LOCALAPPDATA").unwrap_or_else(|| home.join("AppData").join("Local")).join("rog-monitor");
            (home, python, app_env, config_dir, data_dir)
        };
        let mut py_env = app_env.clone();
        py_env.insert("PYTHONPATH".into(), repo.join("src").to_string_lossy().into_owned());
        // Python without block buffering on the stream: each line arrives at once.
        py_env.insert("PYTHONUNBUFFERED".into(), "1".into());
        let mut priv_env: HashMap<String, String> = std::env::vars().collect();
        priv_env.insert("PATH".into(), privb::SYSTEM_PATH.join(":"));

        Ctx { version: read_version(&repo), config_dir, data_dir, repo, python, home, app_env, py_env, priv_env }
    }

    pub fn config_json(&self) -> PathBuf {
        self.config_dir.join("config.json")
    }
    pub fn error_log(&self) -> PathBuf {
        self.data_dir.join("errors.jsonl")
    }
    pub fn last_issue_report(&self) -> PathBuf {
        self.data_dir.join("last-issue-report.txt")
    }
    pub fn fan_curves_json(&self) -> PathBuf {
        self.config_dir.join("fan-curves.json")
    }
    pub fn mangohud_conf(&self) -> PathBuf {
        self.home.join(".config/MangoHud/MangoHud.conf")
    }
    pub fn fps_log_dir(&self) -> PathBuf {
        self.data_dir.join("mangohud-logs")
    }
    pub fn autostart_desktop(&self) -> PathBuf {
        self.home.join(".config/autostart/rog-monitor.desktop")
    }
    pub fn documents_dir(&self) -> PathBuf {
        let docs = self.home.join("Documents");
        if docs.is_dir() {
            docs
        } else {
            self.home.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TmpDir(PathBuf);
    impl TmpDir {
        fn new() -> Self {
            static N: AtomicU64 = AtomicU64::new(0);
            let p = std::env::temp_dir().join(format!("rog-ctx-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
            std::fs::create_dir_all(&p).unwrap();
            TmpDir(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TmpDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn make_core(dir: &Path) {
        let init = dir.join("src/rog_monitor/__init__.py");
        std::fs::create_dir_all(init.parent().unwrap()).unwrap();
        std::fs::write(init, "").unwrap();
    }

    #[test]
    fn has_core_checks_init_file() {
        let d = TmpDir::new();
        assert!(!has_core(d.path()));
        std::fs::create_dir_all(d.path().join("src/rog_monitor/__init__.py")).unwrap();
        assert!(!has_core(d.path()));
        std::fs::remove_dir(d.path().join("src/rog_monitor/__init__.py")).unwrap();
        make_core(d.path());
        assert!(has_core(d.path()));
    }

    #[test]
    fn read_version_handles_present_blank_and_missing() {
        let d = TmpDir::new();
        assert_eq!(read_version(d.path()), "0.0.0-dev");
        std::fs::write(d.path().join("VERSION"), "").unwrap();
        assert_eq!(read_version(d.path()), "0.0.0-dev");
        std::fs::write(d.path().join("VERSION"), "  \n\t ").unwrap();
        assert_eq!(read_version(d.path()), "0.0.0-dev");
        std::fs::write(d.path().join("VERSION"), "  24.0.1\n").unwrap();
        assert_eq!(read_version(d.path()), "24.0.1");
    }

    #[test]
    fn resolve_repo_with_precedence() {
        let env_dir = TmpDir::new();
        let res_dir = TmpDir::new();
        let bad_dir = TmpDir::new();
        make_core(env_dir.path());
        make_core(res_dir.path());

        assert_eq!(resolve_repo_with(Some(env_dir.path().to_path_buf()), Some(res_dir.path().to_path_buf())), env_dir.path());
        assert_eq!(resolve_repo_with(Some(bad_dir.path().to_path_buf()), Some(res_dir.path().to_path_buf())), res_dir.path());
        let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let expected = dev.canonicalize().unwrap_or(dev);
        assert_eq!(resolve_repo_with(Some(bad_dir.path().to_path_buf()), None), expected);
        assert_eq!(resolve_repo_with(None, None), expected);
    }

    #[test]
    fn ctx_path_accessors() {
        let d = TmpDir::new();
        let home = d.path().join("home");
        let cfg = d.path().join("cfg");
        let data = d.path().join("data");
        std::fs::create_dir_all(&home).unwrap();
        let ctx = Ctx {
            repo: d.path().join("repo"),
            python: "python3".into(),
            home: home.clone(),
            version: "1.0.0".into(),
            app_env: HashMap::new(),
            py_env: HashMap::new(),
            priv_env: HashMap::new(),
            config_dir: cfg.clone(),
            data_dir: data.clone(),
        };
        assert_eq!(ctx.config_json(), cfg.join("config.json"));
        assert_eq!(ctx.error_log(), data.join("errors.jsonl"));
        assert_eq!(ctx.last_issue_report(), data.join("last-issue-report.txt"));
        assert_eq!(ctx.fan_curves_json(), cfg.join("fan-curves.json"));
        assert_eq!(ctx.mangohud_conf(), home.join(".config/MangoHud/MangoHud.conf"));
        assert_eq!(ctx.fps_log_dir(), data.join("mangohud-logs"));
        assert_eq!(ctx.autostart_desktop(), home.join(".config/autostart/rog-monitor.desktop"));
        assert_eq!(ctx.documents_dir(), home);
        let docs = home.join("Documents");
        std::fs::create_dir_all(&docs).unwrap();
        assert_eq!(ctx.documents_dir(), docs);
    }
}
