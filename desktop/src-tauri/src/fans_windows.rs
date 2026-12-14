//! Windows build only: the fan channels have nothing to drive there (the curves go to the ASUS
//! firmware through a Linux root service), so every channel answers "not available on
//! Windows". The Linux module, fans.rs, is not compiled on Windows and is not changed.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::js::{self, JsError};
use crate::util::RunOut;

pub type Reply = Result<Value, JsError>;

#[derive(Clone, Debug)]
pub struct FanEnv {
    pub store: PathBuf,
    pub sync_script: PathBuf,
    pub hwmon: PathBuf,
    pub env: HashMap<String, String>,
}

#[derive(Clone, Debug)]
pub enum PrivOut {
    Helper { err: String, needs_install: bool },
    Ran(RunOut),
}

impl PrivOut {
    pub fn ok(&self) -> bool {
        matches!(self, PrivOut::Ran(r) if r.ok)
    }
    pub fn err(&self) -> &str {
        match self {
            PrivOut::Helper { err, .. } => err,
            PrivOut::Ran(r) => &r.err,
        }
    }
    pub fn out(&self) -> &str {
        match self {
            PrivOut::Helper { .. } => "",
            PrivOut::Ran(r) => &r.out,
        }
    }
    pub fn to_json(&self) -> Value {
        match self {
            PrivOut::Helper { err, needs_install } => json!({"ok": false, "out": "", "err": err, "needsInstall": needs_install}),
            PrivOut::Ran(r) => r.to_json(),
        }
    }
}

pub fn js_round(x: f64) -> f64 {
    js::round(x)
}

pub fn with_store<R>(_path: &Path, f: impl FnOnce() -> R) -> R {
    f()
}

pub fn destructure<'a>(payload: Option<&'a Value>, first: &str) -> Result<Option<&'a Map<String, Value>>, JsError> {
    match payload {
        None => Err(JsError::type_error(format!("Cannot destructure property '{first}' of 'undefined' as it is undefined."))),
        Some(Value::Null) => Err(JsError::type_error(format!("Cannot destructure property '{first}' of 'object null' as it is null."))),
        Some(Value::Object(m)) => Ok(Some(m)),
        Some(_) => Ok(None),
    }
}

fn unavailable() -> Reply {
    Ok(json!({"ok": false, "err": "Fan control is not available on Windows"}))
}

pub fn get_fan_config(_env: &FanEnv, _profile: Option<&Value>) -> Reply {
    unavailable()
}

pub async fn set_fan_config<F, Fut>(_env: &FanEnv, _payload: Option<&Value>, _run_priv: F) -> Reply
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    unavailable()
}

pub async fn set_fan_config_multi<F, Fut>(_env: &FanEnv, _payload: Option<&Value>, _run_priv: F) -> Reply
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    unavailable()
}

pub fn get_gaming_cap(_env: &FanEnv) -> Reply {
    unavailable()
}

pub fn set_gaming_cap(_env: &FanEnv, _rpm: Option<&Value>) -> Reply {
    unavailable()
}

pub async fn fan_benchmark<F, Fut>(_env: &FanEnv, _run_priv: F) -> Reply
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    unavailable()
}
