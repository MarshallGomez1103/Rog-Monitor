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
 *
 * Beat modes (a band is chosen): the pulse is the brightness, so it has its own lane.
 * A colour write takes about a second; if the brightness waited behind it the
 * keyboard would change about once a second, whatever the beat. Here each kind of
 * write has its own lane: never two writes of the same kind in flight, brightness at
 * least BRIGHT_GAP_MS apart, colour at least minGapMs apart. With one zone and no
 * rainbow the colour stays the base colour (only the brightness pulses), and blocks
 * are half as long (BEAT_BLOCK_BYTES) so a beat reaches the keyboard sooner.
 */
const Z = require('./renderer/aura-zones-model');
const B = require('./renderer/aura-beat-model');

const MIN_GAP_MS = 90;
const LEVELS_GAP_MS = 100; // the live bars: at most 10 per second
const BRIGHT_GAP_MS = 40;
const BLOCK_BYTES = 4096; // 2048 samples, ~93 ms at 22050 Hz
const BEAT_BLOCK_BYTES = 2048; // ~46 ms: beat mode with one zone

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

  let knownZones = Z.sanitizeZoneIds(opts.zoneIds);
  let zonesRejected = false;
  let zoneIds = options.zones && knownZones.length >= 2 ? knownZones : [];
  // Band choice: "peak" (or nothing) is the original music mode, byte for byte.
  const range = () => (options.low_hz === undefined ? null : { low_hz: options.low_hz, high_hz: options.high_hz });
  const createTracker = () => B.createBeatTracker({
    band: options.band, sensitivity: options.sensitivity, range: range(),
  });
  let tracker = options.band === 'peak' && !range() ? null : createTracker();
  let lastStatus = null;
  const recent = new Float64Array(fftSize); // last samples, for the live bars
  let lastLevelsTs = -Infinity;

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
    // beat modes: one lane per kind of write
    brightApplying: false,
    lastBrightTs: -Infinity,
    colourApplying: false,
    lastColourTs: -Infinity,
  };

  // What was last written to the keyboard no longer says anything about the zones.
  function resetZones(next) {
    zoneIds = next;
    st.written = [];
    st.edges = null;
    st.agcMax = null;
    st.smooth = null;
    st.hold = null;
  }

  function applyZones() {
    const next = options.zones && !zonesRejected && knownZones.length >= 2 ? knownZones : [];
    if (next.length !== zoneIds.length) resetZones(next);
  }

  // Changes the running engine. Each value is bounded; what is not a value is ignored.
  function setOptions(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    // `base` is the caller's own state: what stops the music puts back this colour too.
    if (typeof src.colour === 'string' && /^[0-9a-f]{6}$/i.test(src.colour)) base.colour = src.colour.toLowerCase();
    if (typeof src.rainbow === 'boolean') options.rainbow = src.rainbow;
    if (typeof src.zones === 'boolean') {
      options.zones = src.zones;
      applyZones();
    }
    if (Number.isFinite(src.sensitivity)) {
      options.sensitivity = Z.normalizeSensitivity(src.sensitivity);
      if (tracker) tracker.setSensitivity(options.sensitivity);
    }
    if (!Number.isFinite(src.low_hz) && !Number.isFinite(src.high_hz)) return;
    const next = Z.boundRange(
      Number.isFinite(src.low_hz) ? src.low_hz : options.low_hz ?? Z.LEVEL_LO_HZ,
      Number.isFinite(src.high_hz) ? src.high_hz : options.high_hz ?? Z.LEVEL_HI_HZ,
    );
    if (!next || (next.low_hz === options.low_hz && next.high_hz === options.high_hz)) return;
    Object.assign(options, next);
    if (tracker) tracker.setRange(next);
    else tracker = createTracker();
    lastStatus = null;
  }

  // Zone ids read after the start, when zones are switched on later.
  function setZoneIds(ids) {
    knownZones = Z.sanitizeZoneIds(ids);
    applyZones();
  }

  function reportLevels(samples, ts) {
    if (samples.length >= recent.length) recent.set(samples.subarray(samples.length - recent.length));
    else {
      recent.copyWithin(0, samples.length);
      recent.set(samples, recent.length - samples.length);
    }
    if (ts - lastLevelsTs < LEVELS_GAP_MS) return;
    lastLevelsTs = ts;
    try {
      opts.onLevels({ levels: Z.barLevels(recent), lo_hz: Z.LEVEL_LO_HZ, hi_hz: Z.LEVEL_HI_HZ });
    } catch (_) { /* never stops the keyboard */ }
  }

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
      // Only the brightness follows the beat; the colour stays put (no slow writes).
      return { brightness: Z.brightnessForLevel(beat.level), colours: [base.colour || 'ff5500'] };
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
    const written = st.written; // a late reply must not mark the zones chosen meanwhile
    try {
      if (needBrightness && await opts.writeBrightness(frame.brightness)) {
        st.lastBrightness = frame.brightness;
      }
      if (idx >= 0) {
        const zone = zoneIds.length ? zoneIds[idx] : null;
        const res = await opts.writeColour({ zone, colour: frame.colours[idx], brightness: frame.brightness });
        if (res && res.ok) {
          written[idx] = frame.colours[idx];
          st.lastBrightness = frame.brightness;
        } else if (res && res.zoneFailed && zoneIds.length) {
          // The keyboard rejected --zone: a single zone from now on, no retries.
          disableZones();
        }
      }
    } finally {
      st.applying = false;
    }
  }

  function disableZones() {
    zonesRejected = true;
    resetZones([]);
    if (typeof opts.onZonesDisabled === 'function') opts.onZonesDisabled();
  }

  // Beat modes: brightness and colour in separate lanes (see the header).
  function writeLanes(frame, ts) {
    const jobs = [];
    if (!st.brightApplying && ts - st.lastBrightTs >= BRIGHT_GAP_MS && frame.brightness !== st.lastBrightness) {
      st.brightApplying = true;
      st.lastBrightTs = ts;
      jobs.push((async () => {
        try {
          if (await opts.writeBrightness(frame.brightness)) st.lastBrightness = frame.brightness;
        } finally {
          st.brightApplying = false;
        }
      })());
    }
    const idx = st.colourApplying || ts - st.lastColourTs < minGap ? -1 : Z.pickZoneWrite(frame.colours, st.written);
    if (idx >= 0) {
      st.colourApplying = true;
      st.lastColourTs = ts;
      const zone = zoneIds.length ? zoneIds[idx] : null;
      const written = st.written;
      jobs.push((async () => {
        try {
          const res = await opts.writeColour({ zone, colour: frame.colours[idx], brightness: frame.brightness });
          if (res && res.ok) {
            written[idx] = frame.colours[idx];
            // The colour apply also set a (by now old) brightness: write it again next block.
            st.lastBrightness = null;
          } else if (res && res.zoneFailed && zoneIds.length) {
            disableZones();
          }
        } finally {
          st.colourApplying = false;
        }
      })());
    }
    return jobs.length ? Promise.all(jobs).then(() => {}) : null;
  }

  // One PCM block (s16le mono). The analysis runs on every block (continuous smoothing
  // and phase); the write only if the cadence allows it. Returns the
  // write's promise, or null if no write was due.
  function feed(buffer) {
    const ts = now();
    let beat = null;
    let samples;
    let peak;
    if (tracker || opts.onLevels) {
      const all = readPcm(buffer, Infinity);
      if (opts.onLevels) reportLevels(all.samples, ts);
      if (tracker) {
        beat = tracker.push(all.samples);
        reportStatus(beat);
      }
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
    if (tracker) return writeLanes(frame, ts);
    if (st.applying || ts - st.lastApplyTs < minGap) return null;
    return writeFrame(frame, ts);
  }

  return {
    feed,
    computeFrame,
    setOptions,
    setZoneIds,
    get needsZoneIds() { return options.zones && !zonesRejected && knownZones.length < 2; },
    get zoneIds() { return zoneIds.slice(); },
    // Bytes of PCM per block: shorter in beat mode with one zone (lower latency).
    get blockBytes() { return tracker && zoneIds.length < 2 ? BEAT_BLOCK_BYTES : BLOCK_BYTES; },
    get options() { return { ...options }; },
    get state() { return st; },
  };
}

module.exports = { createMusicEngine, readPcm, MIN_GAP_MS, BRIGHT_GAP_MS, BLOCK_BYTES, BEAT_BLOCK_BYTES };
