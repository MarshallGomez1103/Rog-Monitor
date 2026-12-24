//! IPC dispatcher: the same channels as `ipcMain.handle` in desktop/main.js, with the same
//! response shapes, so the renderer works unchanged on top of window.rog.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::MessageDialogKind;

use crate::app::{self, state, OVERLAY};
use crate::ctx::Ctx;
use crate::helperd;
use crate::messages;
use crate::order::{Queue, Ticket};
use crate::util::{
    append_error_log, err, now_iso, read_error_log_tail, read_json_object, run, run_app, run_json_module, sv, which, write_atomic, write_json_pretty, RunOut,
};
use crate::{fans, js, overlay, privb, procs, smart};

const PPD: [&str; 3] = ["org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles", "org.freedesktop.UPower.PowerProfiles"];
const GPU_MODES: [&str; 3] = ["Integrated", "Hybrid", "AsusMuxDgpu"];
const CONFIG_FILES: [&str; 3] = ["fan-curves.json", "aura.json", "config.json"];
const GUARDIAN_SERVICE: &str = "rog-thermal-guardian.service";

fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Null)
}

fn s(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn ok_of(v: &Value) -> bool {
    v.get("ok").and_then(Value::as_bool).unwrap_or(true) && !v.get("ok").is_some_and(|o| o == &Value::Bool(false))
}

fn merge(mut base: Value, extra: Value) -> Value {
    if let (Some(b), Value::Object(e)) = (base.as_object_mut(), extra) {
        b.extend(e);
    }
    base
}

pub async fn run_priv(ctx: &Ctx, name: &str, args: &[String], timeout_ms: u64) -> (RunOut, bool) {
    match privb::resolve_helper(name, &ctx.version, Path::new(privb::LIBEXEC), true) {
        privb::Helper::Err { err, needs_install } => (RunOut { ok: false, out: String::new(), err }, needs_install),
        privb::Helper::Ok(p) => {
            // Resident helper first (helperd.rs); None = not there, so pkexec runs it.
            if let Some(r) = helperd::request(name, args, timeout_ms).await {
                return (r, false);
            }
            let (cmd, argv) = privb::pkexec_argv(&p, args);
            (run(&cmd, &argv, timeout_ms, &ctx.priv_env, &ctx.repo).await, false)
        }
    }
}

fn priv_json(r: &(RunOut, bool)) -> Value {
    let mut v = r.0.to_json();
    if r.1 {
        v["needsInstall"] = json!(true);
    }
    v
}

fn helper_ok(ctx: &Ctx, name: &str) -> Result<(), Value> {
    match privb::resolve_helper(name, &ctx.version, Path::new(privb::LIBEXEC), true) {
        privb::Helper::Ok(_) => Ok(()),
        e => Err(e.to_json()),
    }
}

fn clean_gpu_pending(v: &str, current: &str) -> Value {
    let raw = v.trim();
    let n = raw.to_lowercase();
    if raw.is_empty() || n == "none" || n == "unknown" || n == current.to_lowercase() {
        Value::Null
    } else {
        json!(raw)
    }
}

fn clean_gpu_action(v: &str) -> Value {
    let raw = v.trim();
    let n = raw.to_lowercase();
    if raw.is_empty() || n == "none" || n == "noaction" || n == "unknown" {
        Value::Null
    } else {
        json!(raw)
    }
}

// The "set-profile" rules and constants of desktop/profile-switch.js. TuneD writes the old value to the
// firmware profile file while it switches, so tuned-ppd can switch back about a second later: the D-Bus
// property has to hold, or it is set again. The firmware file is never opened here.
const STABLE_MS: u64 = 1500;
const MAX_ATTEMPTS: u32 = 4;
const RETRY_WINDOW_MS: u64 = 12000; // no new set after this, so the reply stays under 20 s
const POLL_MS: u64 = 250;
const SET_TIMEOUT_MS: u64 = 5000;
const READ_TIMEOUT_MS: u64 = 2000;
static PROFILE_SWITCHES: AtomicU64 = AtomicU64::new(0);

/// `run` is busctl with its timeout in ms. `latest` counts the switches and the newest one wins: an
/// older one is checked after each read, so it never sets again.
async fn switch_profile<F, Fut>(latest: &AtomicU64, profile: &str, mut run: F) -> Value
where
    F: FnMut(Vec<String>, u64) -> Fut,
    Fut: std::future::Future<Output = RunOut>,
{
    let id = latest.fetch_add(1, Ordering::SeqCst) + 1;
    let mut set = sv(&["--system", "set-property"]);
    set.extend(sv(&PPD));
    set.extend(sv(&["ActiveProfile", "s", profile]));
    let mut get = sv(&["--system", "get-property"]);
    get.extend(sv(&PPD));
    get.push("ActiveProfile".into());
    let active = |got: &RunOut| got.out.split('"').nth(1).filter(|_| got.ok).map(str::to_string);
    let failed = |code: &str, err: &str, real: Option<String>| -> Value {
        json!({"ok": false, "code": code, "err": err, "requested": profile, "profile": real, "applied": false})
    };
    let superseded = |real: Option<String>| failed("superseded", "a newer profile switch replaced this one", real);

    let start = Instant::now();
    let mut attempt = 0;
    loop {
        attempt += 1;
        let done = run(set.clone(), SET_TIMEOUT_MS).await;
        if !done.ok {
            let real = active(&run(get.clone(), READ_TIMEOUT_MS).await);
            if latest.load(Ordering::SeqCst) != id {
                return superseded(real);
            }
            let why = if done.err.is_empty() { "the profile could not be set" } else { &done.err };
            return failed("profile_set_failed", why, real);
        }
        let since = Instant::now();
        let real = loop {
            tokio::time::sleep(Duration::from_millis(POLL_MS)).await;
            let got = run(get.clone(), READ_TIMEOUT_MS).await;
            let real = active(&got);
            if latest.load(Ordering::SeqCst) != id {
                return superseded(real);
            }
            let Some(real) = real else {
                let why = if got.err.is_empty() { "the active profile could not be read" } else { &got.err };
                return failed("profile_read_failed", why, None);
            };
            if real != profile {
                break real;
            }
            if since.elapsed() >= Duration::from_millis(STABLE_MS) {
                return json!({"ok": true, "profile": profile, "applied": true});
            }
        };
        if attempt >= MAX_ATTEMPTS || start.elapsed() >= Duration::from_millis(RETRY_WINDOW_MS) {
            return failed("profile_not_held", "the system went back to another profile", Some(real));
        }
    }
}

async fn gpu_mode_state(ctx: &Ctx) -> Value {
    let cur = run_app(ctx, "supergfxctl", &sv(&["-g"]), 10000).await;
    if !cur.ok {
        return json!({"mode": null, "pending": null, "pending_action": null, "err": if cur.err.is_empty() { cur.out } else { cur.err }});
    }
    let pending = run_app(ctx, "supergfxctl", &sv(&["-P"]), 10000).await;
    let action = run_app(ctx, "supergfxctl", &sv(&["-p"]), 10000).await;
    json!({
        "mode": if cur.out.is_empty() { Value::Null } else { json!(cur.out) },
        "pending": if pending.ok { clean_gpu_pending(&pending.out, &cur.out) } else { Value::Null },
        "pending_action": if action.ok { clean_gpu_action(&action.out) } else { Value::Null },
    })
}

fn settings_need_restart(p: &Value) -> bool {
    ["alerts", "temp_colors", "notifications", "lang"].iter().any(|k| p.get(k).is_some())
}

async fn aura_setup_status(ctx: &Ctx) -> Value {
    let unit = Path::new("/etc/systemd/system/asusd.service").exists();
    let script = ctx.repo.join("scripts/enable-asusd.sh").exists();
    let active = run_app(ctx, "systemctl", &sv(&["is-active", "asusd.service"]), 4000).await;
    let enabled = run_app(ctx, "systemctl", &sv(&["is-enabled", "asusd.service"]), 4000).await;
    let is_active = active.ok && active.out == "active";
    json!({
        "scriptExists": script,
        "serviceUnitExists": unit,
        "serviceActive": is_active,
        "serviceEnabled": enabled.ok && enabled.out == "enabled",
        "needsSetup": !unit || !is_active,
        "statusHint": messages::msg(if !unit { "asusd_missing" } else if !is_active { "asusd_stopped" } else { "asusd_active" }, &[]),
    })
}

fn clamp_int(v: &Value, lo: i64, hi: i64, d: i64) -> i64 {
    match v.as_f64() {
        Some(f) if f.fract() == 0.0 && f >= lo as f64 && f <= hi as f64 => f as i64,
        _ => d,
    }
}

/// CPU split after the CPU run (same as main.js): seconds measured per sub-test, and its time
/// budget (≤ 2 P/E groups × 6 types × (1 s start-up + seconds + ~1 s spawn/stop) + building the
/// native vector kernel once).
pub const BENCH_SPLIT_SECONDS: i64 = 3;
pub const BENCH_SPLIT_BUDGET_S: i64 = 2 * 6 * (1 + BENCH_SPLIT_SECONDS + 1) + 5 + 30;

pub fn benchmark_args(kind: &str, seconds: &Value, opts: &Value) -> (Vec<String>, u64) {
    let sec = if seconds.is_null() { 45 } else { clamp_int(seconds, 5, 600, 45) };
    let warm = clamp_int(opts.get("warmup").unwrap_or(&Value::Null), 0, 60, 5);
    let reps = clamp_int(opts.get("reps").unwrap_or(&Value::Null), 1, 10, 1);
    let mut args = sv(&[kind, "--seconds", &sec.to_string(), "--warmup", &warm.to_string(), "--reps", &reps.to_string()]);
    let split = kind == "cpu";
    if split {
        args.extend(sv(&["--split-seconds", &BENCH_SPLIT_SECONDS.to_string()]));
    }
    let timeout = ((reps * (sec + warm + 12) + 25 + if split { BENCH_SPLIT_BUDGET_S } else { 0 }) * 1000) as u64;
    (args, timeout)
}

async fn run_benchmark(ctx: &Ctx, kind: &str, seconds: &Value, opts: &Value) -> Value {
    let (args, timeout) = benchmark_args(kind, seconds, opts);
    run_json_module(ctx, "rog_monitor.benchmarks", &args, timeout).await
}

/// Arguments of `rog_monitor --fleet-add` for what the renderer sent: an argument list, no shell.
/// A leading "-" would be read as an option of the command.
fn fleet_add_args(v: &Value) -> Option<Vec<String>> {
    let text = |key: &str| v[key].as_str().filter(|t| !t.is_empty() && !t.starts_with('-')).map(String::from);
    let mut args = vec!["--fleet-add".to_string(), text("alias")?, text("target")?];
    if !matches!(&v["identity"], Value::Null) && v["identity"] != json!("") {
        args.extend(["--fleet-key".to_string(), text("identity")?]);
    }
    Some(args)
}

/// What the renderer asks of the login entry; the older on/off switch sent booleans.
fn requested_mode(v: &Value) -> Option<&'static str> {
    match v {
        Value::Bool(true) => Some("background"),
        Value::Bool(false) => Some("off"),
        _ => ["off", "background", "window"].into_iter().find(|m| v.as_str() == Some(*m)),
    }
}

/// What an existing autostart entry asks for; `--minimized` is what older entries carry.
fn entry_mode(text: &str) -> &'static str {
    let exec = text.lines().find_map(|l| l.strip_prefix("Exec=")).unwrap_or("");
    // The flags follow the quoted command path, which may hold anything.
    let args = exec.rsplit('"').next().unwrap_or(exec);
    if args.split_whitespace().any(|a| a == "--background" || a == "--minimized") {
        "background"
    } else {
        "window"
    }
}

fn autostart_reply(mode: &str) -> Value {
    json!({"ok": true, "enabled": mode != "off", "mode": mode})
}

fn stamp_date() -> String {
    now_iso()[..10].to_string()
}

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// `mode` and the ceilings of set-thermal-guardian, as main.js computes them:
/// `Math.max(lo, Math.min(hi, Math.round(Number(x) || def)))` (Infinity is truthy: it clamps to
/// the top, -Infinity to the bottom; NaN and 0 take the default).
fn guardian_ceilings(p: &Value) -> (&'static str, i64, i64) {
    let mode = if p.get("mode").and_then(Value::as_str) == Some("gaming") { "gaming" } else { "protection" };
    let (dc, dg) = if mode == "gaming" { (95.0, 87.0) } else { (92.0, 83.0) };
    let or_def = |v: f64, d: f64| if v.is_nan() || v == 0.0 { d } else { v };
    let cpu = js::round(or_def(js::to_number(p.get("cpuCeiling")), dc)).clamp(70.0, 100.0) as i64;
    // Number(gpuCeiling || ceiling)
    let gsrc = if js::truthy(p.get("gpuCeiling")) { p.get("gpuCeiling") } else { p.get("ceiling") };
    let gpu = js::round(or_def(js::to_number(gsrc), dg)).clamp(70.0, 87.0) as i64;
    (mode, cpu, gpu)
}

fn read_guardian_override() -> Value {
    let mut cpu = 92i64;
    let mut gpu = 83i64;
    let mut mode = "protection".to_string();
    let mut dry = false;
    if let Ok(text) = std::fs::read_to_string(format!("/etc/systemd/system/{GUARDIAN_SERVICE}.d/override.conf")) {
        let grab = |key: &str| -> Option<String> {
            let i = text.find(&format!("{key}="))?;
            Some(text[i + key.len() + 1..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect())
        };
        let digits = |v: Option<String>| v.and_then(|s| s.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<i64>().ok());
        if let Some(d) = grab("ROG_THERMAL_DRY").and_then(|s| s.chars().next()).filter(char::is_ascii_digit) {
            dry = d == '1';
        }
        if let Some(c) = digits(grab("ROG_THERMAL_CPU_CEILING")) {
            cpu = c;
        }
        if let Some(g) = digits(grab("ROG_THERMAL_GPU_CEILING")) {
            gpu = g;
        } else if let Some(l) = digits(grab("ROG_THERMAL_CEILING")) {
            gpu = l;
        }
        if let Some(m) = grab("ROG_THERMAL_MODE").filter(|m| m == "gaming" || m == "protection") {
            mode = m;
        }
    }
    let cpu = cpu.clamp(70, 100);
    let gpu = gpu.clamp(70, 87);
    json!({"cpuCeiling": cpu, "gpuCeiling": gpu, "mode": mode, "dry": dry, "ceiling": gpu})
}

fn guardian_last_decision(ctx: &Ctx) -> Value {
    let st = read_json_object(&ctx.data_dir.join("thermal-guardian-state.json"));
    match st.get("last_decision") {
        Some(Value::Object(d)) => {
            let updated = st.get("updated").and_then(Value::as_f64).unwrap_or(0.0);
            let mut d = d.clone();
            d.insert("stale".into(), json!((crate::util::epoch_secs() - updated).partial_cmp(&30.0) != Some(std::cmp::Ordering::Less)));
            Value::Object(d)
        }
        _ => Value::Null,
    }
}

fn lang_for(st: &app::AppState) -> String {
    match st.read_config().get("lang").and_then(Value::as_str) {
        Some(l) if !l.is_empty() && l != "auto" => l.to_string(),
        _ => std::env::var("LANG").ok().filter(|l| !l.is_empty() && l != "C").unwrap_or_else(|| "en".into()),
    }
}

fn open_url(ctx: &Ctx, url: &str) -> bool {
    std::process::Command::new(crate::platform::URL_OPENER)
        .arg(url)
        .env_clear()
        .envs(&ctx.app_env)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

fn issue_url(base: &str, body: &str, tail: &str, report_path: &str) -> String {
    let prefill = [
        body.to_string(),
        String::new(),
        "---".into(),
        if tail.is_empty() { String::new() } else { format!("**Log reciente (recortado — adjunta el TXT completo):**\n```\n{tail}\n```") },
        format!("\n_Reporte completo guardado en:_ `{report_path}`"),
    ]
    .join("\n");
    let q =
        url::form_urlencoded::Serializer::new(String::new()).append_pair("title", "[bug] ").append_pair("body", &prefill).append_pair("labels", "bug").finish();
    format!("{base}/issues/new?{q}")
}

fn tail_chars(s: &str, n: usize) -> &str {
    let count = s.chars().count();
    if count <= n {
        return s;
    }
    let skip = count - n;
    let idx = s.char_indices().nth(skip).map(|(i, _)| i).unwrap_or(0);
    &s[idx..]
}

/// History range validated against a fixed list before it is passed to Python.
fn history_range(v: &Value) -> &'static str {
    match v.as_str() {
        Some("7d") => "7d",
        Some("30d") => "30d",
        _ => "24h",
    }
}

/// The reply of an incident export. A run that failed carries its command line, chosen file included,
/// in the error: only a code goes back to the page.
fn export_reply(res: &Value) -> Value {
    if res["ok"] == true {
        json!({"ok": true, "path_name": res["path_name"]})
    } else {
        json!({"ok": false, "code": res["code"].as_str().unwrap_or("failed")})
    }
}

/// `configs` of export-config: `JSON.parse(readFileSync(file, 'utf-8'))` of each file that
/// exists and parses, read exactly (js::parse_exact). `true` when one is nested past
/// js::MAX_DEPTH (Electron reads it and JSON.stringify then throws).
fn export_configs(dir: &Path) -> (Map<String, Value>, bool) {
    let mut configs = Map::new();
    let mut too_deep = false;
    for name in CONFIG_FILES {
        match std::fs::read(dir.join(name)).map(|b| js::parse_exact(&b)) {
            Ok(Ok(v)) => {
                configs.insert(name.into(), v);
            }
            Ok(Err(js::ParseError::TooDeep)) => too_deep = true,
            _ => {}
        }
    }
    (configs, too_deep)
}

/// Where the fan channels read and write for this app.
pub fn fan_env(ctx: &Ctx) -> fans::FanEnv {
    // path.join(process.env.ROG_SCRIPTS_DIR || REPO, 'scripts', 'rog-profile-sync.sh')
    let scripts = std::env::var_os("ROG_SCRIPTS_DIR").filter(|v| !v.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| ctx.repo.clone());
    fans::FanEnv {
        store: ctx.fan_curves_json(),
        sync_script: scripts.join("scripts/rog-profile-sync.sh"),
        hwmon: "/sys/class/hwmon".into(),
        env: ctx.app_env.clone(),
    }
}

/// `runPriv` for the fan channels: the helper error or the pkexec result, kept apart because
/// main.js returns them with different shapes.
pub async fn run_priv_out(ctx: &Ctx, name: &str, args: Vec<String>, timeout_ms: u64) -> fans::PrivOut {
    match privb::resolve_helper(name, &ctx.version, Path::new(privb::LIBEXEC), true) {
        privb::Helper::Err { err, needs_install } => fans::PrivOut::Helper { err, needs_install },
        privb::Helper::Ok(p) => {
            let (cmd, argv) = privb::pkexec_argv(&p, &args);
            fans::PrivOut::Ran(run(&cmd, &argv, timeout_ms, &ctx.priv_env, &ctx.repo).await)
        }
    }
}

/// The channels of fans.rs (main.js runs them in issue order on its one JS thread).
pub const FAN_CHANNELS: [&str; 6] = ["get-fan-config", "set-fan-config", "set-fan-config-multi", "get-gaming-cap", "set-gaming-cap", "fan-benchmark"];

/// Turn order of the fan channels (see order.rs).
pub static FAN_ORDER: Queue = Queue::new();

/// `(channel, args)` of a `rog_call` message for a fan channel, read the way the command's own
/// arguments are (`args` absent or null is no arguments). `None` for anything else, which then
/// goes through the generated handler (and its errors) unchanged.
pub fn fan_request(command: &str, payload: &Value) -> Option<(String, Vec<Value>)> {
    if command != "rog_call" {
        return None;
    }
    let channel = payload.get("channel")?.as_str().filter(|c| FAN_CHANNELS.contains(c))?;
    let args = match payload.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => a.clone(),
        Some(_) => return None,
    };
    Some((channel.to_string(), args))
}

/// Handlers of main.js that throw before doing anything (the renderer gets a rejection).
fn precheck(channel: &str, args: &[Value]) -> Result<(), js::JsError> {
    match channel {
        // `async (_e, { enabled, … })`: an undefined or null payload throws before any pkexec
        "set-thermal-guardian" => fans::destructure(args.first(), "enabled").map(|_| ()),
        _ => Ok(()),
    }
}

/// Fan channels. `None` for any other channel. `Err` is the exception the Electron handler
/// throws, which the renderer receives as a rejected promise.
async fn fan_call(ctx: &Ctx, channel: &str, args: &[Value]) -> Option<fans::Reply> {
    let env = fan_env(ctx);
    let a0 = args.first();
    let run_priv = |name: &'static str, argv: Vec<String>, t: u64| run_priv_out(ctx, name, argv, t);
    Some(match channel {
        "get-fan-config" => {
            // spawnSync blocks for up to 10 s: keep it off the async workers
            let profile = a0.cloned();
            match tokio::task::spawn_blocking(move || fans::get_fan_config(&env, profile.as_ref())).await {
                Ok(r) => r,
                Err(e) => Err(crate::js::JsError { name: "Error".into(), message: e.to_string() }),
            }
        }
        "set-fan-config" => fans::set_fan_config(&env, a0, run_priv).await,
        "set-fan-config-multi" => fans::set_fan_config_multi(&env, a0, run_priv).await,
        "get-gaming-cap" => fans::get_gaming_cap(&env),
        "set-gaming-cap" => fans::set_gaming_cap(&env, a0),
        "fan-benchmark" => fans::fan_benchmark(&env, run_priv).await,
        _ => return None,
    })
}

/// Entry point of `rog_call`: a resolved value, or the rejection text Electron's
/// ipcRenderer.invoke gives (`Error invoking remote method '<channel>': TypeError: …`).
/// A fan call that did not get its ticket on arrival (see main.rs) takes one here.
pub async fn call(app: AppHandle, sender: String, channel: String, args: Vec<Value>) -> Result<tauri::ipc::Response, String> {
    let ticket = FAN_CHANNELS.contains(&channel.as_str()).then(|| FAN_ORDER.ticket());
    call_ticketed(app, sender, channel, args, ticket).await
}

/// [`call`] with the fan ticket taken when the message arrived. Fan replies are written with
/// JSON.stringify semantics (js.rs), so values read from fan-curves.json reach the renderer as
/// JSON.parse in Electron gives them (lone surrogates included; ±Infinity, which JSON cannot
/// carry, as null).
pub async fn call_ticketed(app: AppHandle, sender: String, channel: String, args: Vec<Value>, ticket: Option<Ticket>) -> Result<tauri::ipc::Response, String> {
    let reject = |e: js::JsError| format!("Error invoking remote method '{channel}': {e}");
    let ctx = state(&app).ctx.clone();
    if let Some(t) = ticket {
        // get-fan-config blocks the JS thread in Electron (spawnSync): it keeps the turn
        let hold = channel == "get-fan-config";
        if let Some(r) = t.run(hold, fan_call(&ctx, &channel, &args)).await {
            return r.map(|v| tauri::ipc::Response::new(js::stringify(&v))).map_err(reject);
        }
    }
    precheck(&channel, &args).map_err(reject)?;
    let v = dispatch(app, sender, channel, args).await;
    Ok(tauri::ipc::Response::new(serde_json::to_string(&v).unwrap_or_else(|_| "null".into())))
}

pub async fn dispatch(app: AppHandle, sender: String, channel: String, args: Vec<Value>) -> Value {
    let st = state(&app);
    let ctx = st.ctx.clone();
    let ctx = ctx.as_ref();
    let a0 = arg(&args, 0);
    match channel.as_str() {
        "get-gpu-apis" => run_json_module(ctx, "rog_monitor.gpu_info", &sv(&["--json", "--apis"]), 12000).await,
        "list-all-procs" => run_json_module(ctx, "rog_monitor", &sv(&["--procs-all"]), 8000).await,
        "set-profile" => {
            let profile = s(&a0);
            switch_profile(&PROFILE_SWITCHES, &profile, |args, t| async move { run_app(ctx, "busctl", &args, t).await }).await
        }
        "set-gpu-mode" => {
            let mode = s(&a0);
            if !GPU_MODES.contains(&mode.as_str()) {
                return err(format!("Modo GPU no permitido: {mode}"));
            }
            let before = gpu_mode_state(ctx).await;
            let res = run_app(ctx, "supergfxctl", &sv(&["--mode", &mode]), 90000).await;
            let after = gpu_mode_state(ctx).await;
            merge(
                res.to_json(),
                json!({"before": before, "mode": after["mode"], "pending": after["pending"], "pending_action": after["pending_action"], "after": after}),
            )
        }
        // Compares against GitHub's main branch, not the branch the copy tracks (update_plan.rs).
        "check-update" => crate::update_plan::check(&ctx.app_env, &ctx.repo).await,
        "do-update" => {
            let before = run_app(ctx, "git", &sv(&["rev-parse", "HEAD"]), 10000).await;
            let (pull_out, branch, switched) = match crate::update_plan::apply(&ctx.app_env, &ctx.repo).await {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pip = ctx.repo.join(".venv/bin/pip").to_string_lossy().into_owned();
            run_app(ctx, &pip, &sv(&["install", "--quiet", "--upgrade", "-r", "requirements.txt"]), 120000).await;
            let npm = update_desktop_deps(ctx, if before.ok { &before.out } else { "" }).await;
            st.restart_backend();
            json!({"ok": true, "out": pull_out, "npm": npm, "restart": npm == "updated", "branch": branch, "switched": switched})
        }
        "set-battery-limit" => match privb::validate_battery_limit(&a0) {
            None => err(messages::msg("charge_limit_range", &[])),
            Some(v) => priv_json(&run_priv(ctx, "rog-ctl.sh", &sv(&["battery-limit", &v.to_string()]), 30000).await),
        },
        // ---- fans: see `call` (fans.rs, same logic as main.js) ----
        // ---- MangoHud ----
        "get-fps-logging" => {
            json!({"ok": true, "enabled": overlay::read_enabled(&ctx.mangohud_conf(), &overlay::FPS_MARKERS), "mangohud": which(ctx, "mangohud").is_some()})
        }
        "set-fps-logging" => {
            let on = overlay::truthy(&a0);
            if on {
                let _ = std::fs::create_dir_all(ctx.fps_log_dir());
            }
            let lines = vec![format!("output_folder={}", ctx.fps_log_dir().display()), "autostart_log=1".into(), "log_interval=500".into()];
            overlay::write_block(&ctx.mangohud_conf(), &overlay::FPS_MARKERS, on.then_some(lines.as_slice()))
        }
        "get-game-mode" => {
            let metrics = st.overlay_cfg.lock().unwrap().metrics.clone();
            json!({"ok": true, "enabled": overlay::read_enabled(&ctx.mangohud_conf(), &overlay::GAME_MARKERS), "mangohud": which(ctx, "mangohud").is_some(), "missing": overlay::missing_rows(&metrics)})
        }
        "set-game-mode" => {
            let lines = overlay::game_mode_lines(&st.overlay_cfg.lock().unwrap());
            overlay::write_block(&ctx.mangohud_conf(), &overlay::GAME_MARKERS, overlay::truthy(&a0).then_some(lines.as_slice()))
        }
        // ---- export / import configuration ----
        "export-config" => {
            let (configs, too_deep) = export_configs(&ctx.config_dir);
            let bundle = json!({"app": "rog-monitor", "version": ctx.version, "exported_at": now_iso(), "configs": configs});
            let default = ctx.documents_dir().join(format!("rog-monitor-config-{}.json", stamp_date()));
            let Some(path) = app::save_dialog(&app, &messages::msg("export_title", &[]), default, ("JSON", &["json"])).await else { return err("cancelado") };
            if too_deep {
                // JSON.stringify(bundle) throws inside the try (see js::MAX_DEPTH)
                return err(js::STACK_EXCEEDED);
            }
            // JSON.stringify(bundle, null, 2) + '\n': numbers, key order and strings as in JavaScript
            let mut text = js::stringify_pretty(&bundle);
            text.push('\n');
            match write_text(&path, &text) {
                Ok(()) => json!({"ok": true, "path": path.to_string_lossy(), "items": configs.keys().collect::<Vec<_>>()}),
                Err(e) => err(e),
            }
        }
        "import-config" => {
            let Some(path) = app::open_dialog(&app, &messages::msg("import_title", &[]), ("JSON", &["json"])).await else { return err("cancelado") };
            let bundle =
                match std::fs::read_to_string(&path).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string())) {
                    Ok(b) => b,
                    Err(e) => return err(messages::msg("json_invalid", &[("err", &e.to_string())])),
                };
            if bundle.get("app").and_then(Value::as_str) != Some("rog-monitor") || !bundle.get("configs").is_some_and(Value::is_object) {
                return err(messages::msg("config_not_rog", &[]));
            }
            let mut imported = Vec::new();
            for name in CONFIG_FILES {
                let Some(cfg) = bundle["configs"].get(name).filter(|v| overlay::truthy(v)) else { continue };
                let target = ctx.config_dir.join(name);
                if target.exists() {
                    let _ = std::fs::copy(&target, ctx.config_dir.join(format!("{name}.pre-import")));
                }
                // same lock as the fan channels, so an import never interleaves with a save
                if let Err(e) = fans::with_store(&target, || write_json_pretty(&target, cfg)) {
                    return err(e.to_string());
                }
                imported.push(name);
            }
            if imported.is_empty() {
                return err(messages::msg("config_empty", &[]));
            }
            st.restart_backend();
            json!({"ok": true, "items": imported})
        }
        // ---- reports and log ----
        "report-issue" => {
            let remote = run_app(ctx, "git", &sv(&["remote", "get-url", "origin"]), 10000).await;
            if !remote.ok || remote.out.is_empty() {
                return err("sin remoto git");
            }
            let base = remote.out.replacen("git@github.com:", "https://github.com/", 1);
            let base = base.strip_suffix(".git").unwrap_or(&base).to_string();
            let body = s(&a0);
            let tail = read_error_log_tail(ctx, 80);
            let report = ctx.last_issue_report();
            let full = [
                body.clone(),
                String::new(),
                "---".into(),
                "**Registro local reciente:**".into(),
                if tail.is_empty() { "_Sin errores registrados._".into() } else { format!("```jsonl\n{tail}\n```") },
                String::new(),
                format!("TXT local completo: {}", report.display()),
            ]
            .join("\n");
            let _ = std::fs::create_dir_all(&ctx.data_dir).and_then(|_| std::fs::write(&report, format!("{full}\n")));
            let rp = report.to_string_lossy().into_owned();
            let mut len = 1500usize;
            let mut url = issue_url(&base, &body, tail_chars(&tail, len), &rp);
            while url.len() > 7000 && len > 0 {
                len = len.saturating_sub(500);
                url = issue_url(&base, &body, if len > 0 { tail_chars(&tail, len) } else { "" }, &rp);
            }
            open_url(ctx, &url);
            json!({"ok": true, "logPath": rp})
        }
        "record-error" => {
            let payload = if a0.is_object() { a0.clone() } else { json!({"message": s(&a0)}) };
            append_error_log(ctx, "renderer", payload);
            json!({"ok": true, "path": ctx.error_log().to_string_lossy()})
        }
        "get-error-log" => json!({"ok": true, "path": ctx.error_log().to_string_lossy(), "text": read_error_log_tail(ctx, 120)}),
        // ---- disks ----
        "disk-health" => {
            let res = run_priv(ctx, "rog-ctl.sh", &sv(&["smart-summary"]), 30000).await;
            if !res.0.ok {
                return priv_json(&res);
            }
            let mut disks = Vec::new();
            let mut parts: Vec<String> = Vec::new();
            for line in res.0.out.split('\n') {
                if let Some(rest) = line.strip_prefix("===") {
                    parts.push(rest.to_string());
                } else if let Some(last) = parts.last_mut() {
                    last.push('\n');
                    last.push_str(line);
                } else if !line.is_empty() {
                    parts.push(line.to_string());
                }
            }
            for part in parts.iter().filter(|p| !p.is_empty()) {
                let mut lines = part.trim().split('\n');
                let dev = lines.next().unwrap_or("").to_string();
                let info: Vec<String> = lines.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
                disks.push(json!({"device": dev, "info": info}));
            }
            json!({"ok": true, "disks": disks})
        }
        "readSmart" => {
            let Some(device) = privb::validate_device(&a0) else { return err(format!("Dispositivo no permitido: {}", s(&a0))) };
            let res = run_priv(ctx, "rog-ctl.sh", &sv(&["smart-json", &device]), 30000).await;
            if res.1 {
                return json!({"ok": false, "needsInstall": true, "reason": "needs_install", "err": res.0.err});
            }
            if res.0.out.is_empty() {
                return json!({"ok": false, "reason": smart::classify_failure(false, &res.0.err), "err": if res.0.err.is_empty() { "sin salida".into() } else { res.0.err }});
            }
            let j: Value = match serde_json::from_str(&res.0.out) {
                Ok(j) => j,
                Err(e) => return json!({"ok": false, "reason": "invalid", "err": messages::msg("smart_json_invalid", &[("err", &e.to_string())])}),
            };
            if let Some(why) = smart::no_data_reason(&j) {
                return json!({"ok": false, "reason": "no_data", "err": why});
            }
            let now = (crate::util::epoch_secs() * 1000.0) as i64;
            let cached = smart::record_smart(&smart::cache_path(&ctx.home), &device, &j, now);
            merge(json!({"ok": true}), merge(j, json!({"rog_ts_epoch": now / 1000, "rog_cached": cached})))
        }
        // ---- settings ----
        "get-settings" => run_json_module(ctx, "rog_monitor.settings", &sv(&["get"]), 6000).await,
        "save-settings" => {
            let res = run_json_module(ctx, "rog_monitor.settings", &sv(&["update", "--json", &a0.to_string()]), 6000).await;
            if res.get("ok").and_then(Value::as_bool) == Some(true) && settings_need_restart(&a0) {
                st.restart_backend();
            }
            res
        }
        // ---- Aura ----
        "get-aura-state" => {
            let mut res = run_json_module(ctx, "rog_monitor.aura", &sv(&["state"]), 8000).await;
            if res.get("ok") == Some(&Value::Bool(false)) {
                return res;
            }
            res["setup"] = aura_setup_status(ctx).await;
            json!({"ok": true, "aura": res})
        }
        "enable-aura-service" => {
            let res = run_priv(ctx, "enable-asusd.sh", &sv(&["--yes"]), 120000).await;
            if !res.0.ok {
                return priv_json(&res);
            }
            json!({"ok": true, "setup": aura_setup_status(ctx).await, "out": res.0.out})
        }
        "apply-aura" => run_json_module(ctx, "rog_monitor.aura", &sv(&["apply", "--json", &a0.to_string()]), 15000).await,
        "save-aura-profile" => {
            run_json_module(ctx, "rog_monitor.aura", &sv(&["save-profile", "--name", &s(&a0["name"]), "--json", &a0["state"].to_string()]), 8000).await
        }
        "delete-aura-profile" => run_json_module(ctx, "rog_monitor.aura", &sv(&["delete-profile", "--name", &s(&a0)]), 8000).await,
        "set-aura-startup" => {
            let mut a = sv(&["set-startup", "--name", &s(&a0["name"])]);
            if overlay::truthy(&a0["enabled"]) {
                a.push("--enabled".into());
            }
            run_json_module(ctx, "rog_monitor.aura", &a, 8000).await
        }
        "set-music-mode" => {
            if !overlay::truthy(&a0["enabled"]) {
                return st.music.stop(ctx, true).await;
            }
            let handle = app.clone();
            let on_stop: Arc<dyn Fn() + Send + Sync> = Arc::new(move || app::send_to_main(&handle, "music-stopped", ()));
            let handle = app.clone();
            let on_status: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |status| app::send_to_main(&handle, "music-status", status));
            let handle = app.clone();
            let on_external: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |status| app::send_to_main(&handle, "music-external", status));
            let handle = app.clone();
            let on_levels: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |levels| app::send_to_main(&handle, "music-levels", levels));
            st.music.start(st.ctx.clone(), a0["state"].clone(), a0["options"].clone(), on_stop, on_status, on_external, on_levels).await
        }
        "set-music-options" => st.music.set_options(ctx, a0.clone()).await,
        // ---- benchmarks and game sessions ----
        "cpu-benchmark" => run_benchmark(ctx, "cpu", &a0, &arg(&args, 1)).await,
        "gpu-benchmark" => run_benchmark(ctx, "gpu", &a0, &arg(&args, 1)).await,
        // WebKitGTK does not throttle the timers of a minimized window the way Chromium does.
        "set-recording" => json!({"ok": true}),
        "game-session-start" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["start"]), 8000).await,
        "game-session-sample" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["sample", "--id", &s(&a0)]), 12000).await,
        "game-session-stop" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["stop", "--id", &s(&a0)]), 30000).await,
        "game-session-list" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["list"]), 15000).await,
        "game-session-get" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["get", "--id", &s(&a0)]), 30000).await,
        "game-session-compare" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["compare", "--a", &s(&a0["a"]), "--b", &s(&a0["b"])]), 20000).await,
        "game-session-baseline" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["baseline"]), 8000).await,
        "game-session-delete" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["delete", "--id", &s(&a0)]), 8000).await,
        "game-session-note" => run_json_module(ctx, "rog_monitor.game_session", &sv(&["note", "--id", &s(&a0["id"]), "--text", &s(&a0["text"])]), 8000).await,
        "export-benchmark" => {
            let kind = a0["kind"].as_str().filter(|k| !k.is_empty()).unwrap_or("termico").to_string();
            let stamp: String = now_iso().replace([':', 'T'], "-").chars().take(16).collect();
            let default = ctx.documents_dir().join(format!("rog-monitor-benchmark-{kind}-{stamp}.json"));
            let Some(path) = app::save_dialog(&app, "Exportar benchmark", default, ("JSON", &["json"])).await else { return err("cancelado") };
            if let Err(e) = write_text(&path, &s(&a0["text"])) {
                return err(e);
            }
            let mut csv_path = Value::Null;
            if let Some(csv) = a0["csv"].as_str().filter(|c| !c.is_empty()) {
                let p = path.to_string_lossy();
                let base = if p.to_lowercase().ends_with(".json") { p[..p.len() - 5].to_string() } else { p.to_string() };
                let cp = format!("{base}.csv");
                if let Err(e) = write_text(Path::new(&cp), csv) {
                    return err(e);
                }
                csv_path = json!(cp);
            }
            json!({"ok": true, "path": path.to_string_lossy(), "csvPath": csv_path})
        }
        // ---- processes ----
        "kill-process" => {
            let uid = crate::platform::uid();
            let lang = lang_for(&st);
            let handle = app.clone();
            st.killer
                .terminate(&a0, uid, Path::new("/proc"), |id| async move {
                    let (msg, ok, cancel) = procs::confirm_text(&lang, &id.name, id.pid);
                    app::confirm(&handle, MessageDialogKind::Warning, "ROG Monitor", &msg, &ok, &cancel).await
                })
                .await
        }
        // ---- drivers, persistent history and disk usage (same contracts as main.js) ----
        "get-drivers" => run_json_module(ctx, "rog_monitor.drivers", &sv(&["--json"]), 20000).await,
        // More than the four 5 s commands of the reader, so a hung one still ends as a partial reply.
        "list-services" => run_json_module(ctx, "rog_monitor.services", &sv(&["--json"]), 25000).await,
        "memory-users" => match a0.as_str() {
            Some(t @ ("ram" | "integrated" | "dedicated")) => {
                run_json_module(ctx, "rog_monitor.memory_users", &sv(&["--json", "--target", t]), 8000).await
            }
            _ => json!({"ok": false}),
        },
        "history-query" => run_json_module(ctx, "rog_monitor.history_store", &sv(&["query", "--range", history_range(&a0)]), 15000).await,
        "history-export" => {
            let r = history_range(&a0);
            let default = ctx.documents_dir().join(format!("rog-monitor-history-{r}-{}.csv", stamp_date()));
            let Some(path) = app::save_dialog(&app, "Exportar historial (CSV)", default, ("CSV", &["csv"])).await else {
                return json!({"ok": false, "cancelled": true, "err": "cancelado"});
            };
            let out = path.to_string_lossy().into_owned();
            run_json_module(ctx, "rog_monitor.history_store", &sv(&["export", "--range", r, "--out", &out]), 60000).await
        }
        "disk-usage-pick-folder" => match app::pick_folder_dialog(&app, "ROG Monitor", ctx.home.clone()).await {
            Some(p) => json!({"ok": true, "path": p.to_string_lossy()}),
            None => json!({"ok": false, "cancelled": true}),
        },
        "disk-usage-start" => {
            let input = if a0.is_object() { a0["path"].clone() } else { a0.clone() };
            let handle = app.clone();
            let emit: crate::disk_usage::Emit = Arc::new(move |ch, v| app::send_to_main(&handle, ch, v));
            st.disk_scan.start(ctx, &input, emit)
        }
        "disk-usage-cancel" => st.disk_scan.cancel(),
        "disk-usage-check" => st.disk_scan.check(&a0),
        // ---- servers over SSH (fleet-stream.js / fleet.rs) ----
        "fleet-start" => {
            let handle = app.clone();
            let emit: crate::fleet::Emit = Arc::new(move |ch, v| app::send_to_main(&handle, ch, v));
            st.fleet.start(ctx, emit)
        }
        "fleet-stop" => st.fleet.stop(),
        "fleet-command" => st.fleet.send(&a0),
        "fleet-add" => match fleet_add_args(&a0) {
            Some(args) => {
                let ok = crate::util::run_python_module(ctx, "rog_monitor", &args, 10000).await.ok;
                json!({"ok": ok})
            }
            None => json!({"ok": false}),
        },
        "disk-usage-trash" => match crate::disk_usage::trash_args(&a0, st.disk_scan.root_for(&a0).as_deref()) {
            Ok(args) => run_json_module(ctx, "rog_monitor.disk_trash", &args, 30000).await,
            Err(reason) => json!({"ok": false, "reason": reason}),
        },
        // Same checks as the trash (path from the renderer, root from the last scan); disk_reveal
        // checks it again and only opens the file manager.
        "disk-usage-reveal" => match crate::disk_usage::trash_args(&a0, st.disk_scan.root_for(&a0).as_deref()) {
            Ok(args) => run_json_module(ctx, "rog_monitor.disk_reveal", &args, 15000).await,
            Err(reason) => json!({"ok": false, "reason": reason}),
        },
        "export-events" => {
            let default = ctx.documents_dir().join(format!("rog-monitor-eventos-{}.txt", stamp_date()));
            let Some(path) = app::save_dialog(&app, "Exportar eventos", default, ("Texto", &["txt"])).await else { return err("cancelado") };
            match write_text(&path, &s(&a0)) {
                Ok(()) => json!({"ok": true, "path": path.to_string_lossy()}),
                Err(e) => err(e),
            }
        }
        // ---- closes for the Events page (rog_monitor.incidents, same contract as main.js) ----
        "incidents-list" => run_json_module(ctx, "rog_monitor.incidents", &sv(&["list"]), 40000).await,
        "incidents-collect" => run_json_module(ctx, "rog_monitor.incidents", &sv(&["collect"]), 40000).await,
        "incidents-log" => run_json_module(ctx, "rog_monitor.incidents", &sv(&["log", "--id", &s(&a0)]), 40000).await,
        "incidents-preview" => run_json_module(ctx, "rog_monitor.incidents", &sv(&["preview", "--id", &s(&a0)]), 40000).await,
        "incidents-export" => {
            let default = ctx.documents_dir().join(format!("rog-monitor-incident-{}.zip", stamp_date()));
            let Some(path) = app::save_dialog(&app, "ROG Monitor", default, ("Zip", &["zip"])).await else {
                return json!({"ok": false, "code": "cancelled"});
            };
            let out = path.to_string_lossy().into_owned();
            let res = run_json_module(ctx, "rog_monitor.incidents", &sv(&["export", "--id", &s(&a0), "--out", &out]), 40000).await;
            export_reply(&res)
        }
        "app-info" => json!({"appVersion": ctx.version, "coreVersion": ctx.version, "repo": ctx.repo.to_string_lossy(), "shell": "tauri"}),
        // ---- autostart and maintenance ----
        "get-autostart" => match std::fs::read_to_string(ctx.autostart_desktop()) {
            Ok(text) => autostart_reply(entry_mode(&text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => autostart_reply("off"),
            Err(e) => err(e.to_string()),
        },
        "set-autostart" => {
            let Some(mode) = requested_mode(&a0) else { return json!({"ok": false, "code": "invalid_mode"}) };
            let file = ctx.autostart_desktop();
            if mode != "off" {
                let flag = if mode == "background" { " --background" } else { "" };
                let exe = std::env::var("APPIMAGE")
                    .ok()
                    .filter(|p| !p.is_empty())
                    .or_else(|| std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()))
                    .unwrap_or_else(|| "rog-monitor".into());
                let icon = ctx.repo.join("desktop/assets/icon.png");
                let icon = if icon.exists() { icon.to_string_lossy().into_owned() } else { "rog-monitor".into() };
                let content = [
                    "[Desktop Entry]".to_string(),
                    "Type=Application".into(),
                    "Name=ROG Monitor".into(),
                    "Comment=Monitor de hardware para portátiles ASUS ROG".into(),
                    format!("Exec=\"{exe}\"{flag}"),
                    format!("Icon={icon}"),
                    "Terminal=false".into(),
                    "Categories=System;Monitor;".into(),
                    "StartupWMClass=rog-monitor".into(),
                    "X-GNOME-Autostart-enabled=true".into(),
                    String::new(),
                ]
                .join("\n");
                let res = file.parent().map(std::fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| write_atomic(&file, content.as_bytes(), None));
                if let Err(e) = res {
                    return err(e.to_string());
                }
            } else if file.exists() {
                if let Err(e) = std::fs::remove_file(&file) {
                    return err(e.to_string());
                }
            }
            autostart_reply(mode)
        }
        "reinstall-app" => {
            let res = run_app(ctx, "bash", &[ctx.repo.join("scripts/install.sh").to_string_lossy().into_owned()], 180000).await;
            if res.ok {
                st.restart_backend();
            }
            if !res.ok || helper_ok(ctx, "rog-ctl.sh").is_ok() {
                return res.to_json();
            }
            let sys = install_system_integration(&app, ctx).await;
            if sys.get("cancelled") == Some(&Value::Bool(true)) {
                return merge(res.to_json(), json!({"systemSkipped": true}));
            }
            if ok_of(&sys) {
                res.to_json()
            } else {
                json!({"ok": false, "err": messages::msg("system_integration", &[("err", &s(sys.get("err").filter(|e| !s(e).is_empty()).unwrap_or(&sys["out"])))]), "out": res.out})
            }
        }
        "uninstall-app" => {
            for f in [ctx.home.join(".local/bin/monitor"), ctx.home.join(".local/share/applications/rog-monitor.desktop"), ctx.autostart_desktop()] {
                let _ = std::fs::remove_file(f);
            }
            let sys = run_priv(ctx, "rog-monitor-safe-mode.sh", &sv(&["uninstall"]), 60000).await;
            if overlay::truthy(&a0["purge"]) {
                for d in [&ctx.config_dir, &ctx.data_dir] {
                    let _ = std::fs::remove_dir_all(d);
                }
            }
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(800)).await;
                app::real_quit(&handle);
            });
            json!({"ok": true, "systemRemoved": sys.0.ok, "systemErr": if sys.0.ok { String::new() } else { sys.0.err }})
        }
        // ---- overlay ----
        "list-displays" => {
            let (list, primary) = app::displays(&app);
            let cfg = st.overlay_cfg.lock().unwrap().clone();
            let pick = overlay::pick_display(&list, &cfg, primary);
            let size = overlay::fit_size(st.overlay_fit.lock().unwrap().as_ref());
            let range = pick.as_ref().map(|p| overlay::offset_range(&p.0, size, &cfg.corner)).unwrap_or(Value::Null);
            let place = pick.as_ref().map(|p| overlay::placement(&p.0, size, &cfg.corner)).unwrap_or(Value::Null);
            json!({"ok": true, "displays": overlay::display_summary(&list, primary), "current": cfg,
                "active": pick.as_ref().map(|p| json!(p.1)).unwrap_or(Value::Null), "fallback": pick.is_some_and(|p| p.2), "mode": st.overlay_mode(),
                "offsetRange": range, "placement": place})
        }
        "set-overlay" => {
            let next = {
                let mut c = st.overlay_cfg.lock().unwrap();
                *c = overlay::normalize_cfg(&a0, &c);
                c.clone()
            };
            app::apply_overlay(&app);
            if overlay::read_enabled(&ctx.mangohud_conf(), &overlay::GAME_MARKERS) {
                let lines = overlay::game_mode_lines(&next);
                overlay::write_block(&ctx.mangohud_conf(), &overlay::GAME_MARKERS, Some(lines.as_slice()));
            }
            json!({"ok": true, "current": next})
        }
        "overlay-fit" => {
            if sender == OVERLAY && app::overlay_exists(&app) {
                *st.overlay_fit.lock().unwrap() = Some(a0);
                app::position_overlay(&app);
            }
            Value::Null
        }
        "set-overlay-compat" => {
            let mode = st.overlay_mode();
            let on = overlay::truthy(&a0);
            if on && mode["xwayland"] != Value::Bool(true) {
                return json!({"ok": false, "code": "no_xwayland"});
            }
            let mut patch = Map::new();
            patch.insert("overlay_xwayland".into(), json!(on));
            st.write_config(patch);
            json!({"ok": true, "compat": on, "restart": mode["session"] == "wayland" && Value::Bool(on) != mode["x11Active"]})
        }
        "relaunch-app" => {
            st.quitting.store(true, Ordering::SeqCst);
            if let Some(b) = st.bridge() {
                b.stop();
            }
            st.music.kill_now();
            st.disk_scan.kill_now();
            st.fleet.stop();
            app.restart();
        }
        // ---- window and closing ----
        "app-quit" => {
            app::real_quit(&app);
            json!({"ok": true})
        }
        "close-choice" => {
            st.close_prompt_open.store(false, Ordering::SeqCst);
            let choice = s(&a0["choice"]);
            if overlay::truthy(&a0["remember"]) && ["quit", "minimize", "tray"].contains(&choice.as_str()) {
                let mut patch = Map::new();
                patch.insert("close_action".into(), json!(choice));
                st.write_config(patch);
            }
            match choice.as_str() {
                "quit" => app::real_quit(&app),
                "minimize" => app::minimize_main(&app),
                "tray" => app::close_to_tray(&app),
                _ => {}
            }
            json!({"ok": true})
        }
        // ---- power control ----
        // AMD GPU (amdgpu sysfs): read without root, change through rog-ctl.sh (same as main.js)
        "get-amdgpu" => run_json_module(ctx, "rog_monitor.amdgpu_ctl", &sv(&["--json"]), 8000).await,
        "set-amdgpu" => {
            let null = Value::Null;
            let field = |k: &str| a0.get(k).unwrap_or(&null).clone();
            match privb::amdgpu_args(&field("card"), &field("action"), &field("value")) {
                None => err(messages::msg("amdgpu_bad_request", &[])),
                Some(v) => {
                    let refs: Vec<&str> = v.iter().map(String::as_str).collect();
                    priv_json(&run_priv(ctx, "rog-ctl.sh", &sv(&refs), 30000).await)
                }
            }
        }
        "get-power-control" => run_json_module(ctx, "rog_monitor.power_control", &sv(&["state"]), 8000).await,
        "get-device-docs" => match std::fs::read_to_string(ctx.repo.join("src/rog_monitor/device_docs.json"))
            .map_err(|e| e.to_string())
            .and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string()))
        {
            Ok(j) => {
                let docs = j
                    .get("entries")
                    .filter(|v| overlay::truthy(v))
                    .or_else(|| j.get("docs").filter(|v| overlay::truthy(v)))
                    .cloned()
                    .unwrap_or_else(|| json!([]));
                json!({"ok": true, "docs": docs, "schema": j.get("_schema").cloned().unwrap_or(Value::Null)})
            }
            Err(e) => err(e),
        },
        "open-external" => {
            let url = s(&a0);
            let lower = url.to_lowercase();
            if a0.is_string() && (lower.starts_with("http://") || lower.starts_with("https://")) {
                if open_url(ctx, &url) {
                    json!({"ok": true})
                } else {
                    err("no pude abrir el navegador")
                }
            } else {
                err("URL no permitida")
            }
        }
        "set-power-control" => {
            const ATTRS: [&str; 4] = ["pl1", "pl2", "dynamic_boost", "thermal_target"];
            const CLOCKS: [&str; 2] = ["base_clock_offset", "mem_clock_offset"];
            let mut changes = Map::new();
            for key in ATTRS.iter().chain(CLOCKS.iter()) {
                match a0.get(*key) {
                    None => continue,
                    Some(Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => {
                        changes.insert((*key).into(), json!(fans::js_round(n.as_f64().unwrap()) as i64));
                    }
                    Some(_) => return err(messages::msg("power_value_invalid", &[("key", key)])),
                }
            }
            if changes.is_empty() {
                return err(messages::msg("power_no_values", &[]));
            }
            if ATTRS.iter().any(|k| changes.contains_key(*k)) {
                if let Err(e) = helper_ok(ctx, "apply-power-control.sh") {
                    return e;
                }
            }
            if CLOCKS.iter().any(|k| changes.contains_key(*k)) {
                if let Err(e) = helper_ok(ctx, "apply-gpu-clocks.sh") {
                    return e;
                }
            }
            let res = run_json_module(ctx, "rog_monitor.power_control", &sv(&["apply", "--json", &Value::Object(changes).to_string()]), 25000).await;
            if res.is_null() || res.get("ok") == Some(&Value::Bool(false)) {
                return res;
            }
            let flat = if res.get("state").is_some_and(Value::is_object) { res["state"].clone() } else { res.clone() };
            merge(flat, json!({"ok": true, "applied": res.get("applied").cloned().unwrap_or(Value::Null)}))
        }
        "reset-power-control" => {
            let state = run_json_module(ctx, "rog_monitor.power_control", &sv(&["state"]), 8000).await;
            if state.is_null() || state.get("ok") == Some(&Value::Bool(false)) {
                return state;
            }
            let mut defaults = Map::new();
            for key in privb::POWER_KEYS {
                let c = &state["controls"][key];
                if c["writable"].as_bool() == Some(true) {
                    if let Some(d) = c["default"].as_f64() {
                        defaults.insert(key.into(), json!(fans::js_round(d) as i64));
                    }
                }
            }
            let Some(pargs) = privb::power_args(&defaults) else { return err("No hay defaults que restaurar.") };
            let res = run_priv(ctx, "apply-power-control.sh", &pargs, 20000).await;
            if !res.0.ok {
                return priv_json(&res);
            }
            run_json_module(ctx, "rog_monitor.power_control", &sv(&["state"]), 8000).await
        }
        // ---- thermal guard ----
        "get-thermal-guardian" => {
            let active = run_app(ctx, "systemctl", &sv(&["is-active", GUARDIAN_SERVICE]), 4000).await;
            let enabled = run_app(ctx, "systemctl", &sv(&["is-enabled", GUARDIAN_SERVICE]), 4000).await;
            merge(
                json!({"ok": true, "active": active.out == "active", "enabled": enabled.out == "enabled",
                    "scriptExists": ctx.repo.join("scripts/rog-thermal-guardian.sh").exists()}),
                merge(
                    read_guardian_override(),
                    json!({"serviceUnit": GUARDIAN_SERVICE, "status": if active.out.is_empty() { "unknown".into() } else { active.out },
                    "lastDecision": guardian_last_decision(ctx)}),
                ),
            )
        }
        "set-thermal-guardian" => {
            // (null/undefined payloads were rejected in `call_ticketed`)
            let (mode, cpu, gpu) = guardian_ceilings(&a0);
            let enabled = js::truthy(a0.get("enabled"));
            let dry = js::truthy(a0.get("dry"));
            let Some(argv) = privb::guardian_args(enabled, mode, &json!(cpu), &json!(gpu), Some(&json!(dry))) else {
                return err(messages::msg("guardian_params_invalid", &[]));
            };
            let res = run_priv(ctx, "rog-ctl.sh", &argv, 30000).await;
            if !res.0.ok {
                let mut v = json!({"ok": false, "err": res.0.err});
                if res.1 {
                    v["needsInstall"] = json!(true);
                }
                return v;
            }
            let active = run_app(ctx, "systemctl", &sv(&["is-active", GUARDIAN_SERVICE]), 4000).await;
            let mut r = json!({"ok": true, "active": active.out == "active", "enabled": a0.get("enabled").cloned().unwrap_or(Value::Null),
                "cpuCeiling": cpu, "gpuCeiling": gpu, "ceiling": gpu, "mode": mode, "dry": dry});
            if a0.get("enabled").is_none() {
                // `enabled: undefined` is not serialized
                r.as_object_mut().map(|m| m.shift_remove("enabled"));
            }
            r
        }
        "zoom" => {
            // Chromium level: factor = 1.2^level (same storage in localStorage)
            let level = a0.as_f64().unwrap_or(0.0).clamp(-3.0, 4.0);
            if let Some(w) = app.get_webview_window(&sender) {
                let _ = w.set_zoom(1.2f64.powf(level));
            }
            json!({"ok": true, "level": level})
        }
        other => {
            append_error_log(ctx, "tauri-unknown-channel", json!({"channel": other}));
            err(format!("canal desconocido: {other}"))
        }
    }
}

async fn install_system_integration(app: &AppHandle, ctx: &Ctx) -> Value {
    let installer = ctx.repo.join("scripts/install-system.sh");
    if !installer.exists() {
        return err(messages::msg("installer_missing", &[("path", &installer.display().to_string())]));
    }
    let i = installer.display();
    let detail = format!(
        "Instalar la integración de sistema (root) / Install system integration (root)\n\n\
         Se ejecutará con permisos de administrador:\n  /usr/bin/pkexec /usr/bin/bash {i}\n\n\
         Copia los ayudantes a /usr/local/libexec/rog-monitor y el paquete Python a /usr/local/lib/rog-monitor (dueño root), \
         e instala/reinicia el servicio de ventiladores.\nRevisa el script antes si quieres: es el único código del repo que corre como root.\n\n\
         It runs {i} as root: it copies the helpers to /usr/local/libexec/rog-monitor and the Python package to /usr/local/lib/rog-monitor (root-owned). Review it first if you wish."
    );
    let yes = app::confirm(app, MessageDialogKind::Info, "ROG Monitor", &detail, "Instalar / Install", "Cancelar / Cancel").await;
    if yes != Some(true) {
        return json!({"ok": false, "cancelled": true, "err": "cancelado / cancelled"});
    }
    run(privb::PKEXEC, &["/usr/bin/bash".to_string(), installer.to_string_lossy().into_owned()], 180000, &ctx.priv_env, &ctx.repo).await.to_json()
}

/// Applies the start-up Aura profile with retries (asusd may take a while to come up).
pub async fn aura_startup_with_retry(ctx: Arc<Ctx>) {
    for attempt in 1..=6 {
        let res = run_json_module(&ctx, "rog_monitor.aura", &sv(&["apply-startup"]), 10000).await;
        if res.get("ok").and_then(Value::as_bool) == Some(true) || overlay::truthy(res.get("skipped").unwrap_or(&Value::Null)) {
            return;
        }
        if attempt == 6 {
            let e = res.get("err").or(res.get("error")).or(res.get("out")).cloned().unwrap_or(Value::Null);
            append_error_log(&ctx, "aura-startup-failed", json!({"attempt": attempt, "err": e}));
            return;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

/// Same as main.js updateDesktopDeps: `npm ci` in desktop/ only when the pull changed
/// desktop/package-lock.json. "skipped", "updated", "failed" or "missing" (no npm).
async fn update_desktop_deps(ctx: &Ctx, before: &str) -> &'static str {
    if before.is_empty() {
        return "skipped";
    }
    let range = format!("{before}..HEAD");
    let diff = run_app(ctx, "git", &sv(&["diff", "--name-only", &range, "--", "desktop/package-lock.json"]), 10000).await;
    if !diff.ok || diff.out.is_empty() {
        return "skipped";
    }
    if !run_app(ctx, "npm", &sv(&["--version"]), 10000).await.ok {
        return "missing";
    }
    let ci = run_app(ctx, "npm", &sv(&["--prefix", "desktop", "ci", "--no-audit", "--no-fund"]), 600000).await;
    if ci.ok {
        "updated"
    } else {
        "failed"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fleet_add_takes_only_plain_text() {
        let got = fleet_add_args(&json!({"alias": "web 02; true", "target": "u@host", "identity": "/k id"}));
        assert_eq!(got.unwrap(), ["--fleet-add", "web 02; true", "u@host", "--fleet-key", "/k id"]);
        assert_eq!(fleet_add_args(&json!({"alias": "a", "target": "u@host"})).unwrap().len(), 3);
        for bad in [json!(null), json!({"alias": "a"}), json!({"alias": "-a", "target": "u@host"}), json!({"alias": "a", "target": "u@host", "identity": 1})] {
            assert_eq!(fleet_add_args(&bad), None, "{bad}");
        }
    }

    #[test]
    fn autostart_modes_are_checked_and_read_back() {
        assert_eq!(requested_mode(&json!(true)), Some("background"));
        assert_eq!(requested_mode(&json!(false)), Some("off"));
        for mode in ["off", "background", "window"] {
            assert_eq!(requested_mode(&json!(mode)), Some(mode));
        }
        for bad in [json!("minimized"), json!("OFF"), json!(""), json!(null), json!(1), json!(["window"])] {
            assert_eq!(requested_mode(&bad), None, "{bad}");
        }
        assert_eq!(entry_mode("[Desktop Entry]\nExec=/opt/rog/start.sh --minimized\n"), "background");
        assert_eq!(entry_mode("Exec=\"/opt/rog monitor/rog-monitor\" --background\n"), "background");
        assert_eq!(entry_mode("Exec=\"/opt/a --minimized/rog-monitor\"\n"), "window");
    }

    #[test]
    fn fan_requests_are_recognized_like_the_command_reads_them() {
        let p = json!({"channel": "set-gaming-cap", "args": [5000]});
        assert_eq!(fan_request("rog_call", &p), Some(("set-gaming-cap".into(), vec![json!(5000)])));
        assert_eq!(fan_request("rog_call", &json!({"channel": "get-gaming-cap"})), Some(("get-gaming-cap".into(), vec![])));
        assert_eq!(fan_request("rog_call", &json!({"channel": "get-gaming-cap", "args": null})), Some(("get-gaming-cap".into(), vec![])));
        assert_eq!(fan_request("rog_call", &json!({"channel": "set-profile", "args": []})), None);
        assert_eq!(fan_request("rog_call", &json!({"channel": "set-gaming-cap", "args": 5})), None, "left to the generated handler");
        assert_eq!(fan_request("other", &p), None);
        assert_eq!(fan_request("rog_call", &json!({"channel": 3})), None);
    }

    /// Calls issued in one tick: the second set-gaming-cap's task starts first and the first
    /// one's task starts late, yet the store ends with the second value and a read issued after
    /// both sees it, as with Electron's single JS thread.
    #[cfg(unix)]
    #[test]
    fn same_tick_fan_calls_complete_in_issue_order() {
        let root = std::env::temp_dir().join(format!("rogorder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let env = Arc::new(fans::FanEnv {
            store: root.join("fan-curves.json"),
            sync_script: root.join("none.sh"),
            hwmon: root.join("hwmon"),
            env: Default::default(),
        });
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap();
        for round in 0..20 {
            let q: &'static Queue = Box::leak(Box::new(Queue::new()));
            let (t1, t2, t3) = (q.ticket(), q.ticket(), q.ticket());
            let (e1, e2, e3) = (env.clone(), env.clone(), env.clone());
            let read = rt.spawn(t3.run(false, async move { fans::get_gaming_cap(&e3) }));
            let second = rt.spawn(t2.run(false, async move { fans::set_gaming_cap(&e2, Some(&json!(6000 + round))) }));
            let first = rt.spawn(async move {
                tokio::time::sleep(Duration::from_millis(15)).await;
                t1.run(false, async move { fans::set_gaming_cap(&e1, Some(&json!(5000 + round))) }).await
            });
            let (a, b, c) = rt.block_on(async { (first.await.unwrap().unwrap(), second.await.unwrap().unwrap(), read.await.unwrap().unwrap()) });
            assert_eq!((a["rpm"].clone(), b["rpm"].clone(), c["rpm"].clone()), (json!(5000 + round), json!(6000 + round), json!(6000 + round)));
            let file: Value = serde_json::from_str(&std::fs::read_to_string(&env.store).unwrap()).unwrap();
            assert_eq!(file["gaming_cap_rpm"], json!(6000 + round), "round {round}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn profile_switch_holds_or_reports_the_real_profile() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        // Fake bus. `read` is ActiveProfile after set number n (None: unreadable); `newer` is a later click.
        let switch = |set_ok: bool, read: fn(u32) -> Option<&'static str>, newer: bool| {
            let latest = AtomicU64::new(0);
            let mut sets = 0;
            let reply = rt.block_on(switch_profile(&latest, "performance", |args, _| {
                let is_set = args[1] == "set-property";
                if is_set {
                    sets += 1;
                } else if newer {
                    latest.fetch_add(1, Ordering::SeqCst);
                }
                let out = read(sets).map(|p| format!("s \"{p}\""));
                let ok = if is_set { set_ok } else { out.is_some() };
                let done = RunOut { ok, out: out.unwrap_or_default(), err: String::new() };
                async move { done }
            }));
            (reply, sets)
        };
        let ok = json!({"ok": true, "profile": "performance", "applied": true});
        assert_eq!(switch(true, |_| Some("performance"), false), (ok.clone(), 1));
        assert_eq!(switch(true, |n| if n == 1 { Some("balanced") } else { Some("performance") }, false), (ok, 2));
        let failure = |(reply, sets): (Value, u32)| (reply["code"].clone(), reply["profile"].clone(), sets);
        assert_eq!(failure(switch(true, |_| Some("balanced"), false)), (json!("profile_not_held"), json!("balanced"), 4));
        assert_eq!(failure(switch(false, |_| Some("balanced"), false)), (json!("profile_set_failed"), json!("balanced"), 1));
        assert_eq!(failure(switch(true, |_| None, false)), (json!("profile_read_failed"), Value::Null, 1));
        assert_eq!(failure(switch(true, |_| Some("performance"), true)), (json!("superseded"), json!("performance"), 1));
    }

    #[test]
    fn thermal_guardian_payloads_like_main_js() {
        // undefined/null payloads throw before any pkexec (the same TypeError as V8)
        let e = precheck("set-thermal-guardian", &[]).unwrap_err();
        assert_eq!(e.to_string(), "TypeError: Cannot destructure property 'enabled' of 'undefined' as it is undefined.");
        let e = precheck("set-thermal-guardian", &[Value::Null]).unwrap_err();
        assert_eq!(e.to_string(), "TypeError: Cannot destructure property 'enabled' of 'object null' as it is null.");
        // other primitives destructure to undefined fields, as in JavaScript
        for p in [json!(5), json!("gaming"), json!(true), json!([1])] {
            assert!(precheck("set-thermal-guardian", std::slice::from_ref(&p)).is_ok());
            assert_eq!(guardian_ceilings(&p), ("protection", 92, 83));
        }
        assert!(precheck("set-profile", &[]).is_ok());
        // Number(x) || def, then Math.round and the clamp
        let c = |v: Value| guardian_ceilings(&v);
        assert_eq!(c(json!({"mode": "gaming"})), ("gaming", 95, 87));
        assert_eq!(c(json!({"cpuCeiling": "Infinity", "gpuCeiling": "-Infinity"})), ("protection", 100, 70));
        assert_eq!(c(json!({"cpuCeiling": "1e400", "ceiling": "0x50"})), ("protection", 100, 80));
        assert_eq!(c(json!({"cpuCeiling": 0, "gpuCeiling": 0, "ceiling": 75})), ("protection", 92, 75), "0 || ceiling");
        assert_eq!(c(json!({"cpuCeiling": "abc", "gpuCeiling": null})), ("protection", 92, 83));
        assert_eq!(c(json!({"cpuCeiling": 84.5, "gpuCeiling": [77.4]})), ("protection", 85, 77));
        assert_eq!(c(json!({"cpuCeiling": -3, "mode": "Gaming"})), ("protection", 70, 83));
    }

    #[test]
    fn export_reads_configs_like_json_parse() {
        let dir = std::env::temp_dir().join(format!("rogexport-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fan-curves.json"), r#"{"b":6100.0,"1":1e400,"s":"\ud800","n":12345678901234567}"#).unwrap();
        std::fs::write(dir.join("aura.json"), "{bad").unwrap();
        let (configs, deep) = export_configs(&dir);
        assert!(!deep);
        assert_eq!(configs.keys().collect::<Vec<_>>(), ["fan-curves.json"]);
        let bundle = json!({"configs": configs});
        assert_eq!(
            js::stringify_pretty(&bundle),
            "{\n  \"configs\": {\n    \"fan-curves.json\": {\n      \"1\": null,\n      \"b\": 6100,\n      \"s\": \"\\ud800\",\n      \"n\": 12345678901234568\n    }\n  }\n}"
        );
        std::fs::write(dir.join("config.json"), format!("{}1{}", "[".repeat(js::MAX_DEPTH + 1), "]".repeat(js::MAX_DEPTH + 1))).unwrap();
        assert!(export_configs(&dir).1, "past MAX_DEPTH: the export fails like JSON.stringify");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn gpu_pending_cleanup_matches_js() {
        assert_eq!(clean_gpu_pending(" Hybrid ", "hybrid"), Value::Null);
        assert_eq!(clean_gpu_pending("Integrated", "Hybrid"), json!("Integrated"));
        assert_eq!(clean_gpu_action("NoAction"), Value::Null);
        assert_eq!(clean_gpu_action("Logout"), json!("Logout"));
    }

    #[test]
    fn issue_url_fits_and_encodes_like_urlsearchparams() {
        let u = issue_url("https://github.com/a/b", "hola mundo", "", "/tmp/x.txt");
        assert!(u.starts_with("https://github.com/a/b/issues/new?title=%5Bbug%5D+&body=hola+mundo"));
        assert!(u.ends_with("&labels=bug"));
        assert_eq!(tail_chars("ñandú", 3), "ndú");
    }

    #[test]
    fn benchmark_clamps() {
        assert_eq!(clamp_int(&json!(30), 5, 600, 45), 30);
        assert_eq!(clamp_int(&json!(3), 5, 600, 45), 45);
        assert_eq!(clamp_int(&json!(30.5), 5, 600, 45), 45);
        assert_eq!(clamp_int(&json!("30"), 5, 600, 45), 45);
    }

    #[test]
    fn cpu_benchmark_also_runs_the_split_like_electron() {
        let (args, timeout) = benchmark_args("cpu", &json!(30), &json!({"warmup": 5, "reps": 1}));
        assert_eq!(args, sv(&["cpu", "--seconds", "30", "--warmup", "5", "--reps", "1", "--split-seconds", "3"]));
        // main.js: (reps * (sec + warmup + 12) + 25 + BENCH_SPLIT_BUDGET_S) * 1000, budget = 2*6*5+5+30 = 95
        assert_eq!(timeout, (47 + 25 + 95) * 1000);
        let (args, timeout) = benchmark_args("gpu", &json!(30), &json!({}));
        assert!(!args.iter().any(|a| a == "--split-seconds"));
        assert_eq!(timeout, (47 + 25) * 1000);
    }

    #[test]
    fn a_failed_incident_export_returns_no_folder() {
        let failed = json!({"ok": false, "err": "Command failed: --out /home/someone/picked.zip"});
        assert_eq!(export_reply(&failed), json!({"ok": false, "code": "failed"}));
        let full = json!({"ok": false, "code": "write_failed"});
        assert_eq!(export_reply(&full), full);
        let saved = json!({"ok": true, "path_name": "picked.zip"});
        assert_eq!(export_reply(&saved), saved);
    }

    #[test]
    fn settings_restart_keys() {
        assert!(settings_need_restart(&json!({"lang": "es"})));
        assert!(!settings_need_restart(&json!({"theme": "x"})));
    }
}
