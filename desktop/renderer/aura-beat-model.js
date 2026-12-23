/* ROG Monitor — Beat tracking for the music mode (band choice + automatic).
 *
 * Pure maths, no DOM and no hardware. Used by the main-process music engine
 * (desktop/aura-music.js); the renderer only reads BAND_CHOICES. Classic script:
 * exposes window.RogAuraBeat and, under Node, module.exports. The Tauri shell
 * has a line-by-line port in src-tauri/src/music_beat.rs with parity tests.
 *
 * Pipeline (mono PCM at 22050 Hz):
 *   samples -> frames of 1024 every 512 (hop ~23 ms) -> Hann FFT magnitudes
 *   -> per band: log-compressed spectral flux (onsets) and RMS energy (level)
 *   -> online peak picking (Böck et al. 2012: local max of the last 3 frames,
 *      above an adaptive mean of the last 8 plus 10% of the band's recent
 *      flux peak, at least 3 frames apart,
 *      silence gate at -50 dBFS)
 *   -> tempo every ~1 s: autocorrelation of the last 8 s of the onset curve
 *      over lags 0.33-1.0 s (60-185 BPM), clarity = peak / zero lag
 *   -> beats: real onsets at least 0.75 period apart, plus predicted beats when
 *      a clear pulse is known and an onset is missing (at most 8 in a row)
 *   -> level 0..1: a pulse that jumps to 1 on each beat and decays (drum bands),
 *      or the band's energy with automatic gain (bass, vocals).
 *
 * "auto" keeps the most rhythmic band among kick, snare, bass and full. It only
 * switches when another band is 25% clearer for 4 evaluations in a row, and
 * falls back to the bass energy when no band has a clear pulse.
 */
(function (root) {
  'use strict';

  const Z = (typeof module !== 'undefined' && module.exports)
    ? require('./aura-zones-model')
    : root.RogAuraZones;

  const SAMPLE_RATE = 22050;
  const FRAME = 1024;
  const HOP = 512;
  const FPS = SAMPLE_RATE / HOP; // ~43.07 frames per second
  const HISTORY = 344; // ~8 s of onset curve
  const EVAL_EVERY = 43; // ~1 s
  const MIN_HISTORY = 172; // ~4 s before a tempo is trusted
  const LAG_MIN = 14; // ~185 BPM
  const LAG_MAX = 43; // ~60 BPM
  const CLARITY_MIN = 0.2;
  const SWITCH_RATIO = 1.25;
  const SWITCH_EVALS = 4;
  const SILENCE_RMS = 0.00316; // -50 dBFS
  const MAX_PREDICTED = 8;
  // Onset floor relative to the band's recent flux peak, so a quiet song or a quiet
  // band (snare, whole mix) still finds its hits; a fixed floor missed them.
  const FLUX_DECAY = 0.999; // ~16 s half-life
  const FLUX_FLOOR = 0.1;
  const FLUX_FLOOR_MIN = 0.0005;
  const MIN_ONSETS = 6; // onsets in the 8 s window before a band can lead

  const BANDS = {
    kick: { ranges: [[40, 120]], kind: 'flux' },
    snare: { ranges: [[150, 300], [2000, 6000]], kind: 'flux' },
    bass: { ranges: [[40, 160]], kind: 'energy' },
    vocals: { ranges: [[300, 3400]], kind: 'energy' },
    full: { ranges: [[40, 8000]], kind: 'flux' },
  };
  const BAND_IDS = ['kick', 'snare', 'bass', 'vocals', 'full'];
  // What the UI offers. "peak" is the original music mode (volume peak).
  const BAND_CHOICES = Z.MUSIC_BANDS;
  const AUTO_CANDIDATES = ['kick', 'snare', 'bass', 'full'];
  const normalizeBand = Z.normalizeBand;

  // Inclusive bin range for [lo, hi] Hz at FRAME points; at least one bin.
  function binRange(lo, hi) {
    const df = SAMPLE_RATE / FRAME;
    const a = Math.max(1, Math.ceil(lo / df));
    const b = Math.max(a, Math.min(FRAME / 2 - 1, Math.floor(hi / df)));
    return [a, b];
  }

  const BAND_BINS = {};
  for (const id of BAND_IDS) BAND_BINS[id] = BANDS[id].ranges.map(([lo, hi]) => binRange(lo, hi));

  function newBandState() {
    return {
      odf: new Float64Array(HISTORY), // ring of onset values
      hits: new Uint8Array(HISTORY), // ring of onset flags
      count: 0, // frames written to the ring
      prev: [0, 0], // last two onset values (for the local maximum)
      lastOnset: -Infinity,
      clarity: 0,
      period: 0, // frames, 0 = unknown
      agcMax: 0,
      smooth: 0,
      fluxMax: 0, // running peak of the flux curve (scale of this band)
    };
  }

  function mean(arr, from, to) {
    let s = 0;
    for (let i = from; i < to; i++) s += arr[i];
    return to > from ? s / (to - from) : 0;
  }

  // Autocorrelation tempo of one band's onset ring. Returns { clarity, period }.
  function estimateTempo(bs) {
    const n = Math.min(bs.count, HISTORY);
    if (n < MIN_HISTORY) return { clarity: 0, period: 0 };
    let hits = 0;
    for (let i = 0; i < n; i++) hits += bs.hits[i];
    if (hits < MIN_ONSETS) return { clarity: 0, period: 0 };
    // Oldest -> newest, lightly smoothed (tolerates fractional periods), mean removed.
    const raw = new Float64Array(n);
    const start = bs.count - n;
    for (let i = 0; i < n; i++) raw[i] = bs.odf[(start + i) % HISTORY];
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = i > 0 ? raw[i - 1] : raw[i];
      const c = i < n - 1 ? raw[i + 1] : raw[i];
      x[i] = 0.25 * a + 0.5 * raw[i] + 0.25 * c;
    }
    const m = mean(x, 0, n);
    for (let i = 0; i < n; i++) x[i] -= m;
    let ac0 = 0;
    for (let i = 0; i < n; i++) ac0 += x[i] * x[i];
    if (ac0 <= 1e-12) return { clarity: 0, period: 0 };
    const ac = new Float64Array(2 * LAG_MAX + 2);
    for (let lag = LAG_MIN - 1; lag <= 2 * LAG_MAX + 1; lag++) {
      let s = 0;
      for (let i = lag; i < n; i++) s += x[i] * x[i - lag];
      ac[lag] = s;
    }
    // Score each lag with its double (a real period repeats) and a mild
    // preference for ~120 BPM (one-octave log-gaussian), so half/double tempo
    // ties resolve to the danceable one.
    let best = -1;
    let bestScore = -Infinity;
    for (let lag = LAG_MIN; lag <= LAG_MAX; lag++) {
      const bpm = 60 * FPS / lag;
      const o = Math.log2(bpm / 120);
      const score = (ac[lag] + 0.5 * ac[2 * lag]) * Math.exp(-0.5 * o * o);
      if (score > bestScore) {
        bestScore = score;
        best = lag;
      }
    }
    const clarity = Math.max(0, ac[best] / ac0);
    // Parabolic refinement around the peak.
    const a = ac[best - 1];
    const b = ac[best];
    const c = ac[best + 1];
    const den = a - 2 * b + c;
    let shift = den < 0 ? 0.5 * (a - c) / den : 0;
    if (!Number.isFinite(shift) || shift > 0.5 || shift < -0.5) shift = 0;
    return { clarity, period: best + shift };
  }

  function createBeatTracker(raw) {
    const opts = raw && typeof raw === 'object' ? raw : {};
    const choice = normalizeBand(opts.band);
    let sensitivity;
    let thrMult; // onset threshold: higher sensitivity -> lower threshold
    function setSensitivity(value) {
      sensitivity = Z.normalizeSensitivity(value);
      thrMult = 1 + 0.5 / sensitivity;
    }
    setSensitivity(opts.sensitivity ?? 1);
    let custom = null; // bins of a band chosen by hand; it replaces the named ones

    const ring = new Float64Array(FRAME); // last FRAME samples (circular)
    let write = 0; // next write position in the ring
    let ringFill = 0; // samples since the last hop
    let primed = 0; // samples seen, up to FRAME
    let frame = 0; // hop index
    let lastMag = null; // log magnitudes of the previous frame (per bin)
    const bands = {};
    for (const id of BAND_IDS) bands[id] = newBandState();

    let active = choice === 'auto' ? 'kick' : choice;
    let clear = false;
    let pending = null; // auto: { band, evals }
    let evaluated = false;
    let lastBeat = -Infinity;
    let predicted = 0;
    let env = 0;
    let gateOpen = false;

    // Nothing of the old band is kept: its tempo would fire beats on sound outside the new one.
    function setRange(range) {
      custom = [binRange(range.low_hz, range.high_hz)];
      bands.custom = newBandState();
      active = 'custom';
      clear = false;
      pending = null;
      evaluated = false;
      lastBeat = -Infinity;
      predicted = 0;
      env = 0;
    }
    if (opts.range) setRange(opts.range);

    function processFrame() {
      // Unroll the circular ring, oldest sample first.
      const buf = new Float64Array(FRAME);
      for (let i = 0; i < FRAME; i++) buf[i] = ring[(write + i) % FRAME];
      let sq = 0;
      for (let i = 0; i < FRAME; i++) sq += buf[i] * buf[i];
      gateOpen = Math.sqrt(sq / FRAME) > SILENCE_RMS;
      const mags = Z.fftMagnitudes(buf, FRAME);
      const logMag = new Float64Array(mags.length);
      for (let i = 0; i < mags.length; i++) logMag[i] = Math.log1p(10 * mags[i]);

      const n = frame;
      const out = {};
      for (const id of custom ? ['custom'] : BAND_IDS) {
        let flux = 0;
        let energy = 0;
        let bins = 0;
        for (const [a, b] of custom || BAND_BINS[id]) {
          for (let k = a; k <= b; k++) {
            if (lastMag) {
              const d = logMag[k] - lastMag[k];
              if (d > 0) flux += d;
            }
            energy += mags[k] * mags[k];
            bins++;
          }
        }
        flux /= bins;
        energy = Math.sqrt(energy / bins);
        const bs = bands[id];
        // Online peak picking on the flux curve.
        const hist = Math.min(bs.count, 7);
        let sum = flux;
        for (let j = 1; j <= hist; j++) sum += bs.odf[(bs.count - j + HISTORY) % HISTORY];
        const avg = sum / (hist + 1);
        bs.fluxMax = Math.max(flux, bs.fluxMax * FLUX_DECAY);
        const onset = gateOpen
          && flux >= bs.prev[0] && flux >= bs.prev[1]
          && flux >= avg * thrMult + Math.max(FLUX_FLOOR_MIN, FLUX_FLOOR * bs.fluxMax)
          && n - bs.lastOnset >= 3;
        if (onset) bs.lastOnset = n;
        bs.hits[bs.count % HISTORY] = onset ? 1 : 0;
        bs.prev[1] = bs.prev[0];
        bs.prev[0] = flux;
        bs.odf[bs.count % HISTORY] = flux;
        bs.count++;
        // Energy level with automatic gain (fast attack, slower release).
        bs.agcMax = Math.max(energy, bs.agcMax * 0.995, 0.002);
        const lvl = Math.min(1, energy / bs.agcMax * sensitivity);
        bs.smooth = lvl > bs.smooth ? bs.smooth + (lvl - bs.smooth) * 0.7 : bs.smooth - (bs.smooth - lvl) * 0.15;
        out[id] = onset;
      }
      lastMag = logMag;

      if ((n + 1) % EVAL_EVERY === 0) evaluate();

      // Beats on the active band.
      const bandId = active;
      const bs = bands[bandId];
      let beat = false;
      const period = clear ? bs.period : 0;
      if (out[bandId]) {
        const minGap = period ? 0.75 * period : 11;
        if (n - lastBeat >= minGap) {
          beat = true;
          lastBeat = n;
          predicted = 0;
        }
      } else if (period && gateOpen && Number.isFinite(lastBeat) && predicted < MAX_PREDICTED && n >= lastBeat + period + 2) {
        beat = true;
        lastBeat += period;
        predicted++;
      }

      let level;
      const energy = !custom && BANDS[bandId].kind === 'energy'; // a band chosen by hand pulses
      if (energy || (!custom && choice === 'auto' && !clear && evaluated)) {
        const src = energy ? bs : bands.bass;
        level = gateOpen ? src.smooth : src.smooth * 0.5;
        env = 0;
      } else {
        const tau = period ? Math.min(0.2, Math.max(0.06, period / FPS / 6)) : 0.1;
        env = beat ? 1 : env * Math.exp(-1 / FPS / tau);
        level = Math.min(1, env * sensitivity);
      }
      frame++;
      return { level, beat };
    }

    function evaluate() {
      evaluated = true;
      if (custom || choice !== 'auto') {
        const t = estimateTempo(bands[active]);
        bands[active].clarity = t.clarity;
        bands[active].period = t.period;
        clear = t.period > 0 && t.clarity >= CLARITY_MIN;
        return;
      }
      let best = null;
      for (const id of AUTO_CANDIDATES) {
        const t = estimateTempo(bands[id]);
        bands[id].clarity = t.clarity;
        bands[id].period = t.period;
        if (t.period > 0 && (!best || t.clarity > bands[best].clarity)) best = id;
      }
      const cur = bands[active];
      if (!best || bands[best].clarity < CLARITY_MIN) {
        clear = false;
        pending = null;
        return;
      }
      if (!clear) {
        // No pulse until now: take the best band at once.
        active = best;
        clear = true;
        pending = null;
        return;
      }
      if (best !== active && bands[best].clarity >= cur.clarity * SWITCH_RATIO) {
        pending = pending && pending.band === best ? { band: best, evals: pending.evals + 1 } : { band: best, evals: 1 };
        if (pending.evals >= SWITCH_EVALS) {
          active = best;
          pending = null;
        }
      } else {
        pending = null;
      }
      clear = bands[active].period > 0 && bands[active].clarity >= CLARITY_MIN;
    }

    // Feed samples (any length). Returns the block summary:
    // { level (max over the block), beat (any), band, bpm, clear }.
    function push(samples) {
      let level = 0;
      let beat = false;
      let frames = 0;
      const len = samples ? samples.length : 0;
      for (let i = 0; i < len; i++) {
        ring[write] = Number(samples[i]) || 0;
        write = (write + 1) % FRAME;
        if (primed < FRAME) primed++;
        ringFill++;
        if (primed >= FRAME && ringFill >= HOP) {
          ringFill = 0;
          const r = processFrame();
          if (r.level > level) level = r.level;
          if (r.beat) beat = true;
          frames++;
        }
      }
      return { level: frames ? level : env, beat, ...status() };
    }

    function status() {
      const bs = bands[active];
      const showBand = !custom && choice === 'auto' && !clear && evaluated ? 'bass' : active;
      return {
        band: showBand,
        choice: custom ? 'custom' : choice,
        bpm: clear && bs.period > 0 ? Math.round(60 * FPS / bs.period) : 0,
        clear,
      };
    }

    return { push, status, setRange, setSensitivity, get choice() { return custom ? 'custom' : choice; } };
  }

  const api = {
    SAMPLE_RATE, FRAME, HOP, FPS, BANDS, BAND_IDS, BAND_CHOICES, AUTO_CANDIDATES,
    normalizeBand, binRange, estimateTempo, createBeatTracker,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogAuraBeat = api;
})(typeof window !== 'undefined' ? window : null);
