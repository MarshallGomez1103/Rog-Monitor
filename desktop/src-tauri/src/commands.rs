//! IPC dispatcher: the same channels as `ipcMain.handle` in desktop/main.js, with the same
//! response shapes, so the renderer works unchanged on top of window.rog.

use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::MessageDialogKind;

use crate::app::{self, state, OVERLAY};
use crate::ctx::Ctx;
use crate::util::{
    append_error_log, err, now_iso, read_error_log_tail, read_json_object, run, run_app, run_json_module, sv, which, write_atomic, write_json_pretty, RunOut,
};
use crate::{fans, overlay, privb, procs, smart};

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
        "statusHint": if !unit { "asusd todavía no está instalado/configurado en systemd." }
            else if !is_active { "asusd existe pero no está corriendo." } else { "asusd está activo." },
    })
}

fn clamp_int(v: &Value, lo: i64, hi: i64, d: i64) -> i64 {
    match v.as_f64() {
        Some(f) if f.fract() == 0.0 && f >= lo as f64 && f <= hi as f64 => f as i64,
        _ => d,
    }
}

async fn run_benchmark(ctx: &Ctx, kind: &str, seconds: &Value, opts: &Value) -> Value {
    let sec = if seconds.is_null() { 45 } else { clamp_int(seconds, 5, 600, 45) };
    let warm = clamp_int(opts.get("warmup").unwrap_or(&Value::Null), 0, 60, 5);
    let reps = clamp_int(opts.get("reps").unwrap_or(&Value::Null), 1, 10, 1);
    let timeout = ((reps * (sec + warm + 12) + 25) * 1000) as u64;
    run_json_module(
        ctx,
        "rog_monitor.benchmarks",
        &sv(&[kind, "--seconds", &sec.to_string(), "--warmup", &warm.to_string(), "--reps", &reps.to_string()]),
        timeout,
    )
    .await
}

fn stamp_date() -> String {
    now_iso()[..10].to_string()
}

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| e.to_string())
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
    std::process::Command::new("xdg-open")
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
pub async fn call(app: AppHandle, sender: String, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let ctx = state(&app).ctx.clone();
    if let Some(r) = fan_call(&ctx, &channel, &args).await {
        return r.map_err(|e| format!("Error invoking remote method '{channel}': {e}"));
    }
    Ok(dispatch(app, sender, channel, args).await)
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
            let mut setargs = sv(&["--system", "set-property"]);
            setargs.extend(sv(&PPD));
            setargs.extend(sv(&["ActiveProfile", "s", &profile]));
            let res = run_app(ctx, "busctl", &setargs, 10000).await;
            if !res.ok {
                return res.to_json();
            }
            let mut getargs = sv(&["--system", "get-property"]);
            getargs.extend(sv(&PPD));
            getargs.push("ActiveProfile".into());
            for _ in 0..5 {
                let got = run_app(ctx, "busctl", &getargs, 3000).await;
                if got.ok && got.out.contains(&format!("\"{profile}\"")) {
                    return json!({"ok": true, "profile": profile, "applied": true});
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            json!({"ok": true, "profile": profile, "applied": false})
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
        "check-update" => {
            let fetch = run_app(ctx, "git", &sv(&["fetch", "--quiet"]), 30000).await;
            if !fetch.ok {
                return err(if fetch.err.is_empty() { "git fetch failed".into() } else { fetch.err });
            }
            let count = run_app(ctx, "git", &sv(&["rev-list", "--count", "HEAD..@{upstream}"]), 10000).await;
            let log = run_app(ctx, "git", &sv(&["log", "--oneline", "HEAD..@{upstream}", "-5"]), 10000).await;
            json!({"ok": count.ok, "behind": count.out.parse::<i64>().unwrap_or(0), "log": log.out})
        }
        "do-update" => {
            let pull = run_app(ctx, "git", &sv(&["pull", "--ff-only"]), 60000).await;
            if !pull.ok {
                return pull.to_json();
            }
            let pip = ctx.repo.join(".venv/bin/pip").to_string_lossy().into_owned();
            run_app(ctx, &pip, &sv(&["install", "--quiet", "--upgrade", "-r", "requirements.txt"]), 120000).await;
            st.restart_backend();
            json!({"ok": true, "out": pull.out})
        }
        "set-battery-limit" => match privb::validate_battery_limit(&a0) {
            None => err("El límite debe ser un entero entre 20 y 100."),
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
            let mut configs = Map::new();
            for name in CONFIG_FILES {
                if let Some(v) = std::fs::read_to_string(ctx.config_dir.join(name)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
                    configs.insert(name.into(), v);
                }
            }
            let bundle = json!({"app": "rog-monitor", "version": ctx.version, "exported_at": now_iso(), "configs": configs});
            let default = ctx.documents_dir().join(format!("rog-monitor-config-{}.json", stamp_date()));
            let Some(path) = app::save_dialog(&app, "Exportar configuración", default, ("JSON", &["json"])).await else { return err("cancelado") };
            let mut text = serde_json::to_string_pretty(&bundle).unwrap_or_default();
            text.push('\n');
            match write_text(&path, &text) {
                Ok(()) => json!({"ok": true, "path": path.to_string_lossy(), "items": configs.keys().collect::<Vec<_>>()}),
                Err(e) => err(e),
            }
        }
        "import-config" => {
            let Some(path) = app::open_dialog(&app, "Importar configuración", ("JSON", &["json"])).await else { return err("cancelado") };
            let bundle =
                match std::fs::read_to_string(&path).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string())) {
                    Ok(b) => b,
                    Err(e) => return err(format!("JSON inválido: {e}")),
                };
            if bundle.get("app").and_then(Value::as_str) != Some("rog-monitor") || !bundle.get("configs").is_some_and(Value::is_object) {
                return err("Ese archivo no es una configuración de ROG Monitor.");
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
                return err("El archivo no traía configuraciones.");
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
                Err(e) => return json!({"ok": false, "reason": "invalid", "err": format!("JSON inválido de smartctl: {e}")}),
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
            st.music.start(st.ctx.clone(), a0["state"].clone(), a0["options"].clone(), on_stop).await
        }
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
            let uid = unsafe { libc::getuid() };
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
        "export-events" => {
            let default = ctx.documents_dir().join(format!("rog-monitor-eventos-{}.txt", stamp_date()));
            let Some(path) = app::save_dialog(&app, "Exportar eventos", default, ("Texto", &["txt"])).await else { return err("cancelado") };
            match write_text(&path, &s(&a0)) {
                Ok(()) => json!({"ok": true, "path": path.to_string_lossy()}),
                Err(e) => err(e),
            }
        }
        "app-info" => json!({"appVersion": ctx.version, "coreVersion": ctx.version, "repo": ctx.repo.to_string_lossy(), "shell": "tauri"}),
        // ---- autostart and maintenance ----
        "get-autostart" => json!({"ok": true, "enabled": ctx.autostart_desktop().exists()}),
        "set-autostart" => {
            let file = ctx.autostart_desktop();
            if overlay::truthy(&a0) {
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
                    format!("Exec=\"{exe}\" --minimized"),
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
            json!({"ok": true, "enabled": overlay::truthy(&a0)})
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
                json!({"ok": false, "err": format!("Integración de sistema: {}", s(sys.get("err").filter(|e| !s(e).is_empty()).unwrap_or(&sys["out"]))), "out": res.out})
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
            json!({"ok": true, "displays": overlay::display_summary(&list, primary), "current": cfg,
                "active": pick.as_ref().map(|p| json!(p.1)).unwrap_or(Value::Null), "fallback": pick.is_some_and(|p| p.2), "mode": st.overlay_mode()})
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
            if overlay::truthy(&a0["remember"]) && (choice == "quit" || choice == "tray") {
                let mut patch = Map::new();
                patch.insert("close_action".into(), json!(choice));
                st.write_config(patch);
            }
            if choice == "quit" {
                app::real_quit(&app);
            } else if choice == "tray" {
                app::hide_main(&app);
            }
            json!({"ok": true})
        }
        // ---- power control ----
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
                    Some(_) => return err(format!("Valor inválido para {key}: se esperaba un número.")),
                }
            }
            if changes.is_empty() {
                return err("No hay valores válidos para aplicar.");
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
            let mode = if a0["mode"] == "gaming" { "gaming" } else { "protection" };
            let (dc, dg) = if mode == "gaming" { (95.0, 87.0) } else { (92.0, 83.0) };
            let or_def = |v: f64, d: f64| if v.is_finite() && v != 0.0 { v } else { d };
            let cpu = fans::js_round(or_def(fans::js_number(a0.get("cpuCeiling")), dc)).clamp(70.0, 100.0) as i64;
            let gsrc = if overlay::truthy(a0.get("gpuCeiling").unwrap_or(&Value::Null)) { a0.get("gpuCeiling") } else { a0.get("ceiling") };
            let gpu = fans::js_round(or_def(fans::js_number(gsrc), dg)).clamp(70.0, 87.0) as i64;
            let enabled = overlay::truthy(&a0["enabled"]);
            let dry = overlay::truthy(&a0["dry"]);
            let Some(argv) = privb::guardian_args(enabled, mode, &json!(cpu), &json!(gpu), Some(&json!(dry))) else {
                return err("Parámetros del guardián inválidos.");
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
            json!({"ok": true, "active": active.out == "active", "enabled": a0.get("enabled").cloned().unwrap_or(Value::Null),
                "cpuCeiling": cpu, "gpuCeiling": gpu, "ceiling": gpu, "mode": mode, "dry": dry})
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
        return err(format!("No encontré {}", installer.display()));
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn settings_restart_keys() {
        assert!(settings_need_restart(&json!({"lang": "es"})));
        assert!(!settings_need_restart(&json!({"theme": "x"})));
    }
}
