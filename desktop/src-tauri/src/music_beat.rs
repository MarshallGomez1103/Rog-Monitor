//! Beat tracking for the music mode: a line-by-line port of
//! desktop/renderer/aura-beat-model.js (same constants, same order of operations).
//! The tests at the end hold values computed with node from the JS model.

use crate::music_zones as z;

pub const SAMPLE_RATE: f64 = 22050.0;
pub const FRAME: usize = 1024;
pub const HOP: usize = 512;
pub const FPS: f64 = SAMPLE_RATE / HOP as f64;
const HISTORY: usize = 344;
const EVAL_EVERY: usize = 43;
const MIN_HISTORY: usize = 172;
const LAG_MIN: usize = 14;
const LAG_MAX: usize = 43;
const CLARITY_MIN: f64 = 0.2;
const SWITCH_RATIO: f64 = 1.25;
const SWITCH_EVALS: u32 = 4;
const SILENCE_RMS: f64 = 0.00316;
const MAX_PREDICTED: u32 = 8;
// Onset floor relative to the band's recent flux peak (see aura-beat-model.js).
const FLUX_DECAY: f64 = 0.999;
const FLUX_FLOOR: f64 = 0.1;
const FLUX_FLOOR_MIN: f64 = 0.0005;
const MIN_ONSETS: u32 = 6;
/// Slot of a band chosen by hand, after the named ones.
const CUSTOM: usize = 5;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Flux,
    Energy,
}

/// kick, snare, bass, vocals, full (same order as BAND_IDS in JS).
pub const BAND_IDS: [&str; 5] = ["kick", "snare", "bass", "vocals", "full"];
const BAND_RANGES: [&[(f64, f64)]; 5] = [&[(40.0, 120.0)], &[(150.0, 300.0), (2000.0, 6000.0)], &[(40.0, 160.0)], &[(300.0, 3400.0)], &[(40.0, 8000.0)]];
const BAND_KINDS: [Kind; 5] = [Kind::Flux, Kind::Flux, Kind::Energy, Kind::Energy, Kind::Flux];
const KICK: usize = 0;
const BASS: usize = 2;
const AUTO_CANDIDATES: [usize; 4] = [0, 1, 2, 4];

/// What the UI offers; "peak" is the original music mode.
pub const BAND_CHOICES: [&str; 7] = ["auto", "kick", "snare", "bass", "vocals", "full", "peak"];

/// normalizeBand: a known choice (lower-cased) or "peak".
pub fn normalize_band(value: &serde_json::Value) -> &'static str {
    let s = match value {
        serde_json::Value::String(s) => s.to_lowercase(),
        _ => return "peak",
    };
    BAND_CHOICES.iter().copied().find(|c| *c == s).unwrap_or("peak")
}

/// Inclusive bin range for [lo, hi] Hz at FRAME points; at least one bin.
pub fn bin_range(lo: f64, hi: f64) -> (usize, usize) {
    let df = SAMPLE_RATE / FRAME as f64;
    let a = ((lo / df).ceil() as usize).max(1);
    let b = a.max(((FRAME / 2 - 1) as f64).min((hi / df).floor()) as usize);
    (a, b)
}

struct BandState {
    odf: Vec<f64>,
    hits: Vec<u8>,
    count: usize,
    prev: [f64; 2],
    last_onset: f64,
    clarity: f64,
    period: f64,
    agc_max: f64,
    smooth: f64,
    flux_max: f64,
}

impl BandState {
    fn new() -> Self {
        BandState {
            odf: vec![0.0; HISTORY],
            hits: vec![0; HISTORY],
            count: 0,
            prev: [0.0, 0.0],
            last_onset: f64::NEG_INFINITY,
            clarity: 0.0,
            period: 0.0,
            agc_max: 0.0,
            smooth: 0.0,
            flux_max: 0.0,
        }
    }
}

/// Autocorrelation tempo of one band's onset ring: (clarity, period in frames).
fn estimate_tempo(bs: &BandState) -> (f64, f64) {
    let n = bs.count.min(HISTORY);
    if n < MIN_HISTORY {
        return (0.0, 0.0);
    }
    let hits: u32 = bs.hits[..n].iter().map(|&h| h as u32).sum();
    if hits < MIN_ONSETS {
        return (0.0, 0.0);
    }
    let start = bs.count - n;
    let raw: Vec<f64> = (0..n).map(|i| bs.odf[(start + i) % HISTORY]).collect();
    let mut x: Vec<f64> = (0..n)
        .map(|i| {
            let a = if i > 0 { raw[i - 1] } else { raw[i] };
            let c = if i < n - 1 { raw[i + 1] } else { raw[i] };
            0.25 * a + 0.5 * raw[i] + 0.25 * c
        })
        .collect();
    let mut sum = 0.0;
    for v in &x {
        sum += v;
    }
    let m = sum / n as f64;
    for v in x.iter_mut() {
        *v -= m;
    }
    let mut ac0 = 0.0;
    for v in &x {
        ac0 += v * v;
    }
    if ac0 <= 1e-12 {
        return (0.0, 0.0);
    }
    let mut ac = vec![0.0; 2 * LAG_MAX + 2];
    for lag in (LAG_MIN - 1)..=(2 * LAG_MAX + 1) {
        let mut s = 0.0;
        for i in lag..n {
            s += x[i] * x[i - lag];
        }
        ac[lag] = s;
    }
    let mut best = 0usize;
    let mut best_score = f64::NEG_INFINITY;
    for lag in LAG_MIN..=LAG_MAX {
        let bpm = 60.0 * FPS / lag as f64;
        let o = (bpm / 120.0).log2();
        let score = (ac[lag] + 0.5 * ac[2 * lag]) * (-0.5 * o * o).exp();
        if score > best_score {
            best_score = score;
            best = lag;
        }
    }
    let clarity = (ac[best] / ac0).max(0.0);
    let (a, b, c) = (ac[best - 1], ac[best], ac[best + 1]);
    let den = a - 2.0 * b + c;
    let mut shift = if den < 0.0 { 0.5 * (a - c) / den } else { 0.0 };
    if !shift.is_finite() || !(-0.5..=0.5).contains(&shift) {
        shift = 0.0;
    }
    (clarity, best as f64 + shift)
}

/// One block's summary (push in JS).
#[derive(Clone, Debug, PartialEq)]
pub struct BeatOut {
    pub level: f64,
    pub beat: bool,
    pub band: &'static str,
    pub choice: &'static str,
    pub bpm: i64,
    pub clear: bool,
}

pub struct BeatTracker {
    choice: &'static str,
    sensitivity: f64,
    thr_mult: f64,
    bins: Vec<Vec<(usize, usize)>>,
    ring: Vec<f64>,
    write: usize,
    ring_fill: usize,
    primed: usize,
    frame: usize,
    last_mag: Option<Vec<f64>>,
    bands: Vec<BandState>,
    active: usize,
    clear: bool,
    pending: Option<(usize, u32)>,
    evaluated: bool,
    last_beat: f64,
    predicted: u32,
    env: f64,
    gate_open: bool,
    /// A band chosen by hand replaces the named ones.
    custom: bool,
}

impl BeatTracker {
    /// `choice` must already be normalized ("auto", a band id or "peak").
    pub fn new(choice: &'static str, sensitivity: f64) -> Self {
        let sensitivity = z::normalize_sensitivity_num(sensitivity);
        let active = BAND_IDS.iter().position(|b| *b == choice).unwrap_or(KICK);
        BeatTracker {
            choice,
            sensitivity,
            thr_mult: 1.0 + 0.5 / sensitivity,
            bins: BAND_RANGES.iter().map(|r| r.iter().map(|&(lo, hi)| bin_range(lo, hi)).collect()).collect(),
            ring: vec![0.0; FRAME],
            write: 0,
            ring_fill: 0,
            primed: 0,
            frame: 0,
            last_mag: None,
            bands: (0..BAND_IDS.len()).map(|_| BandState::new()).collect(),
            active,
            clear: false,
            pending: None,
            evaluated: false,
            last_beat: f64::NEG_INFINITY,
            predicted: 0,
            env: 0.0,
            gate_open: false,
            custom: false,
        }
    }

    /// `sensitivity` is bounded here; the onset threshold falls as it grows.
    pub fn set_sensitivity(&mut self, sensitivity: f64) {
        self.sensitivity = z::normalize_sensitivity_num(sensitivity);
        self.thr_mult = 1.0 + 0.5 / self.sensitivity;
    }

    /// Nothing of the old band is kept: its tempo would fire beats on sound outside the new one.
    pub fn set_range(&mut self, lo: f64, hi: f64) {
        self.bins.truncate(CUSTOM);
        self.bins.push(vec![bin_range(lo, hi)]);
        self.bands.truncate(CUSTOM);
        self.bands.push(BandState::new());
        self.custom = true;
        self.active = CUSTOM;
        self.clear = false;
        self.pending = None;
        self.evaluated = false;
        self.last_beat = f64::NEG_INFINITY;
        self.predicted = 0;
        self.env = 0.0;
    }

    fn choice_name(&self) -> &'static str {
        if self.custom {
            "custom"
        } else {
            self.choice
        }
    }

    fn process_frame(&mut self) -> (f64, bool) {
        let buf: Vec<f64> = (0..FRAME).map(|i| self.ring[(self.write + i) % FRAME]).collect();
        let mut sq = 0.0;
        for v in &buf {
            sq += v * v;
        }
        self.gate_open = (sq / FRAME as f64).sqrt() > SILENCE_RMS;
        let mags = z::fft_magnitudes(&buf, FRAME);
        let log_mag: Vec<f64> = mags.iter().map(|m| (10.0 * m).ln_1p()).collect();

        let n = self.frame as f64;
        let mut onsets = [false; CUSTOM + 1];
        let wanted = if self.custom { CUSTOM..CUSTOM + 1 } else { 0..CUSTOM };
        for id in wanted {
            let mut flux = 0.0;
            let mut energy = 0.0;
            let mut bins = 0usize;
            for &(a, b) in &self.bins[id] {
                for k in a..=b {
                    if let Some(last) = &self.last_mag {
                        let d = log_mag[k] - last[k];
                        if d > 0.0 {
                            flux += d;
                        }
                    }
                    energy += mags[k] * mags[k];
                    bins += 1;
                }
            }
            flux /= bins as f64;
            energy = (energy / bins as f64).sqrt();
            let bs = &mut self.bands[id];
            let hist = bs.count.min(7);
            let mut sum = flux;
            for j in 1..=hist {
                sum += bs.odf[(bs.count + HISTORY - j) % HISTORY];
            }
            let avg = sum / (hist + 1) as f64;
            bs.flux_max = flux.max(bs.flux_max * FLUX_DECAY);
            let floor = FLUX_FLOOR_MIN.max(FLUX_FLOOR * bs.flux_max);
            let onset = self.gate_open && flux >= bs.prev[0] && flux >= bs.prev[1] && flux >= avg * self.thr_mult + floor && n - bs.last_onset >= 3.0;
            if onset {
                bs.last_onset = n;
            }
            bs.hits[bs.count % HISTORY] = u8::from(onset);
            bs.prev[1] = bs.prev[0];
            bs.prev[0] = flux;
            bs.odf[bs.count % HISTORY] = flux;
            bs.count += 1;
            bs.agc_max = energy.max(bs.agc_max * 0.995).max(0.002);
            let lvl = (energy / bs.agc_max * self.sensitivity).min(1.0);
            bs.smooth = if lvl > bs.smooth { bs.smooth + (lvl - bs.smooth) * 0.7 } else { bs.smooth - (bs.smooth - lvl) * 0.15 };
            onsets[id] = onset;
        }
        self.last_mag = Some(log_mag);

        if (self.frame + 1) % EVAL_EVERY == 0 {
            self.evaluate();
        }

        let band = self.active;
        let period = if self.clear { self.bands[band].period } else { 0.0 };
        let mut beat = false;
        if onsets[band] {
            let min_gap = if period != 0.0 { 0.75 * period } else { 11.0 };
            if n - self.last_beat >= min_gap {
                beat = true;
                self.last_beat = n;
                self.predicted = 0;
            }
        } else if period != 0.0 && self.gate_open && self.last_beat.is_finite() && self.predicted < MAX_PREDICTED && n >= self.last_beat + period + 2.0 {
            beat = true;
            self.last_beat += period;
            self.predicted += 1;
        }

        let level;
        let energy = !self.custom && BAND_KINDS[band] == Kind::Energy; // a band chosen by hand pulses
        let fallback = !self.custom && self.choice == "auto" && !self.clear && self.evaluated;
        if energy || fallback {
            let src = if energy { band } else { BASS };
            let s = self.bands[src].smooth;
            level = if self.gate_open { s } else { s * 0.5 };
            self.env = 0.0;
        } else {
            let tau = if period != 0.0 { 0.2f64.min(0.06f64.max(period / FPS / 6.0)) } else { 0.1 };
            self.env = if beat { 1.0 } else { self.env * (-1.0 / FPS / tau).exp() };
            level = (self.env * self.sensitivity).min(1.0);
        }
        self.frame += 1;
        (level, beat)
    }

    fn evaluate(&mut self) {
        self.evaluated = true;
        if self.custom || self.choice != "auto" {
            let (clarity, period) = estimate_tempo(&self.bands[self.active]);
            let bs = &mut self.bands[self.active];
            bs.clarity = clarity;
            bs.period = period;
            self.clear = period > 0.0 && clarity >= CLARITY_MIN;
            return;
        }
        let mut best: Option<usize> = None;
        for &id in &AUTO_CANDIDATES {
            let (clarity, period) = estimate_tempo(&self.bands[id]);
            self.bands[id].clarity = clarity;
            self.bands[id].period = period;
            if period > 0.0 && best.map_or(true, |b| clarity > self.bands[b].clarity) {
                best = Some(id);
            }
        }
        let cur_clarity = self.bands[self.active].clarity;
        let Some(best) = best.filter(|&b| self.bands[b].clarity >= CLARITY_MIN) else {
            self.clear = false;
            self.pending = None;
            return;
        };
        if !self.clear {
            self.active = best;
            self.clear = true;
            self.pending = None;
            return;
        }
        if best != self.active && self.bands[best].clarity >= cur_clarity * SWITCH_RATIO {
            let evals = match self.pending {
                Some((b, e)) if b == best => e + 1,
                _ => 1,
            };
            self.pending = Some((best, evals));
            if evals >= SWITCH_EVALS {
                self.active = best;
                self.pending = None;
            }
        } else {
            self.pending = None;
        }
        let bs = &self.bands[self.active];
        self.clear = bs.period > 0.0 && bs.clarity >= CLARITY_MIN;
    }

    /// Feed samples (any length); summary of the block.
    pub fn push(&mut self, samples: &[f64]) -> BeatOut {
        let mut level = 0.0f64;
        let mut beat = false;
        let mut frames = 0;
        for &s in samples {
            self.ring[self.write] = if s.is_finite() { s } else { 0.0 };
            self.write = (self.write + 1) % FRAME;
            if self.primed < FRAME {
                self.primed += 1;
            }
            self.ring_fill += 1;
            if self.primed >= FRAME && self.ring_fill >= HOP {
                self.ring_fill = 0;
                let (l, b) = self.process_frame();
                if l > level {
                    level = l;
                }
                beat |= b;
                frames += 1;
            }
        }
        let (band, bpm, clear) = self.status();
        BeatOut { level: if frames > 0 { level } else { self.env }, beat, band, choice: self.choice_name(), bpm, clear }
    }

    fn status(&self) -> (&'static str, i64, bool) {
        let bs = &self.bands[self.active];
        let band = if !self.custom && self.choice == "auto" && !self.clear && self.evaluated {
            "bass"
        } else {
            BAND_IDS.get(self.active).copied().unwrap_or("custom")
        };
        let bpm = if self.clear && bs.period > 0.0 { z::js_round(60.0 * FPS / bs.period) as i64 } else { 0 };
        (band, bpm, self.clear)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Same synthetic signals as desktop/test/aura-beat-model.test.js.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> f64 {
            self.0 = (self.0.wrapping_mul(1103515245).wrapping_add(12345)) & 0x7fff_ffff;
            self.0 as f64 / 0x7fff_ffff as f64 * 2.0 - 1.0
        }
    }

    fn kick(out: &mut [f64], at: usize) {
        let mut i = 0;
        while (i as f64) < SAMPLE_RATE * 0.12 && at + i < out.len() {
            out[at + i] += 0.8 * (2.0 * std::f64::consts::PI * 60.0 * i as f64 / SAMPLE_RATE).sin() * (-(i as f64) / (SAMPLE_RATE * 0.03)).exp();
            i += 1;
        }
    }

    fn snare(out: &mut [f64], at: usize, rng: &mut Rng) {
        let mut i = 0;
        while (i as f64) < SAMPLE_RATE * 0.1 && at + i < out.len() {
            out[at + i] += 0.5 * rng.next() * (-(i as f64) / (SAMPLE_RATE * 0.025)).exp();
            i += 1;
        }
    }

    fn track(seconds: f64, bpm: f64, hit: &str, change: Option<(f64, f64)>, pad: f64) -> Vec<f64> {
        let mut rng = Rng(1);
        let mut out = vec![0.0; (SAMPLE_RATE * seconds).round() as usize];
        if hit != "none" {
            let mut t = 0.0;
            while t < seconds {
                let b = match change {
                    Some((at, b2)) if t >= at => b2,
                    _ => bpm,
                };
                let at = (t * SAMPLE_RATE).round() as usize;
                if hit == "kick" {
                    kick(&mut out, at);
                } else {
                    snare(&mut out, at, &mut rng);
                }
                t += 60.0 / b;
            }
        }
        if pad != 0.0 {
            for (i, v) in out.iter_mut().enumerate() {
                let x = i as f64;
                *v += pad
                    * (2.0 * std::f64::consts::PI * 220.0 * x / SAMPLE_RATE).sin()
                    * (0.5 + 0.5 * (2.0 * std::f64::consts::PI * 0.2 * x / SAMPLE_RATE).sin());
            }
        }
        out
    }

    /// (beat block indices, last summary, sum of levels)
    fn run(sig: &[f64], band: &'static str) -> (Vec<usize>, BeatOut, f64) {
        let mut t = BeatTracker::new(band, 1.0);
        let mut beats = Vec::new();
        let mut last = None;
        let mut sum = 0.0;
        for (k, chunk) in sig.chunks(2048).enumerate() {
            let r = t.push(chunk);
            if r.beat {
                beats.push(k);
            }
            sum += r.level;
            last = Some(r);
        }
        (beats, last.unwrap(), sum)
    }

    #[test]
    fn a_chosen_range_replaces_the_named_bands() {
        let sig = track(12.0, 120.0, "kick", None, 0.0);
        let mut low = BeatTracker::new("auto", 1.0);
        low.set_range(40.0, 160.0);
        let mut high = BeatTracker::new("kick", 1.0);
        high.set_range(4000.0, 8000.0);
        let (mut low_beats, mut high_beats) = (0, 0);
        let mut last = None;
        for chunk in sig.chunks(2048) {
            let r = low.push(chunk);
            low_beats += usize::from(r.beat);
            high_beats += usize::from(high.push(chunk).beat);
            last = Some(r);
        }
        let last = last.unwrap();
        assert_eq!((last.choice, last.band), ("custom", "custom"));
        assert!(low_beats > 10 && high_beats < low_beats, "{low_beats} vs {high_beats}");
        low.set_range(4000.0, 8000.0);
        assert!(!low.push(&[0.0; 2048]).clear, "the old tempo is forgotten");
    }

    #[test]
    fn constants_and_bands_match_js() {
        assert_eq!(bin_range(40.0, 120.0), (2, 5));
        assert_eq!(bin_range(150.0, 300.0), (7, 13));
        assert_eq!(bin_range(2000.0, 6000.0), (93, 278));
        assert_eq!(bin_range(40.0, 8000.0), (2, 371));
        assert_eq!(normalize_band(&json!("KICK")), "kick");
        assert_eq!(normalize_band(&json!("drums")), "peak");
        assert_eq!(normalize_band(&json!(3)), "peak");
        assert_eq!(normalize_band(&json!(null)), "peak");
    }

    // Expected values computed with node from desktop/renderer/aura-beat-model.js
    // on the same signals (block 2048): beat block indices, last summary, level sum.
    #[test]
    fn tracker_matches_js_model() {
        let cases: Vec<(&str, Vec<f64>, &'static str)> = vec![
            ("click120", track(20.0, 120.0, "kick", None, 0.0), "auto"),
            ("snare100", track(20.0, 100.0, "snare", None, 0.0), "auto"),
            ("pad", track(20.0, 1.0, "none", None, 0.3), "auto"),
            ("tempo", track(36.0, 100.0, "kick", Some((18.0, 140.0)), 0.0), "auto"),
            ("kick-fixed", track(15.0, 120.0, "kick", None, 0.2), "kick"),
            ("bass", track(15.0, 120.0, "kick", None, 0.2), "bass"),
        ];
        let expected = js_expected();
        for (name, sig, band) in cases {
            let (beats, last, sum) = run(&sig, band);
            let (eb, eband, ebpm, eclear, esum) = expected.iter().find(|e| e.0 == name).map(|e| (e.1.clone(), e.2, e.3, e.4, e.5)).unwrap();
            assert_eq!(beats, eb, "{name} beats");
            assert_eq!((last.band, last.bpm, last.clear), (eband, ebpm, eclear), "{name} status");
            assert!((sum - esum).abs() < 1e-6, "{name} level sum {sum} vs {esum}");
        }
    }

    // Generated with node (see the comment on tracker_matches_js_model).
    type Expected = (&'static str, Vec<usize>, &'static str, i64, bool, f64);

    fn js_expected() -> Vec<Expected> {
        vec![
            (
                "click120",
                vec![
                    1, 5, 10, 16, 21, 26, 32, 37, 43, 48, 53, 59, 64, 70, 75, 80, 86, 91, 96, 102, 107, 113, 118, 123, 129, 134, 140, 145, 150, 156, 161, 166,
                    172, 177, 183, 188, 193, 199, 204, 210,
                ],
                "bass",
                120,
                true,
                70.691807104,
            ),
            (
                "snare100",
                vec![
                    6, 12, 19, 25, 32, 38, 45, 51, 58, 64, 71, 77, 84, 90, 96, 103, 109, 116, 122, 129, 135, 142, 148, 155, 161, 168, 174, 180, 187, 193, 200,
                    206, 213,
                ],
                "full",
                100,
                true,
                60.615767595,
            ),
            ("pad", vec![], "bass", 0, false, 49.048777965),
            (
                "tempo",
                vec![
                    1, 6, 12, 19, 25, 32, 38, 45, 51, 58, 64, 71, 77, 84, 90, 96, 103, 109, 116, 122, 129, 135, 142, 148, 155, 161, 168, 174, 180, 187, 193,
                    203, 212, 221, 226, 235, 240, 244, 249, 253, 258, 263, 267, 272, 276, 281, 286, 290, 295, 300, 304, 309, 313, 318, 323, 327, 332, 336, 341,
                    346, 350, 355, 359, 364, 369, 373, 378, 383,
                ],
                "kick",
                140,
                true,
                120.517191390,
            ),
            (
                "kick-fixed",
                vec![1, 5, 10, 16, 21, 26, 32, 37, 43, 48, 53, 59, 64, 70, 75, 80, 86, 91, 96, 102, 107, 113, 118, 123, 129, 134, 140, 145, 150, 156],
                "kick",
                120,
                true,
                54.707405961,
            ),
            (
                "bass",
                vec![1, 5, 10, 16, 21, 26, 32, 37, 43, 48, 53, 59, 64, 70, 75, 80, 86, 91, 96, 102, 107, 113, 118, 123, 129, 134, 140, 145, 150, 156],
                "bass",
                120,
                true,
                59.792859344,
            ),
        ]
    }
}
