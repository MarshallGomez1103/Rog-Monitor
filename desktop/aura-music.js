'use strict';
/* Music-mode engine (main process): PCM -> per-zone levels -> writes.
 *
 * The hardware is touched ONLY through two injected functions (main.js):
 *   writeBrightness(level) -> Promise<boolean>      global brightness (busctl, ~20 ms)
 *   writeColour({ zone, colour, brightness }) -> Promise<{ ok, zoneFailed }>
 *                                                   static colour (asusctl, ~1 s)
 * and, optionally, onFrame(frame) gets every computed frame for external
 * devices (OpenRGB); it never delays or blocks the two writes above.
 * Cadence: the SAME as the usual music mode. There are never two writes in
 * flight, at least minGapMs (90 ms) pass between batches and each batch carries at
 * most one brightness + ONE colour. With N zones one zone is written per batch (the one
 * furthest from what was last written), so the keyboard gets exactly the same
 * number of commands per second as with a single zone.
 *
 * If a write with --zone fails, zones are turned off for the rest of the
 * session (back to 1 zone) and it is not retried: we never insist on a command
 * the keyboard rejected.
 */
const Z = require('./renderer/aura-zones-model');
const B = require('./renderer/aura-beat-model');

const MIN_GAP_MS = 90;

function readPcm(buffer, maxSamples) {
  const length = buffer.length - (buffer.length % 2);
  const count = Math.min(length / 2, maxSamples);
  const samples = new Float64Array(count);
  let peak = 0;
  for (let i = 0; i < length / 2; i++) {
    const v = buffer.readInt16LE(i * 2) / 32768;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    if (i < count) samples[i] = v;
  }
  return { samples, peak };
}

function createMusicEngine(opts) {
  const options = Z.normalizeMusicOptions(opts.options);
  const base = opts.baseState || {};
  const now = opts.now || Date.now;
  const minGap = Number.isFinite(opts.minGapMs) ? opts.minGapMs : MIN_GAP_MS;
  const sampleRate = opts.sampleRate || Z.SAMPLE_RATE;
  const fftSize = opts.fftSize || Z.FFT_SIZE;

  let zoneIds = options.zones ? Z.sanitizeZoneIds(opts.zoneIds) : [];
  if (zoneIds.length < 2) zoneIds = [];
  // Band choice: "peak" (or nothing) is the original music mode, byte for byte.
  const tracker = options.band === 'peak'
    ? null
    : B.createBeatTracker({ band: options.band, sensitivity: options.sensitivity });
  let lastStatus = null;

  const st = {
    lastBrightness: null,
    written: [],
    lastApplyTs: -Infinity,
    applying: false,
    agcMax: null,
    smooth: null,
    hold: null,
    beat: null,
    phase: 0,
    lastFrameTs: null,
    edges: null,
    bassEdges: null,
  };

  function zoneCount() {
    return zoneIds.length || 1;
  }

  function edgesFor(n) {
    if (!st.edges || st.edges.length !== n) st.edges = Z.logBandEdges(n, fftSize / 2, sampleRate);
    return st.edges;
  }

  // Computes the desired frame: { brightness, colours[] } and advances the DSP state.
  // `beat` is the tracker's block summary when a band is chosen.
  function computeFrame(samples, peak, ts, beat) {
    const dt = st.lastFrameTs === null ? 0 : ts - st.lastFrameTs;
    st.lastFrameTs = ts;
    const n = zoneCount();
    if (beat) return beatFrame(samples, beat, dt, n);

    // The usual behaviour: 1 zone, base colour, level = peak * sensitivity.
    if (n === 1 && !options.rainbow) {
      const f = Z.singleZoneFrame(peak * options.sensitivity, base.colour);
      return { brightness: f.brightness, colours: [f.colour] };
    }

    const mags = Z.fftMagnitudes(samples, fftSize);
    let levels;
    if (n === 1) {
      levels = [Z.clamp01(peak * options.sensitivity)];
    } else {
      const amps = Z.bandAmplitudes(mags, edgesFor(n));
      const agc = Z.applyAgc(st.agcMax, amps, { sensitivity: options.sensitivity });
      st.agcMax = agc.max;
      st.smooth = Z.smoothLevels(st.smooth, agc.levels);
      const held = Z.peakHold(st.hold, st.smooth);
      st.hold = held.state;
      levels = held.out;
    }
    if (options.rainbow) {
      if (!st.bassEdges) st.bassEdges = Z.logBandEdges(1, fftSize / 2, sampleRate, 40, 160);
      const bass = Z.bandAmplitudes(mags, st.bassEdges)[0] * options.sensitivity;
      const b = Z.detectBeat(st.beat, bass, ts);
      st.beat = b.state;
      st.phase = Z.advancePhase(st.phase, dt, b.beat);
    }
    return {
      brightness: Z.brightnessForLevel(Math.max(...levels)),
      colours: Z.zoneColours({ levels, baseColour: base.colour, rainbow: options.rainbow, phase: st.phase }),
    };
  }

  // Band mode: the tracker gives the overall level and the beats; zones (if
  // any) keep showing the spectrum, and the rainbow moves on the tracker's beats.
  function beatFrame(samples, beat, dt, n) {
    let levels = [beat.level];
    if (n > 1) {
      const amps = Z.bandAmplitudes(Z.fftMagnitudes(samples, fftSize), edgesFor(n));
      const agc = Z.applyAgc(st.agcMax, amps, { sensitivity: options.sensitivity });
      st.agcMax = agc.max;
      st.smooth = Z.smoothLevels(st.smooth, agc.levels);
      const held = Z.peakHold(st.hold, st.smooth);
      st.hold = held.state;
      levels = held.out;
    }
    if (options.rainbow) st.phase = Z.advancePhase(st.phase, dt, beat.beat);
    if (n === 1 && !options.rainbow) {
      const f = Z.singleZoneFrame(beat.level, base.colour);
      return { brightness: f.brightness, colours: [f.colour] };
    }
    return {
      brightness: Z.brightnessForLevel(beat.level),
      colours: Z.zoneColours({ levels, baseColour: base.colour, rainbow: options.rainbow, phase: st.phase }),
    };
  }

  // Tells the window which band leads and the tempo, only when it changes.
  function reportStatus(beat) {
    if (typeof opts.onStatus !== 'function') return;
    const s = { choice: beat.choice, band: beat.band, bpm: beat.bpm, clear: beat.clear };
    if (lastStatus && lastStatus.band === s.band && lastStatus.clear === s.clear
      && Math.abs(lastStatus.bpm - s.bpm) < 2) return;
    lastStatus = s;
    opts.onStatus(s);
  }

  async function writeFrame(frame, ts) {
    const needBrightness = frame.brightness !== st.lastBrightness;
    const idx = Z.pickZoneWrite(frame.colours, st.written);
    if (!needBrightness && idx < 0) return;
    st.applying = true;
    st.lastApplyTs = ts;
    try {
      if (needBrightness && await opts.writeBrightness(frame.brightness)) {
        st.lastBrightness = frame.brightness;
      }
      if (idx >= 0) {
        const zone = zoneIds.length ? zoneIds[idx] : null;
        const res = await opts.writeColour({ zone, colour: frame.colours[idx], brightness: frame.brightness });
        if (res && res.ok) {
          st.written[idx] = frame.colours[idx];
          st.lastBrightness = frame.brightness;
        } else if (res && res.zoneFailed && zoneIds.length) {
          // The keyboard rejected --zone: a single zone from now on, no retries.
          zoneIds = [];
          st.written = [];
          st.edges = null;
          st.agcMax = null;
          st.smooth = null;
          st.hold = null;
          if (typeof opts.onZonesDisabled === 'function') opts.onZonesDisabled();
        }
      }
    } finally {
      st.applying = false;
    }
  }

  // One PCM block (s16le mono). The analysis runs on every block (continuous smoothing
  // and phase); the write only if the cadence allows it. Returns the
  // write's promise, or null if no write was due.
  function feed(buffer) {
    const ts = now();
    let beat = null;
    let samples;
    let peak;
    if (tracker) {
      const all = readPcm(buffer, Infinity);
      beat = tracker.push(all.samples);
      reportStatus(beat);
      samples = all.samples.subarray(0, fftSize);
      peak = all.peak;
    } else {
      ({ samples, peak } = readPcm(buffer, fftSize));
    }
    const frame = computeFrame(samples, peak, ts, beat);
    // Every frame, not only the written ones: external devices (OpenRGB) keep up
    // with the music at their own cadence (desktop/external-rgb.js).
    if (typeof opts.onFrame === 'function') {
      try { opts.onFrame(frame); } catch (_) { /* never stops the keyboard */ }
    }
    if (st.applying || ts - st.lastApplyTs < minGap) return null;
    return writeFrame(frame, ts);
  }

  return {
    feed,
    computeFrame,
    get zoneIds() { return zoneIds.slice(); },
    get options() { return { ...options }; },
    get state() { return st; },
  };
}

module.exports = { createMusicEngine, readPcm, MIN_GAP_MS };
