//! Game overlay (ADR-0007): metrics model, geometry, preferences and MangoHud
//! blocks. Port of desktop/overlay-window.js, desktop/mangohud-block.js and of the pure part of
//! desktop/renderer/overlay-metrics.js that the main process uses.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::util::write_atomic;

// ---------- metrics model (overlay-metrics.js) ----------
pub struct Row {
    pub id: &'static str,
    pub color: &'static str,
    pub metrics: &'static [&'static str],
}

pub const ROWS: [Row; 6] = [
    Row { id: "cpu", color: "#4fb3ff", metrics: &["cpu_usage", "cpu_temp", "cpu_power", "cpu_freq"] },
    Row { id: "gpu", color: "#42d77d", metrics: &["gpu_usage", "gpu_temp", "gpu_power", "gpu_freq"] },
    Row { id: "ram", color: "#ff85c0", metrics: &["ram"] },
    Row { id: "vram", color: "#c4a1ff", metrics: &["vram"] },
    Row { id: "fps", color: "#ffd84d", metrics: &["fps", "fps_low1"] },
    Row { id: "fan", color: "#4fe3e8", metrics: &["fan"] },
];
pub const DEFAULT_METRICS: [&str; 8] = ["cpu_usage", "cpu_temp", "cpu_power", "gpu_usage", "gpu_temp", "gpu_power", "fps", "fan"];
pub const SCALE_IDS: [&str; 4] = ["S", "M", "L", "XL"];
pub const DEFAULT_SCALE: &str = "M";
const PALETTE_BG: &str = "#000000";
const PALETTE_BG_ALPHA: f64 = 0.85;
const PALETTE_VALUE: &str = "#ffffff";

fn all_metrics() -> impl Iterator<Item = &'static str> {
    ROWS.iter().flat_map(|r| r.metrics.iter().copied())
}

fn mango_key(m: &str) -> Option<&'static str> {
    Some(match m {
        "cpu_usage" => "cpu_stats",
        "cpu_temp" => "cpu_temp",
        "cpu_power" => "cpu_power",
        "cpu_freq" => "cpu_mhz",
        "gpu_usage" => "gpu_stats",
        "gpu_temp" => "gpu_temp",
        "gpu_power" => "gpu_power",
        "gpu_freq" => "gpu_core_clock",
        "ram" => "ram",
        "vram" => "vram",
        "fps" => "fps",
        _ => return None,
    })
}

const MANGO_ORDER: [&str; 12] =
    ["cpu_usage", "cpu_temp", "cpu_power", "cpu_freq", "gpu_usage", "gpu_temp", "gpu_power", "gpu_freq", "ram", "vram", "fps", "fan"];

pub fn scale_factor(s: &str) -> f64 {
    match s {
        "S" => 1.0,
        "L" => 1.5,
        "XL" => 2.0,
        _ => 1.25,
    }
}

/// Known metrics, in the fixed row order (normalizeMetrics).
pub fn normalize_metrics(list: Option<&Value>) -> Vec<String> {
    match list.and_then(Value::as_array) {
        None => DEFAULT_METRICS.iter().map(|s| s.to_string()).collect(),
        Some(a) => all_metrics().filter(|m| a.iter().any(|x| x.as_str() == Some(m))).map(String::from).collect(),
    }
}

// ---------- preferences and geometry (overlay-window.js) ----------
pub const ANCHORS: [&str; 7] = ["top-left", "top-center", "top-right", "center", "bottom-left", "bottom-center", "bottom-right"];
pub const DEFAULT_ANCHOR: &str = "top-right";
pub const MARGIN: f64 = 18.0;
const OFFSET_MAX: f64 = 2000.0;
pub const DEFAULT_SIZE: (f64, f64) = (300.0, 230.0);
const MIN_SIZE: (f64, f64) = (80.0, 24.0);
const MAX_SIZE: (f64, f64) = (1200.0, 600.0);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverlayCfg {
    pub enabled: bool,
    pub monitor: Option<i64>,
    pub display_id: Option<f64>,
    pub corner: String,
    pub offset_x: f64,
    pub offset_y: f64,
    pub metrics: Vec<String>,
    pub scale: String,
}

impl Default for OverlayCfg {
    fn default() -> Self {
        OverlayCfg {
            enabled: false,
            monitor: None,
            display_id: None,
            corner: DEFAULT_ANCHOR.into(),
            offset_x: 0.0,
            offset_y: 0.0,
            metrics: DEFAULT_METRICS.iter().map(|s| s.to_string()).collect(),
            scale: DEFAULT_SCALE.into(),
        }
    }
}

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if hi < lo {
        lo
    } else {
        v.max(lo).min(hi)
    }
}

/// Preferences that arrive over IPC: validated field by field; invalid values keep `prev`.
pub fn normalize_cfg(c: &Value, prev: &OverlayCfg) -> OverlayCfg {
    let offset = |v: Option<&Value>, old: f64| -> f64 {
        match v {
            Some(Value::Number(n)) => n.as_f64().map(|f| clamp(f.round(), -OFFSET_MAX, OFFSET_MAX)).unwrap_or(old),
            Some(Value::String(s)) if !s.is_empty() => {
                s.trim().parse::<f64>().ok().filter(|f| f.is_finite()).map(|f| clamp(f.round(), -OFFSET_MAX, OFFSET_MAX)).unwrap_or(old)
            }
            Some(Value::Bool(b)) => clamp(if *b { 1.0 } else { 0.0 }, -OFFSET_MAX, OFFSET_MAX),
            _ => old,
        }
    };
    let monitor = match c.get("monitor") {
        Some(Value::Null) => None,
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f >= 0.0 && f.fract() == 0.0 && f <= i64::MAX as f64 => Some(f as i64),
            _ => prev.monitor,
        },
        _ => prev.monitor,
    };
    let corner = c.get("corner").and_then(Value::as_str).filter(|s| ANCHORS.contains(s)).map(String::from).unwrap_or_else(|| prev.corner.clone());
    let scale = c.get("scale").and_then(Value::as_str).filter(|s| SCALE_IDS.contains(s)).map(String::from).unwrap_or_else(|| prev.scale.clone());
    let metrics = match c.get("metrics") {
        Some(v @ Value::Array(_)) => normalize_metrics(Some(v)),
        _ => prev.metrics.clone(),
    };
    OverlayCfg {
        enabled: c.get("enabled").map(truthy).unwrap_or(false),
        monitor,
        display_id: c.get("displayId").and_then(Value::as_f64).or(prev.display_id),
        corner,
        offset_x: offset(c.get("offsetX"), prev.offset_x),
        offset_y: offset(c.get("offsetY"), prev.offset_y),
        metrics,
        scale,
    }
}

pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// Monitor in logical coordinates (DIP), like Electron's `display.bounds`.
#[derive(Clone, Debug, PartialEq)]
pub struct Display {
    pub id: f64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub name: String,
}

pub fn sort_displays(list: &[Display]) -> Vec<Display> {
    let mut v = list.to_vec();
    v.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap().then(a.y.partial_cmp(&b.y).unwrap()));
    v
}

/// (chosen monitor, stable index, fallback). If the chosen one does not exist, it falls back to the primary.
pub fn pick_display(displays: &[Display], cfg: &OverlayCfg, primary_id: Option<f64>) -> Option<(Display, usize, bool)> {
    let list = sort_displays(displays);
    if list.is_empty() {
        return None;
    }
    let wanted = cfg.monitor.is_some() || cfg.display_id.is_some();
    let mut index: Option<usize> = None;
    if let Some(m) = cfg.monitor {
        if (m as usize) < list.len() {
            index = Some(m as usize);
        }
    } else if let Some(id) = cfg.display_id {
        index = list.iter().position(|d| d.id == id);
    }
    let fallback = wanted && index.is_none();
    let index = index.unwrap_or_else(|| primary_id.and_then(|p| list.iter().position(|d| d.id == p)).unwrap_or(0));
    Some((list[index].clone(), index, fallback))
}

/// Position (DIP) of the overlay on the monitor for an anchor + offset; never outside the monitor.
pub fn overlay_position(b: &Display, size: (f64, f64), anchor: &str, offset: (f64, f64)) -> (f64, f64) {
    let (w, h) = size;
    let a = if ANCHORS.contains(&anchor) { anchor } else { DEFAULT_ANCHOR };
    let (v, hz) = if a == "center" { ("middle", "center") } else { a.split_once('-').unwrap() };
    let x = match hz {
        "left" => b.x + MARGIN,
        "center" => b.x + ((b.width - w) / 2.0).round(),
        _ => b.x + b.width - w - MARGIN,
    };
    let y = match v {
        "top" => b.y + MARGIN,
        "middle" => b.y + ((b.height - h) / 2.0).round(),
        _ => b.y + b.height - h - MARGIN,
    };
    (clamp((x + offset.0).round(), b.x, b.x + b.width - w), clamp((y + offset.1).round(), b.y, b.y + b.height - h))
}

/// Offset allowed from the anchor so the card fits on the monitor:
/// {"x": [min, max], "y": [min, max]} in DIP, bounded to ±OFFSET_MAX (same as overlay-window.js).
pub fn offset_range(b: &Display, size: (f64, f64), anchor: &str) -> Value {
    let (w, h) = size;
    let base = overlay_position(b, size, anchor, (0.0, 0.0));
    let span = |lo: f64, hi: f64| {
        let r = (clamp(lo, -OFFSET_MAX, OFFSET_MAX), clamp(hi, -OFFSET_MAX, OFFSET_MAX));
        if r.0 > r.1 {
            (0.0, 0.0)
        } else {
            r
        }
    };
    let x = span(b.x - base.0, b.x + b.width - w - base.0);
    let y = span(b.y - base.1, b.y + b.height - h - base.1);
    json!({"x": [x.0, x.1], "y": [y.0, y.1]})
}

/// What the editor's placement map needs, relative to the monitor's top-left corner (DIP).
pub fn placement(b: &Display, size: (f64, f64), anchor: &str) -> Value {
    let base = overlay_position(b, size, anchor, (0.0, 0.0));
    json!({"width": b.width, "height": b.height, "size": {"width": size.0, "height": size.1},
        "base": {"x": base.0 - b.x, "y": base.1 - b.y}})
}

/// Measured size of the overlay card, bounded; without a valid value, the default.
pub fn fit_size(req: Option<&Value>) -> (f64, f64) {
    let w = req.and_then(|r| r.get("width")).and_then(Value::as_f64);
    let h = req.and_then(|r| r.get("height")).and_then(Value::as_f64);
    match (w, h) {
        (Some(w), Some(h)) if w.is_finite() && h.is_finite() => (clamp(w.ceil(), MIN_SIZE.0, MAX_SIZE.0), clamp(h.ceil(), MIN_SIZE.1, MAX_SIZE.1)),
        _ => DEFAULT_SIZE,
    }
}

pub fn display_summary(displays: &[Display], primary_id: Option<f64>) -> Value {
    Value::Array(
        sort_displays(displays)
            .iter()
            .enumerate()
            .map(|(i, d)| {
                json!({"index": i, "id": d.id, "width": d.width, "height": d.height,
                    "primary": Some(d.id) == primary_id, "name": d.name})
            })
            .collect(),
    )
}

/// Graphical session (for the overlay's XWayland compatibility mode).
pub fn session_info(x11_forced: bool) -> Value {
    let ty = std::env::var("XDG_SESSION_TYPE").unwrap_or_default().to_lowercase();
    let session = if ty == "x11" {
        "x11"
    } else if ty == "wayland" || std::env::var_os("WAYLAND_DISPLAY").is_some() {
        "wayland"
    } else {
        "unknown"
    };
    json!({
        "session": session,
        "xwayland": session == "wayland" && std::env::var_os("DISPLAY").is_some(),
        "x11Active": session == "x11" || x11_forced,
    })
}

// ---------- MangoHud blocks (mangohud-block.js) ----------
pub struct Markers {
    pub start: &'static str,
    pub end: &'static str,
}
pub const FPS_MARKERS: Markers = Markers { start: "# --- ROG Monitor FPS (autogenerado, no editar) ---", end: "# --- /ROG Monitor FPS ---" };
pub const GAME_MARKERS: Markers = Markers { start: "# --- ROG Monitor modo juego (autogenerado, no editar) ---", end: "# --- /ROG Monitor modo juego ---" };
const MANGO_POSITIONS: [&str; 6] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];

pub fn map_anchor(a: &str) -> &str {
    if a == "center" {
        "top-center"
    } else if MANGO_POSITIONS.contains(&a) {
        a
    } else {
        "top-right"
    }
}

pub fn has_block(conf: &str, m: &Markers) -> bool {
    conf.split('\n').any(|l| l.trim() == m.start)
}

fn strip_block(conf: &str, m: &Markers) -> String {
    let mut lines: Vec<&str> = conf.split('\n').collect();
    while let Some(s) = lines.iter().position(|l| l.trim() == m.start) {
        let e = lines.iter().enumerate().skip(s + 1).find(|(_, l)| l.trim() == m.end).map(|(i, _)| i).unwrap_or(lines.len() - 1);
        lines.drain(s..=e);
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

/// File with the block replaced by `lines` (or removed if None/empty). The user's
/// lines are not rewritten and `exec=` is never written (ADR-0006).
pub fn merge_block(conf: &str, m: &Markers, lines: Option<&[String]>) -> String {
    let rest = strip_block(conf, m);
    let block = match lines {
        Some(l) if !l.is_empty() => {
            let mut v = vec![m.start.to_string()];
            v.extend(l.iter().cloned());
            v.push(m.end.to_string());
            v.join("\n") + "\n"
        }
        _ => String::new(),
    };
    if rest.is_empty() {
        return block;
    }
    if block.is_empty() {
        rest + "\n"
    } else {
        rest + "\n\n" + &block
    }
}

fn hex(c: &str) -> String {
    c.trim_start_matches('#').to_uppercase()
}

pub fn game_mode_lines(cfg: &OverlayCfg) -> Vec<String> {
    let on = normalize_metrics(Some(&json!(cfg.metrics)));
    let mut keys: Vec<&str> = on.iter().filter_map(|m| mango_key(m)).collect();
    if on.iter().any(|m| m.starts_with("cpu_")) {
        keys.push("cpu_stats");
    }
    if on.iter().any(|m| m.starts_with("gpu_")) {
        keys.push("gpu_stats");
    }
    if keys.contains(&"fps") {
        keys.push("frametime");
    }
    let mut all: Vec<&str> = Vec::new();
    for m in MANGO_ORDER {
        if let Some(k) = mango_key(m) {
            if !all.contains(&k) {
                all.push(k);
            }
        }
    }
    all.push("frametime");
    let mut lines = vec![format!("position={}", map_anchor(&cfg.corner))];
    lines.extend(all.iter().map(|k| if keys.contains(k) { k.to_string() } else { format!("{k}=0") }));
    let color = |id: &str| hex(ROWS.iter().find(|r| r.id == id).map(|r| r.color).unwrap_or("#ffffff"));
    lines.push(format!("font_size={}", (24.0 * scale_factor(&cfg.scale)).round() as i64));
    lines.push(format!("background_alpha={PALETTE_BG_ALPHA}"));
    lines.push(format!("background_color={}", hex(PALETTE_BG)));
    lines.push(format!("text_color={}", hex(PALETTE_VALUE)));
    lines.push("round_corners=0".into());
    lines.push("text_outline=1".into());
    lines.push(format!("cpu_color={}", color("cpu")));
    lines.push(format!("gpu_color={}", color("gpu")));
    lines.push(format!("ram_color={}", color("ram")));
    lines.push(format!("vram_color={}", color("vram")));
    lines
}

/// Rows that game mode (MangoHud) does not reflect: ASUS RPM and the 1% low (its `fps_metrics`
/// depends on the MangoHud version; mangohud-block.js missingRows).
pub fn missing_rows(metrics: &[String]) -> Vec<&'static str> {
    let mut out = vec![];
    if metrics.iter().any(|m| m == "fan") {
        out.push("fans");
    }
    if metrics.iter().any(|m| m == "fps_low1") {
        out.push("low1");
    }
    out
}

pub fn read_enabled(file: &Path, m: &Markers) -> bool {
    std::fs::read_to_string(file).map(|t| has_block(&t, m)).unwrap_or(false)
}

/// Writes (atomically) or removes the block. Removing on a missing file does not create it.
pub fn write_block(file: &Path, m: &Markers, lines: Option<&[String]>) -> Value {
    let res = (|| -> std::io::Result<bool> {
        let conf = match std::fs::read_to_string(file) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if lines.is_none() {
                    return Ok(false);
                }
                String::new()
            }
            Err(e) => return Err(e),
        };
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        write_atomic(file, merge_block(&conf, m, lines).as_bytes(), None)?;
        Ok(lines.is_some())
    })();
    match res {
        Ok(enabled) => json!({"ok": true, "enabled": enabled}),
        // no host path in the error (it reaches the UI): only a stable code + errno
        Err(e) => json!({"ok": false, "code": "mangohud_write_failed", "err": e.raw_os_error().map(|c| format!("E{c}")).unwrap_or_else(|| "io".into())}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disp(id: f64, x: f64) -> Display {
        Display { id, x, y: 0.0, width: 1920.0, height: 1080.0, name: format!("M{id}") }
    }

    #[test]
    fn anchors_stay_inside_the_monitor() {
        let d = disp(1.0, 1920.0);
        assert_eq!(overlay_position(&d, (300.0, 200.0), "top-right", (0.0, 0.0)), (1920.0 + 1920.0 - 300.0 - 18.0, 18.0));
        assert_eq!(overlay_position(&d, (300.0, 200.0), "center", (0.0, 0.0)), (1920.0 + 810.0, 440.0));
        assert_eq!(overlay_position(&d, (300.0, 200.0), "top-left", (-5000.0, -5000.0)), (1920.0, 0.0));
        assert_eq!(overlay_position(&d, (300.0, 200.0), "nope", (0.0, 0.0)).1, 18.0);
    }

    #[test]
    fn pick_falls_back_to_primary() {
        let list = vec![disp(2.0, 1920.0), disp(1.0, 0.0)];
        let cfg = OverlayCfg { monitor: Some(1), ..Default::default() };
        let (d, i, fb) = pick_display(&list, &cfg, Some(1.0)).unwrap();
        assert_eq!((d.id, i, fb), (2.0, 1, false));
        let cfg = OverlayCfg { monitor: Some(5), ..Default::default() };
        let (d, _, fb) = pick_display(&list, &cfg, Some(2.0)).unwrap();
        assert_eq!((d.id, fb), (2.0, true));
    }

    #[test]
    fn cfg_normalization_keeps_previous_on_garbage() {
        let prev = OverlayCfg::default();
        let c = normalize_cfg(&json!({"enabled": 1, "corner": "evil", "offsetX": 9999, "metrics": ["fps", "zzz", "cpu_temp"], "scale": "XXL"}), &prev);
        assert!(c.enabled);
        assert_eq!(c.corner, "top-right");
        assert_eq!(c.offset_x, 2000.0);
        assert_eq!(c.metrics, vec!["cpu_temp", "fps"]);
        // 1% low: known metric in the FPS row (the overlay receives it as is)
        let low = normalize_cfg(&json!({"metrics": ["fps_low1", "fps"]}), &prev);
        assert_eq!(low.metrics, vec!["fps", "fps_low1"]);
        assert_eq!(missing_rows(&low.metrics), vec!["low1"]);
        assert!(!game_mode_lines(&low).iter().any(|l| l.contains("low")));
        assert_eq!(c.scale, "M");
        let c2 = normalize_cfg(&json!({"monitor": null}), &OverlayCfg { monitor: Some(2), ..prev.clone() });
        assert_eq!(c2.monitor, None);
        let c3 = normalize_cfg(&json!({"monitor": -1}), &OverlayCfg { monitor: Some(2), ..prev });
        assert_eq!(c3.monitor, Some(2));
    }

    #[test]
    fn offset_range_and_placement_match_the_js_shell() {
        let d = Display { id: 1.0, x: 1920.0, y: 0.0, width: 1920.0, height: 1080.0, name: String::new() };
        let r = offset_range(&d, (220.0, 120.0), "top-right");
        assert_eq!(r, json!({"x": [-1682.0, 18.0], "y": [-18.0, 942.0]}));
        let p = placement(&d, (220.0, 120.0), "top-right");
        assert_eq!(p, json!({"width": 1920.0, "height": 1080.0, "size": {"width": 220.0, "height": 120.0}, "base": {"x": 1682.0, "y": 18.0}}));
        let big = offset_range(&d, (4000.0, 120.0), "top-left");
        assert_eq!(big["x"], json!([0.0, 0.0]));
    }

    #[test]
    fn fit_size_is_clamped() {
        assert_eq!(fit_size(None), DEFAULT_SIZE);
        assert_eq!(fit_size(Some(&json!({"width": 5000, "height": 1.2}))), (1200.0, 24.0));
    }

    #[test]
    fn mango_block_round_trip_keeps_user_lines() {
        let user = "fps_limit=60\nlegacy_layout=0\n";
        let lines = vec!["fps".to_string()];
        let merged = merge_block(user, &FPS_MARKERS, Some(&lines));
        assert!(merged.starts_with("fps_limit=60\nlegacy_layout=0\n\n# --- ROG Monitor FPS"));
        assert!(has_block(&merged, &FPS_MARKERS));
        let removed = merge_block(&merged, &FPS_MARKERS, None);
        assert_eq!(removed, "fps_limit=60\nlegacy_layout=0\n");
        // block without an end marker: up to the end
        let broken = format!("a=1\n{}\nfps\n", FPS_MARKERS.start);
        assert_eq!(merge_block(&broken, &FPS_MARKERS, None), "a=1\n");
        assert_eq!(merge_block("", &FPS_MARKERS, None), "");
    }

    #[test]
    fn game_mode_lines_match_js_model() {
        let cfg = OverlayCfg { corner: "center".into(), metrics: vec!["cpu_temp".into(), "fps".into()], scale: "L".into(), ..Default::default() };
        let l = game_mode_lines(&cfg);
        assert_eq!(l[0], "position=top-center");
        assert!(l.contains(&"cpu_temp".to_string()));
        assert!(l.contains(&"cpu_stats".to_string()));
        assert!(l.contains(&"gpu_stats=0".to_string()));
        assert!(l.contains(&"frametime".to_string()));
        assert!(l.contains(&"font_size=36".to_string()));
        assert!(l.iter().all(|x| !x.starts_with("exec")));
        assert_eq!(missing_rows(&["fan".into()]), vec!["fans"]);
    }
}
