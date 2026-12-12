'use strict';
/* Motor del modo música (proceso main): PCM -> niveles por zona -> escrituras.
 *
 * El hardware se toca SOLO a través de dos funciones inyectadas (main.js):
 *   writeBrightness(level) -> Promise<boolean>      brillo global (busctl, ~20 ms)
 *   writeColour({ zone, colour, brightness }) -> Promise<{ ok, zoneFailed }>
 *                                                   color estático (asusctl, ~1 s)
 * Cadencia: la MISMA que el modo música de siempre. Nunca hay dos escrituras en
 * vuelo, entre tandas pasan al menos minGapMs (90 ms) y cada tanda lleva como
 * mucho un brillo + UN color. Con N zonas se escribe una zona por tanda (la que
 * más se aleja de lo último escrito), así el teclado recibe exactamente el mismo
 * número de comandos por segundo que con una sola zona.
 *
 * Si una escritura con --zone falla, las zonas se apagan para el resto de la
 * sesión (vuelve a 1 zona) y no se reintenta: nunca insistimos con un comando
 * que el teclado rechazó.
 */
const Z = require('./renderer/aura-zones-model');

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

  // Calcula el fotograma deseado: { brightness, colours[] } y avanza el estado DSP.
  function computeFrame(samples, peak, ts) {
    const dt = st.lastFrameTs === null ? 0 : ts - st.lastFrameTs;
    st.lastFrameTs = ts;
    const n = zoneCount();

    // Comportamiento de siempre: 1 zona, color base, nivel = pico * sensibilidad.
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
          // El teclado rechazó --zone: una sola zona desde ahora, sin reintentos.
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

  // Un bloque PCM (s16le mono). El análisis corre en cada bloque (suavizado y
  // fase continuos); la escritura solo si la cadencia lo permite. Devuelve la
  // promesa de la escritura o null si no tocaba escribir.
  function feed(buffer) {
    const ts = now();
    const { samples, peak } = readPcm(buffer, fftSize);
    const frame = computeFrame(samples, peak, ts);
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
