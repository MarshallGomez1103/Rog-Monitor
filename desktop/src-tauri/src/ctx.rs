//! Rutas, entorno y versión de la app (equivale a la cabecera de desktop/main.js).
//!
//! En desarrollo la raíz del repo es `desktop/src-tauri/../..`. Empaquetada (AppImage/deb/rpm),
//! el núcleo Python, los scripts y VERSION viajan como recursos de Tauri. `ROG_REPO` permite
//! apuntar a otra copia del repo sin recompilar.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::privb;

/// Directorios del usuario: se AÑADEN al final del PATH, nunca al principio (un
/// ~/.local/bin/git o /python3 plantado no debe ganar a /usr/bin).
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
    /// Entorno para procesos sin privilegios (PATH con el sistema primero).
    pub app_env: HashMap<String, String>,
    /// Igual que app_env + PYTHONPATH=<repo>/src.
    pub py_env: HashMap<String, String>,
    /// Entorno para pkexec: solo el PATH del sistema.
    pub priv_env: HashMap<String, String>,
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
}

fn has_core(dir: &Path) -> bool {
    dir.join("src/rog_monitor/__init__.py").is_file()
}

/// Raíz del repo/recursos: ROG_REPO > recursos empaquetados > árbol de desarrollo.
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
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
        let venv = repo.join(".venv/bin/python");
        let python = if venv.exists() { venv.to_string_lossy().into_owned() } else { "python3".to_string() };

        let mut app_env: HashMap<String, String> = std::env::vars().collect();
        let path = privb::build_path(app_env.get("PATH").map(String::as_str).unwrap_or(""), &user_path_dirs(&home));
        app_env.insert("PATH".into(), path);
        let mut py_env = app_env.clone();
        py_env.insert("PYTHONPATH".into(), repo.join("src").to_string_lossy().into_owned());
        // Python sin buffer de bloque en el stream: cada línea llega al instante.
        py_env.insert("PYTHONUNBUFFERED".into(), "1".into());
        let mut priv_env: HashMap<String, String> = std::env::vars().collect();
        priv_env.insert("PATH".into(), privb::SYSTEM_PATH.join(":"));

        Ctx {
            version: read_version(&repo),
            config_dir: home.join(".config/rog-monitor"),
            data_dir: home.join(".local/share/rog-monitor"),
            repo,
            python,
            home,
            app_env,
            py_env,
            priv_env,
        }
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
