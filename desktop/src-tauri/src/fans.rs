//! Fan channels of the Tauri shell: a line-by-line port of the desktop/main.js handlers
//! (get/set-fan-config, set-fan-config-multi, gaming cap and calibration).
//!
//! No rule changes: same keys in fan-curves.json, same limits and the same single pkexec
//! (rog-ctl.sh fans-restart / calibrate-fans.sh). The root service is still the one that writes
//! to the hardware. Every value goes through the JavaScript semantics of main.js (see js.rs):
//! `+x` coercion, `String(x)`, truthiness, key order and `JSON.stringify(store, null, 2) + "\n"`,
//! so the file and the replies are byte-for-byte what Electron produces.
//!
//! Deliberate differences, all safer than Electron and invisible in normal use:
//! - the fan-curves.json read-modify-write is serialized per path (Electron gets this for free
//!   from its single JS thread) and every write uses its own temporary file;
//! - a `--defaults` script that ignores SIGTERM after its 10 s deadline gets SIGKILL after a
//!   grace period instead of blocking forever (spawnSync would wait);
//! - a profile key that is an array index far past the end of a `profiles` array (not a shape
//!   the app writes) is ignored instead of padding the file with up to 4 billion nulls;
//! - a calibration label `__proto__` is left out of the result, as in Electron, but the
//!   prototype side effects it has in JavaScript are not reproduced.

use std::collections::HashMap;
use std::future::Future;
use std::io::Read;
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::js::{self, JsError};
use crate::util::{node_fs_error, write_atomic_steps, RunOut};

/// Resolved value of a channel, or the exception the Electron handler throws (the renderer then
/// sees a rejected promise).
pub type Reply = Result<Value, JsError>;

/// Where the fan channels read and write.
#[derive(Clone, Debug)]
pub struct FanEnv {
    /// ~/.config/rog-monitor/fan-curves.json
    pub store: PathBuf,
    /// $ROG_SCRIPTS_DIR (or the repo)/scripts/rog-profile-sync.sh, run without root for --defaults.
    pub sync_script: PathBuf,
    /// /sys/class/hwmon
    pub hwmon: PathBuf,
    /// Environment of unprivileged processes (APP_ENV).
    pub env: HashMap<String, String>,
}

/// Result of `runPriv` in main.js.
#[derive(Clone, Debug)]
pub enum PrivOut {
    /// The helper could not be used: `{ ok: false, out: '', err, needsInstall }`.
    Helper { err: String, needs_install: bool },
    /// pkexec ran: `{ ok, out, err }` from `run()`.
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

// ---- JS helpers kept for the other channels that mirror main.js arithmetic ----

/// `+v` of JavaScript for the types that arrive over IPC.
pub fn js_number(v: Option<&Value>) -> f64 {
    js::to_number(v)
}

/// `Math.round` of JavaScript.
pub fn js_round(x: f64) -> f64 {
    js::round(x)
}

// ---- one lock per store path ----

/// Runs `f` while holding the lock of `path`: fan-curves.json read-modify-write cycles never
/// interleave (Electron runs them on one JS thread; Tauri runs commands in parallel).
pub fn with_store<R>(path: &Path, f: impl FnOnce() -> R) -> R {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let lock = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner()).entry(path.to_path_buf()).or_default().clone();
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

// ---- the store as main.js sees it: `JSON.parse(text) || {}` ----

/// What `readCurvesStore()` returns. Arrays and primitives are kept as they are, because that
/// is what Electron writes back; properties set on an array live only for the current call.
#[derive(Clone, Debug, PartialEq)]
pub enum Store {
    Obj(Map<String, Value>),
    Arr(Vec<Value>, Map<String, Value>),
    Prim(Value),
}

impl Store {
    pub fn read(file: &Path) -> Store {
        match std::fs::read(file).ok().and_then(|b| js::parse(&b)) {
            Some(v) if js::truthy(Some(&v)) => match v {
                Value::Object(m) => Store::Obj(m),
                Value::Array(a) => Store::Arr(a, Map::new()),
                other => Store::Prim(other),
            },
            _ => Store::Obj(Map::new()),
        }
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Store::Obj(m) | Store::Arr(_, m) => m.get(key),
            Store::Prim(_) => None,
        }
    }

    fn get_mut(&mut self, key: &str) -> Option<&mut Value> {
        match self {
            Store::Obj(m) | Store::Arr(_, m) => m.get_mut(key),
            Store::Prim(_) => None,
        }
    }

    /// `store[key] = v` (ignored on a primitive, as in sloppy-mode JavaScript).
    pub fn set(&mut self, key: &str, v: Value) {
        if let Store::Obj(m) | Store::Arr(_, m) = self {
            m.insert(key.into(), v);
        }
    }

    /// `delete store[key]` (keeps the order of the other keys).
    pub fn delete(&mut self, key: &str) {
        if let Store::Obj(m) | Store::Arr(_, m) = self {
            m.shift_remove(key);
        }
    }

    /// What `JSON.stringify(store)` serializes.
    pub fn to_value(&self) -> Value {
        match self {
            Store::Obj(m) => Value::Object(m.clone()),
            Store::Arr(a, _) => Value::Array(a.clone()),
            Store::Prim(v) => v.clone(),
        }
    }
}

/// `mkdirSync(dirname, { recursive: true })` + `writeAtomic(file, JSON.stringify(store, null, 2) + '\n')`.
/// The error is Node's message (`ENOTDIR: not a directory, mkdir '…'`).
pub fn write_store(file: &Path, store: &Store) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| node_fs_error(&e, "mkdir", Some(dir), None))?;
    }
    let mut text = js::stringify_pretty(&js::normalize(store.to_value()));
    text.push('\n');
    write_atomic_steps(file, text.as_bytes(), None).map_err(|e| e.node_message(file))
}

/// Largest index a `profiles` array is grown to (see the module notes).
const MAX_ARRAY_GROWTH: u32 = 100_000;

/// `target[key] = v` in sloppy-mode JavaScript, for the value kinds JSON can hold.
fn set_prop(target: &mut Value, key: &str, v: Value) -> Result<(), JsError> {
    match target {
        // `obj.__proto__ = {...}` changes the prototype: no own key appears.
        Value::Object(m) if key == "__proto__" && !m.contains_key(key) => {}
        Value::Object(m) => {
            m.insert(key.into(), v);
        }
        Value::Array(a) if key == "length" => {
            let n = js::to_number(Some(&v));
            if !(n >= 0.0 && n.fract() == 0.0 && n < 4_294_967_296.0) {
                return Err(JsError { name: "RangeError".into(), message: "Invalid array length".into() });
            }
            a.truncate(n as usize);
        }
        Value::Array(a) => match js::array_index(key) {
            Some(i) if (i as usize) < a.len() => a[i as usize] = v,
            Some(i) if i <= MAX_ARRAY_GROWTH => {
                a.resize(i as usize, Value::Null);
                a.push(v);
            }
            // non-index properties of an array are not serialized
            _ => {}
        },
        // primitives silently ignore new properties
        _ => {}
    }
    Ok(())
}

/// `store.profiles = store.profiles || {}`.
fn ensure_profiles(store: &mut Store) {
    if !js::truthy(store.get("profiles")) {
        store.set("profiles", json!({}));
    }
}

/// `store.profiles[profile] = entry`.
fn assign_profile(store: &mut Store, key: &str, entry: Value) -> Result<(), JsError> {
    match store.get_mut("profiles") {
        Some(target) => set_prop(target, key, entry),
        None => Err(JsError::type_error(format!("Cannot set properties of undefined (setting '{key}')"))),
    }
}

/// Own property of a JSON value: `v[key]` where it can differ from `undefined` for our keys.
fn own<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    match v {
        Some(Value::Object(m)) => m.get(key),
        _ => None,
    }
}

/// `Object.keys(v).length` for a value that is not null/undefined.
fn key_count(v: &Value) -> usize {
    match v {
        Value::Object(m) => m.len(),
        Value::Array(a) => a.len(),
        Value::String(s) => s.encode_utf16().count(),
        _ => 0,
    }
}

/// `const { <first>, … } = payload`: throws on undefined and null like V8.
fn destructure<'a>(payload: Option<&'a Value>, first: &str) -> Result<Option<&'a Map<String, Value>>, JsError> {
    match payload {
        None => Err(JsError::type_error(format!("Cannot destructure property '{first}' of 'undefined' as it is undefined."))),
        Some(Value::Null) => Err(JsError::type_error(format!("Cannot destructure property '{first}' of 'object null' as it is null."))),
        Some(Value::Object(m)) => Ok(Some(m)),
        // strings, numbers, booleans and arrays have none of these properties
        Some(_) => Ok(None),
    }
}

fn field<'a>(m: Option<&'a Map<String, Value>>, key: &str) -> Option<&'a Value> {
    m.and_then(|m| m.get(key))
}

fn fail(msg: impl Into<String>) -> Value {
    json!({"ok": false, "err": msg.into()})
}

// ---- detection and defaults ----

/// JSON key per hwmon fan index (same as fan_key() in the sync script).
pub fn fan_key_for_index(i: usize) -> String {
    match i {
        1 => "cpu".into(),
        2 => "gpu".into(),
        3 => "mid".into(),
        _ => format!("fan{i}"),
    }
}

/// How many fans the curve hwmon has; if it cannot be read, the classic trio.
/// readdirSync lists names in byte order (libuv sorts them), and so does this.
pub fn detect_fan_keys(hwmon_root: &Path) -> Vec<String> {
    if let Ok(rd) = std::fs::read_dir(hwmon_root) {
        let mut devs: Vec<_> = rd.flatten().map(|e| e.file_name()).collect();
        devs.sort();
        for dev in devs {
            let dir = hwmon_root.join(dev);
            let Ok(raw) = std::fs::read(dir.join("name")) else { continue };
            if js::trim(&String::from_utf8_lossy(&raw)) != "asus_custom_fan_curve" {
                continue;
            }
            let keys: Vec<String> = (1..=6).filter(|i| dir.join(format!("pwm{i}_auto_point1_pwm")).exists()).map(fan_key_for_index).collect();
            if !keys.is_empty() {
                return keys;
            }
        }
    }
    vec!["cpu".into(), "gpu".into(), "mid".into()]
}

/// spawnSync's limits for `--defaults`: 10 s deadline and 1 MiB per pipe.
pub const DEFAULTS_TIMEOUT_MS: u64 = 10_000;
const SPAWN_SYNC_MAX_BUFFER: usize = 1024 * 1024;

/// `scriptDefaults(profile)`: the script's built-in curves (`--defaults` runs without root),
/// with spawnSync's behaviour: 10 s deadline then SIGTERM, 1 MiB per pipe, the profile passed
/// as `${profile}`. A string profile with a NUL byte throws like Node.
pub fn script_defaults(sync_script: &Path, profile: Option<&Value>, env: &HashMap<String, String>) -> Result<Option<Value>, JsError> {
    script_defaults_with_timeout(sync_script, profile, env, DEFAULTS_TIMEOUT_MS)
}

pub fn script_defaults_with_timeout(
    sync_script: &Path,
    profile: Option<&Value>,
    env: &HashMap<String, String>,
    timeout_ms: u64,
) -> Result<Option<Value>, JsError> {
    if !sync_script.exists() {
        return Ok(None);
    }
    let arg = match profile {
        Some(Value::String(s)) if s.contains('\0') => {
            let mut shown = js::inspect_string(s);
            if shown.chars().count() > 128 {
                shown = format!("{}...", shown.chars().take(128).collect::<String>());
            }
            return Err(JsError {
                name: "TypeError [ERR_INVALID_ARG_VALUE]".into(),
                message: format!("The argument 'args[2]' must be a string without null bytes. Received {shown}"),
            });
        }
        // other values are coerced; the C side stops at a NUL
        other => js::to_string(other).split('\0').next().unwrap_or_default().to_string(),
    };
    let args = [sync_script.as_os_str().to_os_string(), "--defaults".into(), arg.into()];
    let Some((status, stdout)) = spawn_sync("bash", &args, env, timeout_ms) else {
        return Ok(None);
    };
    if status != Some(0) || stdout.is_empty() {
        return Ok(None);
    }
    let Some(curves) = js::parse(&stdout) else { return Ok(None) };
    // Object.keys(curves).length ? curves : null  (Object.keys(null) throws -> null)
    Ok(match &curves {
        Value::Null => None,
        v if key_count(v) > 0 => Some(curves),
        _ => None,
    })
}

trait ReadFd: Read {
    fn fd(&self) -> i32;
}

impl<T: Read + AsRawFd> ReadFd for T {
    fn fd(&self) -> i32 {
        self.as_raw_fd()
    }
}

/// A minimal spawnSync: returns (exit code, stdout), or None when the process could not start
/// or a pipe went over maxBuffer. On the deadline our ends of the pipes are closed and the child
/// gets SIGTERM; the code is then whatever the child exits with (None when killed by a signal).
fn spawn_sync(cmd: &str, args: &[std::ffi::OsString], env: &HashMap<String, String>, timeout_ms: u64) -> Option<(Option<i32>, Vec<u8>)> {
    let mut child =
        std::process::Command::new(cmd).args(args).env_clear().envs(env).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    drop(child.stdin.take()); // spawnSync without input: the child's stdin is an empty pipe
    let mut pipes: [Option<Box<dyn ReadFd>>; 2] =
        [child.stdout.take().map(|p| Box::new(p) as Box<dyn ReadFd>), child.stderr.take().map(|p| Box::new(p) as Box<dyn ReadFd>)];
    let mut bufs: [Vec<u8>; 2] = [Vec::new(), Vec::new()];
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut exit: Option<std::process::ExitStatus> = None;
    let mut overflow = false;
    loop {
        if exit.is_none() {
            exit = child.try_wait().ok().flatten();
        }
        if exit.is_some() && pipes.iter().all(Option::is_none) {
            break;
        }
        let now = Instant::now();
        if now >= deadline || overflow {
            break;
        }
        let wait_ms = (deadline - now).as_millis().min(50) as i32;
        let mut fds: Vec<libc::pollfd> = pipes.iter().flatten().map(|p| libc::pollfd { fd: p.fd(), events: libc::POLLIN, revents: 0 }).collect();
        if fds.is_empty() {
            std::thread::sleep(Duration::from_millis(wait_ms as u64));
            continue;
        }
        // SAFETY: fds is a valid, exclusively borrowed array of pollfd for the whole call.
        let n = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, wait_ms) };
        if n <= 0 {
            continue;
        }
        for (i, slot) in pipes.iter_mut().enumerate() {
            let Some(p) = slot else { continue };
            if !fds.iter().any(|f| f.fd == p.fd() && f.revents != 0) {
                continue;
            }
            let mut chunk = [0u8; 8192];
            match p.read(&mut chunk) {
                Ok(0) | Err(_) => *slot = None,
                Ok(k) => {
                    bufs[i].extend_from_slice(&chunk[..k]);
                    overflow |= bufs[i].len() > SPAWN_SYNC_MAX_BUFFER;
                }
            }
        }
    }
    drop(pipes);
    if exit.is_none() {
        // SAFETY: plain kill(2) on our own child, which has not been reaped yet.
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        let grace = Instant::now() + Duration::from_millis(crate::util::KILL_GRACE_MS);
        while exit.is_none() && Instant::now() < grace {
            exit = child.try_wait().ok().flatten();
            if exit.is_none() {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        if exit.is_none() {
            let _ = child.kill();
            exit = child.wait().ok();
        }
    }
    if overflow {
        return None;
    }
    let [out, _err] = bufs;
    Some((exit.and_then(|s| s.code()), out))
}

// ---- channels ----

/// get-fan-config. Blocking (runs the `--defaults` script, up to 10 s like spawnSync).
pub fn get_fan_config(env: &FanEnv, profile: Option<&Value>) -> Reply {
    let profile = profile.cloned().map(js::normalize);
    let profile = profile.as_ref();
    let store = with_store(&env.store, || Store::read(&env.store));
    let key = js::to_string(profile);
    let profiles = store.get("profiles").filter(|p| js::truthy(Some(p)));
    // (store.profiles && store.profiles[profile]) || {}
    let saved = profiles.and_then(|ps| profile_entry(ps, &key)).filter(|v| js::truthy(Some(v))).unwrap_or_else(|| json!({}));
    let defaults = script_defaults(&env.sync_script, profile, &env.env)?;
    let keys = detect_fan_keys(&env.hwmon);
    let mut curves = Map::new();
    for k in &keys {
        // saved[key] || defaults[key] || defaults.cpu: extra fans (fan4…) default to the cpu curve
        let pick = [own(Some(&saved), k), own(defaults.as_ref(), k), own(defaults.as_ref(), "cpu")].into_iter().flatten().find(|v| js::truthy(Some(v)));
        if let Some(c) = pick {
            curves.insert(k.clone(), c.clone());
        }
    }
    if curves.is_empty() {
        return Ok(fail(format!("No encuentro curvas para \"{key}\" (¿está el repo de scripts?)")));
    }
    let profile_caps: Map<String, Value> = match profiles {
        Some(Value::Object(m)) => m.iter().map(|(name, v)| (name.clone(), cap_or_null(v))).collect(),
        Some(Value::Array(a)) => a.iter().enumerate().map(|(i, v)| (i.to_string(), cap_or_null(v))).collect(),
        Some(Value::String(s)) => (0..s.encode_utf16().count()).map(|i| (i.to_string(), Value::Null)).collect(),
        _ => Map::new(),
    };
    let or_empty = |k: &str| store.get(k).filter(|v| js::truthy(Some(v))).cloned().unwrap_or_else(|| json!({}));
    let mut r = Map::new();
    r.insert("ok".into(), json!(true));
    if let Some(p) = profile {
        r.insert("profile".into(), p.clone());
    }
    r.insert("curves".into(), Value::Object(curves));
    // per-profile cap only: never the global store.cap_rpm (it leaked into every profile)
    r.insert("cap".into(), own(Some(&saved), "cap_rpm").filter(|v| js::truthy(Some(v))).cloned().unwrap_or_else(|| json!({})));
    r.insert("profile_caps".into(), Value::Object(profile_caps));
    r.insert("max_rpm".into(), or_empty("max_rpm"));
    r.insert("calibration".into(), or_empty("calibration"));
    r.insert("source".into(), json!(if key_count(&saved) > 0 { "guardado" } else { "por defecto" }));
    r.insert("path".into(), json!(env.store.to_string_lossy()));
    Ok(js::normalize(Value::Object(r)))
}

/// `profiles[key]` as an own property (inherited ones behave like `{}` here, as `undefined` does).
fn profile_entry(profiles: &Value, key: &str) -> Option<Value> {
    match profiles {
        Value::Object(m) => m.get(key).cloned(),
        Value::Array(a) if key == "length" => Some(json!(a.len())),
        Value::Array(a) => js::array_index(key).and_then(|i| a.get(i as usize)).cloned(),
        Value::String(s) if key == "length" => Some(json!(s.encode_utf16().count())),
        Value::String(s) => js::array_index(key).and_then(|i| {
            let units: Vec<u16> = s.encode_utf16().collect();
            units.get(i as usize).map(|u| json!(String::from_utf16_lossy(&[*u])))
        }),
        _ => None,
    }
}

/// `(value && value.cap_rpm) || null`
fn cap_or_null(v: &Value) -> Value {
    own(Some(v), "cap_rpm").filter(|c| js::truthy(Some(c))).cloned().unwrap_or(Value::Null)
}

/// Caps per fan from capByFan: ≥ 2000 rpm and only fans of the curve.
fn caps_by_fan(curves: &Map<String, Value>, cap_by_fan: Option<&Value>) -> Map<String, Value> {
    let mut caps = Map::new();
    // Object.entries of an array gives index keys, which are never fan names
    if let Some(Value::Object(by)) = cap_by_fan {
        for (fan, raw) in by {
            if !curves.contains_key(fan) {
                continue;
            }
            let v = js::round(js::to_number(Some(raw)));
            if v.is_finite() && v >= 2000.0 {
                caps.insert(fan.clone(), js::num(v));
            }
        }
    }
    caps
}

/// `capByFan && typeof capByFan === 'object'`
fn is_object_like(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Object(_) | Value::Array(_)))
}

/// `{ ...curves }` plus `cap_rpm` when there is at least one cap.
fn with_caps(curves: &Map<String, Value>, caps: Map<String, Value>) -> Value {
    let mut entry = curves.clone();
    if caps.is_empty() {
        entry.shift_remove("cap_rpm");
    } else {
        entry.insert("cap_rpm".into(), Value::Object(caps));
    }
    Value::Object(entry)
}

/// The one pkexec that restarts the fan service so it re-reads fan-curves.json.
async fn apply_fan_service<F, Fut>(run_priv: F) -> Value
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    let res = run_priv("rog-ctl.sh", vec!["fans-restart".into()], 60_000).await;
    if res.ok() {
        json!({"ok": true})
    } else {
        fail(format!("Curvas guardadas, pero no se aplicaron (servicio): {}", res.err()))
    }
}

/// set-fan-config: one profile (curves + cap) into the store, then one pkexec.
pub async fn set_fan_config<F, Fut>(env: &FanEnv, payload: Option<&Value>, run_priv: F) -> Reply
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    let payload = payload.cloned().map(js::normalize);
    let p = destructure(payload.as_ref(), "profile")?;
    let (profile, curves, cap, cap_by_fan) = (field(p, "profile"), field(p, "curves"), field(p, "cap"), field(p, "capByFan"));
    if let Some(e) = crate::privb::validate_fan_curves(curves) {
        return Ok(fail(e));
    }
    let curves = curves.and_then(Value::as_object).cloned().unwrap_or_default();
    let written = with_store(&env.store, || -> Result<Result<(), String>, JsError> {
        let mut store = Store::read(&env.store);
        ensure_profiles(&mut store);
        let caps = if is_object_like(cap_by_fan) {
            caps_by_fan(&curves, cap_by_fan)
        } else {
            let mut caps = Map::new();
            let c = js::to_number(cap);
            if js::truthy(cap) && c.is_finite() && c > 0.0 {
                let v = js::num(js::round(c));
                for k in curves.keys() {
                    caps.insert(k.clone(), v.clone());
                }
            }
            caps
        };
        assign_profile(&mut store, &js::to_string(profile), with_caps(&curves, caps))?;
        // the cap is per profile only: drop the inherited global one (shared caps bug)
        store.delete("cap_rpm");
        Ok(write_store(&env.store, &store))
    })?;
    if let Err(e) = written {
        return Ok(fail(format!("No pude guardar {}: {e}", env.store.display())));
    }
    Ok(apply_fan_service(run_priv).await)
}

/// set-fan-config-multi: several profiles at once, one pkexec; errors name the profile.
pub async fn set_fan_config_multi<F, Fut>(env: &FanEnv, payload: Option<&Value>, run_priv: F) -> Reply
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    let payload = payload.cloned().map(js::normalize);
    let p = destructure(payload.as_ref(), "profiles")?;
    let list = match field(p, "profiles") {
        Some(Value::Array(l)) if !l.is_empty() => l,
        _ => return Ok(fail("no hay perfiles que guardar")),
    };
    let written = with_store(&env.store, || -> Result<Result<(), String>, JsError> {
        let mut store = Store::read(&env.store);
        ensure_profiles(&mut store);
        for item in list {
            let q = destructure(Some(item), "profile")?;
            let (profile, curves, cap_by_fan) = (field(q, "profile"), field(q, "curves"), field(q, "capByFan"));
            if let Some(e) = crate::privb::validate_fan_curves(curves) {
                return Ok(Err(format!("{e} ({})", js::to_string(profile))));
            }
            let curves = curves.and_then(Value::as_object).cloned().unwrap_or_default();
            let caps = if is_object_like(cap_by_fan) { caps_by_fan(&curves, cap_by_fan) } else { Map::new() };
            assign_profile(&mut store, &js::to_string(profile), with_caps(&curves, caps))?;
        }
        store.delete("cap_rpm");
        if let Err(e) = write_store(&env.store, &store) {
            return Ok(Err(format!("No pude guardar {}: {e}", env.store.display())));
        }
        Ok(Ok(()))
    })?;
    if let Err(e) = written {
        return Ok(fail(e));
    }
    Ok(apply_fan_service(run_priv).await)
}

/// get-gaming-cap
pub fn get_gaming_cap(env: &FanEnv) -> Reply {
    let store = with_store(&env.store, || Store::read(&env.store));
    // Object.values(store.max_rpm || {}).map(Number).filter(Number.isFinite)
    let values: Vec<f64> = match store.get("max_rpm").filter(|v| js::truthy(Some(v))) {
        Some(Value::Object(m)) => m.values().map(|v| js::to_number(Some(v))).collect(),
        Some(Value::Array(a)) => a.iter().map(|v| js::to_number(Some(v))).collect(),
        Some(Value::String(s)) => s.chars().map(|c| js::string_to_number(&c.to_string())).collect(),
        _ => Vec::new(),
    };
    let max = values.into_iter().filter(|f| f.is_finite()).reduce(js_max);
    Ok(json!({"ok": true, "rpm": gaming_rpm(&store), "maxRpm": max.map(js::num).unwrap_or(Value::Null)}))
}

/// `store.gaming_cap_rpm || null`
fn gaming_rpm(store: &Store) -> Value {
    store.get("gaming_cap_rpm").filter(|v| js::truthy(Some(v))).cloned().unwrap_or(Value::Null)
}

/// set-gaming-cap: no password, the service picks it up on its next cycle.
pub fn set_gaming_cap(env: &FanEnv, rpm: Option<&Value>) -> Reply {
    with_store(&env.store, || {
        let mut store = Store::read(&env.store);
        let v = js::round(js::to_number(rpm));
        if v.is_finite() && v >= 2000.0 {
            store.set("gaming_cap_rpm", js::num(v));
        } else {
            store.delete("gaming_cap_rpm");
        }
        if let Err(e) = write_store(&env.store, &store) {
            return Ok(fail(e));
        }
        Ok(json!({"ok": true, "rpm": gaming_rpm(&store)}))
    })
}

/// fan-benchmark: calibrate-fans.sh (one pkexec, ~70 s) and the PWM→RPM table into the store.
pub async fn fan_benchmark<F, Fut>(env: &FanEnv, run_priv: F) -> Reply
where
    F: FnOnce(&'static str, Vec<String>, u64) -> Fut,
    Fut: Future<Output = PrivOut>,
{
    let res = run_priv("calibrate-fans.sh", Vec::new(), 360_000).await;
    if !res.ok() {
        return Ok(res.to_json());
    }
    let raw = res.out().to_string();
    let (calibration, max) = match parse_calibration(&raw) {
        Ok(c) => c,
        Err(e) => return Ok(json!({"ok": false, "err": e, "raw": raw})),
    };
    let saved = with_store(&env.store, || {
        let mut store = Store::read(&env.store);
        store.set("calibration", Value::Object(calibration.clone()));
        store.set("max_rpm", Value::Object(max.clone()));
        write_store(&env.store, &store)
    });
    if let Err(e) = saved {
        return Ok(fail(format!("Medí los máximos pero no pude guardar: {e}")));
    }
    Ok(json!({"ok": true, "max": max, "calibration": calibration, "raw": raw}))
}

/// (calibration, max_rpm) per fan.
pub type Calibration = (Map<String, Value>, Map<String, Value>);

/// calibrate-fans.sh output → (calibration, max), exactly as the loop in main.js builds them
/// (duplicate labels share one entry, numbers parsed with `+x`).
pub fn parse_calibration(out: &str) -> Result<Calibration, String> {
    let lines: Vec<&str> = out.split('\n').map(js::trim).filter(|l| !l.is_empty()).collect();
    let label_line = lines.iter().find(|l| l.starts_with("labels,")).ok_or("la calibración no devolvió datos")?;
    // hwmon labels (cpu_fan/gpu_fan/mid_fan/fanN) → JSON keys (cpu/gpu/mid/fanN)
    let keys: Vec<String> = label_line
        .split(',')
        .skip(1)
        .map(|label| {
            let short = label.strip_suffix("_fan").unwrap_or(label);
            if matches!(short, "cpu" | "gpu" | "mid") {
                short.to_string()
            } else {
                label.to_string()
            }
        })
        .collect();
    // insertion-ordered maps keyed by label, like the JS objects
    let mut points: Vec<(String, Vec<(f64, f64)>)> = Vec::new();
    let mut max: Vec<(String, f64)> = Vec::new();
    for k in &keys {
        match points.iter_mut().find(|(n, _)| n == k) {
            Some(slot) => slot.1.clear(),
            None => points.push((k.clone(), Vec::new())),
        }
    }
    for line in &lines {
        let cells: Vec<&str> = line.split(',').collect();
        if cells[0] != "pwm" {
            continue;
        }
        let cell = |i: usize| cells.get(i).map_or(f64::NAN, |c| js::string_to_number(c));
        let pwm = cell(1);
        for (i, key) in keys.iter().enumerate() {
            let raw = cell(2 + i);
            // +x || 0
            let rpm = if raw.is_nan() || raw == 0.0 { 0.0 } else { raw };
            if rpm > 0.0 {
                if let Some(slot) = points.iter_mut().find(|(n, _)| n == key) {
                    slot.1.push((pwm, rpm));
                }
            }
            // max[key] = Math.max(max[key] || 0, rpm)
            match max.iter_mut().find(|(n, _)| n == key) {
                Some(slot) => {
                    let prev = if slot.1 == 0.0 || slot.1.is_nan() { 0.0 } else { slot.1 };
                    slot.1 = js_max(prev, rpm);
                }
                None => max.push((key.clone(), js_max(0.0, rpm))),
            }
        }
    }
    // RPM must grow with PWM: clean from the highest PWM (most reliable point) down.
    // A duplicated label is cleaned once per occurrence, as the JS loop does.
    for key in &keys {
        let Some(slot) = points.iter_mut().find(|(n, _)| n == key) else { continue };
        let mut pts = std::mem::take(&mut slot.1);
        v8_sort(&mut pts, |a, b| b.0 - a.0);
        let mut clean: Vec<(f64, f64)> = Vec::new();
        for (pwm, rpm) in pts {
            if clean.last().map_or(true, |l| rpm < l.1) {
                clean.push((pwm, rpm));
            }
        }
        clean.reverse();
        slot.1 = clean;
    }
    // `obj.__proto__ = …` never creates an own key in JavaScript
    points.retain(|(k, _)| k != "__proto__");
    max.retain(|(k, _)| k != "__proto__");
    if !max.iter().any(|(_, v)| *v > 0.0) {
        return Err("no se midieron RPM (¿curvas no editables?)".into());
    }
    let calibration: Map<String, Value> =
        points.into_iter().map(|(k, pts)| (k, Value::Array(pts.into_iter().map(|(p, r)| json!([js::num(p), js::num(r)])).collect()))).collect();
    let max_map: Map<String, Value> = max.into_iter().map(|(k, v)| (k, js::num(v))).collect();
    Ok((js::normalize_map(calibration), js::normalize_map(max_map)))
}

/// `Math.max(a, b)` (NaN wins, +0 beats -0).
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() {
            b
        } else {
            a
        }
    } else {
        a.max(b)
    }
}

/// `Array.prototype.sort` with a numeric comparator, step by step as V8 does it for arrays of
/// fewer than 64 elements (one run + binary insertion sort), so even a comparator that returns
/// NaN gives V8's order. Longer arrays use a stable sort, the same order when no comparison is
/// NaN (calibrate-fans.sh prints 7 levels).
pub fn v8_sort<T: Copy>(v: &mut [T], cmp: impl Fn(&T, &T) -> f64) {
    let order = |a: &T, b: &T| {
        let r = cmp(a, b);
        if r.is_nan() {
            0.0
        } else {
            r
        }
    };
    let n = v.len();
    if n < 2 {
        return;
    }
    if n >= 64 {
        v.sort_by(|a, b| order(a, b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
        return;
    }
    // CountAndMakeRun(0, n)
    let mut run = 2;
    let descending = order(&v[1], &v[0]) < 0.0;
    let mut prev = v[1];
    for &cur in &v[2..] {
        let o = order(&cur, &prev);
        if (descending && o >= 0.0) || (!descending && o < 0.0) {
            break;
        }
        prev = cur;
        run += 1;
    }
    if descending {
        v[..run].reverse();
    }
    // BinaryInsertionSort(0, run, n)
    for start in run..n {
        let pivot = v[start];
        let (mut left, mut right) = (0, start);
        while left < right {
            let mid = left + ((right - left) >> 1);
            if order(&pivot, &v[mid]) < 0.0 {
                right = mid;
            } else {
                left = mid + 1;
            }
        }
        v.copy_within(left..start, left + 1);
        v[left] = pivot;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn curve() -> Value {
        json!({"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [20, 40, 60, 90, 120, 150, 180, 220]})
    }

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn fan_env(tag: &str) -> (FanEnv, Tmp) {
        let root = std::env::temp_dir().join(format!("rogfans-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let env = FanEnv {
            store: root.join("cfg/fan-curves.json"),
            sync_script: root.join("scripts/rog-profile-sync.sh"),
            hwmon: root.join("hwmon"),
            env: std::env::vars().collect(),
        };
        (env, Tmp(root))
    }

    fn ok_priv() -> impl FnOnce(&'static str, Vec<String>, u64) -> std::future::Ready<PrivOut> {
        |_, _, _| std::future::ready(PrivOut::Ran(RunOut { ok: true, out: String::new(), err: String::new() }))
    }

    fn block<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }

    fn file(env: &FanEnv) -> String {
        std::fs::read_to_string(&env.store).unwrap()
    }

    fn put(env: &FanEnv, text: &str) {
        std::fs::create_dir_all(env.store.parent().unwrap()).unwrap();
        std::fs::write(&env.store, text).unwrap();
    }

    #[test]
    fn single_profile_caps_are_per_profile() {
        let (env, _t) = fan_env("single");
        put(&env, r#"{"zeta": 1, "cap_rpm": {"cpu": 5000}}"#);
        let payload = json!({"profile": "performance", "curves": {"cpu": curve(), "gpu": curve()},
            "capByFan": {"cpu": "5999.5", "gpu": 1500, "mid": 6000}});
        assert_eq!(block(set_fan_config(&env, Some(&payload), ok_priv())).unwrap(), json!({"ok": true}));
        let v: Value = serde_json::from_str(&file(&env)).unwrap();
        assert!(v.get("cap_rpm").is_none(), "the inherited global cap is dropped");
        assert_eq!(v["profiles"]["performance"]["cap_rpm"], json!({"cpu": 6000}));
        let p = json!({"profile": "quiet", "curves": {"cpu": curve()}, "capByFan": [7000], "cap": 6000});
        block(set_fan_config(&env, Some(&p), ok_priv())).unwrap();
        let v: Value = serde_json::from_str(&file(&env)).unwrap();
        assert!(v["profiles"]["quiet"].get("cap_rpm").is_none(), "an array capByFan wins over cap and adds nothing");
        // bytes: JSON.stringify(store, null, 2) + "\n", keys in insertion order
        assert!(file(&env).starts_with("{\n  \"zeta\": 1,\n  \"profiles\": {\n    \"performance\": {\n      \"cpu\": {\n        \"temps\": [\n          30,"));
        assert!(file(&env).ends_with("}\n"));
    }

    #[test]
    fn caps_use_js_numbers() {
        let (env, _t) = fan_env("caps");
        for (name, extra) in
            [("a", json!({"cap": "0x1388"})), ("b", json!({"capByFan": {"cpu": 1e20}})), ("c", json!({"cap": [5000]})), ("d", json!({"cap": 0.3}))]
        {
            let mut p = json!({"profile": name, "curves": {"cpu": curve()}});
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            block(set_fan_config(&env, Some(&p), ok_priv())).unwrap();
        }
        let text = file(&env);
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["profiles"]["a"]["cap_rpm"], json!({"cpu": 5000}));
        assert_eq!(v["profiles"]["c"]["cap_rpm"], json!({"cpu": 5000}));
        assert_eq!(v["profiles"]["d"]["cap_rpm"], json!({"cpu": 0}), "Math.round(0.3) is kept, as in main.js");
        assert!(text.contains("\"cpu\": 100000000000000000000"), "1e20 written as JavaScript writes it");
    }

    #[test]
    fn invalid_curves_are_rejected_before_writing() {
        let (env, _t) = fan_env("invalid");
        let bad = json!({"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [0, 0, 0, 0, 0, 0, 0, 0]});
        let r = block(set_fan_config(&env, Some(&json!({"profile": "p", "curves": {"cpu": bad}})), ok_priv())).unwrap();
        assert_eq!(r["ok"], false);
        assert!(!env.store.exists());
        let r = block(set_fan_config_multi(&env, Some(&json!({"profiles": [{"profile": "balanced", "curves": {"nope": curve()}}]})), ok_priv())).unwrap();
        assert!(r["err"].as_str().unwrap().ends_with("(balanced)"), "{r}");
        let r = block(set_fan_config_multi(&env, Some(&json!({"profiles": []})), ok_priv())).unwrap();
        assert_eq!(r["err"], "no hay perfiles que guardar");
        assert!(!env.store.exists());
    }

    #[test]
    fn malformed_payloads_reject_like_electron() {
        let (env, _t) = fan_env("payloads");
        let e = block(set_fan_config(&env, None, ok_priv())).unwrap_err();
        assert_eq!(e.message, "Cannot destructure property 'profile' of 'undefined' as it is undefined.");
        assert_eq!(e.to_string(), format!("TypeError: {}", e.message));
        let e = block(set_fan_config(&env, Some(&Value::Null), ok_priv())).unwrap_err();
        assert_eq!(e.message, "Cannot destructure property 'profile' of 'object null' as it is null.");
        let e = block(set_fan_config_multi(&env, None, ok_priv())).unwrap_err();
        assert_eq!(e.message, "Cannot destructure property 'profiles' of 'undefined' as it is undefined.");
        let e = block(set_fan_config_multi(&env, Some(&json!({"profiles": [null]})), ok_priv())).unwrap_err();
        assert_eq!(e.message, "Cannot destructure property 'profile' of 'object null' as it is null.");
        assert!(!env.store.exists(), "nothing written when the handler throws");
        let r = block(set_fan_config(&env, Some(&json!("abc")), ok_priv())).unwrap();
        assert_eq!(r["err"], "curvas inválidas / invalid curves");
        let r = block(set_fan_config_multi(&env, Some(&json!({"profiles": ["x"]})), ok_priv())).unwrap();
        assert_eq!(r["err"], "curvas inválidas / invalid curves (undefined)");
    }

    #[test]
    fn odd_stores_are_written_back_like_electron() {
        let (env, _t) = fan_env("stores");
        let payload = json!({"profile": "balanced", "curves": {"cpu": curve()}});
        // a string store: the assignment throws, the file is untouched and pkexec never runs
        put(&env, "\"abc\"");
        let ran = std::cell::Cell::new(false);
        let e = block(set_fan_config(&env, Some(&payload), |_, _, _| {
            ran.set(true);
            std::future::ready(PrivOut::Ran(RunOut::default()))
        }))
        .unwrap_err();
        assert_eq!(e.message, "Cannot set properties of undefined (setting 'balanced')");
        assert!(!ran.get());
        assert_eq!(file(&env), "\"abc\"");
        // an array store is written back as it was; profiles as a string stays a string
        put(&env, "[1,2]");
        block(set_fan_config(&env, Some(&payload), ok_priv())).unwrap();
        assert_eq!(file(&env), "[\n  1,\n  2\n]\n");
        put(&env, r#"{"profiles": "x", "k": 1}"#);
        block(set_fan_config(&env, Some(&payload), ok_priv())).unwrap();
        assert_eq!(file(&env), "{\n  \"profiles\": \"x\",\n  \"k\": 1\n}\n");
        // a numeric profile on a profiles array sets that element, like JS
        put(&env, r#"{"profiles": [1]}"#);
        block(set_fan_config(&env, Some(&json!({"profile": 2, "curves": {"cpu": curve()}})), ok_priv())).unwrap();
        let v: Value = serde_json::from_str(&file(&env)).unwrap();
        assert_eq!(v["profiles"][1], Value::Null);
        assert_eq!(v["profiles"][2]["cpu"], curve());
        // gaming cap on an array store: a property of this call only, but the reply carries it
        put(&env, "[1]");
        assert_eq!(set_gaming_cap(&env, Some(&json!(5000))).unwrap(), json!({"ok": true, "rpm": 5000}));
        assert_eq!(file(&env), "[\n  1\n]\n");
    }

    #[test]
    fn io_errors_read_like_node() {
        let (env, _t) = fan_env("io");
        std::fs::create_dir_all(&env.store).unwrap(); // fan-curves.json is a directory
        let r = set_gaming_cap(&env, Some(&json!(4500))).unwrap();
        let msg = r["err"].as_str().unwrap();
        assert!(msg.starts_with("EISDIR: illegal operation on a directory, rename '"), "{msg}");
        assert!(msg.ends_with(&format!(".tmp' -> '{}'", env.store.display())), "{msg}");
        let leftovers = std::fs::read_dir(env.store.parent().unwrap()).unwrap().count();
        assert_eq!(leftovers, 1, "the temporary file is removed");
        let (env, _t2) = fan_env("io2");
        std::fs::write(env.store.parent().unwrap(), "x").unwrap(); // the config dir is a file
        let r = block(set_fan_config(&env, Some(&json!({"profile": "p", "curves": {"cpu": curve()}})), ok_priv())).unwrap();
        let dir = env.store.parent().unwrap().display().to_string();
        assert_eq!(r["err"], format!("No pude guardar {}: EEXIST: file already exists, mkdir '{dir}'", env.store.display()));
    }

    #[test]
    fn priv_failures_read_like_electron() {
        let (env, _t) = fan_env("priv");
        let p = json!({"profile": "p", "curves": {"cpu": curve()}});
        let r = block(set_fan_config(&env, Some(&p), |_, _, _| {
            let argv = vec!["/usr/local/libexec/rog-monitor/rog-ctl.sh".to_string(), "fans-restart".to_string()];
            std::future::ready(PrivOut::Ran(crate::util::exec_result("/usr/bin/pkexec", &argv, false, "", "")))
        }))
        .unwrap();
        assert_eq!(
            r["err"],
            "Curvas guardadas, pero no se aplicaron (servicio): Error: Command failed: /usr/bin/pkexec /usr/local/libexec/rog-monitor/rog-ctl.sh fans-restart"
        );
        let r = block(fan_benchmark(&env, |_, _, _| std::future::ready(PrivOut::Helper { err: "x".into(), needs_install: true }))).unwrap();
        let keys: Vec<&String> = r.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["ok", "out", "err", "needsInstall"]);
    }

    #[test]
    fn get_config_falls_back_like_main_js() {
        let (mut env, _t) = fan_env("get");
        put(&env, &json!({"profiles": {"balanced": {"cpu": curve(), "cap_rpm": {"cpu": 5000}}, "quiet": {}}, "max_rpm": {"cpu": 6800}}).to_string());
        std::fs::create_dir_all(env.sync_script.parent().unwrap()).unwrap();
        std::fs::write(&env.sync_script, "printf '{\"gpu\":{\"temps\":[3],\"pwms\":[4]},\"cpu\":{\"p\":\"%s\"}}' \"$2\"\n").unwrap();
        let d = env.hwmon.join("hwmon7");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("name"), "asus_custom_fan_curve\n").unwrap();
        for i in [1, 2, 4] {
            std::fs::write(d.join(format!("pwm{i}_auto_point1_pwm")), "0").unwrap();
        }
        let r = get_fan_config(&env, Some(&json!("balanced"))).unwrap();
        assert_eq!(r["curves"]["cpu"], curve());
        assert_eq!(r["curves"]["gpu"], json!({"temps": [3], "pwms": [4]}));
        assert_eq!(r["curves"]["fan4"], json!({"p": "balanced"}), "extra -> cpu default");
        assert_eq!(r["cap"], json!({"cpu": 5000}));
        assert_eq!(r["profile_caps"], json!({"balanced": {"cpu": 5000}, "quiet": null}));
        assert_eq!(r["source"], "guardado");
        let keys: Vec<&String> = r.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["ok", "profile", "curves", "cap", "profile_caps", "max_rpm", "calibration", "source", "path"]);
        // the profile reaches the script as String(profile)
        let r = get_fan_config(&env, None).unwrap();
        assert_eq!(r["curves"]["fan4"], json!({"p": "undefined"}));
        assert!(r.get("profile").is_none(), "undefined is not serialized");
        let r = get_fan_config(&env, Some(&json!(5))).unwrap();
        assert_eq!((r["profile"].clone(), r["curves"]["fan4"].clone()), (json!(5), json!({"p": "5"})));
        let e = get_fan_config(&env, Some(&json!("a\u{0}b"))).unwrap_err();
        assert_eq!(e.message, "The argument 'args[2]' must be a string without null bytes. Received 'a\\x00b'");
        env.sync_script = env.sync_script.with_file_name("missing.sh");
        let r = get_fan_config(&env, Some(&json!("performance"))).unwrap();
        assert_eq!(r, json!({"ok": false, "err": "No encuentro curvas para \"performance\" (¿está el repo de scripts?)"}));
    }

    #[test]
    fn defaults_script_has_a_deadline() {
        let (env, _t) = fan_env("slow");
        std::fs::create_dir_all(env.sync_script.parent().unwrap()).unwrap();
        std::fs::write(&env.sync_script, "sleep 3; echo '{\"cpu\":1}'\n").unwrap();
        let t = Instant::now();
        assert_eq!(script_defaults_with_timeout(&env.sync_script, Some(&json!("x")), &env.env, 300).unwrap(), None);
        assert!(t.elapsed() < Duration::from_secs(2), "SIGTERM at the deadline");
        std::fs::write(&env.sync_script, "echo '[1]'\n").unwrap();
        assert_eq!(script_defaults(&env.sync_script, Some(&json!("x")), &env.env).unwrap(), Some(json!([1])));
        std::fs::write(&env.sync_script, "echo null\n").unwrap();
        assert_eq!(script_defaults(&env.sync_script, Some(&json!("x")), &env.env).unwrap(), None);
        std::fs::write(&env.sync_script, "echo '{\"cpu\":1}'; exit 3\n").unwrap();
        assert_eq!(script_defaults(&env.sync_script, Some(&json!("x")), &env.env).unwrap(), None);
    }

    #[test]
    fn gaming_cap_rules() {
        let (env, _t) = fan_env("gaming");
        set_gaming_cap(&env, Some(&json!("4500"))).unwrap();
        assert_eq!(get_gaming_cap(&env).unwrap()["rpm"], 4500);
        assert_eq!(set_gaming_cap(&env, Some(&json!("0xFA0"))).unwrap(), json!({"ok": true, "rpm": 4000}));
        assert_eq!(set_gaming_cap(&env, Some(&json!([5000]))).unwrap(), json!({"ok": true, "rpm": 5000}));
        assert_eq!(set_gaming_cap(&env, Some(&json!(100))).unwrap(), json!({"ok": true, "rpm": null}));
        assert_eq!(set_gaming_cap(&env, None).unwrap(), json!({"ok": true, "rpm": null}));
        put(&env, r#"{"max_rpm": {"cpu": 6100.5, "gpu": [7000], "x": "n/a", "y": "56"}}"#);
        assert_eq!(get_gaming_cap(&env).unwrap(), json!({"ok": true, "rpm": null, "maxRpm": 7000}));
        put(&env, r#"{"max_rpm": "56"}"#);
        assert_eq!(get_gaming_cap(&env).unwrap()["maxRpm"], 6);
    }

    #[test]
    fn calibration_matches_js() {
        let out = "labels,cpu_fan,gpu_fan,fan4\npwm,50,1500,1400,0\npwm,100,3200,2500,0\npwm,150,3100,3600,0\npwm,255,6000,6100,0\nnoise";
        let (cal, max) = parse_calibration(out).unwrap();
        assert_eq!(cal["cpu"], json!([[50, 1500], [150, 3100], [255, 6000]]));
        assert_eq!(cal["gpu"], json!([[50, 1400], [100, 2500], [150, 3600], [255, 6100]]));
        assert_eq!(cal["fan4"], json!([]));
        assert_eq!(Value::Object(max), json!({"cpu": 6000, "gpu": 6100, "fan4": 0}));
        assert!(parse_calibration("nada").is_err());
        assert!(parse_calibration("labels,cpu_fan\npwm,255,0").is_err());
        // duplicate labels share one entry and are cleaned twice, like the JS loop
        let (cal, max) = parse_calibration("labels,cpu_fan,cpu_fan\npwm,100,3000,4000\npwm,255,6000,5000").unwrap();
        assert_eq!(cal["cpu"], json!([[100, 3000], [255, 5000]]));
        assert_eq!(max["cpu"], 6000);
        // hex PWM through +x
        let (cal, _) = parse_calibration("labels,cpu_fan\npwm,0xff,6000").unwrap();
        assert_eq!(cal["cpu"], json!([[255, 6000]]));
    }

    #[test]
    fn v8_sort_with_nan_comparisons() {
        let mut v = vec![(f64::NAN, 1.0), (100.0, 2.0), (255.0, 3.0)];
        v8_sort(&mut v, |a, b| b.0 - a.0);
        assert_eq!(v.iter().map(|p| p.1).collect::<Vec<_>>(), [1.0, 3.0, 2.0]);
        let mut v: Vec<(f64, f64)> = (0..100).map(|i| (f64::from(i % 7), f64::from(i))).collect();
        v8_sort(&mut v, |a, b| b.0 - a.0);
        assert!(v.windows(2).all(|w| w[0].0 > w[1].0 || (w[0].0 == w[1].0 && w[0].1 < w[1].1)), "stable, descending");
    }

    #[test]
    fn keys_from_fake_hwmon() {
        let (env, _t) = fan_env("hwmon");
        let d = env.hwmon.join("hwmon7");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("name"), "asus_custom_fan_curve\n").unwrap();
        for i in [1, 2, 4] {
            std::fs::write(d.join(format!("pwm{i}_auto_point1_pwm")), "0").unwrap();
        }
        assert_eq!(detect_fan_keys(&env.hwmon), vec!["cpu", "gpu", "fan4"]);
        assert_eq!(detect_fan_keys(Path::new("/nonexistent")), vec!["cpu", "gpu", "mid"]);
    }

    #[test]
    fn concurrent_saves_never_lose_an_update() {
        let (env, _t) = fan_env("race");
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap();
        let env = Arc::new(env);
        for i in 0..40 {
            put(&env, "{}\n");
            let (a, b) = (env.clone(), env.clone());
            rt.block_on(async move {
                let t1 = tokio::task::spawn_blocking(move || set_gaming_cap(&a, Some(&json!(5000 + i))));
                let t2 = tokio::spawn(async move {
                    let p = json!({"profiles": [{"profile": "balanced", "curves": {"cpu": curve()}}]});
                    set_fan_config_multi(&b, Some(&p), ok_priv()).await
                });
                let _ = tokio::join!(t1, t2);
            });
            let v: Value = serde_json::from_str(&file(&env)).unwrap();
            assert!(v.get("gaming_cap_rpm").is_some() && v.get("profiles").is_some(), "round {i}: {v}");
        }
    }
}
