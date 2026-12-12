//! Canales de ventiladores del shell Tauri: traducción línea a línea de los manejadores de
//! desktop/main.js (get/set-fan-config, set-fan-config-multi, gaming cap y calibración).
//!
//! No cambia ninguna regla: mismas claves en fan-curves.json, mismos topes y el mismo único
//! pkexec (rog-ctl.sh fans-restart / calibrate-fans.sh). El servicio root sigue siendo quien
//! escribe al hardware. Las pruebas comparan con lo que hace main.js.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::util::{read_json_object, write_json_pretty};

/// `+v` de JavaScript para los tipos que llegan por IPC.
pub fn js_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Some(_) => f64::NAN,
    }
}

/// `Math.round` de JavaScript (redondea .5 hacia +∞).
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Clave JSON por índice hwmon (igual que fan_key() del script de sincronización).
pub fn fan_key_for_index(i: usize) -> String {
    match i {
        1 => "cpu".into(),
        2 => "gpu".into(),
        3 => "mid".into(),
        _ => format!("fan{i}"),
    }
}

/// Cuántos ventiladores tiene la curva hwmon; sin leerla, el trío clásico.
pub fn detect_fan_keys(hwmon_root: &Path) -> Vec<String> {
    if let Ok(rd) = std::fs::read_dir(hwmon_root) {
        let mut devs: Vec<_> = rd.flatten().map(|e| e.path()).collect();
        devs.sort();
        for dir in devs {
            let name = std::fs::read_to_string(dir.join("name")).map(|s| s.trim().to_string()).unwrap_or_default();
            if name != "asus_custom_fan_curve" {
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

/// Curvas por defecto del script (`--defaults` corre sin root).
pub fn script_defaults(sync_script: &Path, profile: &str, env: &std::collections::HashMap<String, String>) -> Option<Map<String, Value>> {
    if !sync_script.exists() {
        return None;
    }
    let out = std::process::Command::new("bash")
        .arg(sync_script)
        .arg("--defaults")
        .arg(profile)
        .env_clear()
        .envs(env)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() || out.stdout.is_empty() {
        return None;
    }
    let curves = serde_json::from_slice::<Value>(&out.stdout).ok()?.as_object()?.clone();
    (!curves.is_empty()).then_some(curves)
}

/// Respuesta de get-fan-config a partir del store, los defaults y las claves detectadas.
pub fn fan_config_response(profile: &str, store: &Map<String, Value>, defaults: &Map<String, Value>, keys: &[String], path: &Path) -> Value {
    let empty = Map::new();
    let saved = store.get("profiles").and_then(|p| p.get(profile)).and_then(Value::as_object).unwrap_or(&empty);
    let mut curves = Map::new();
    for key in keys {
        // ventiladores extra (fan4…) usan la curva de cpu por defecto, como el script
        let curve =
            saved.get(key).filter(|v| truthy(v)).or_else(|| defaults.get(key).filter(|v| truthy(v))).or_else(|| defaults.get("cpu").filter(|v| truthy(v)));
        if let Some(c) = curve {
            curves.insert(key.clone(), c.clone());
        }
    }
    if curves.is_empty() {
        return json!({"ok": false, "err": format!("No encuentro curvas para \"{profile}\" (¿está el repo de scripts?)")});
    }
    let profile_caps: Map<String, Value> = store
        .get("profiles")
        .and_then(Value::as_object)
        .map(|ps| ps.iter().map(|(name, v)| (name.clone(), v.get("cap_rpm").filter(|c| truthy(c)).cloned().unwrap_or(Value::Null))).collect())
        .unwrap_or_default();
    let or_empty = |k: &str| store.get(k).filter(|v| truthy(v)).cloned().unwrap_or_else(|| json!({}));
    json!({
        "ok": true,
        "profile": profile,
        "curves": curves,
        "cap": saved.get("cap_rpm").filter(|v| truthy(v)).cloned().unwrap_or_else(|| json!({})),
        "profile_caps": profile_caps,
        "max_rpm": or_empty("max_rpm"),
        "calibration": or_empty("calibration"),
        "source": if saved.is_empty() { "por defecto" } else { "guardado" },
        "path": path.to_string_lossy(),
    })
}

fn truthy(v: &Value) -> bool {
    crate::overlay::truthy(v)
}

/// Topes por ventilador válidos (≥ 2000 rpm y solo de ventiladores de la curva).
fn caps_by_fan(curves: &Map<String, Value>, cap_by_fan: &Map<String, Value>) -> Map<String, Value> {
    let mut caps = Map::new();
    for (fan, raw) in cap_by_fan {
        if !curves.contains_key(fan) {
            continue;
        }
        let v = js_round(js_number(Some(raw)));
        if v.is_finite() && v >= 2000.0 {
            caps.insert(fan.clone(), json!(v as i64));
        }
    }
    caps
}

/// set-fan-config: mezcla un perfil en el store. Devuelve el error o None.
pub fn merge_single(store: &mut Map<String, Value>, payload: &Value) -> Result<(), String> {
    let curves = payload.get("curves").cloned().unwrap_or(Value::Null);
    if let Some(e) = crate::privb::validate_fan_curves(&curves) {
        return Err(e);
    }
    let curves = curves.as_object().cloned().unwrap_or_default();
    let profile = profile_key(payload.get("profile"));
    let mut entry = curves.clone();
    let mut caps = Map::new();
    match payload.get("capByFan") {
        Some(Value::Object(by)) => caps = caps_by_fan(&curves, by),
        _ => {
            let cap = js_number(payload.get("cap"));
            if payload.get("cap").is_some_and(truthy) && cap.is_finite() && cap > 0.0 {
                let v = js_round(cap) as i64;
                for k in curves.keys() {
                    caps.insert(k.clone(), json!(v));
                }
            }
        }
    }
    if caps.is_empty() {
        entry.remove("cap_rpm");
    } else {
        entry.insert("cap_rpm".into(), Value::Object(caps));
    }
    profiles_mut(store).insert(profile, Value::Object(entry));
    // el cap es solo por perfil: se borra el global heredado (bug de topes compartidos)
    store.remove("cap_rpm");
    Ok(())
}

/// set-fan-config-multi: valida y vuelca varios perfiles; error con el nombre del perfil.
pub fn merge_multi(store: &mut Map<String, Value>, profiles: &Value) -> Result<(), String> {
    let list = match profiles.as_array() {
        Some(l) if !l.is_empty() => l,
        _ => return Err("no hay perfiles que guardar".into()),
    };
    profiles_mut(store);
    for p in list {
        let profile = profile_key(p.get("profile"));
        let curves = p.get("curves").cloned().unwrap_or(Value::Null);
        if let Some(e) = crate::privb::validate_fan_curves(&curves) {
            return Err(format!("{e} ({profile})"));
        }
        let curves = curves.as_object().cloned().unwrap_or_default();
        let mut entry = curves.clone();
        let caps = match p.get("capByFan") {
            Some(Value::Object(by)) => caps_by_fan(&curves, by),
            _ => Map::new(),
        };
        if caps.is_empty() {
            entry.remove("cap_rpm");
        } else {
            entry.insert("cap_rpm".into(), Value::Object(caps));
        }
        profiles_mut(store).insert(profile, Value::Object(entry));
    }
    store.remove("cap_rpm");
    Ok(())
}

fn profile_key(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => "undefined".into(),
        Some(other) => other.to_string(),
    }
}

fn profiles_mut(store: &mut Map<String, Value>) -> &mut Map<String, Value> {
    if !store.get("profiles").is_some_and(|p| p.is_object() && truthy(p)) {
        store.insert("profiles".into(), json!({}));
    }
    store.get_mut("profiles").and_then(Value::as_object_mut).unwrap()
}

pub fn gaming_cap(store: &Map<String, Value>) -> Value {
    let maxes: Vec<f64> =
        store.get("max_rpm").and_then(Value::as_object).map(|m| m.values().map(|v| js_number(Some(v))).filter(|f| f.is_finite()).collect()).unwrap_or_default();
    let max = maxes.iter().cloned().fold(None, |a: Option<f64>, b| Some(a.map_or(b, |a| a.max(b))));
    json!({"ok": true, "rpm": store.get("gaming_cap_rpm").filter(|v| truthy(v)).cloned().unwrap_or(Value::Null),
        "maxRpm": max.map(num).unwrap_or(Value::Null)})
}

pub fn set_gaming_cap(store: &mut Map<String, Value>, rpm: Option<&Value>) {
    let v = js_round(js_number(rpm));
    if v.is_finite() && v >= 2000.0 {
        store.insert("gaming_cap_rpm".into(), json!(v as i64));
    } else {
        store.remove("gaming_cap_rpm");
    }
}

/// Salida de calibrate-fans.sh -> (calibration, max) o el error de main.js.
/// (calibration, max_rpm) por ventilador.
pub type Calibration = (Map<String, Value>, Map<String, Value>);

pub fn parse_calibration(out: &str) -> Result<Calibration, String> {
    let lines: Vec<&str> = out.split('\n').map(str::trim).filter(|l| !l.is_empty()).collect();
    let label_line = lines.iter().find(|l| l.starts_with("labels,")).ok_or("la calibración no devolvió datos")?;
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
    let mut points: Vec<Vec<(f64, f64)>> = vec![Vec::new(); keys.len()];
    let mut max: Vec<f64> = vec![0.0; keys.len()];
    let mut seen = vec![false; keys.len()];
    for line in &lines {
        let cells: Vec<&str> = line.split(',').collect();
        if cells.first() != Some(&"pwm") {
            continue;
        }
        let pwm = js_number(cells.get(1).map(|s| Value::String(s.to_string())).as_ref());
        for (i, _) in keys.iter().enumerate() {
            let raw = js_number(cells.get(2 + i).map(|s| Value::String(s.to_string())).as_ref());
            let rpm = if raw.is_finite() && raw != 0.0 { raw } else { 0.0 };
            if rpm > 0.0 {
                points[i].push((pwm, rpm));
            }
            max[i] = if seen[i] { max[i].max(rpm) } else { rpm.max(0.0) };
            seen[i] = true;
        }
    }
    let mut calibration = Map::new();
    let mut max_map = Map::new();
    for (i, key) in keys.iter().enumerate() {
        // RPM debe crecer con el PWM: se limpia desde el PWM máximo hacia abajo
        let mut pts = points[i].clone();
        pts.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut clean: Vec<(f64, f64)> = Vec::new();
        for (pwm, rpm) in pts {
            if clean.last().map_or(true, |l| rpm < l.1) {
                clean.push((pwm, rpm));
            }
        }
        clean.reverse();
        calibration.insert(key.clone(), Value::Array(clean.into_iter().map(|(p, r)| json!([num(p), num(r)])).collect()));
        if seen[i] {
            max_map.insert(key.clone(), num(max[i]));
        }
    }
    if !max_map.values().any(|v| v.as_f64().unwrap_or(0.0) > 0.0) {
        return Err("no se midieron RPM (¿curvas no editables?)".into());
    }
    Ok((calibration, max_map))
}

fn num(f: f64) -> Value {
    if f.fract() == 0.0 && f.abs() < 9.0e15 {
        json!(f as i64)
    } else {
        json!(f)
    }
}

pub fn read_store(file: &Path) -> Map<String, Value> {
    read_json_object(file)
}

pub fn write_store(file: &Path, store: &Map<String, Value>) -> std::io::Result<()> {
    write_json_pretty(file, &Value::Object(store.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn curve() -> Value {
        json!({"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [20, 40, 60, 90, 120, 150, 180, 220]})
    }

    #[test]
    fn single_profile_caps_are_per_profile() {
        let mut store = read_json_object(Path::new("/nonexistent"));
        store.insert("cap_rpm".into(), json!({"cpu": 5000}));
        merge_single(
            &mut store,
            &json!({"profile": "performance", "curves": {"cpu": curve(), "gpu": curve()},
            "capByFan": {"cpu": "5999.5", "gpu": 1500, "mid": 6000}}),
        )
        .unwrap();
        assert!(store.get("cap_rpm").is_none(), "el cap global heredado se borra");
        assert_eq!(store["profiles"]["performance"]["cap_rpm"], json!({"cpu": 6000}));
        merge_single(&mut store, &json!({"profile": "quiet", "curves": {"cpu": curve()}, "cap": 4200.4})).unwrap();
        assert_eq!(store["profiles"]["quiet"]["cap_rpm"], json!({"cpu": 4200}));
        merge_single(&mut store, &json!({"profile": "quiet", "curves": {"cpu": curve()}})).unwrap();
        assert!(store["profiles"]["quiet"].get("cap_rpm").is_none());
        assert_eq!(store["profiles"]["performance"]["cap_rpm"], json!({"cpu": 6000}), "otro perfil intacto");
    }

    #[test]
    fn invalid_curves_are_rejected_before_writing() {
        let mut store = Map::new();
        let bad = json!({"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [0, 0, 0, 0, 0, 0, 0, 0]});
        assert!(merge_single(&mut store, &json!({"profile": "p", "curves": {"cpu": bad}})).is_err());
        assert!(store.is_empty());
        let e = merge_multi(&mut store, &json!([{"profile": "balanced", "curves": {"nope": curve()}}])).unwrap_err();
        assert!(e.ends_with("(balanced)"), "{e}");
        assert_eq!(merge_multi(&mut store, &json!([])).unwrap_err(), "no hay perfiles que guardar");
    }

    #[test]
    fn get_config_falls_back_like_main_js() {
        let mut store = Map::new();
        store.insert("profiles".into(), json!({"balanced": {"cpu": curve(), "cap_rpm": {"cpu": 5000}}, "quiet": {}}));
        store.insert("max_rpm".into(), json!({"cpu": 6800}));
        let defaults = json!({"cpu": {"temps": [1], "pwms": [2]}, "gpu": {"temps": [3], "pwms": [4]}}).as_object().unwrap().clone();
        let keys = vec!["cpu".to_string(), "gpu".to_string(), "fan4".to_string()];
        let r = fan_config_response("balanced", &store, &defaults, &keys, Path::new("/x"));
        assert_eq!(r["curves"]["cpu"], curve());
        assert_eq!(r["curves"]["gpu"], defaults["gpu"]);
        assert_eq!(r["curves"]["fan4"], defaults["cpu"], "extra -> curva de cpu");
        assert_eq!(r["cap"], json!({"cpu": 5000}));
        assert_eq!(r["profile_caps"], json!({"balanced": {"cpu": 5000}, "quiet": null}));
        assert_eq!(r["source"], "guardado");
        assert_eq!(r["calibration"], json!({}));
        let r = fan_config_response("performance", &Map::new(), &Map::new(), &keys, Path::new("/x"));
        assert_eq!(r["ok"], false);
    }

    #[test]
    fn gaming_cap_rules() {
        let mut s = Map::new();
        set_gaming_cap(&mut s, Some(&json!("4500")));
        assert_eq!(s["gaming_cap_rpm"], 4500);
        set_gaming_cap(&mut s, Some(&json!(100)));
        assert!(s.get("gaming_cap_rpm").is_none());
        s.insert("max_rpm".into(), json!({"cpu": 6100, "gpu": "6500", "x": "n/a"}));
        assert_eq!(gaming_cap(&s), json!({"ok": true, "rpm": null, "maxRpm": 6500}));
    }

    #[test]
    fn calibration_is_monotonic() {
        let out = "labels,cpu_fan,gpu_fan,fan4\npwm,50,1500,1400,0\npwm,100,3200,2500,0\npwm,150,3100,3600,0\npwm,255,6000,6100,0\nnoise";
        let (cal, max) = parse_calibration(out).unwrap();
        assert_eq!(cal["cpu"], json!([[50, 1500], [150, 3100], [255, 6000]]));
        assert_eq!(cal["gpu"], json!([[50, 1400], [100, 2500], [150, 3600], [255, 6100]]));
        assert_eq!(cal["fan4"], json!([]));
        assert_eq!(max, json!({"cpu": 6000, "gpu": 6100, "fan4": 0}).as_object().unwrap().clone());
        assert!(parse_calibration("nada").is_err());
        assert!(parse_calibration("labels,cpu_fan\npwm,255,0").is_err());
    }

    #[test]
    fn keys_from_fake_hwmon() {
        let root = std::env::temp_dir().join(format!("rogfans-{}", std::process::id()));
        let d = root.join("hwmon7");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("name"), "asus_custom_fan_curve\n").unwrap();
        for i in [1, 2, 4] {
            std::fs::write(d.join(format!("pwm{i}_auto_point1_pwm")), "0").unwrap();
        }
        assert_eq!(detect_fan_keys(&root), vec!["cpu", "gpu", "fan4"]);
        assert_eq!(detect_fan_keys(Path::new("/nonexistent")), vec!["cpu", "gpu", "mid"]);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
