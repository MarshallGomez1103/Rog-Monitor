//! Aura keyboard music mode (port of startMusicMode from main.js and of the desktop/aura-music.js engine):
//! captures the monitor of the default sink (never the microphone) and, for each PCM block, computes the
//! wanted frame with the pure model in music_zones.rs (1 zone = the original mode; with options:
//! colours per zone from frequency bands and/or rainbow). Brightness over D-Bus (~20 ms) and colour with
//! rog_monitor.aura (asusctl, optionally with --zone).
//!
//! Same cadence as Electron: never two writes in flight, at least MIN_GAP_MS between batches and
//! at most one brightness + ONE colour per batch (with N zones, the zone furthest from what was written).
//! If a write with --zone fails, zones are switched off for the session and not retried.
//!
//! Beat modes (a band is chosen): brightness and colour have separate lanes, so the pulse never waits
//! behind a colour write (~1 s); see `Engine::plan` and writeLanes in aura-music.js.

use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Value};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};

use crate::ctx::Ctx;
use crate::external_rgb::ExternalRgb;
use crate::music_beat::{BeatOut, BeatTracker};
use crate::music_zones::{self as z, BeatState, HoldState, MusicOptions};
use crate::overlay::truthy;
use crate::util::{append_error_log, run_app, run_json_module, sv, which};

pub const MIN_GAP_MS: f64 = 90.0;
/// Beat modes: brightness writes at least this far apart (their own lane, see `plan`).
pub const BRIGHT_GAP_MS: f64 = 40.0;
/// The live bars of the Lighting page: at most 10 per second.
pub const LEVELS_GAP_MS: f64 = 100.0;
/// PCM bytes per block: 2048 samples (~93 ms), or 1024 (~46 ms) in beat mode with one zone.
pub const BLOCK_BYTES: usize = 4096;
pub const BEAT_BLOCK_BYTES: usize = 2048;

/// readPcm from aura-music.js: up to `max_samples` normalized samples and the peak of the WHOLE block
/// (s16le; an odd byte at the end is ignored).
pub fn read_pcm(buf: &[u8], max_samples: usize) -> (Vec<f64>, f64) {
    let mut samples = Vec::with_capacity(max_samples.min(buf.len() / 2));
    let mut peak = 0.0f64;
    for (i, c) in buf.chunks_exact(2).enumerate() {
        let v = f64::from(i16::from_le_bytes([c[0], c[1]])) / 32768.0;
        peak = peak.max(v.abs());
        if i < max_samples {
            samples.push(v);
        }
    }
    (samples, peak)
}

/// [cmd, args] of the first capture tool, always from the sink monitor.
pub fn pick_capture(has: impl Fn(&str) -> bool, sink: Option<&str>) -> Option<(String, Vec<String>)> {
    let props = ["-P", "{ stream.capture.sink = true }"];
    let fmt = ["--rate", "22050", "--channels", "1", "--format", "s16"];
    if let Some(s) = sink {
        if has("pw-record") {
            let mut a = sv(&props);
            a.extend(sv(&["--target", s]));
            a.extend(sv(&fmt));
            a.extend(sv(&["--raw", "-"]));
            return Some(("pw-record".into(), a));
        }
        if has("pw-cat") {
            let mut a = sv(&["--record", "--raw"]);
            a.extend(sv(&props));
            a.extend(sv(&["--target", s]));
            a.extend(sv(&fmt));
            a.push("-".into());
            return Some(("pw-cat".into(), a));
        }
    }
    if has("parec") {
        let dev = sink.map(|s| format!("{s}.monitor")).unwrap_or_else(|| "@DEFAULT_MONITOR@".into());
        return Some(("parec".into(), sv(&["--raw", "--rate=22050", "--format=s16le", "--channels=1", &format!("--device={dev}")])));
    }
    None
}

/// Wanted frame: global brightness + one colour per zone (1 if there are no zones).
#[derive(Clone, Debug, PartialEq)]
pub struct MusicFrame {
    pub brightness: &'static str,
    pub colours: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ColourWrite {
    pub idx: usize,
    /// None = no --zone (original mode or zones switched off).
    pub zone: Option<String>,
    pub colour: String,
}

/// One batch: at most one brightness and ONE colour.
#[derive(Clone, Debug, PartialEq)]
pub struct WritePlan {
    pub brightness: &'static str,
    pub write_brightness: bool,
    pub colour: Option<ColourWrite>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ColourOutcome {
    pub ok: bool,
    pub zone_failed: bool,
}

/// Music-mode engine (createMusicEngine from aura-music.js) without I/O: `feed` decides the batch,
/// the caller writes it and returns the result with `finish`.
pub struct Engine {
    options: MusicOptions,
    base_colour: String,
    zone_ids: Vec<String>,
    /// What the backend reported, also while the zones are not in use.
    known_zones: Vec<String>,
    zones_rejected: bool,
    /// Last samples, for the live bars.
    recent: Vec<f64>,
    last_levels_ts: f64,
    pending_levels: Option<Value>,
    last_brightness: Option<&'static str>,
    written: Vec<Option<String>>,
    last_apply_ts: f64,
    applying: bool,
    // beat modes: one lane per kind of write
    bright_applying: bool,
    last_bright_ts: f64,
    colour_applying: bool,
    last_colour_ts: f64,
    agc_max: Option<Vec<f64>>,
    smooth: Option<Vec<f64>>,
    hold: Option<HoldState>,
    beat: Option<BeatState>,
    phase: f64,
    last_frame_ts: Option<f64>,
    edges: Option<Vec<(usize, usize)>>,
    bass_edges: Option<Vec<(usize, usize)>>,
    tracker: Option<BeatTracker>,
    last_status: Option<(&'static str, bool, i64)>,
    pending_status: Option<Value>,
    /// Last computed frame, for external devices (taken once per block).
    last_frame: Option<MusicFrame>,
}

/// A colour chosen while the music plays: six hex digits, like setOptions in aura-music.js.
fn chosen_colour(raw: &Value) -> Option<String> {
    let c = raw.get("colour")?.as_str()?;
    (c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit())).then(|| c.to_ascii_lowercase())
}

/// `base.colour || 'ff5500'` (also for a numeric colour, like String() in JS).
fn base_colour_of(base: &Value) -> String {
    match base.get("colour") {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        Some(Value::Number(n)) if n.as_f64().is_some_and(|f| f != 0.0) => n.to_string(),
        _ => "ff5500".into(),
    }
}

impl Engine {
    pub fn new(options: MusicOptions, base: &Value, zone_ids: &Value) -> Self {
        let known = z::sanitize_zone_ids(zone_ids);
        let ids = if options.zones && known.len() >= 2 { known.clone() } else { Vec::new() };
        let mut engine = Engine {
            options,
            base_colour: base_colour_of(base),
            zone_ids: ids,
            known_zones: known,
            zones_rejected: false,
            recent: vec![0.0; z::FFT_SIZE],
            last_levels_ts: f64::NEG_INFINITY,
            pending_levels: None,
            last_brightness: None,
            written: Vec::new(),
            last_apply_ts: f64::NEG_INFINITY,
            applying: false,
            bright_applying: false,
            last_bright_ts: f64::NEG_INFINITY,
            colour_applying: false,
            last_colour_ts: f64::NEG_INFINITY,
            agc_max: None,
            smooth: None,
            hold: None,
            beat: None,
            phase: 0.0,
            last_frame_ts: None,
            edges: None,
            bass_edges: None,
            tracker: None,
            last_status: None,
            pending_status: None,
            last_frame: None,
        };
        // Band choice: "peak" is the original music mode, byte for byte.
        if options.band != "peak" || options.range.is_some() {
            engine.tracker = Some(engine.new_tracker());
        }
        engine
    }

    fn new_tracker(&self) -> BeatTracker {
        let mut tracker = BeatTracker::new(self.options.band, self.options.sensitivity);
        if let Some((lo, hi)) = self.options.range {
            tracker.set_range(lo, hi);
        }
        tracker
    }

    /// Changes the running engine (setOptions in JS). Each value is bounded; what is not a value is ignored.
    pub fn set_options(&mut self, raw: &Value) {
        let flag = |k: &str| raw.get(k).and_then(Value::as_bool);
        let number = |k: &str| raw.get(k).and_then(Value::as_f64);
        if let Some(colour) = chosen_colour(raw) {
            self.base_colour = colour;
        }
        if let Some(rainbow) = flag("rainbow") {
            self.options.rainbow = rainbow;
        }
        if let Some(zones) = flag("zones") {
            self.options.zones = zones;
            self.apply_zones();
        }
        if let Some(sensitivity) = number("sensitivity") {
            self.options.sensitivity = z::normalize_sensitivity_num(sensitivity);
            if let Some(t) = self.tracker.as_mut() {
                t.set_sensitivity(self.options.sensitivity);
            }
        }
        let (low, high) = (number("low_hz"), number("high_hz"));
        if low.is_none() && high.is_none() {
            return;
        }
        let (lo, hi) = self.options.range.unwrap_or((z::LEVEL_LO_HZ, z::LEVEL_HI_HZ));
        let Some((lo, hi)) = z::bound_range(low.unwrap_or(lo), high.unwrap_or(hi)) else { return };
        if self.options.range == Some((lo, hi)) {
            return;
        }
        self.options.range = Some((lo, hi));
        match self.tracker.as_mut() {
            Some(t) => t.set_range(lo, hi),
            None => self.tracker = Some(self.new_tracker()),
        }
        self.last_status = None;
    }

    /// True when zones were switched on but their ids were never read.
    pub fn needs_zone_ids(&self) -> bool {
        self.options.zones && !self.zones_rejected && self.known_zones.len() < 2
    }

    /// Zone ids read after the start.
    pub fn set_zone_ids(&mut self, ids: &Value) {
        self.known_zones = z::sanitize_zone_ids(ids);
        self.apply_zones();
    }

    fn apply_zones(&mut self) {
        let wanted = self.options.zones && !self.zones_rejected && self.known_zones.len() >= 2;
        let next = if wanted { self.known_zones.clone() } else { Vec::new() };
        if next.len() != self.zone_ids.len() {
            self.reset_zones(next);
        }
    }

    /// Levels of the live bars (music-levels), at most 10 per second.
    pub fn take_levels(&mut self) -> Option<Value> {
        self.pending_levels.take()
    }

    fn report_levels(&mut self, samples: &[f64], ts: f64) {
        let size = self.recent.len();
        if samples.len() >= size {
            self.recent.copy_from_slice(&samples[samples.len() - size..]);
        } else {
            self.recent.copy_within(samples.len().., 0);
            self.recent[size - samples.len()..].copy_from_slice(samples);
        }
        if ts - self.last_levels_ts < LEVELS_GAP_MS {
            return;
        }
        self.last_levels_ts = ts;
        self.pending_levels = Some(json!({"levels": z::bar_levels(&self.recent), "lo_hz": z::LEVEL_LO_HZ, "hi_hz": z::LEVEL_HI_HZ}));
    }

    /// Band and tempo for the window (music-status), only when they changed.
    pub fn take_status(&mut self) -> Option<Value> {
        self.pending_status.take()
    }

    fn report_status(&mut self, b: &BeatOut) {
        if let Some((band, clear, bpm)) = self.last_status {
            if band == b.band && clear == b.clear && (bpm - b.bpm).abs() < 2 {
                return;
            }
        }
        self.last_status = Some((b.band, b.clear, b.bpm));
        self.pending_status = Some(json!({"choice": b.choice, "band": b.band, "bpm": b.bpm, "clear": b.clear}));
    }

    /// Band mode (beatFrame in JS): the tracker gives the level and the beats; zones keep the spectrum.
    fn beat_frame(&mut self, samples: &[f64], beat: &BeatOut, dt: f64, n: usize) -> MusicFrame {
        let sens = self.options.sensitivity;
        let mut levels = vec![beat.level];
        if n > 1 {
            if self.edges.as_ref().map(Vec::len) != Some(n) {
                self.edges = Some(z::log_band_edges(n, z::FFT_SIZE / 2, z::SAMPLE_RATE, z::BAND_MIN_HZ, z::BAND_MAX_HZ));
            }
            let mags = z::fft_magnitudes(samples, z::FFT_SIZE);
            let amps = z::band_amplitudes(&mags, self.edges.as_deref().unwrap_or(&[]));
            let (max, agc_levels) = z::apply_agc(self.agc_max.as_deref(), &amps, sens);
            self.agc_max = Some(max);
            let smooth = z::smooth_levels(self.smooth.as_deref(), &agc_levels);
            let (hold, out) = z::peak_hold(self.hold.as_ref(), &smooth);
            self.smooth = Some(smooth);
            self.hold = Some(hold);
            levels = out;
        }
        if self.options.rainbow {
            self.phase = z::advance_phase(self.phase, dt, beat.beat);
        }
        if n == 1 && !self.options.rainbow {
            // Only the brightness follows the beat; the colour stays put (no slow writes).
            return MusicFrame { brightness: z::brightness_for_level(beat.level), colours: vec![self.base_colour.clone()] };
        }
        MusicFrame { brightness: z::brightness_for_level(beat.level), colours: z::zone_colours(&levels, &self.base_colour, self.options.rainbow, self.phase) }
    }

    pub fn zone_ids(&self) -> &[String] {
        &self.zone_ids
    }

    pub fn options(&self) -> MusicOptions {
        self.options
    }

    fn zone_count(&self) -> usize {
        self.zone_ids.len().max(1)
    }

    /// Wanted frame; advances the DSP state (smoothing, AGC, phase) on each block.
    pub fn compute_frame(&mut self, samples: &[f64], peak: f64, ts: f64) -> MusicFrame {
        self.compute_frame_with(samples, peak, ts, None)
    }

    fn compute_frame_with(&mut self, samples: &[f64], peak: f64, ts: f64, beat: Option<&BeatOut>) -> MusicFrame {
        let dt = self.last_frame_ts.map_or(0.0, |prev| ts - prev);
        self.last_frame_ts = Some(ts);
        let n = self.zone_count();
        if let Some(beat) = beat {
            return self.beat_frame(samples, beat, dt, n);
        }
        let sens = self.options.sensitivity;

        // Original behaviour: 1 zone, base colour, level = peak * sensitivity.
        if n == 1 && !self.options.rainbow {
            let (colour, brightness) = z::single_zone_frame(peak * sens, &self.base_colour);
            return MusicFrame { brightness, colours: vec![colour] };
        }

        let mags = z::fft_magnitudes(samples, z::FFT_SIZE);
        let levels = if n == 1 {
            vec![z::clamp01(peak * sens)]
        } else {
            if self.edges.as_ref().map(Vec::len) != Some(n) {
                self.edges = Some(z::log_band_edges(n, z::FFT_SIZE / 2, z::SAMPLE_RATE, z::BAND_MIN_HZ, z::BAND_MAX_HZ));
            }
            let amps = z::band_amplitudes(&mags, self.edges.as_deref().unwrap_or(&[]));
            let (max, agc_levels) = z::apply_agc(self.agc_max.as_deref(), &amps, sens);
            self.agc_max = Some(max);
            let smooth = z::smooth_levels(self.smooth.as_deref(), &agc_levels);
            let (hold, out) = z::peak_hold(self.hold.as_ref(), &smooth);
            self.smooth = Some(smooth);
            self.hold = Some(hold);
            out
        };
        if self.options.rainbow {
            let bass_edges = self.bass_edges.get_or_insert_with(|| z::log_band_edges(1, z::FFT_SIZE / 2, z::SAMPLE_RATE, 40.0, 160.0));
            let bass = z::band_amplitudes(&mags, bass_edges)[0] * sens;
            let (beat, state) = z::detect_beat(self.beat, bass, ts);
            self.beat = Some(state);
            self.phase = z::advance_phase(self.phase, dt, beat);
        }
        // Math.max(...levels): with a NaN it would give NaN (-> 'low'); the levels are already bounded.
        let loudest = levels.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        MusicFrame { brightness: z::brightness_for_level(loudest), colours: z::zone_colours(&levels, &self.base_colour, self.options.rainbow, self.phase) }
    }

    /// Beat modes: brightness and colour have separate lanes, so the pulse (brightness, ~20 ms)
    /// never waits behind a colour write (~1 s). Same as writeLanes in aura-music.js.
    pub fn split_lanes(&self) -> bool {
        self.tracker.is_some()
    }

    /// PCM bytes the capture loop gathers before each `feed`.
    pub fn block_bytes(&self) -> usize {
        if self.tracker.is_some() && self.zone_ids.len() < 2 {
            BEAT_BLOCK_BYTES
        } else {
            BLOCK_BYTES
        }
    }

    fn plan_lanes(&mut self, frame: &MusicFrame, ts: f64) -> Option<WritePlan> {
        let write_brightness = !self.bright_applying && ts - self.last_bright_ts >= BRIGHT_GAP_MS && Some(frame.brightness) != self.last_brightness;
        let idx = if self.colour_applying || ts - self.last_colour_ts < MIN_GAP_MS { None } else { z::pick_zone_write(&frame.colours, &self.written) };
        if !write_brightness && idx.is_none() {
            return None;
        }
        if write_brightness {
            self.bright_applying = true;
            self.last_bright_ts = ts;
        }
        if idx.is_some() {
            self.colour_applying = true;
            self.last_colour_ts = ts;
        }
        Some(WritePlan {
            brightness: frame.brightness,
            write_brightness,
            colour: idx.map(|i| ColourWrite { idx: i, zone: self.zone_ids.get(i).cloned(), colour: frame.colours[i].clone() }),
        })
    }

    /// Beat modes: result of the brightness lane.
    pub fn finish_brightness(&mut self, plan: &WritePlan, ok: bool) {
        if plan.write_brightness {
            self.bright_applying = false;
            if ok {
                self.last_brightness = Some(plan.brightness);
            }
        }
    }

    /// A late reply must not mark the zones chosen meanwhile.
    fn mark_written(&mut self, cw: &ColourWrite) {
        if self.zone_ids.get(cw.idx) != cw.zone.as_ref() {
            return;
        }
        if self.written.len() <= cw.idx {
            self.written.resize(cw.idx + 1, None);
        }
        self.written[cw.idx] = Some(cw.colour.clone());
    }

    /// Beat modes: result of the colour lane. Returns true if the zones were switched off.
    pub fn finish_colour(&mut self, plan: &WritePlan, outcome: Option<ColourOutcome>) -> bool {
        let Some(cw) = &plan.colour else { return false };
        self.colour_applying = false;
        let Some(res) = outcome else { return false };
        if res.ok {
            self.mark_written(cw);
            // The colour apply also set a (by now old) brightness: write it again next block.
            self.last_brightness = None;
            false
        } else if res.zone_failed && !self.zone_ids.is_empty() {
            self.disable_zones();
            true
        } else {
            false
        }
    }

    fn disable_zones(&mut self) {
        self.zones_rejected = true;
        self.reset_zones(Vec::new());
    }

    /// What was last written to the keyboard no longer says anything about the zones.
    fn reset_zones(&mut self, next: Vec<String>) {
        self.zone_ids = next;
        self.written.clear();
        self.edges = None;
        self.agc_max = None;
        self.smooth = None;
        self.hold = None;
    }

    /// Batch to write for this frame, or None (write in flight, < MIN_GAP_MS or nothing new).
    pub fn plan(&mut self, frame: &MusicFrame, ts: f64) -> Option<WritePlan> {
        if self.split_lanes() {
            return self.plan_lanes(frame, ts);
        }
        if self.applying || ts - self.last_apply_ts < MIN_GAP_MS {
            return None;
        }
        let write_brightness = Some(frame.brightness) != self.last_brightness;
        let idx = z::pick_zone_write(&frame.colours, &self.written);
        if !write_brightness && idx.is_none() {
            return None;
        }
        self.applying = true;
        self.last_apply_ts = ts;
        Some(WritePlan {
            brightness: frame.brightness,
            write_brightness,
            colour: idx.map(|i| ColourWrite { idx: i, zone: self.zone_ids.get(i).cloned(), colour: frame.colours[i].clone() }),
        })
    }

    /// One mono s16le PCM block: always analysed, a batch only if the cadence allows it.
    pub fn feed(&mut self, pcm: &[u8], ts: f64) -> Option<WritePlan> {
        let (all, peak) = read_pcm(pcm, usize::MAX);
        self.report_levels(&all, ts);
        let beat = self.tracker.as_mut().map(|t| t.push(&all));
        if let Some(b) = &beat {
            self.report_status(b);
        }
        let head = &all[..all.len().min(z::FFT_SIZE)];
        let frame = match &beat {
            Some(b) => self.compute_frame_with(head, peak, ts, Some(b)),
            None => self.compute_frame(head, peak, ts),
        };
        let plan = self.plan(&frame, ts);
        self.last_frame = Some(frame);
        plan
    }

    /// Every block's frame (not only the written ones), for external devices (onFrame in JS).
    pub fn take_frame(&mut self) -> Option<MusicFrame> {
        self.last_frame.take()
    }

    /// Result of the batch. Returns true if the keyboard rejected --zone and the zones were switched off.
    pub fn finish(&mut self, plan: &WritePlan, brightness_ok: bool, colour: Option<ColourOutcome>) -> bool {
        if self.split_lanes() {
            self.finish_brightness(plan, brightness_ok);
            return self.finish_colour(plan, colour);
        }
        self.applying = false;
        if plan.write_brightness && brightness_ok {
            self.last_brightness = Some(plan.brightness);
        }
        let (Some(cw), Some(res)) = (&plan.colour, colour) else { return false };
        if res.ok {
            self.mark_written(cw);
            self.last_brightness = Some(plan.brightness);
            false
        } else if res.zone_failed && !self.zone_ids.is_empty() {
            // A single zone from now on, no retries.
            self.disable_zones();
            true
        } else {
            false
        }
    }
}

#[derive(Default)]
struct Session {
    active: bool,
    base: Option<Value>,
    engine: Option<Arc<Mutex<Engine>>>,
    generation: u64,
}

pub struct Music {
    st: Mutex<Session>,
    child: Mutex<Option<Child>>,
    aura_path: Mutex<Option<String>>,
    external: Mutex<Option<Arc<ExternalRgb>>>,
}

impl Default for Music {
    fn default() -> Self {
        Music { st: Mutex::new(Session::default()), child: Mutex::new(None), aura_path: Mutex::new(None), external: Mutex::new(None) }
    }
}

fn brightness_num(b: &str) -> Option<u8> {
    match b {
        "off" => Some(0),
        "low" => Some(1),
        "med" => Some(2),
        "high" => Some(3),
        _ => None,
    }
}

/// Payload of `rog_monitor.aura apply` for a frame (musicWriteColour from main.js).
pub fn colour_payload(base: &Value, zone: Option<&str>, colour: &str, brightness: &str) -> Value {
    let mut payload = base.as_object().cloned().unwrap_or_default();
    payload.insert("effect".into(), json!("static"));
    payload.insert("brightness".into(), json!(brightness));
    payload.insert("colour".into(), json!(colour));
    payload.insert("persist".into(), json!(false));
    match zone.filter(|z| !z.is_empty()) {
        Some(z) => payload.insert("zone".into(), json!(z)),
        None => payload.shift_remove("zone"),
    };
    Value::Object(payload)
}

impl Music {
    async fn aura_dbus_path(&self, ctx: &Ctx) -> String {
        if let Some(p) = self.aura_path.lock().unwrap().clone() {
            return p;
        }
        let res = run_app(ctx, "busctl", &sv(&["--system", "tree", "xyz.ljones.Asusd"]), 3000).await;
        let found = res
            .out
            .find("/xyz/ljones/aura/")
            .map(|i| res.out[i..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '/').collect::<String>());
        let p = found.unwrap_or_default();
        *self.aura_path.lock().unwrap() = Some(p.clone());
        p
    }

    async fn write_brightness(&self, ctx: &Ctx, brightness: &str) -> bool {
        let path = self.aura_dbus_path(ctx).await;
        let Some(num) = brightness_num(brightness).filter(|_| !path.is_empty()) else { return false };
        let args = sv(&["--system", "set-property", "xyz.ljones.Asusd", &path, "xyz.ljones.Aura", "Brightness", "u", &num.to_string()]);
        run_app(ctx, "busctl", &args, 3000).await.ok
    }

    async fn write_colour(ctx: &Ctx, base: &Value, cw: &ColourWrite, brightness: &str) -> ColourOutcome {
        let payload = colour_payload(base, cw.zone.as_deref(), &cw.colour, brightness);
        let res = run_json_module(ctx, "rog_monitor.aura", &sv(&["apply", "--json", &payload.to_string()]), 8000).await;
        ColourOutcome { ok: truthy(&res["ok"]), zone_failed: truthy(&res["zone_failed"]) }
    }

    async fn run_plan(self: Arc<Self>, ctx: Arc<Ctx>, engine: Arc<Mutex<Engine>>, base: Value, plan: WritePlan, raw_zones: Value) {
        let split = engine.lock().unwrap().split_lanes();
        if split {
            // Beat modes: the two writes run side by side, each frees its own lane.
            let bright = async {
                if plan.write_brightness {
                    let ok = self.write_brightness(&ctx, plan.brightness).await;
                    engine.lock().unwrap().finish_brightness(&plan, ok);
                }
            };
            let colour = async {
                if let Some(cw) = &plan.colour {
                    let res = Self::write_colour(&ctx, &base, cw, plan.brightness).await;
                    if engine.lock().unwrap().finish_colour(&plan, Some(res)) {
                        append_error_log(&ctx, "music-zones-disabled", json!({"zones": raw_zones}));
                    }
                }
            };
            tokio::join!(bright, colour);
            return;
        }
        let brightness_ok = plan.write_brightness && self.write_brightness(&ctx, plan.brightness).await;
        let colour = match &plan.colour {
            Some(cw) => Some(Self::write_colour(&ctx, &base, cw, plan.brightness).await),
            None => None,
        };
        let disabled = engine.lock().unwrap().finish(&plan, brightness_ok, colour);
        if disabled {
            // The keyboard rejected --zone: the engine carries on with 1 zone; it stays in the log.
            append_error_log(&ctx, "music-zones-disabled", json!({"zones": raw_zones}));
        }
    }

    /// `on_stop` notifies the window (music-stopped) when the capture ends on its own.
    /// `raw_options` = the renderer's options ({zones, rainbow, sensitivity}); Null = original mode.
    #[allow(clippy::too_many_arguments)] // one callback per event the window hears
    pub async fn start(
        self: &Arc<Self>,
        ctx: Arc<Ctx>,
        base: Value,
        raw_options: Value,
        on_stop: Arc<dyn Fn() + Send + Sync>,
        on_status: Arc<dyn Fn(Value) + Send + Sync>,
        on_external: Arc<dyn Fn(Value) + Send + Sync>,
        on_levels: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Value {
        self.stop(&ctx, false).await;
        let base = if base.is_null() { json!({}) } else { base };
        // The zones come from the backend (D-Bus reads + asusctl help), never from the renderer.
        let mut raw_zones = json!([]);
        if raw_options.get("zones").and_then(Value::as_bool) == Some(true) {
            let info = run_json_module(&ctx, "rog_monitor.aura", &sv(&["zones"]), 8000).await;
            if info.get("supported").and_then(Value::as_bool) == Some(true) && info.get("ids").is_some_and(Value::is_array) {
                raw_zones = info["ids"].clone();
            }
        }
        let sink = run_app(&ctx, "pactl", &sv(&["get-default-sink"]), 3000).await;
        let sink = (sink.ok && !sink.out.is_empty()).then_some(sink.out);
        let Some((cmd, args)) = pick_capture(|b| which(&ctx, b).is_some(), sink.as_deref()) else {
            return json!({"ok": false, "err": crate::messages::msg("audio_capture_missing", &[])});
        };
        let mut child = match Command::new(&cmd)
            .args(&args)
            .env_clear()
            .envs(&ctx.app_env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
        {
            Ok(c) => c,
            Err(e) => return json!({"ok": false, "err": format!("No pude abrir la fuente de audio ({cmd}): {e}")}),
        };
        let mut stdout = child.stdout.take().unwrap();
        let engine = Engine::new(z::normalize_music_options(&raw_options), &base, &raw_zones);
        let reply = json!({"ok": true, "active": true, "zones": engine.zone_ids().len(), "rainbow": engine.options().rainbow, "band": engine.options().band});
        let engine = Arc::new(Mutex::new(engine));
        let generation = {
            let mut s = self.st.lock().unwrap();
            let generation = s.generation + 1;
            *s = Session { active: true, base: Some(base.clone()), engine: Some(engine.clone()), generation };
            generation
        };
        *self.child.lock().unwrap() = Some(child);
        // External keyboards and mice that OpenRGB drives follow the same frames (on by
        // default; the helper does nothing when OpenRGB is not running or drives none).
        let external = (raw_options.get("external").and_then(Value::as_bool) != Some(false)).then(|| ExternalRgb::spawn(&ctx, on_external));
        *self.external.lock().unwrap() = external.clone();
        let me = self.clone();
        let started = Instant::now();
        tokio::spawn(async move {
            let mut buf: Vec<u8> = Vec::with_capacity(8192);
            let mut chunk = [0u8; 4096];
            loop {
                match stdout.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&chunk[..n]);
                        let need = engine.lock().unwrap().block_bytes();
                        if buf.len() < need {
                            continue;
                        }
                        let current = {
                            let s = me.st.lock().unwrap();
                            s.active && s.generation == generation
                        };
                        let ts = started.elapsed().as_secs_f64() * 1000.0;
                        let (plan, status, levels, frame) = if current {
                            let mut e = engine.lock().unwrap();
                            let plan = e.feed(&buf, ts);
                            (plan, e.take_status(), e.take_levels(), e.take_frame())
                        } else {
                            (None, None, None, None)
                        };
                        buf.clear();
                        if let (Some(x), Some(f)) = (external.as_ref(), frame.as_ref()) {
                            x.send(f, ts);
                        }
                        if let Some(status) = status {
                            on_status(status);
                        }
                        if let Some(levels) = levels {
                            on_levels(levels);
                        }
                        if let Some(plan) = plan {
                            let task = me.clone().run_plan(ctx.clone(), engine.clone(), base.clone(), plan, raw_zones.clone());
                            tokio::spawn(task);
                        }
                    }
                }
            }
            let ended = {
                let mut s = me.st.lock().unwrap();
                let ended = s.generation == generation;
                if ended {
                    s.active = false;
                }
                ended
            };
            if ended {
                me.child.lock().unwrap().take();
                let ext = me.external.lock().unwrap().take();
                if let Some(x) = ext {
                    x.stop().await;
                }
                on_stop();
            }
        });
        reply
    }

    /// Changes the running engine; the audio capture is never touched. Values are bounded in the engine.
    pub async fn set_options(&self, ctx: &Ctx, raw: Value) -> Value {
        let engine = {
            let mut s = self.st.lock().unwrap();
            if s.active {
                // What stops the music puts back this colour, not the one it started with.
                if let (Some(colour), Some(Value::Object(base))) = (chosen_colour(&raw), s.base.as_mut()) {
                    base.insert("colour".into(), json!(colour));
                }
                s.engine.clone()
            } else {
                None
            }
        };
        let Some(engine) = engine else { return json!({"ok": true, "active": false}) };
        let needs_zones = {
            let mut e = engine.lock().unwrap();
            e.set_options(&raw);
            e.needs_zone_ids()
        };
        if needs_zones {
            let info = run_json_module(ctx, "rog_monitor.aura", &sv(&["zones"]), 8000).await;
            if info.get("supported").and_then(Value::as_bool) == Some(true) {
                engine.lock().unwrap().set_zone_ids(&info["ids"]);
            }
        }
        json!({"ok": true, "active": true})
    }

    pub async fn stop(&self, ctx: &Ctx, restore: bool) -> Value {
        let child = self.child.lock().unwrap().take();
        if let Some(mut c) = child {
            if let Some(pid) = c.id() {
                crate::platform::kill(pid as i32, crate::platform::SIGTERM);
            }
            let _ = tokio::time::timeout(std::time::Duration::from_millis(500), c.wait()).await;
        }
        let previous = {
            let mut s = self.st.lock().unwrap();
            s.active = false;
            s.engine = None;
            s.generation += 1;
            s.base.clone()
        };
        let external = self.external.lock().unwrap().take();
        if let Some(x) = external {
            x.stop().await;
        }
        if restore {
            if let Some(prev) = previous {
                run_json_module(ctx, "rog_monitor.aura", &sv(&["apply", "--json", &prev.to_string()]), 10000).await;
            }
        }
        json!({"ok": true, "active": false})
    }

    pub fn kill_now(&self) {
        if let Some(c) = self.child.lock().unwrap().as_ref() {
            if let Some(pid) = c.id() {
                crate::platform::kill(pid as i32, crate::platform::SIGTERM);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn colours_match_aura_color_js() {
        // values computed with desktop/aura-color.js
        assert_eq!(z::brighten("ff5500", 0.0), "ff5500");
        assert_eq!(z::brighten("ff5500", 1.0), "ffb333");
        assert_eq!(z::brighten("#000000", 0.5), "80461a");
        assert_eq!(z::brighten("123456", 0.28), "54535f");
    }

    #[test]
    fn read_pcm_matches_aura_music_js() {
        // absolute peak and normalized samples, ignores the odd byte
        let mut pcm: Vec<u8> = [16384i16, -32768, 0].iter().flat_map(|s| s.to_le_bytes()).collect();
        pcm.push(7);
        assert_eq!(read_pcm(&pcm, 2), (vec![0.5, -1.0], 1.0));
        assert_eq!(MIN_GAP_MS, 90.0);
    }

    // ---- engine: mirror of desktop/test/aura-music.test.js, with fake writers ----

    const SIGNALS: &[(&[f64], f64)] = &[
        (&[90.0], 0.8),
        (&[90.0], 0.8),
        (&[440.0], 0.6),
        (&[3000.0], 0.5),
        (&[], 0.0),
        (&[7000.0], 0.9),
        (&[90.0, 5000.0], 0.45),
        (&[200.0], 0.05),
        (&[60.0, 120.0, 1500.0], 0.3),
        (&[], 0.0),
        (&[], 0.0),
        (&[100.0], 1.0),
    ];
    /// (name, options, zone ids, step in ms, expected frames, expected writes)
    type Case = (&'static str, Value, Value, f64, &'static [&'static str], &'static [&'static str]);

    fn cases() -> Vec<Case> {
        vec![
            (
                "plain",
                json!({}),
                json!([]),
                93.0,
                &[
                    "high|ff8c33",
                    "high|ff8c33",
                    "high|ff762b",
                    "high|ff4f1d",
                    "low|ff0000",
                    "high|ff8c33",
                    "high|ff8c33",
                    "low|ff0000",
                    "high|ff8c33",
                    "low|ff0000",
                    "low|ff0000",
                    "high|ff8c33",
                ][..],
                &[
                    "b:high",
                    "c:null:ff8c33:high",
                    "c:null:ff762b:high",
                    "c:null:ff4f1d:high",
                    "b:low",
                    "c:null:ff0000:low",
                    "b:high",
                    "c:null:ff8c33:high",
                    "b:low",
                    "c:null:ff0000:low",
                    "b:high",
                    "c:null:ff8c33:high",
                    "b:low",
                    "c:null:ff0000:low",
                    "b:high",
                    "c:null:ff8c33:high",
                ][..],
            ),
            (
                "sens150",
                json!({"sensitivity":150}),
                json!([]),
                60.0,
                &[
                    "high|ff8c33",
                    "high|ff8c33",
                    "high|ff8c33",
                    "high|ff8c33",
                    "low|ff0000",
                    "high|ff8c33",
                    "high|ff8c33",
                    "med|ff0000",
                    "high|ff8c33",
                    "low|ff0000",
                    "low|ff0000",
                    "high|ff8c33",
                ][..],
                &[
                    "b:high",
                    "c:null:ff8c33:high",
                    "b:low",
                    "c:null:ff0000:low",
                    "b:high",
                    "c:null:ff8c33:high",
                    "b:low",
                    "c:null:ff0000:low",
                    "b:high",
                    "c:null:ff8c33:high",
                ][..],
            ),
            (
                "zones4",
                json!({"zones":true}),
                json!(["1", "2", "3", "4"]),
                93.0,
                &[
                    "high|ff4f1d,590000,590000,590000",
                    "high|ff762b,590000,590000,590000",
                    "high|ff762b,ff4f1d,590000,590000",
                    "high|ff762b,ff4f1d,590000,ff4f1d",
                    "high|ff762b,ff4f1d,590000,ff4f1d",
                    "high|ff4f1d,ff4f1d,590000,ff4f1d",
                    "high|ff4f1d,ff270e,590000,ff4f1d",
                    "high|ff270e,ff270e,590000,ff4f1d",
                    "high|ff270e,ff0000,ff4f1d,ff4f1d",
                    "high|ff270e,ff0000,ff4f1d,ff4f1d",
                    "high|ff0000,ff0000,ff4f1d,ff270e",
                    "high|ff4f1d,ac0000,ff4f1d,ff270e",
                ][..],
                &[
                    "b:high",
                    "c:1:ff4f1d:high",
                    "c:2:590000:high",
                    "c:3:590000:high",
                    "c:4:ff4f1d:high",
                    "c:2:ff4f1d:high",
                    "c:2:ff270e:high",
                    "c:1:ff270e:high",
                    "c:3:ff4f1d:high",
                    "c:2:ff0000:high",
                    "c:4:ff270e:high",
                    "c:2:ac0000:high",
                ][..],
            ),
            (
                "zones2rainbow",
                json!({"zones":true,"rainbow":true,"sensitivity":1.3}),
                json!(["2", "1"]),
                93.0,
                &[
                    "high|de0000,005959",
                    "high|ff0000,005959",
                    "high|ff0000,005959",
                    "high|ff0000,00dede",
                    "high|ff0000,00dede",
                    "high|ff0000,00dede",
                    "high|de0000,00dede",
                    "high|de0000,00dede",
                    "high|de0000,00dede",
                    "high|bd0000,00dede",
                    "high|bd0000,00bdbd",
                    "high|de6f00,005ebd",
                ][..],
                &[
                    "b:high",
                    "c:2:de0000:high",
                    "c:1:005959:high",
                    "c:2:ff0000:high",
                    "c:1:00dede:high",
                    "c:2:de0000:high",
                    "c:2:bd0000:high",
                    "c:1:00bdbd:high",
                    "c:2:de6f00:high",
                ][..],
            ),
            (
                "rainbow1",
                json!({"rainbow":true}),
                json!([]),
                120.0,
                &[
                    "high|de0000",
                    "high|de0000",
                    "high|bd0000",
                    "high|9c0000",
                    "low|590000",
                    "high|de0000",
                    "high|de0000",
                    "low|590000",
                    "high|de0000",
                    "low|590000",
                    "low|590000",
                    "high|ff8000",
                ][..],
                &[
                    "b:high",
                    "c:null:de0000:high",
                    "c:null:bd0000:high",
                    "c:null:9c0000:high",
                    "b:low",
                    "c:null:590000:low",
                    "b:high",
                    "c:null:de0000:high",
                    "b:low",
                    "c:null:590000:low",
                    "b:high",
                    "c:null:de0000:high",
                    "b:low",
                    "c:null:590000:low",
                    "b:high",
                    "c:null:ff8000:high",
                ][..],
            ),
            (
                "zones3low",
                json!({"zones":true,"sensitivity":0.5}),
                json!(["1", "2", "3"]),
                45.0,
                &[
                    "high|ff0000,590000,590000",
                    "high|ff0000,590000,590000",
                    "high|ff0000,ff0000,590000",
                    "high|ff0000,ff0000,ff0000",
                    "high|ff0000,ff0000,ff0000",
                    "high|ff0000,ff0000,ff0000",
                    "high|ac0000,ac0000,ff0000",
                    "high|ac0000,ac0000,ff0000",
                    "high|ac0000,ac0000,ff0000",
                    "high|ac0000,ac0000,ff0000",
                    "high|590000,590000,ac0000",
                    "high|ff0000,590000,ac0000",
                ][..],
                &["b:high", "c:1:ff0000:high", "c:2:ff0000:high", "c:3:ff0000:high", "c:1:ac0000:high", "c:2:ac0000:high", "c:1:590000:high"][..],
            ),
        ]
    }
    const FALLBACK_WRITES: &[&str] = &[
        "b:high",
        "c:1:ff4f1d:high",
        "c:null:ff8c33:high",
        "c:null:ff762b:high",
        "c:null:ff4f1d:high",
        "b:low",
        "c:null:ff0000:low",
        "b:high",
        "c:null:ff8c33:high",
        "b:low",
        "c:null:ff0000:low",
        "b:high",
        "c:null:ff8c33:high",
        "b:low",
        "c:null:ff0000:low",
        "b:high",
        "c:null:ff8c33:high",
    ];

    fn pcm(freqs: &[f64], amp: f64) -> Vec<u8> {
        (0..2048)
            .flat_map(|i| {
                let v: f64 = freqs.iter().map(|f| amp * (2.0 * std::f64::consts::PI * f * i as f64 / 22050.0).sin()).sum();
                (z::js_round(v * 32767.0).clamp(-32768.0, 32767.0) as i16).to_le_bytes()
            })
            .collect()
    }

    fn base() -> Value {
        json!({"colour": "ff0000", "effect": "static"})
    }

    /// Writes the batch with fake writers (all OK except what `colour_ok` says) and records it.
    fn write(e: &mut Engine, plan: &WritePlan, log: &mut Vec<String>, colour_ok: impl Fn(&ColourWrite) -> ColourOutcome) -> bool {
        if plan.write_brightness {
            log.push(format!("b:{}", plan.brightness));
        }
        let outcome = plan.colour.as_ref().map(|cw| {
            log.push(format!("c:{}:{}:{}", cw.zone.as_deref().unwrap_or("null"), cw.colour, plan.brightness));
            colour_ok(cw)
        });
        e.finish(plan, true, outcome)
    }

    const OK: ColourOutcome = ColourOutcome { ok: true, zone_failed: false };

    #[test]
    fn band_mode_pulses_on_a_kick_and_reports_the_tempo() {
        // Same signal as the JS engine test: a 60 Hz kick every 0.5 s for 16 s.
        let sr = 22050.0;
        let total = (sr * 16.0) as usize;
        let mut sig = vec![0.0f64; total];
        let mut t = 0.0;
        while t < 16.0 {
            let at = z::js_round(t * sr) as usize;
            let mut i = 0usize;
            while (i as f64) < sr * 0.12 && at + i < total {
                sig[at + i] += 0.8 * (2.0 * std::f64::consts::PI * 60.0 * i as f64 / sr).sin() * (-(i as f64) / (sr * 0.03)).exp();
                i += 1;
            }
            t += 0.5;
        }
        let mut e = Engine::new(z::normalize_music_options(&json!({"band": "auto"})), &base(), &json!([]));
        assert_eq!(e.options().band, "auto");
        let (mut log, mut statuses, mut clock) = (Vec::new(), Vec::new(), 1000.0);
        for block in sig.chunks(2048) {
            let pcm: Vec<u8> = block.iter().flat_map(|v| (z::js_round(v * 32767.0).clamp(-32768.0, 32767.0) as i16).to_le_bytes()).collect();
            if let Some(plan) = e.feed(&pcm, clock) {
                write(&mut e, &plan, &mut log, |_| OK);
            }
            if let Some(s) = e.take_status() {
                statuses.push(s);
            }
            clock += 93.0;
        }
        let last = statuses.last().unwrap();
        assert_eq!(last["choice"], "auto");
        assert_eq!(last["clear"], true);
        assert!((last["bpm"].as_i64().unwrap() - 120).abs() <= 2, "{last}");
        assert!(statuses.len() < 20, "{} statuses", statuses.len());
        let tail: Vec<&String> = log.iter().filter(|l| l.starts_with("b:")).rev().take(30).collect();
        assert!(tail.iter().any(|l| *l == "b:high") && tail.iter().any(|l| *l == "b:low"), "{tail:?}");
    }

    fn kick_pcm(seconds: f64, block: usize) -> Vec<Vec<u8>> {
        let sr = 22050.0;
        let total = (sr * seconds) as usize;
        let mut sig = vec![0.0f64; total];
        let mut t = 0.0;
        while t < seconds {
            let at = z::js_round(t * sr) as usize;
            let mut i = 0usize;
            while (i as f64) < sr * 0.12 && at + i < total {
                sig[at + i] += 0.8 * (2.0 * std::f64::consts::PI * 60.0 * i as f64 / sr).sin() * (-(i as f64) / (sr * 0.03)).exp();
                i += 1;
            }
            t += 0.5;
        }
        sig.chunks(block).map(|b| b.iter().flat_map(|v| (z::js_round(v * 32767.0).clamp(-32768.0, 32767.0) as i16).to_le_bytes()).collect()).collect()
    }

    #[test]
    fn beat_mode_brightness_never_waits_behind_a_slow_colour_write() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"band": "kick", "rainbow": true})), &base(), &json!([]));
        assert!(e.split_lanes());
        let (mut clock, mut colour_writes, mut late) = (1000.0, 0, Vec::new());
        for pcm in kick_pcm(12.0, 1024) {
            if let Some(plan) = e.feed(&pcm, clock) {
                if plan.colour.is_some() {
                    colour_writes += 1; // never finished: asusctl can take about a second
                }
                if plan.write_brightness {
                    if clock > 9000.0 {
                        late.push(plan.brightness);
                    }
                    e.finish_brightness(&plan, true);
                }
            }
            clock += 1024.0 / 22050.0 * 1000.0;
        }
        assert_eq!(colour_writes, 1, "one colour write in flight at most");
        assert!(late.contains(&"high") && late.contains(&"low"), "{late:?}");
    }

    #[test]
    fn beat_mode_one_zone_keeps_the_base_colour_and_short_blocks() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"band": "auto"})), &json!({"colour": "00ff88"}), &json!([]));
        assert_eq!(e.block_bytes(), BEAT_BLOCK_BYTES);
        let (mut clock, mut colours) = (1000.0, Vec::new());
        for pcm in kick_pcm(10.0, 1024) {
            if let Some(plan) = e.feed(&pcm, clock) {
                if let Some(cw) = &plan.colour {
                    colours.push(cw.colour.clone());
                }
                e.finish(&plan, true, plan.colour.as_ref().map(|_| OK));
            }
            clock += 46.0;
        }
        assert_eq!(colours, ["00ff88"]);
        let peak = Engine::new(z::normalize_music_options(&json!({"band": "peak"})), &base(), &json!([]));
        assert_eq!(peak.block_bytes(), BLOCK_BYTES);
        let zones = Engine::new(z::normalize_music_options(&json!({"band": "auto", "zones": true})), &base(), &json!(["1", "2"]));
        assert_eq!(zones.block_bytes(), BLOCK_BYTES);
    }

    #[test]
    fn a_colour_chosen_while_playing_is_the_next_one_written() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"band": "auto"})), &json!({"colour": "ffffff"}), &json!([]));
        let (mut clock, mut colours) = (1000.0, Vec::new());
        for (i, pcm) in kick_pcm(10.0, 1024).into_iter().enumerate() {
            if i == 40 {
                e.set_options(&json!({"colour": "FFE600"}));
                e.set_options(&json!({"colour": "yellow"}));
            }
            if let Some(plan) = e.feed(&pcm, clock) {
                if let Some(cw) = &plan.colour {
                    colours.push(cw.colour.clone());
                }
                e.finish(&plan, true, plan.colour.as_ref().map(|_| OK));
            }
            clock += 46.0;
        }
        assert_eq!(colours, ["ffffff", "ffe600"]);
    }

    #[test]
    fn band_peak_keeps_the_original_engine() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"band": "peak"})), &base(), &json!([]));
        assert!(e.feed(&pcm(&[440.0], 0.62), 0.0).is_some());
        assert!(e.take_status().is_none());
    }

    #[test]
    fn frames_and_writes_match_js_engine() {
        for (name, options, ids, step, frames, writes) in cases() {
            let opts = z::normalize_music_options(&options);
            let mut engine = Engine::new(opts, &base(), &ids);
            let mut twin = Engine::new(opts, &json!({"colour": "ff0000"}), &ids);
            let (mut clock, mut log) = (1000.0, Vec::new());
            for (i, (freqs, amp)) in SIGNALS.iter().enumerate() {
                let buf = pcm(freqs, *amp);
                let (samples, peak) = read_pcm(&buf, z::FFT_SIZE);
                let f = twin.compute_frame(&samples, peak, clock);
                assert_eq!(format!("{}|{}", f.brightness, f.colours.join(",")), frames[i], "{name}: frame {i}");
                if let Some(plan) = engine.feed(&buf, clock) {
                    write(&mut engine, &plan, &mut log, |_| OK);
                }
                clock += step;
            }
            assert_eq!(log, writes, "{name}: writes");
        }
    }

    #[test]
    fn rejected_zone_falls_back_to_one_zone_like_js() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"zones": true})), &base(), &json!(["1", "2", "3", "4"]));
        let reject = |cw: &ColourWrite| if cw.zone.is_some() { ColourOutcome { ok: false, zone_failed: true } } else { OK };
        let (mut clock, mut log, mut disabled) = (1000.0, Vec::new(), 0);
        for (freqs, amp) in SIGNALS {
            if let Some(plan) = e.feed(&pcm(freqs, *amp), clock) {
                disabled += usize::from(write(&mut e, &plan, &mut log, reject));
            }
            clock += 93.0;
        }
        assert_eq!(log, FALLBACK_WRITES);
        assert_eq!(disabled, 1, "only the original attempt carried --zone");
        assert!(e.zone_ids().is_empty());
    }

    #[test]
    fn cadence_one_batch_in_flight_and_min_gap() {
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        let loud = pcm(&[440.0], 0.8);
        let quiet = pcm(&[], 0.0);
        let first = e.feed(&loud, 1000.0).expect("first batch");
        assert_eq!(e.feed(&quiet, 1500.0), None, "write still in flight");
        let mut log = Vec::new();
        write(&mut e, &first, &mut log, |_| OK);
        let second = e.feed(&quiet, 1500.0).expect("more than 90 ms have passed");
        write(&mut e, &second, &mut log, |_| OK);
        assert_eq!(e.feed(&loud, 1510.0), None, "less than 90 ms since the last batch");
        let third = e.feed(&loud, 1600.0).expect("third batch");
        write(&mut e, &third, &mut log, |_| OK);
        let kinds: Vec<&str> = log.iter().map(|w| &w[..1]).collect();
        assert_eq!(kinds, ["b", "c", "b", "c", "b", "c"]);
        // nothing to write if the frame did not change
        assert_eq!(e.feed(&loud, 2000.0), None);
    }

    #[test]
    fn zones_sanitised_and_failures_dont_mark_written() {
        let on = z::normalize_music_options(&json!({"zones": true}));
        assert_eq!(Engine::new(on, &base(), &json!(["1", "2", "3", "4", "9", "Key1"])).zone_ids(), ["1", "2", "3", "4"]);
        assert!(Engine::new(z::normalize_music_options(&json!({"zones": false})), &base(), &json!(["1", "2"])).zone_ids().is_empty());
        assert!(Engine::new(on, &base(), &json!(["1"])).zone_ids().is_empty());
        assert!(Engine::new(on, &base(), &json!(["Key1", "Key2"])).zone_ids().is_empty());
        assert!(Engine::new(on, &base(), &Value::Null).zone_ids().is_empty());

        // a colour failure without zone_failed switches nothing off and does not mark the zone as written
        let mut e = Engine::new(on, &base(), &json!(["1", "2"]));
        let plan = e.feed(&pcm(&[90.0], 0.8), 1000.0).unwrap();
        assert!(!e.finish(&plan, true, Some(ColourOutcome { ok: false, zone_failed: false })));
        assert_eq!(e.zone_ids(), ["1", "2"]);
        assert!(e.written.is_empty());
        // a null result does not either
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        let plan = e.feed(&pcm(&[90.0], 0.8), 1000.0).unwrap();
        e.finish(&plan, true, None);
        assert!(e.written.is_empty());
    }

    #[test]
    fn failed_brightness_is_retried_and_colour_sets_it() {
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        let plan = e.feed(&pcm(&[440.0], 0.8), 1000.0).unwrap();
        e.finish(&plan, false, Some(OK));
        assert_eq!(e.last_brightness, Some("high"), "the colour apply sets the brightness");
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        let plan = e.feed(&pcm(&[440.0], 0.8), 1000.0).unwrap();
        e.finish(&plan, false, Some(ColourOutcome { ok: false, zone_failed: false }));
        assert_eq!(e.last_brightness, None);
    }

    #[test]
    fn defaults_and_sensitivity_like_js() {
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &json!({}), &Value::Null);
        assert_eq!(e.options(), MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert_eq!(e.compute_frame(&[0.0; 2048], 0.0, 0.0).colours, ["ff5500"]);
        let mut low = Engine::new(z::normalize_music_options(&json!({"sensitivity": 50})), &base(), &Value::Null);
        let mut high = Engine::new(z::normalize_music_options(&json!({"sensitivity": 200})), &base(), &Value::Null);
        assert_eq!(low.compute_frame(&[0.0; 2048], 0.2, 0.0).colours[0], z::single_zone_frame(0.1, "ff0000").0);
        assert_eq!(high.compute_frame(&[0.0; 2048], 0.2, 0.0).colours[0], z::single_zone_frame(0.4, "ff0000").0);
        // no options = original mode (same colours as the previous port frame_for)
        let mut plain = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        assert_eq!(
            plain.compute_frame(&[], 0.62, 0.0),
            MusicFrame { brightness: "high", colours: vec![z::brighten("ff0000", (z::js_round(0.62 * 5.0) / 5.0 * 1.4).min(1.0))] }
        );
        assert_eq!(plain.compute_frame(&[], 0.1, 0.0).brightness, "med");
        assert_eq!(plain.compute_frame(&[], 0.0, 0.0).brightness, "low");
    }

    #[test]
    fn rainbow_with_zones_spreads_hues_that_drift() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"zones": true, "rainbow": true})), &base(), &json!(["1", "2", "3", "4"]));
        let f1 = e.compute_frame(&[0.0; 2048], 0.0, 0.0);
        assert_eq!(f1.colours.len(), 4);
        assert_eq!(f1.colours.iter().collect::<std::collections::HashSet<_>>().len(), 4, "one hue per zone");
        let f2 = e.compute_frame(&[0.0; 2048], 0.0, 10000.0);
        assert!(e.phase > 0.0);
        assert_ne!(f2.colours, f1.colours);
    }

    // ---- live options and bars: mirror of desktop/test/music-live-options.test.js ----

    #[test]
    fn live_bars_follow_the_pitch_at_most_ten_a_second() {
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        let loudest = |levels: &Value| {
            let all: Vec<f64> = levels["levels"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
            assert_eq!(all.len(), 20);
            assert!(all.iter().all(|v| (0.0..=1.0).contains(v)), "{all:?}");
            all.iter().enumerate().fold(0, |best, (i, v)| if *v > all[best] { i } else { best })
        };
        e.feed(&pcm(&[100.0], 0.8), 1000.0);
        let low = e.take_levels().expect("the first block already draws");
        assert_eq!((low["lo_hz"].as_f64(), low["hi_hz"].as_f64()), (Some(40.0), Some(11025.0)));
        e.feed(&pcm(&[5000.0], 0.8), 1050.0);
        assert!(e.take_levels().is_none(), "less than 100 ms later");
        e.feed(&pcm(&[5000.0], 0.8), 1100.0);
        assert!(loudest(&low) < loudest(&e.take_levels().unwrap()));
    }

    /// A tone that swells and fades inside the block: no clicks, which would reach every band.
    fn swell(freq: f64, amp: f64) -> Vec<u8> {
        (0..2048)
            .flat_map(|i| {
                let fade = (std::f64::consts::PI * i as f64 / 2047.0).sin().powi(2);
                let v = amp * fade * (2.0 * std::f64::consts::PI * freq * i as f64 / 22050.0).sin();
                (z::js_round(v * 32767.0) as i16).to_le_bytes()
            })
            .collect()
    }

    /// Whether a tone every other block, after 2 s of silence, takes the keyboard to full brightness.
    fn reaches_full(e: &mut Engine, clock: &mut f64, freq: f64) -> bool {
        let mut full = false;
        for i in 0..60 {
            let amp = if i >= 20 && i % 2 == 0 { 0.8 } else { 0.0 };
            if let Some(plan) = e.feed(&swell(freq, amp), *clock) {
                full |= i >= 20 && plan.write_brightness && plan.brightness == "high";
                let outcome = plan.colour.as_ref().map(|_| OK);
                e.finish(&plan, true, outcome);
            }
            *clock += 93.0;
        }
        full
    }

    #[test]
    fn the_chosen_band_is_what_moves_the_lights_in_the_running_engine() {
        let mut e = Engine::new(z::normalize_music_options(&json!({"band": "auto"})), &base(), &json!([]));
        let mut clock = 1000.0;
        e.set_options(&json!({"low_hz": 4000, "high_hz": 8000}));
        assert!(!reaches_full(&mut e, &mut clock, 100.0), "a bass tone does not move a 4-8 kHz band");
        assert!(reaches_full(&mut e, &mut clock, 5000.0));
        e.set_options(&json!({"low_hz": 60, "high_hz": 160}));
        assert!(!reaches_full(&mut e, &mut clock, 5000.0), "now the band is the bass");
        assert!(reaches_full(&mut e, &mut clock, 100.0));
    }

    #[test]
    fn live_options_are_bounded_and_start_beat_mode_from_peak() {
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &Value::Null);
        for bad in [json!(null), json!({"low_hz": "x", "sensitivity": "9", "rainbow": "yes", "zones": 7}), json!({"low_hz": 8000, "high_hz": 100})] {
            e.set_options(&bad);
        }
        assert_eq!(e.options(), MusicOptions { zones: false, rainbow: false, sensitivity: 1.0, band: "peak", range: None });
        assert!(!e.split_lanes());
        e.set_options(&json!({"low_hz": -500, "high_hz": 1e9, "sensitivity": 1e9, "rainbow": true}));
        assert_eq!(e.options(), MusicOptions { zones: false, rainbow: true, sensitivity: 2.0, band: "peak", range: Some((20.0, 11025.0)) });
        assert!(e.split_lanes());
    }

    #[test]
    fn zones_switch_on_later_and_a_late_reply_marks_nothing() {
        let mut e = Engine::new(z::normalize_music_options(&Value::Null), &base(), &json!([]));
        let plan = e.feed(&pcm(&[90.0], 0.8), 1000.0).unwrap();
        e.set_options(&json!({"zones": true}));
        assert!(e.needs_zone_ids());
        e.set_zone_ids(&json!(["1", "2", "3", "4"]));
        assert_eq!(e.zone_ids(), ["1", "2", "3", "4"]);
        assert!(!e.needs_zone_ids());
        e.finish(&plan, true, Some(OK));
        assert!(e.written.is_empty(), "written before the zones: it says nothing about them");
        e.set_options(&json!({"zones": false}));
        assert!(e.zone_ids().is_empty());
        e.set_options(&json!({"zones": true}));
        assert_eq!(e.zone_ids().len(), 4, "the ids are kept");
    }

    #[test]
    fn colour_payload_matches_main_js() {
        let base = json!({"colour": "ff0000", "effect": "breathe", "zone": "3", "speed": "med"});
        let p = colour_payload(&base, Some("2"), "ff4f1d", "high");
        assert_eq!(p, json!({"colour": "ff4f1d", "effect": "static", "zone": "2", "speed": "med", "brightness": "high", "persist": false}));
        let p = colour_payload(&base, None, "ff4f1d", "low");
        assert!(p.get("zone").is_none());
        assert_eq!(colour_payload(&Value::Null, None, "ff5500", "med"), json!({"effect": "static", "brightness": "med", "colour": "ff5500", "persist": false}));
        assert_eq!(brightness_num("med"), Some(2));
        assert_eq!(brightness_num("bogus"), None);
    }

    #[test]
    fn capture_never_uses_the_microphone() {
        let all = |_: &str| true;
        let (cmd, args) = pick_capture(all, Some("alsa_output.pci")).unwrap();
        assert_eq!(cmd, "pw-record");
        assert!(args.windows(2).any(|w| w == ["--target", "alsa_output.pci"]));
        assert!(args.contains(&"{ stream.capture.sink = true }".to_string()));
        let (cmd, args) = pick_capture(|b| b == "parec", None).unwrap();
        assert_eq!(cmd, "parec");
        assert!(args.contains(&"--device=@DEFAULT_MONITOR@".to_string()));
        assert!(pick_capture(|b| b == "pw-record", None).is_none());
    }
}
