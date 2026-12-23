//! Pure maths for the per-zone music mode and the RGB rainbow: a 1:1 port of
//! desktop/renderer/aura-zones-model.js (same constants, same rounding).
//!
//! No hardware and no global state; the engine (music.rs) uses it per PCM block:
//!   fft_magnitudes -> band_amplitudes(log_band_edges) -> apply_agc (sensitivity)
//!   -> smooth_levels (attack/decay) -> peak_hold -> zone_colours.
//! With 1 zone and no rainbow, single_zone_frame is used, identical to the original music mode.

use serde_json::Value;

pub const SAMPLE_RATE: f64 = 22050.0;
pub const FFT_SIZE: usize = 2048;
pub const BAND_MIN_HZ: f64 = 60.0;
pub const BAND_MAX_HZ: f64 = 8000.0;
pub const SENSITIVITY_MIN: f64 = 0.1;
pub const SENSITIVITY_MAX: f64 = 2.0;
pub const MAX_ZONES: usize = 4;
/// The live bars of the Lighting page: what is captured, nothing above half the sample rate.
pub const LEVEL_BARS: usize = 20;
pub const LEVEL_LO_HZ: f64 = 40.0;
pub const LEVEL_HI_HZ: f64 = SAMPLE_RATE / 2.0;

/// JS Math.round (halves go up towards +∞, negatives too).
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

pub fn clamp01(x: f64) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    x.clamp(0.0, 1.0)
}

/// JS Number(value) for what may arrive over IPC (JSON).
pub fn js_number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                return 0.0;
            }
            if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                return u64::from_str_radix(hex, 16).map(|n| n as f64).unwrap_or(f64::NAN);
            }
            // Number() only accepts "Infinity", not "inf"/"nan" like Rust's parser.
            let lower = t.trim_start_matches(['+', '-']).to_ascii_lowercase();
            if (lower.starts_with("inf") || lower.starts_with("nan")) && lower != "infinity" {
                return f64::NAN;
            }
            t.parse::<f64>().unwrap_or(f64::NAN)
        }
        Value::Array(a) => match a.as_slice() {
            [] => 0.0,
            [one @ (Value::Number(_) | Value::String(_) | Value::Null)] => js_number(one),
            _ => f64::NAN,
        },
        Value::Object(_) => f64::NAN,
    }
}

/// JS String(value) for zone ids (integers without ".0").
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 1e21 => format!("{}", f as i64),
            _ => n.to_string(),
        },
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Array(_) | Value::Object(_) => String::new(),
    }
}

// ---------- colours ----------

/// parseInt(s, 16) || 0 on a 2-character slice: reads the leading hex digits.
fn parse_hex_prefix(chars: &[char]) -> u32 {
    let mut out = 0u32;
    let mut any = false;
    for c in chars {
        match c.to_digit(16) {
            Some(d) => {
                out = out * 16 + d;
                any = true;
            }
            None => break,
        }
    }
    if any {
        out
    } else {
        0
    }
}

pub fn hex_to_rgb(hex: &str) -> (f64, f64, f64) {
    let src = if hex.is_empty() { "ff5500" } else { hex };
    let clean: Vec<char> = src.replacen('#', "", 1).chars().collect();
    let part = |a: usize| {
        let end = (a + 2).min(clean.len());
        let start = a.min(end);
        f64::from(parse_hex_prefix(&clean[start..end]))
    };
    (part(0), part(2), part(4))
}

pub fn rgb_to_hex(r: f64, g: f64, b: f64) -> String {
    [r, g, b].iter().map(|n| format!("{:02x}", js_round(*n).clamp(0.0, 255.0) as u8)).collect()
}

/// Same asymmetric mix as desktop/aura-color.js#brighten.
pub fn brighten(hex: &str, factor: f64) -> String {
    let (r, g, b) = hex_to_rgb(hex);
    rgb_to_hex(r + (255.0 - r) * factor, g + (255.0 - g) * factor * 0.55, b + (255.0 - b) * factor * 0.2)
}

pub fn dim(hex: &str, factor: f64) -> String {
    let (r, g, b) = hex_to_rgb(hex);
    let f = clamp01(factor);
    rgb_to_hex(r * f, g * f, b * f)
}

/// h in degrees (wraps around), s and v in 0..1.
pub fn hsv_to_hex(h: f64, s: f64, v: f64) -> String {
    let hue = ((h % 360.0) + 360.0) % 360.0;
    let sat = clamp01(s);
    let val = clamp01(v);
    let c = val * sat;
    let x = c * (1.0 - (((hue / 60.0) % 2.0) - 1.0).abs());
    let m = val - c;
    // JS would index outside the table (and throw) with sector 6; here it is clamped.
    let sector = ((hue / 60.0).floor() as usize).min(5);
    let (r, g, b) = [(c, x, 0.0), (x, c, 0.0), (0.0, c, x), (0.0, x, c), (x, 0.0, c), (c, 0.0, x)][sector];
    rgb_to_hex((r + m) * 255.0, (g + m) * 255.0, (b + m) * 255.0)
}

pub fn colour_distance(a: Option<&str>, b: Option<&str>) -> f64 {
    match (a.filter(|s| !s.is_empty()), b.filter(|s| !s.is_empty())) {
        (Some(a), Some(b)) => {
            let p = hex_to_rgb(a);
            let q = hex_to_rgb(b);
            (p.0 - q.0).abs() + (p.1 - q.1).abs() + (p.2 - q.2).abs()
        }
        _ => f64::INFINITY,
    }
}

// ---------- spectrum ----------

/// Iterative in-place radix-2 FFT (same twiddle recurrence as the JS, to give the same numbers).
pub fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    assert!(n >= 2 && n.is_power_of_two() && im.len() == n, "fft: length must be a power of two");
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * std::f64::consts::PI / len as f64;
        let (wr, wi) = (ang.cos(), ang.sin());
        let half = len / 2;
        let mut i = 0;
        while i < n {
            let (mut cr, mut ci) = (1.0f64, 0.0f64);
            for k in 0..half {
                let (a, b) = (i + k, i + k + half);
                let ar = re[b] * cr - im[b] * ci;
                let ai = re[b] * ci + im[b] * cr;
                re[b] = re[a] - ar;
                im[b] = im[a] - ai;
                re[a] += ar;
                im[a] += ai;
                let nr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = nr;
            }
            i += len;
        }
        len <<= 1;
    }
}

/// Amplitude per bin (0..size/2-1) with a Hann window; a sine of amplitude A gives ~A in its bin.
pub fn fft_magnitudes(samples: &[f64], size: usize) -> Vec<f64> {
    let mut re = vec![0.0; size];
    let mut im = vec![0.0; size];
    let len = size.min(samples.len());
    for (i, slot) in re.iter_mut().enumerate().take(len) {
        let w = 0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / (size - 1) as f64).cos();
        let s = samples[i];
        *slot = if s.is_finite() { s } else { 0.0 } * w;
    }
    fft(&mut re, &mut im);
    (0..size / 2).map(|i| re[i].hypot(im[i]) * 4.0 / size as f64).collect()
}

/// Edges [lo, hi) in bins for n_bands log-spaced bands between f_min and f_max; every band has
/// at least 1 bin, they do not overlap and bin 0 (DC) is never included.
pub fn log_band_edges(n_bands: usize, n_bins: usize, sample_rate: f64, f_min: f64, f_max: f64) -> Vec<(usize, usize)> {
    let n = n_bands.max(1) as i64;
    let bins = (n + 1).max(n_bins as i64);
    let bin_hz = sample_rate / (2.0 * bins as f64);
    let lo = f_min.max(1e-6);
    let hi = (lo * 1.0001).max(f_max.min(sample_rate / 2.0));
    let mut edges = Vec::with_capacity(n as usize);
    let mut prev: i64 = 1;
    for k in 0..n {
        let f_hi = lo * (hi / lo).powf((k + 1) as f64 / n as f64);
        let max_hi = bins - (n - 1 - k);
        let end = (js_round(f_hi / bin_hz) as i64).max(prev + 1).min(max_hi);
        let start = if k == 0 { 1.max((end - 1).min(js_round(lo / bin_hz) as i64)) } else { prev };
        edges.push((start as usize, end as usize));
        prev = end;
    }
    edges
}

/// Amplitude of each band = maximum of its bins.
pub fn band_amplitudes(mags: &[f64], edges: &[(usize, usize)]) -> Vec<f64> {
    edges.iter().map(|&(lo, hi)| mags.iter().take(hi).skip(lo).fold(0.0, |p, &m| if m > p { m } else { p })).collect()
}

/// One level per bar, 0..1 on a shared scale (-60 dB..0 dB), so the shape of the sound shows.
pub fn bar_levels(samples: &[f64]) -> Vec<f64> {
    let mags = fft_magnitudes(samples, FFT_SIZE);
    let edges = log_band_edges(LEVEL_BARS, FFT_SIZE / 2, SAMPLE_RATE, LEVEL_LO_HZ, LEVEL_HI_HZ);
    band_amplitudes(&mags, &edges).iter().map(|a| clamp01((20.0 * (a + 1e-9).log10() + 60.0) / 60.0)).collect()
}

/// A chosen band bounded to what is captured, or None when it is not a band.
pub fn bound_range(low: f64, high: f64) -> Option<(f64, f64)> {
    if !low.is_finite() || !high.is_finite() {
        return None;
    }
    let bound = |v: f64| v.clamp(20.0, LEVEL_HI_HZ);
    (bound(low) < bound(high)).then(|| (bound(low), bound(high)))
}

// ---------- dynamics ----------

pub fn normalize_sensitivity(value: &Value) -> f64 {
    normalize_sensitivity_num(js_number(value))
}

pub fn normalize_sensitivity_num(value: f64) -> f64 {
    let mut n = value;
    if !n.is_finite() {
        return 1.0;
    }
    if n >= 10.0 {
        n /= 100.0; // percentage (10..200) from the UI; a factor never reaches 10
    }
    n.clamp(SENSITIVITY_MIN, SENSITIVITY_MAX)
}

/// Automatic gain control per band (decay 0.995, floor 0.02).
pub fn apply_agc(prev_max: Option<&[f64]>, amps: &[f64], sensitivity: f64) -> (Vec<f64>, Vec<f64>) {
    let (decay, floor) = (0.995, 0.02);
    let sens = normalize_sensitivity_num(sensitivity);
    let num = |a: f64| if a.is_nan() { 0.0 } else { a };
    let max: Vec<f64> = amps
        .iter()
        .enumerate()
        .map(|(i, &a)| {
            let p = prev_max.and_then(|p| p.get(i)).copied().map(num).unwrap_or(0.0);
            num(a).max(p * decay).max(floor)
        })
        .collect();
    let levels = amps.iter().zip(&max).map(|(&a, &m)| clamp01(num(a) / m * sens)).collect();
    (max, levels)
}

/// Fast attack (0.7), slow decay (0.3).
pub fn smooth_levels(prev: Option<&[f64]>, next: &[f64]) -> Vec<f64> {
    let (attack, decay) = (0.7, 0.3);
    next.iter()
        .enumerate()
        .map(|(i, &v)| {
            let p = prev.and_then(|p| p.get(i)).copied().filter(|x| x.is_finite()).unwrap_or(0.0);
            let target = clamp01(v);
            clamp01(if target > p { p + (target - p) * attack } else { p - (p - target) * decay })
        })
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct HoldState {
    pub peaks: Vec<f64>,
    pub ages: Vec<u32>,
}

/// Peak hold: 3 frames and then it falls by 0.08 per frame down to the current level.
pub fn peak_hold(state: Option<&HoldState>, levels: &[f64]) -> (HoldState, Vec<f64>) {
    let (hold_frames, fall) = (3u32, 0.08);
    let mut next = HoldState { peaks: Vec::with_capacity(levels.len()), ages: Vec::with_capacity(levels.len()) };
    for (i, &v) in levels.iter().enumerate() {
        let level = clamp01(v);
        let prev_peak = state.and_then(|s| s.peaks.get(i)).copied().filter(|x| x.is_finite()).unwrap_or(0.0);
        let prev_age = state.and_then(|s| s.ages.get(i)).copied().unwrap_or(0);
        let (peak, age) = if level >= prev_peak {
            (level, 0)
        } else if prev_age < hold_frames {
            (prev_peak, prev_age + 1)
        } else {
            (level.max(prev_peak - fall), prev_age + 1)
        };
        next.peaks.push(peak);
        next.ages.push(age);
    }
    let out = next.peaks.clone();
    (next, out)
}

pub fn quantize(level: f64) -> f64 {
    js_round(clamp01(level) * 5.0) / 5.0
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BeatState {
    pub avg: f64,
    pub last_beat: f64,
}

/// Beat from bass energy against its moving average (ratio 1.4, minimum 0.08, refractory 250 ms).
pub fn detect_beat(state: Option<BeatState>, energy: f64, now_ms: f64) -> (bool, BeatState) {
    let (ratio, min_energy, refractory_ms, alpha) = (1.4, 0.08, 250.0, 0.1);
    let e = if energy.is_nan() { 0.0 } else { energy.max(0.0) };
    let avg = state.map(|s| s.avg).filter(|x| x.is_finite()).unwrap_or(e);
    let last = state.map(|s| s.last_beat).filter(|x| x.is_finite()).unwrap_or(f64::NEG_INFINITY);
    let beat = e >= min_energy && e > avg * ratio && (now_ms - last) >= refractory_ms;
    (beat, BeatState { avg: avg + (e - avg) * alpha, last_beat: if beat { now_ms } else { last } })
}

/// Rainbow phase in degrees: 6 °/s + 24 ° per beat.
pub fn advance_phase(phase: f64, dt_ms: f64, beat: bool) -> f64 {
    let (deg_per_sec, kick_deg) = (6.0, 24.0);
    let dt = if dt_ms.is_nan() { 0.0 } else { dt_ms.clamp(0.0, 2000.0) };
    let p = if phase.is_nan() { 0.0 } else { phase };
    let next = p + deg_per_sec * dt / 1000.0 + if beat { kick_deg } else { 0.0 };
    ((next % 360.0) + 360.0) % 360.0
}

pub fn rainbow_hues(n: usize, phase: f64) -> Vec<f64> {
    let count = n.max(1);
    let p = if phase.is_nan() { 0.0 } else { phase };
    (0..count).map(|i| (((p + 360.0 * i as f64 / count as f64) % 360.0) + 360.0) % 360.0).collect()
}

pub fn quantize_hue(h: f64) -> f64 {
    let step = 15.0;
    let h = if h.is_nan() { 0.0 } else { h };
    (js_round(((h % 360.0) + 360.0) % 360.0 / step) * step) % 360.0
}

// ---------- frames ----------

/// Never 'off' in silence: the keyboard would look switched off/broken.
pub fn brightness_for_level(level: f64) -> &'static str {
    let l = clamp01(level);
    if l < 0.05 {
        "low"
    } else if l < 0.15 {
        "med"
    } else {
        "high"
    }
}

/// The original music mode (1 zone, base colour): (colour, brightness).
pub fn single_zone_frame(level: f64, base_colour: &str) -> (String, &'static str) {
    let l = clamp01(level);
    (brighten(base_colour, (js_round(l * 5.0) / 5.0 * 1.4).min(1.0)), brightness_for_level(l))
}

/// Colour of a zone with a base colour: dimmed at low levels (never black), lightened at high ones.
pub fn zone_base_colour(base_colour: &str, level: f64) -> String {
    let q = quantize(level);
    if q <= 0.4 {
        dim(base_colour, 0.35 + q * 1.625)
    } else {
        brighten(base_colour, (q - 0.4) / 0.6 * 0.84)
    }
}

pub fn zone_colours(levels: &[f64], base_colour: &str, rainbow: bool, phase: f64) -> Vec<String> {
    let list: &[f64] = if levels.is_empty() { &[0.0] } else { levels };
    if !rainbow {
        return list.iter().map(|&l| zone_base_colour(base_colour, l)).collect();
    }
    let hues = rainbow_hues(list.len(), phase);
    list.iter().zip(hues).map(|(&l, h)| hsv_to_hex(quantize_hue(h), 1.0, 0.35 + 0.65 * quantize(l))).collect()
}

/// Next zone to write: the one furthest from what was last written (tie: the leftmost
/// one). None if all are up to date.
pub fn pick_zone_write(desired: &[String], written: &[Option<String>]) -> Option<usize> {
    let mut best = None;
    let mut best_dist = 0.0;
    for (i, want) in desired.iter().enumerate() {
        let have = written.get(i).and_then(|w| w.as_deref());
        if have == Some(want.as_str()) {
            continue;
        }
        let d = colour_distance(Some(want), have);
        if d > best_dist {
            best = Some(i);
            best_dist = d;
        }
    }
    best
}

// ---------- options ----------

/// Only zones Key1..Key4 ("1".."4") that the backend discovered; nothing else reaches `asusctl --zone`.
pub fn sanitize_zone_ids(ids: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for id in ids.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let s = js_string(id);
        if matches!(s.as_str(), "1" | "2" | "3" | "4") && !out.contains(&s) {
            out.push(s);
        }
        if out.len() >= MAX_ZONES {
            break;
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MusicOptions {
    pub zones: bool,
    pub rainbow: bool,
    pub sensitivity: f64,
    /// Band choice (aura-beat-model.js); "peak" is the original music mode.
    pub band: &'static str,
    /// (low_hz, high_hz) only when a band was chosen by hand; it overrides `band`.
    pub range: Option<(f64, f64)>,
}

pub fn normalize_music_options(raw: &Value) -> MusicOptions {
    let get = |k: &str| raw.as_object().and_then(|o| o.get(k));
    let sens = match get("sensitivity") {
        None | Some(Value::Null) => Value::from(1),
        Some(v) => v.clone(),
    };
    MusicOptions {
        zones: get("zones").and_then(Value::as_bool) == Some(true),
        rainbow: get("rainbow").and_then(Value::as_bool) == Some(true),
        sensitivity: normalize_sensitivity(&sens),
        band: crate::music_beat::normalize_band(get("band").unwrap_or(&Value::Null)),
        range: get("low_hz").and_then(Value::as_f64).zip(get("high_hz").and_then(Value::as_f64)).and_then(|(lo, hi)| bound_range(lo, hi)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Expected values computed with node from desktop/renderer/aura-zones-model.js.

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() <= 1e-9 * (1.0 + b.abs())
    }

    fn tone(freq: f64, amp: f64) -> Vec<f64> {
        (0..FFT_SIZE).map(|i| amp * (2.0 * std::f64::consts::PI * freq * i as f64 / SAMPLE_RATE).sin()).collect()
    }

    #[test]
    fn constants_match_js() {
        assert_eq!((SAMPLE_RATE, FFT_SIZE, BAND_MIN_HZ, BAND_MAX_HZ), (22050.0, 2048, 60.0, 8000.0));
        assert_eq!((SENSITIVITY_MIN, SENSITIVITY_MAX, MAX_ZONES), (0.1, 2.0, 4));
    }

    #[test]
    fn js_round_matches_math_round() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(-0.4), 0.0);
        assert_eq!(js_round(1.4999), 1.0);
    }

    #[test]
    fn colours_match_js_model() {
        assert_eq!(brighten("ff5500", 0.0), "ff5500");
        assert_eq!(brighten("ff5500", 1.0), "ffb333");
        assert_eq!(brighten("#000000", 0.5), "80461a");
        assert_eq!(brighten("123456", 0.28), "54535f");
        assert_eq!(brighten("ff0000", 0.56), "ff4f1d");
        assert_eq!(brighten("", 0.3), "ff710f");
        assert_eq!(brighten("#ABCDEF", 0.7), "e6e0f1");
        assert_eq!(brighten("f", 0.5), "87461a");
        assert_eq!(brighten("zz11gg", 0.5), "80521a");
        assert_eq!(dim("ff5500", 0.35), "591e00");
        assert_eq!(dim("ff0000", 1.0), "ff0000");
        assert_eq!(dim("808080", 0.5), "404040");
        assert_eq!(dim("ff5500", 1.5), "ff5500");
        assert_eq!(dim("ff5500", -1.0), "000000");
        assert_eq!(dim("abcdef", 0.6875), "768da4");
        assert_eq!(hsv_to_hex(0.0, 1.0, 1.0), "ff0000");
        assert_eq!(hsv_to_hex(15.0, 1.0, 0.35), "591600");
        assert_eq!(hsv_to_hex(120.0, 1.0, 0.61), "009c00");
        assert_eq!(hsv_to_hex(359.0, 0.5, 0.8), "cc6668");
        assert_eq!(hsv_to_hex(-30.0, 1.0, 1.0), "ff0080");
        assert_eq!(hsv_to_hex(720.5, 1.0, 1.0), "ff0200");
        assert_eq!(hsv_to_hex(210.0, 1.0, 0.87), "006fde");
        assert_eq!(hsv_to_hex(300.0, 1.0, 0.48), "7a007a");
        assert_eq!(hsv_to_hex(345.0, 1.0, 1.0), "ff0040");
        assert_eq!(colour_distance(Some("ff0000"), Some("00ff00")), 510.0);
        assert_eq!(colour_distance(Some("123456"), Some("123457")), 1.0);
        assert_eq!(colour_distance(Some("abcdef"), Some("abcdef")), 0.0);
        assert_eq!(colour_distance(Some("ff0000"), None), f64::INFINITY);
    }

    #[test]
    fn spectrum_matches_js_model() {
        let m = fft_magnitudes(&tone(1000.0, 0.5), FFT_SIZE);
        assert_eq!(m.len(), 1024);
        assert_eq!(m.iter().enumerate().fold(0, |b, (i, v)| if *v > m[b] { i } else { b }), 93);
        assert!(close(m[93], 0.49512241683543623), "{}", m[93]);
        assert!(close(m[96], 0.0021289544269974176), "{}", m[96]);
        assert!(close(m.iter().sum::<f64>(), 1.0261379173850456), "{}", m.iter().sum::<f64>());
        assert!(band_amplitudes(&m, &log_band_edges(1, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.49512241683543623])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(2, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.0000024441307954411517, 0.49512241683543623])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(3, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([2.3560219078375683e-7, 0.49512241683543623, 3.341835720277411e-7])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(4, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([1.5761216914565197e-7, 0.0000024441307954411517, 0.49512241683543623, 1.688394663263554e-8])
            .all(|(a, b)| close(*a, b)));
        let m = fft_magnitudes(&tone(90.0, 0.8), FFT_SIZE);
        assert_eq!(m.len(), 1024);
        assert_eq!(m.iter().enumerate().fold(0, |b, (i, v)| if *v > m[b] { i } else { b }), 8);
        assert!(close(m[8], 0.7352861801624216), "{}", m[8]);
        assert!(close(m[11], 0.014612894692333334), "{}", m[11]);
        assert!(close(m.iter().sum::<f64>(), 1.6895061171167676), "{}", m.iter().sum::<f64>());
        assert!(band_amplitudes(&m, &log_band_edges(1, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.7352861801624216])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(2, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.7352861801624216, 0.000001130077794572786])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(3, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.7352861801624216, 0.000028284793173089887, 7.691018201492434e-8])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(4, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.7352861801624216, 0.00018780360331516256, 0.000001130077794572786, 2.1414418032375773e-8])
            .all(|(a, b)| close(*a, b)));
        let m = fft_magnitudes(&tone(5000.0, 0.3), FFT_SIZE);
        assert_eq!(m.len(), 1024);
        assert_eq!(m.iter().enumerate().fold(0, |b, (i, v)| if *v > m[b] { i } else { b }), 464);
        assert!(close(m[464], 0.2703199407528422), "{}", m[464]);
        assert!(close(m[467], 0.006066431456794271), "{}", m[467]);
        assert!(close(m.iter().sum::<f64>(), 0.635202081895139), "{}", m.iter().sum::<f64>());
        assert!(band_amplitudes(&m, &log_band_edges(1, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([0.2703199407528422])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(2, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([7.814094458642253e-10, 0.2703199407528422])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(3, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([5.533493629420126e-10, 1.9432138654017675e-9, 0.2703199407528422])
            .all(|(a, b)| close(*a, b)));
        assert!(band_amplitudes(&m, &log_band_edges(4, 1024, SAMPLE_RATE, BAND_MIN_HZ, BAND_MAX_HZ))
            .iter()
            .zip([5.222516373243173e-10, 7.814094458642253e-10, 4.875389019574497e-9, 0.2703199407528422])
            .all(|(a, b)| close(*a, b)));
        let s = fft_magnitudes(&[0.5, -0.25, 1.0, f64::NAN], FFT_SIZE);
        assert!(close(s[0], 1.7251383699226717e-8) && close(s[7], 1.7251666583121397e-8), "{} {}", s[0], s[7]);
        assert!(fft_magnitudes(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0], 8)
            .iter()
            .zip([7.875, 4.903618428674403, 0.8095317255013045, 0.1526080749082921])
            .all(|(a, b)| close(*a, b)));
        assert_eq!(log_band_edges(1, 1024, 22050.0, 60.0, 8000.0), vec![(6, 743)]);
        assert_eq!(log_band_edges(2, 1024, 22050.0, 60.0, 8000.0), vec![(6, 64), (64, 743)]);
        assert_eq!(log_band_edges(3, 1024, 22050.0, 60.0, 8000.0), vec![(6, 28), (28, 145), (145, 743)]);
        assert_eq!(log_band_edges(4, 1024, 22050.0, 60.0, 8000.0), vec![(6, 19), (19, 64), (64, 219), (219, 743)]);
        assert_eq!(log_band_edges(8, 1024, 22050.0, 60.0, 8000.0), vec![(6, 10), (10, 19), (19, 35), (35, 64), (64, 119), (119, 219), (219, 403), (403, 743)]);
        assert_eq!(log_band_edges(6, 10, 22050.0, 60.0, 8000.0), vec![(1, 2), (2, 3), (3, 4), (4, 5), (5, 6), (6, 7)]);
        assert_eq!(log_band_edges(3, 2, 22050.0, 60.0, 8000.0), vec![(1, 2), (2, 3), (3, 4)]);
        assert_eq!(log_band_edges(1, 1024, 22050.0, 40.0, 160.0), vec![(4, 15)]);
        assert_eq!(log_band_edges(4, 1024, 44100.0, 20.0, 30000.0), vec![(1, 5), (5, 31), (31, 178), (178, 1024)]);
    }

    #[test]
    fn dynamics_match_js_model() {
        let mut prev: Option<Vec<f64>> = None;
        let (max, levels) = apply_agc(prev.as_deref(), &[0.5, 0.01, 0.2], 1.0);
        assert!(max.iter().zip([0.5, 0.02, 0.2]).all(|(a, b)| close(*a, b)), "{max:?}");
        assert!(levels.iter().zip([1.0, 0.5, 1.0]).all(|(a, b)| close(*a, b)), "{levels:?}");
        prev = Some(max);
        let (max, levels) = apply_agc(prev.as_deref(), &[0.1, 0.3, 0.2], 1.5);
        assert!(max.iter().zip([0.4975, 0.3, 0.2]).all(|(a, b)| close(*a, b)), "{max:?}");
        assert!(levels.iter().zip([0.30150753768844224, 1.0, 1.0]).all(|(a, b)| close(*a, b)), "{levels:?}");
        prev = Some(max);
        let (max, levels) = apply_agc(prev.as_deref(), &[0.0, 0.0, 0.9], 0.5);
        assert!(max.iter().zip([0.4950125, 0.2985, 0.9]).all(|(a, b)| close(*a, b)), "{max:?}");
        assert!(levels.iter().zip([0.0, 0.0, 0.5]).all(|(a, b)| close(*a, b)), "{levels:?}");
        prev = Some(max);
        let (max, levels) = apply_agc(prev.as_deref(), &[0.05, 0.5, 0.01], 2.0);
        assert!(max.iter().zip([0.4925374375, 0.5, 0.8955]).all(|(a, b)| close(*a, b)), "{max:?}");
        assert!(levels.iter().zip([0.20303025188821308, 1.0, 0.02233389168062535]).all(|(a, b)| close(*a, b)), "{levels:?}");
        prev = Some(max);
        let mut sp: Option<Vec<f64>> = None;
        let s = smooth_levels(sp.as_deref(), &[1.0, 0.2, 0.0]);
        assert!(s.iter().zip([0.7, 0.13999999999999999, 0.0]).all(|(a, b)| close(*a, b)), "{s:?}");
        sp = Some(s);
        let s = smooth_levels(sp.as_deref(), &[0.1, 0.9, 1.5]);
        assert!(s.iter().zip([0.52, 0.6719999999999999, 0.7]).all(|(a, b)| close(*a, b)), "{s:?}");
        sp = Some(s);
        let s = smooth_levels(sp.as_deref(), &[0.0, 0.0, -1.0]);
        assert!(s.iter().zip([0.364, 0.47039999999999993, 0.49]).all(|(a, b)| close(*a, b)), "{s:?}");
        sp = Some(s);
        let s = smooth_levels(sp.as_deref(), &[0.6, 0.3, 0.05]);
        assert!(s.iter().zip([0.5292, 0.41927999999999993, 0.358]).all(|(a, b)| close(*a, b)), "{s:?}");
        sp = Some(s);
        let mut hs: Option<HoldState> = None;
        let (st, out) = peak_hold(hs.as_ref(), &[1.0, 0.5]);
        assert!(out.iter().zip([1.0, 0.5]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![0, 0]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.2, 0.6]);
        assert!(out.iter().zip([1.0, 0.6]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![1, 0]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.2, 0.1]);
        assert!(out.iter().zip([1.0, 0.6]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![2, 1]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.2, 0.1]);
        assert!(out.iter().zip([1.0, 0.6]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![3, 2]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.2, 0.1]);
        assert!(out.iter().zip([0.92, 0.6]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![4, 3]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.2, 0.1]);
        assert!(out.iter().zip([0.8400000000000001, 0.52]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![5, 4]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.1, 0.1]);
        assert!(out.iter().zip([0.7600000000000001, 0.44]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![6, 5]);
        hs = Some(st);
        let (st, out) = peak_hold(hs.as_ref(), &[0.9, 0.0]);
        assert!(out.iter().zip([0.9, 0.36]).all(|(a, b)| close(*a, b)), "{out:?}");
        assert_eq!(st.ages, vec![0, 6]);
        hs = Some(st);
        let mut bs: Option<BeatState> = None;
        let (beat, st) = detect_beat(bs, 0.1, 0.0);
        assert!(!beat);
        assert!(close(st.avg, 0.1) && st.last_beat == f64::NEG_INFINITY);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.1, 100.0);
        assert!(!beat);
        assert!(close(st.avg, 0.1) && st.last_beat == f64::NEG_INFINITY);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.5, 200.0);
        assert!(beat);
        assert!(close(st.avg, 0.14) && st.last_beat == 200.0);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.6, 300.0);
        assert!(!beat);
        assert!(close(st.avg, 0.186) && st.last_beat == 200.0);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.9, 500.0);
        assert!(beat);
        assert!(close(st.avg, 0.2574) && st.last_beat == 500.0);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.05, 900.0);
        assert!(!beat);
        assert!(close(st.avg, 0.23666) && st.last_beat == 500.0);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.3, 1200.0);
        assert!(!beat);
        assert!(close(st.avg, 0.24299400000000002) && st.last_beat == 500.0);
        bs = Some(st);
        let (beat, st) = detect_beat(bs, 0.01, 1300.0);
        assert!(!beat);
        assert!(close(st.avg, 0.21969460000000002) && st.last_beat == 500.0);
        bs = Some(st);
        assert!(prev.is_some() && sp.is_some() && hs.is_some() && bs.is_some());
        assert!(close(advance_phase(0.0, 0.0, false), 0.0));
        assert!(close(advance_phase(10.0, 1000.0, false), 16.0));
        assert!(close(advance_phase(350.0, 93.0, true), 14.557999999999993));
        assert!(close(advance_phase(359.0, 5000.0, false), 11.0));
        assert!(close(advance_phase(-10.0, -5.0, false), 350.0));
        assert!(close(advance_phase(100.0, f64::NAN, true), 124.0));
        assert!(rainbow_hues(4, 0.0).iter().zip([0.0, 90.0, 180.0, 270.0]).all(|(a, b)| close(*a, b)));
        assert!(rainbow_hues(3, 100.0).iter().zip([100.0, 220.0, 340.0]).all(|(a, b)| close(*a, b)));
        assert!(rainbow_hues(1, 725.0).iter().zip([5.0]).all(|(a, b)| close(*a, b)));
        assert!(rainbow_hues(4, -30.0).iter().zip([330.0, 60.0, 150.0, 240.0]).all(|(a, b)| close(*a, b)));
        assert_eq!(quantize_hue(0.0), 0.0);
        assert_eq!(quantize_hue(7.4), 0.0);
        assert_eq!(quantize_hue(7.5), 15.0);
        assert_eq!(quantize_hue(352.5), 0.0);
        assert_eq!(quantize_hue(359.0), 0.0);
        assert_eq!(quantize_hue(-8.0), 345.0);
        assert_eq!(quantize_hue(725.0), 0.0);
        assert_eq!(quantize(0.0), 0.0);
        assert_eq!(quantize(0.09), 0.0);
        assert_eq!(quantize(0.1), 0.2);
        assert_eq!(quantize(0.3), 0.4);
        assert_eq!(quantize(0.5), 0.6);
        assert_eq!(quantize(0.7), 0.8);
        assert_eq!(quantize(0.99), 1.0);
        assert_eq!(quantize(1.2), 1.0);
        assert_eq!(quantize(-1.0), 0.0);
    }

    #[test]
    fn frames_match_js_model() {
        assert_eq!(single_zone_frame(0.0, "ff5500"), ("ff5500".to_string(), "low"));
        assert_eq!(single_zone_frame(0.04, "ff5500"), ("ff5500".to_string(), "low"));
        assert_eq!(single_zone_frame(0.05, "ff5500"), ("ff5500".to_string(), "med"));
        assert_eq!(single_zone_frame(0.1, "ff5500"), ("ff6f0e".to_string(), "med"));
        assert_eq!(single_zone_frame(0.15, "ff5500"), ("ff6f0e".to_string(), "high"));
        assert_eq!(single_zone_frame(0.3, "ff5500"), ("ff891d".to_string(), "high"));
        assert_eq!(single_zone_frame(0.62, "ff5500"), ("ffa42b".to_string(), "high"));
        assert_eq!(single_zone_frame(1.0, "ff5500"), ("ffb333".to_string(), "high"));
        assert_eq!(single_zone_frame(1.7, "ff5500"), ("ffb333".to_string(), "high"));
        assert_eq!(single_zone_frame(-0.2, "ff5500"), ("ff5500".to_string(), "low"));
        assert_eq!(zone_base_colour("ff0000", 0.0), "590000");
        assert_eq!(zone_base_colour("ff0000", 0.2), "ac0000");
        assert_eq!(zone_base_colour("ff0000", 0.4), "ff0000");
        assert_eq!(zone_base_colour("ff0000", 0.5), "ff270e");
        assert_eq!(zone_base_colour("ff0000", 0.8), "ff4f1d");
        assert_eq!(zone_base_colour("ff0000", 1.0), "ff762b");
        assert_eq!(zone_colours(&[0.05, 0.42, 0.77, 1.0], "ff5500", false, 0.0), vec!["591e00", "ff5500", "ff891d", "ffa42b"]);
        assert_eq!(zone_colours(&[0.05, 0.42, 0.77, 1.0], "ff5500", true, 37.0), vec!["592d00", "009c00", "006fde", "ff00ff"]);
        assert_eq!(zone_colours(&[], "00ff88", false, 0.0), vec!["005930"]);
        assert_eq!(zone_colours(&[0.3], "", true, 200.0), vec!["00759c"]);
        assert_eq!(brightness_for_level(0.0), "low");
        assert_eq!(brightness_for_level(0.049), "low");
        assert_eq!(brightness_for_level(0.05), "med");
        assert_eq!(brightness_for_level(0.149), "med");
        assert_eq!(brightness_for_level(0.15), "high");
    }

    // Expected values computed with node from desktop/renderer/aura-zones-model.js.
    #[test]
    fn live_bars_and_chosen_band_match_js_model() {
        let at = |freq: f64, amp: f64| bar_levels(&tone(freq, amp));
        let high = at(1000.0, 0.5);
        assert_eq!(high.len(), LEVEL_BARS);
        assert!(close(high[11], 0.8982375301612682) && high.iter().filter(|v| **v > 0.0).count() == 1, "{high:?}");
        let low = at(90.0, 0.8);
        let want = [0.1591553455207291, 0.4434803680157874, 0.9554854679984222, 0.9282651400832643, 0.3882454280947324];
        assert!(low.iter().zip(want).all(|(a, b)| close(*a, b)) && low[5..].iter().all(|v| *v == 0.0), "{low:?}");
        assert!(bar_levels(&[0.0; FFT_SIZE]).iter().all(|v| *v == 0.0));

        assert_eq!(bound_range(-500.0, 1e9), Some((20.0, 11025.0)));
        assert_eq!(bound_range(60.0, 160.0), Some((60.0, 160.0)));
        assert_eq!(bound_range(8000.0, 100.0), None);
        assert_eq!(bound_range(12000.0, 13000.0), None, "nothing is captured up there");
        assert_eq!(bound_range(f64::NAN, 100.0), None);
        assert_eq!(normalize_music_options(&json!({"low_hz": 60, "high_hz": 160})).range, Some((60.0, 160.0)));
        assert_eq!(normalize_music_options(&json!({"low_hz": "60", "high_hz": 160})).range, None);
        assert_eq!(normalize_music_options(&json!({"low_hz": 60})).range, None);
    }

    #[test]
    fn picking_and_options_match_js_model() {
        assert_eq!(pick_zone_write(&["ff0000".to_string(), "00ff00".to_string()], &[]), Some(0));
        assert_eq!(pick_zone_write(&["ff0000".to_string(), "00ff00".to_string()], &[Some("ff0000".to_string())]), Some(1));
        assert_eq!(pick_zone_write(&["ff0000".to_string(), "00ff00".to_string()], &[Some("ff0000".to_string()), Some("00ff00".to_string())]), None);
        assert_eq!(
            pick_zone_write(
                &["ff0000".to_string(), "00ff00".to_string(), "0000ff".to_string()],
                &[Some("fe0000".to_string()), Some("000000".to_string()), Some("0000fe".to_string())]
            ),
            Some(1)
        );
        assert_eq!(pick_zone_write(&["aaaaaa".to_string(), "aaaaaa".to_string()], &[Some("ababab".to_string()), Some("a9a9a9".to_string())]), Some(0));
        assert_eq!(sanitize_zone_ids(&json!(["1", "2", "3", "4", "9", "Key1"])), ["1", "2", "3", "4"].iter().map(|s: &&str| s.to_string()).collect::<Vec<_>>());
        assert_eq!(sanitize_zone_ids(&json!([1, 2, "2", 3, 4, 1])), ["1", "2", "3", "4"].iter().map(|s: &&str| s.to_string()).collect::<Vec<_>>());
        assert_eq!(sanitize_zone_ids(&json!(["4", "3"])), ["4", "3"].iter().map(|s: &&str| s.to_string()).collect::<Vec<_>>());
        assert_eq!(sanitize_zone_ids(&json!("x")), Vec::<String>::new());
        assert_eq!(sanitize_zone_ids(&json!(null)), Vec::<String>::new());
        assert_eq!(sanitize_zone_ids(&json!(["0", "5", " 1", "1 ", "01"])), Vec::<String>::new());
        assert_eq!(sanitize_zone_ids(&json!(["1", "2", "3", "4", "1"])), ["1", "2", "3", "4"].iter().map(|s: &&str| s.to_string()).collect::<Vec<_>>());
        assert_eq!(normalize_music_options(&json!(null)), MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert_eq!(normalize_music_options(&json!({})), MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert_eq!(normalize_music_options(&json!({"zones":true})), MusicOptions { zones: true, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert_eq!(
            normalize_music_options(&json!({"zones":"true","rainbow":1})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"rainbow":true,"sensitivity":150})),
            MusicOptions { zones: false, rainbow: true, sensitivity: 1.5, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":"75"})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 0.75, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":0.01})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 0.1, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":9})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 2.0, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":10})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 0.1, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":"abc"})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":null})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":""})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 0.1, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":true})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":[1.5]})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.5, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":"0x10"})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 0.16, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":"Infinity"})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None }
        );
        assert_eq!(
            normalize_music_options(&json!({"sensitivity":"inf"})),
            MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None }
        );
        assert_eq!(normalize_music_options(&json!([1, 2])), MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert_eq!(normalize_music_options(&json!("zones")), MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert_eq!(normalize_music_options(&json!({"band":"Auto"})).band, "auto");
        assert_eq!(normalize_music_options(&json!({"band":"drums"})).band, "peak");
    }
}
