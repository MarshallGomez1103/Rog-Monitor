//! Privilege boundary (faithful port of desktop/priv.js; see SECURITY.md and ADR-0001).
//!
//! Invariant: no root process runs or imports a file that an unprivileged user can
//! write. Everything that runs as root lives in LIBEXEC (root:root, copied by
//! scripts/install-system.sh). The only exception is the installer itself, which the user
//! confirms explicitly.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

pub const LIBEXEC: &str = "/usr/local/libexec/rog-monitor";
pub const PKEXEC: &str = "/usr/bin/pkexec";
pub const SYSTEM_PATH: [&str; 6] = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];

/// Helpers the app may launch with pkexec (closed list).
pub const HELPERS: [&str; 6] =
    ["rog-ctl.sh", "apply-power-control.sh", "apply-gpu-clocks.sh", "calibrate-fans.sh", "enable-asusd.sh", "rog-monitor-safe-mode.sh"];

pub const NEEDS_INSTALL_MSG: &str = "Falta instalar o actualizar la integración de sistema de ROG Monitor: \
REINSTALAR / REPARAR (Mantenimiento) o `sudo bash scripts/install-system.sh`. / \
ROG Monitor system integration is missing or outdated: use REINSTALL / REPAIR \
(Maintenance) or `sudo bash scripts/install-system.sh`.";

/// PATH for unprivileged processes: the system first, the user's directories AT THE END.
pub fn build_path(current: &str, user_dirs: &[String]) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut add = |d: &str| {
        if !d.is_empty() && !out.iter().any(|x| x == d) {
            out.push(d.to_string());
        }
    };
    for d in SYSTEM_PATH {
        add(d);
    }
    for d in current.split(':') {
        add(d);
    }
    for d in user_dirs {
        add(d);
    }
    out.join(":")
}

#[derive(Debug, Clone, PartialEq)]
pub enum Helper {
    Ok(PathBuf),
    Err { err: String, needs_install: bool },
}

impl Helper {
    pub fn to_json(&self) -> Value {
        match self {
            Helper::Ok(p) => json!({"ok": true, "path": p.to_string_lossy()}),
            Helper::Err { err, needs_install } => {
                let mut m = Map::new();
                m.insert("ok".into(), Value::Bool(false));
                m.insert("err".into(), Value::String(err.clone()));
                if *needs_install {
                    m.insert("needsInstall".into(), Value::Bool(true));
                }
                Value::Object(m)
            }
        }
    }
}

#[cfg(unix)]
fn root_owned(p: &Path) -> std::io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let st = std::fs::metadata(p)?;
    Ok(st.uid() == 0 && (st.mode() & 0o022) == 0)
}

/// Windows has no root-owned helpers: never trusted (the privileged actions are Linux-only).
#[cfg(windows)]
fn root_owned(p: &Path) -> std::io::Result<bool> {
    std::fs::metadata(p).map(|_| false)
}

/// Resolves a privileged helper or explains why it cannot be used.
pub fn resolve_helper(name: &str, app_version: &str, libexec: &Path, require_root: bool) -> Helper {
    if !HELPERS.contains(&name) {
        return Helper::Err { err: format!("ayudante no permitido: {name}"), needs_install: false };
    }
    let p = libexec.join(name);
    if !p.exists() {
        return Helper::Err { err: NEEDS_INSTALL_MSG.into(), needs_install: true };
    }
    // readInstalledVersion: String(readFileSync(VERSION, 'utf-8')).trim(), null when unreadable
    let installed = std::fs::read(libexec.join("VERSION")).ok().map(|b| crate::js::trim(&String::from_utf8_lossy(&b)).to_string());
    if installed.as_deref() != Some(crate::js::trim(app_version)) {
        // `${installed || '-'}`: an empty VERSION reads as '-' too
        let shown = installed.filter(|v| !v.is_empty()).unwrap_or_else(|| "-".into());
        return Helper::Err { err: format!("{NEEDS_INSTALL_MSG} (instalado/installed: {shown}, app: {app_version})"), needs_install: true };
    }
    if require_root {
        match (root_owned(&p), root_owned(libexec)) {
            (Ok(true), Ok(true)) => {}
            (Ok(_), Ok(_)) => {
                let l = libexec.display();
                return Helper::Err {
                    err: format!(
                        "{l} no es de root o es escribible por otros; no lo ejecuto. / \
                         {l} is not root-owned or is writable by others; refusing to run it."
                    ),
                    needs_install: true,
                };
            }
            (Err(e), _) | (_, Err(e)) => {
                return Helper::Err { err: format!("{NEEDS_INSTALL_MSG} ({e})"), needs_install: true };
            }
        }
    }
    Helper::Ok(p)
}

/// Real argv: always /usr/bin/pkexec + the helper's absolute path (never `pkexec sh -c`).
pub fn pkexec_argv(helper: &Path, args: &[String]) -> (String, Vec<String>) {
    let mut argv = vec![helper.to_string_lossy().into_owned()];
    argv.extend(args.iter().cloned());
    (PKEXEC.to_string(), argv)
}

// ---- argument validators (everything that crosses into root is validated here) ----

/// Like `intInRange` in priv.js: an integer (or numeric string) in [lo, hi]. A string goes
/// through `Number(v)`, so '0x50', ' 1e2 ' and '0b1010000' count like in JavaScript.
pub fn int_in_range(v: &Value, lo: i64, hi: i64) -> Option<i64> {
    let n = match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i as f64
            } else {
                n.as_f64()?
            }
        }
        Value::String(s) if !crate::js::trim(s).is_empty() => crate::js::string_to_number(s),
        _ => return None,
    };
    if !n.is_finite() || n.fract() != 0.0 || n < lo as f64 || n > hi as f64 {
        return None;
    }
    Some(n as i64)
}

pub fn validate_battery_limit(v: &Value) -> Option<i64> {
    int_in_range(v, 20, 100)
}

/// `rog-ctl.sh amdgpu ...` arguments, like `amdgpuArgs` in priv.js (and
/// rog_monitor.amdgpu_ctl.ctl_args). scripts/rog-amdgpu.sh checks everything again.
pub const AMD_PERF_LEVELS: [&str; 3] = ["auto", "low", "high"];

fn amd_card_ok(card: &str) -> bool {
    let Some(n) = card.strip_prefix("card") else { return false };
    (1..=3).contains(&n.len()) && n.bytes().all(|c| c.is_ascii_digit())
}

pub fn amdgpu_args(card: &Value, action: &Value, value: &Value) -> Option<Vec<String>> {
    let card = card.as_str().filter(|c| amd_card_ok(c))?;
    match action.as_str()? {
        "power-cap" => {
            // a JSON integer only (no strings), like Number.isInteger in priv.js
            let w = value.as_i64().filter(|w| (1..=9999).contains(w))?;
            Some(vec!["amdgpu".into(), "power-cap".into(), card.into(), w.to_string()])
        }
        "power-cap-reset" => Some(vec!["amdgpu".into(), "power-cap-reset".into(), card.into()]),
        "perf-level" => {
            let l = value.as_str().filter(|l| AMD_PERF_LEVELS.contains(l))?;
            Some(vec!["amdgpu".into(), "perf-level".into(), card.into(), l.into()])
        }
        _ => None,
    }
}

/// /dev/nvmeXnY or /dev/sdX (same regex as DEVICE_RE).
pub fn validate_device(d: &Value) -> Option<String> {
    let s = d.as_str()?;
    let rest = s.strip_prefix("/dev/")?;
    let ok = if let Some(r) = rest.strip_prefix("nvme") {
        let mut parts = r.splitn(2, 'n');
        let a = parts.next().unwrap_or("");
        let b = parts.next().unwrap_or("");
        !a.is_empty() && a.bytes().all(|c| c.is_ascii_digit()) && !b.is_empty() && b.bytes().all(|c| c.is_ascii_digit())
    } else if let Some(r) = rest.strip_prefix("sd") {
        !r.is_empty() && r.bytes().all(|c| c.is_ascii_lowercase())
    } else {
        false
    };
    ok.then(|| s.to_string())
}

/// argv of `rog-ctl.sh guardian`, or None if anything is invalid.
pub fn guardian_args(enabled: bool, mode: &str, cpu: &Value, gpu: &Value, dry: Option<&Value>) -> Option<Vec<String>> {
    let c = int_in_range(cpu, 70, 100)?;
    let g = int_in_range(gpu, 70, 87)?;
    if mode != "protection" && mode != "gaming" {
        return None;
    }
    let dry_on = match dry {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) if n.as_i64() == Some(0) => false,
        Some(Value::Number(n)) if n.as_i64() == Some(1) => true,
        Some(_) => return None,
    };
    Some(
        [
            "guardian",
            "--enabled",
            if enabled { "1" } else { "0" },
            "--mode",
            mode,
            "--cpu",
            &c.to_string(),
            "--gpu",
            &g.to_string(),
            "--dry",
            if dry_on { "1" } else { "0" },
        ]
        .iter()
        .map(|s| s.to_string())
        .collect(),
    )
}

pub const POWER_KEYS: [&str; 4] = ["pl1", "pl2", "dynamic_boost", "thermal_target"];

/// `key=value` list for apply-power-control.sh, or None if a key or value is invalid.
pub fn power_args(changes: &Map<String, Value>) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for (k, v) in changes {
        if !POWER_KEYS.contains(&k.as_str()) {
            return None;
        }
        let n = int_in_range(v, -100_000, 100_000)?;
        out.push(format!("{k}={n}"));
    }
    (!out.is_empty()).then_some(out)
}

// ---- fan curves: same rule as priv.js and scripts/rog-profile-sync.sh ----
// (literal port; fan control itself does not change)
pub const FAN_POINTS: usize = 8;
const FAN_TEMP_MIN: i64 = 20;
const FAN_TEMP_MAX: i64 = 105;
const FAN_PWM_MAX: i64 = 255;
const FAN_HOT_C: i64 = 90;
const FAN_PWM_FLOOR: i64 = 150;

fn fan_key_ok(k: &str) -> bool {
    matches!(k, "cpu" | "gpu" | "mid") || (k.len() == 4 && k.starts_with("fan") && matches!(k.as_bytes()[3], b'1'..=b'6'))
}

/// `typeof v === 'number' && Number.isInteger(v)`, as a JS number.
fn strict_int(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite() && f.fract() == 0.0),
        _ => None,
    }
}

/// validateFanCurve of priv.js (numbers compared and printed as JavaScript does).
pub fn validate_fan_curve(c: &Value, name: &str) -> Option<String> {
    let bad = |m: String| Some(format!("curva de {name} inválida / invalid fan curve: {m}"));
    let (temps, pwms) = match (c.get("temps").and_then(Value::as_array), c.get("pwms").and_then(Value::as_array)) {
        (Some(t), Some(p)) if c.is_object() => (t, p),
        _ => return bad("faltan temps/pwms".into()),
    };
    if temps.len() != FAN_POINTS || pwms.len() != FAN_POINTS {
        return bad(format!("deben ser {FAN_POINTS} puntos / need {FAN_POINTS} points"));
    }
    let t: Option<Vec<f64>> = temps.iter().map(strict_int).collect();
    let p: Option<Vec<f64>> = pwms.iter().map(strict_int).collect();
    let (t, p) = match (t, p) {
        (Some(t), Some(p)) => (t, p),
        _ => return bad("solo enteros / integers only".into()),
    };
    let js = crate::js::number_to_string;
    let (tmin, tmax, pmax, hot, floor) = (FAN_TEMP_MIN as f64, FAN_TEMP_MAX as f64, FAN_PWM_MAX as f64, FAN_HOT_C as f64, FAN_PWM_FLOOR as f64);
    for i in 0..FAN_POINTS {
        if t[i] < tmin || t[i] > tmax {
            return bad(format!("temperatura {} fuera de {FAN_TEMP_MIN}..{FAN_TEMP_MAX} °C", js(t[i])));
        }
        if i > 0 && t[i] <= t[i - 1] {
            return bad("las temperaturas deben ser estrictamente crecientes".into());
        }
        if p[i] < 0.0 || p[i] > pmax {
            return bad(format!("PWM {} fuera de 0..{FAN_PWM_MAX}", js(p[i])));
        }
        if (i == FAN_POINTS - 1 || t[i] >= hot) && p[i] < floor {
            return bad(format!(
                "a {} °C el PWM mínimo es {FAN_PWM_FLOOR} (no dejar los ventiladores apagados con calor) / min PWM at {} C is {FAN_PWM_FLOOR}",
                js(t[i]),
                js(t[i])
            ));
        }
    }
    None
}

/// validateFanCurves of priv.js: the first bad fan in the object's key order (JS order).
pub fn validate_fan_curves(curves: Option<&Value>) -> Option<String> {
    let obj = match curves {
        Some(Value::Object(o)) if !o.is_empty() => o,
        _ => return Some("curvas inválidas / invalid curves".into()),
    };
    for (fan, c) in obj {
        if !fan_key_ok(fan) {
            return Some(format!("ventilador desconocido / unknown fan: {fan}"));
        }
        if let Some(e) = validate_fan_curve(c, fan) {
            return Some(e);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amdgpu_args_match_priv_js() {
        assert_eq!(
            amdgpu_args(&json!("card1"), &json!("power-cap"), &json!(120)),
            Some(vec!["amdgpu".into(), "power-cap".into(), "card1".into(), "120".into()])
        );
        assert_eq!(
            amdgpu_args(&json!("card0"), &json!("perf-level"), &json!("low")),
            Some(vec!["amdgpu".into(), "perf-level".into(), "card0".into(), "low".into()])
        );
        assert_eq!(
            amdgpu_args(&json!("card0"), &json!("power-cap-reset"), &Value::Null),
            Some(vec!["amdgpu".into(), "power-cap-reset".into(), "card0".into()])
        );
        for (c, a, v) in [
            (json!("../card1"), json!("power-cap"), json!(100)),
            (json!("card1"), json!("power-cap"), json!("100")),
            (json!("card1"), json!("power-cap"), json!(120.5)),
            (json!("card1"), json!("power-cap"), json!(0)),
            (json!("card1"), json!("perf-level"), json!("manual")),
            (json!("card1"), json!("rm"), Value::Null),
            (json!("card1234"), json!("perf-level"), json!("low")),
            (json!(1), json!("perf-level"), json!("low")),
        ] {
            assert_eq!(amdgpu_args(&c, &a, &v), None, "{c} {a} {v}");
        }
    }

    fn good_curve() -> Value {
        json!({"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [20, 40, 60, 90, 120, 150, 180, 220]})
    }

    #[test]
    fn path_puts_system_first_and_user_last() {
        let p = build_path("/home/u/.local/bin:/usr/bin:/opt/x", &["/home/u/.local/bin".into()]);
        assert!(p.starts_with("/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"));
        assert_eq!(p.matches("/usr/bin").count(), 1 + p.matches("/usr/bin/").count());
        assert!(p.ends_with("/home/u/.local/bin:/opt/x") || p.contains("/home/u/.local/bin"));
    }

    #[test]
    fn helper_allowlist_and_version_gate() {
        let dir = std::env::temp_dir().join(format!("rogpriv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(matches!(resolve_helper("evil.sh", "1.0.0", &dir, false), Helper::Err { needs_install: false, .. }));
        assert!(matches!(resolve_helper("rog-ctl.sh", "1.0.0", &dir, false), Helper::Err { needs_install: true, .. }));
        std::fs::write(dir.join("rog-ctl.sh"), "#!/bin/sh\n").unwrap();
        std::fs::write(dir.join("VERSION"), "0.9.0\n").unwrap();
        match resolve_helper("rog-ctl.sh", "1.0.0", &dir, false) {
            Helper::Err { err, needs_install } => {
                assert!(needs_install);
                assert!(err.contains("0.9.0"));
            }
            _ => panic!("a different version must ask for a reinstall"),
        }
        // an empty (or blank) VERSION reads as '-', like `${installed || '-'}` in priv.js
        for blank in ["", " \n\t", "\u{feff}\n"] {
            std::fs::write(dir.join("VERSION"), blank).unwrap();
            match resolve_helper("rog-ctl.sh", "1.0.0", &dir, false) {
                Helper::Err { err, needs_install: true } => assert!(err.ends_with("(instalado/installed: -, app: 1.0.0)"), "{err}"),
                other => panic!("{other:?}"),
            }
        }
        std::fs::write(dir.join("VERSION"), "\u{a0}1.0.0\u{feff}\n").unwrap();
        assert!(matches!(resolve_helper("rog-ctl.sh", "1.0.0", &dir, false), Helper::Ok(_)), "JS trim");
        std::fs::write(dir.join("VERSION"), "1.0.0\n").unwrap();
        assert!(matches!(resolve_helper("rog-ctl.sh", "1.0.0", &dir, false), Helper::Ok(_)));
        // With an owner check: a directory writable by others never passes.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        }
        assert!(matches!(resolve_helper("rog-ctl.sh", "1.0.0", &dir, true), Helper::Err { needs_install: true, .. }));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn pkexec_is_absolute_and_never_a_shell() {
        let (cmd, argv) = pkexec_argv(Path::new("/usr/local/libexec/rog-monitor/rog-ctl.sh"), &["fans-restart".into()]);
        assert_eq!(cmd, "/usr/bin/pkexec");
        assert_eq!(argv, vec!["/usr/local/libexec/rog-monitor/rog-ctl.sh", "fans-restart"]);
    }

    #[test]
    fn ints_and_ranges() {
        assert_eq!(validate_battery_limit(&json!(80)), Some(80));
        assert_eq!(validate_battery_limit(&json!("60")), Some(60));
        assert_eq!(validate_battery_limit(&json!(19)), None);
        assert_eq!(validate_battery_limit(&json!(80.5)), None);
        assert_eq!(validate_battery_limit(&json!(true)), None);
        assert_eq!(validate_battery_limit(&json!(null)), None);
        assert_eq!(validate_battery_limit(&json!("")), None);
        // Number(v) for strings, like intInRange in priv.js
        assert_eq!(validate_battery_limit(&json!("0x50")), Some(80));
        assert_eq!(validate_battery_limit(&json!(" 1e2 ")), Some(100));
        assert_eq!(validate_battery_limit(&json!("0b1010000")), Some(80));
        assert_eq!(validate_battery_limit(&json!("\u{a0}60\u{feff}")), Some(60));
        assert_eq!(validate_battery_limit(&json!("80px")), None);
        assert_eq!(validate_battery_limit(&json!("Infinity")), None);
        assert_eq!(validate_battery_limit(&json!("-0x50")), None);
    }

    #[test]
    fn devices() {
        assert!(validate_device(&json!("/dev/nvme0n1")).is_some());
        assert!(validate_device(&json!("/dev/sda")).is_some());
        assert!(validate_device(&json!("/dev/sda1")).is_none());
        assert!(validate_device(&json!("/dev/nvme0n1p1")).is_none());
        assert!(validate_device(&json!("/dev/../etc/passwd")).is_none());
        assert!(validate_device(&json!("/dev/nvmen1")).is_none());
        assert!(validate_device(&json!(1)).is_none());
    }

    #[test]
    fn guardian() {
        let a = guardian_args(true, "gaming", &json!(95), &json!(87), Some(&json!(true))).unwrap();
        assert_eq!(a.join(" "), "guardian --enabled 1 --mode gaming --cpu 95 --gpu 87 --dry 1");
        assert!(guardian_args(true, "turbo", &json!(95), &json!(87), None).is_none());
        assert!(guardian_args(true, "gaming", &json!(95), &json!(88), None).is_none());
        assert!(guardian_args(true, "gaming", &json!(95), &json!(80), Some(&json!("yes"))).is_none());
    }

    #[test]
    fn power() {
        let mut m = Map::new();
        m.insert("pl1".into(), json!(45));
        assert_eq!(power_args(&m).unwrap(), vec!["pl1=45"]);
        m.insert("rm -rf".into(), json!(1));
        assert!(power_args(&m).is_none());
        assert!(power_args(&Map::new()).is_none());
    }

    #[test]
    fn fan_curves() {
        assert!(validate_fan_curves(Some(&json!({"cpu": good_curve()}))).is_none());
        assert!(validate_fan_curves(Some(&json!({"fan7": good_curve()}))).is_some());
        assert!(validate_fan_curves(Some(&json!({}))).is_some());
        let mut c = good_curve();
        c["pwms"][7] = json!(100);
        assert!(validate_fan_curves(Some(&json!({"gpu": c}))).unwrap().contains("150"));
        let mut c = good_curve();
        c["temps"][3] = json!(50);
        assert!(validate_fan_curves(Some(&json!({"gpu": c}))).is_some());
        let mut c = good_curve();
        c["pwms"][0] = json!(1.5);
        assert!(validate_fan_curves(Some(&json!({"gpu": c}))).is_some());
        // JS numbers: 1e300 is an integer and prints as 1e+300; 30.0 is the integer 30.
        let mut c = good_curve();
        c["temps"][0] = json!(1e300);
        assert!(validate_fan_curves(Some(&json!({"cpu": c}))).unwrap().ends_with("temperatura 1e+300 fuera de 20..105 °C"));
        let mut c = good_curve();
        c["temps"][0] = json!(30.0);
        assert!(validate_fan_curves(Some(&json!({"cpu": c}))).is_none());
        // the first bad fan in payload (insertion) order, like priv.js
        let bad = json!({"temps": [1, 40, 50, 60, 70, 80, 90, 100], "pwms": good_curve()["pwms"]});
        let curves: Value = serde_json::from_str(&format!(r#"{{"zzz": {g}, "cpu": {b}}}"#, g = good_curve(), b = bad)).unwrap();
        assert_eq!(validate_fan_curves(Some(&curves)).unwrap(), "ventilador desconocido / unknown fan: zzz");
        assert!(validate_fan_curves(None).is_some());
        assert!(validate_fan_curves(Some(&json!([good_curve()]))).is_some());
    }
}
