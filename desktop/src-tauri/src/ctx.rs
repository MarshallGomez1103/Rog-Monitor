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

/// Root of the repo/resources: ROG_REPO > packaged resources > development tree.
pub fn resolve_repo(resource_dir: Option<PathBuf>) -> PathBuf {
    if let Ok(p) = std::env::var("ROG_REPO") {
        let p = PathBuf::from(p);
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
