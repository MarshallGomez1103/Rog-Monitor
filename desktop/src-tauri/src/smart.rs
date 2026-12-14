//! SMART cache without root (port of desktop/smart.js). Only reads with a SMART verdict
//! are saved; a failure never overwrites good data. Read by src/rog_monitor/sysinfo.py (smart_cached).

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::util::write_atomic;

pub fn cache_path(home: &Path) -> PathBuf {
    let base = std::env::var_os("XDG_CACHE_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".cache"));
    base.join("rog-monitor/smart.json")
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|f| f.is_finite())
}

fn num_json(v: Option<f64>) -> Value {
    match v {
        Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
        Some(f) => json!(f),
        None => Value::Null,
    }
}

/// JSON from `smartctl -j -a` -> cache entry, or None if there is no SMART verdict.
pub fn build_entry(j: &Value, now_ms: i64) -> Option<Value> {
    let passed = j.get("smart_status")?.get("passed")?.as_bool()?;
    let empty = Map::new();
    let nvme = j.get("nvme_smart_health_information_log").and_then(Value::as_object).unwrap_or(&empty);
    let mut ata = Map::new();
    if let Some(table) = j.pointer("/ata_smart_attributes/table").and_then(Value::as_array) {
        for a in table {
            if let (Some(name), Some(raw)) = (a.get("name").and_then(Value::as_str), a.get("raw")) {
                if !name.is_empty() {
                    ata.insert(name.into(), raw.get("value").cloned().unwrap_or(Value::Null));
                }
            }
        }
    }
    let hours = num(nvme.get("power_on_hours")).or(num(j.pointer("/power_on_time/hours"))).or(num(ata.get("Power_On_Hours")));
    Some(json!({
        "ts_epoch": now_ms.div_euclid(1000),
        "ok": true,
        "health_passed": passed,
        "temp_c": num_json(num(j.pointer("/temperature/current")).or(num(nvme.get("temperature")))),
        "percentage_used": num_json(num(nvme.get("percentage_used"))),
        "power_on_hours": num_json(hours),
        "media_errors": num_json(num(nvme.get("media_errors"))),
        "critical_warning": num_json(num(nvme.get("critical_warning"))),
        "err": null,
        // Early-failure counters for rog_monitor.disk_depth.smart_risk (same keys as smart.js).
        "available_spare": num_json(num(nvme.get("available_spare"))),
        "available_spare_threshold": num_json(num(nvme.get("available_spare_threshold"))),
        "reallocated": num_json(num(ata.get("Reallocated_Sector_Ct"))),
        "pending_sectors": num_json(num(ata.get("Current_Pending_Sector"))),
        "uncorrectable": num_json(num(ata.get("Offline_Uncorrectable")).or(num(ata.get("Reported_Uncorrect")))),
    }))
}

/// Records a good read; true if it wrote. Never fails outwards.
pub fn record_smart(file: &Path, device: &str, j: &Value, now_ms: i64) -> bool {
    let Some(entry) = build_entry(j, now_ms) else { return false };
    let mut cache =
        std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
    cache.insert(device.into(), entry);
    let write = || -> std::io::Result<()> {
        if let Some(dir) = file.parent() {
            let mut builder = std::fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
            builder.create(dir)?;
        }
        let mut text = Value::Object(cache).to_string();
        text.push('\n');
        write_atomic(file, text.as_bytes(), Some(0o600))
    };
    write().is_ok()
}

/// Why a read with no useful output failed (codes the renderer translates).
pub fn classify_failure(needs_install: bool, err: &str) -> &'static str {
    if needs_install {
        return "needs_install";
    }
    let e = err.to_lowercase();
    if e.contains("dismiss") || e.contains("cancel") {
        return "cancelled";
    }
    if e.contains("not authorized") || e.contains("authentication") {
        return "denied";
    }
    let nf = |s: &str| s.contains("not found") || s.contains("no such file");
    if let Some(i) = e.find("smartctl") {
        if nf(&e[i..]) || nf(&e[..i]) {
            return "no_smartctl";
        }
    }
    "empty"
}

/// smartctl returns JSON even without data; None = the JSON does carry data.
pub fn no_data_reason(j: &Value) -> Option<String> {
    if !j.is_object() {
        return Some("JSON vacío".into());
    }
    if build_entry(j, 0).is_some()
        || j.get("nvme_smart_health_information_log").is_some_and(|v| !v.is_null())
        || j.get("ata_smart_attributes").is_some_and(|v| !v.is_null())
    {
        return None;
    }
    let msg = j
        .pointer("/smartctl/messages")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find_map(|m| m.get("string").and_then(Value::as_str).filter(|s| !s.is_empty())));
    Some(msg.map(String::from).unwrap_or_else(|| "smartctl no devolvió datos SMART".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entry_from_nvme() {
        let j = json!({"smart_status": {"passed": true}, "temperature": {"current": 41},
            "nvme_smart_health_information_log": {"percentage_used": 3, "power_on_hours": 1200, "media_errors": 0, "critical_warning": 0}});
        let e = build_entry(&j, 1_700_000_000_123).unwrap();
        assert_eq!(e["ts_epoch"], 1_700_000_000);
        assert_eq!(e["temp_c"], 41);
        assert_eq!(e["power_on_hours"], 1200);
        assert!(build_entry(&json!({"smart_status": {}}), 0).is_none());
    }

    #[test]
    fn entry_from_ata_hours() {
        let j = json!({"smart_status": {"passed": false},
            "ata_smart_attributes": {"table": [{"name": "Power_On_Hours", "raw": {"value": 777}}]}});
        assert_eq!(build_entry(&j, 0).unwrap()["power_on_hours"], 777);
    }

    #[test]
    fn entry_carries_early_failure_counters() {
        let j = json!({"smart_status": {"passed": true},
            "nvme_smart_health_information_log": {"available_spare": 8, "available_spare_threshold": 10},
            "ata_smart_attributes": {"table": [
                {"name": "Reallocated_Sector_Ct", "raw": {"value": 4}},
                {"name": "Current_Pending_Sector", "raw": {"value": 2}},
                {"name": "Reported_Uncorrect", "raw": {"value": 1}}]}});
        let e = build_entry(&j, 0).unwrap();
        assert_eq!(e["available_spare"], 8);
        assert_eq!(e["available_spare_threshold"], 10);
        assert_eq!(e["reallocated"], 4);
        assert_eq!(e["pending_sectors"], 2);
        assert_eq!(e["uncorrectable"], 1);
    }

    #[test]
    fn failures_and_no_data() {
        assert_eq!(classify_failure(true, ""), "needs_install");
        assert_eq!(classify_failure(false, "Request dismissed"), "cancelled");
        assert_eq!(classify_failure(false, "Not authorized"), "denied");
        assert_eq!(classify_failure(false, "smartctl: command not found"), "no_smartctl");
        assert_eq!(classify_failure(false, "boom"), "empty");
        assert_eq!(no_data_reason(&json!({"smartctl": {"messages": [{"string": "Permission denied"}]}})).unwrap(), "Permission denied");
        assert!(no_data_reason(&json!({"ata_smart_attributes": {}})).is_none());
    }

    #[test]
    fn record_merges_and_skips_failures() {
        let dir = std::env::temp_dir().join(format!("rogsmart-{}", std::process::id()));
        let f = dir.join("rog-monitor/smart.json");
        assert!(!record_smart(&f, "/dev/sda", &json!({}), 0));
        assert!(record_smart(&f, "/dev/sda", &json!({"smart_status": {"passed": true}}), 0));
        assert!(record_smart(&f, "/dev/nvme0n1", &json!({"smart_status": {"passed": true}}), 0));
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v.as_object().unwrap().len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
