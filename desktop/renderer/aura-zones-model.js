/* ROG Monitor — Matemática pura del modo música por zonas y del arcoíris RGB.
 *
 * Sin DOM, sin estado global y sin hardware: lo usan el proceso main (motor del
 * modo música, desktop/aura-music.js) y el renderer (vista previa de zonas en el
 * panel Iluminación). Script clásico: expone window.RogAuraZones y, bajo Node,
 * module.exports.
 *
 * Tubería por fotograma (PCM mono s16 a 22050 Hz, ~93 ms por bloque):
 *   fftMagnitudes -> bandAmplitudes(logBandEdges) -> applyAgc (sensibilidad)
 *   -> smoothLevels (ataque/caída) -> peakHold -> zoneColours.
 * Con 1 zona y sin arcoíris se usa singleZoneFrame, idéntico al modo música de
 * siempre (pico -> brighten cuantizado + brillo low/med/high).
 *
 * Los colores arcoíris viven SOLO aquí (el efecto RGB que elige el usuario y su
 * vista previa), nunca en el cromado de la app.
 */
(function (root) {
  'use strict';

  const SAMPLE_RATE = 22050;
  const FFT_SIZE = 2048;
  const BAND_MIN_HZ = 60;
  const BAND_MAX_HZ = 8000;
  const SENSITIVITY_MIN = 0.5;
  const SENSITIVITY_MAX = 2;
  const MAX_ZONES = 4;

  function clamp01(x) {
    const n = Number(x);
    if (!Number.isFinite(n)) return 0;
    return n < 0 ? 0 : (n > 1 ? 1 : n);
  }

  /* ---------- colores ---------- */

  function hexToRgb(hex) {
    const clean = String(hex || 'ff5500').replace('#', '');
    return {
      r: parseInt(clean.slice(0, 2), 16) || 0,
      g: parseInt(clean.slice(2, 4), 16) || 0,
      b: parseInt(clean.slice(4, 6), 16) || 0,
    };
  }

  function rgbToHex({ r, g, b }) {
    return [r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }

  // Misma mezcla asimétrica que desktop/aura-color.js#brighten (el modo música
  // de siempre): el canal rojo sube más rápido que el verde y el azul.
  function brighten(hex, factor) {
    const base = hexToRgb(hex);
    return rgbToHex({
      r: base.r + (255 - base.r) * factor,
      g: base.g + (255 - base.g) * factor * 0.55,
      b: base.b + (255 - base.b) * factor * 0.2,
    });
  }

  function dim(hex, factor) {
    const base = hexToRgb(hex);
    const f = clamp01(factor);
    return rgbToHex({ r: base.r * f, g: base.g * f, b: base.b * f });
  }

  // h en grados (cualquier valor, se envuelve), s y v en 0..1.
  function hsvToHex(h, s, v) {
    const hue = ((Number(h) % 360) + 360) % 360;
    const sat = clamp01(s);
    const val = clamp01(v);
    const c = val * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = val - c;
    const sector = Math.floor(hue / 60);
    const [r, g, b] = [
      [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
    ][sector];
    return rgbToHex({ r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 });
  }

  function colourDistance(a, b) {
    if (!a || !b) return Infinity;
    const p = hexToRgb(a);
    const q = hexToRgb(b);
    return Math.abs(p.r - q.r) + Math.abs(p.g - q.g) + Math.abs(p.b - q.b);
  }

  /* ---------- espectro ---------- */

  // FFT radix-2 iterativa in-place (re/im de igual largo, potencia de 2).
  function fft(re, im) {
    const n = re.length;
    if (n < 2 || (n & (n - 1)) !== 0 || im.length !== n) {
      throw new Error('fft: length must be a power of two');
    }
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wr = Math.cos(ang);
      const wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1;
        let ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
          const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k + len / 2] = re[i + k] - ar;
          im[i + k + len / 2] = im[i + k] - ai;
          re[i + k] += ar;
          im[i + k] += ai;
          const nr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = nr;
        }
      }
    }
  }

  // Amplitud por bin (0..size/2-1) con ventana de Hann, normalizada para que
  // un seno de amplitud A (muestras en -1..1) dé ~A en su bin.
  function fftMagnitudes(samples, size = FFT_SIZE) {
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    const len = Math.min(size, samples ? samples.length : 0);
    for (let i = 0; i < len; i++) {
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1));
      re[i] = (Number(samples[i]) || 0) * w;
    }
    fft(re, im);
    const out = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) out[i] = Math.hypot(re[i], im[i]) * 4 / size;
    return out;
  }

  // Bordes [lo, hi) en bins de nBands bandas con espaciado logarítmico entre
  // fMin y fMax. Cada banda tiene al menos 1 bin y no se solapan; el bin 0 (DC)
  // nunca entra.
  function logBandEdges(nBands, nBins, sampleRate = SAMPLE_RATE, fMin = BAND_MIN_HZ, fMax = BAND_MAX_HZ) {
    const n = Math.max(1, Math.floor(nBands) || 1);
    const bins = Math.max(n + 1, Math.floor(nBins) || 0);
    const binHz = sampleRate / (2 * bins);
    const lo = Math.max(1e-6, fMin);
    const hi = Math.max(lo * 1.0001, Math.min(fMax, sampleRate / 2));
    const edges = [];
    let prev = 1;
    for (let k = 0; k < n; k++) {
      const fHi = lo * Math.pow(hi / lo, (k + 1) / n);
      const maxHi = bins - (n - 1 - k); // deja al menos 1 bin a cada banda restante
      let end = Math.round(fHi / binHz);
      end = Math.min(maxHi, Math.max(prev + 1, end));
      const start = k === 0 ? Math.max(1, Math.min(end - 1, Math.round(lo / binHz))) : prev;
      edges.push([start, end]);
      prev = end;
    }
    return edges;
  }

  // Amplitud de cada banda = máximo de sus bins (las bandas agudas son anchas y
  // un promedio diluiría los tonos).
  function bandAmplitudes(mags, edges) {
    return edges.map(([lo, hi]) => {
      let peak = 0;
      for (let i = lo; i < hi && i < mags.length; i++) if (mags[i] > peak) peak = mags[i];
      return peak;
    });
  }

  /* ---------- dinámica ---------- */

  function normalizeSensitivity(value) {
    let n = Number(value);
    if (!Number.isFinite(n)) return 1;
    if (n > 10) n /= 100; // porcentaje (50..200) desde la UI
    return Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, n));
  }

  // Control automático de ganancia por banda: cada banda se mide contra su
  // propio máximo reciente (que cae despacio), con un piso para que el silencio
  // o el ruido no se amplifiquen a pleno.
  function applyAgc(prevMax, amps, { decay = 0.995, floor = 0.02, sensitivity = 1 } = {}) {
    const sens = normalizeSensitivity(sensitivity);
    const max = amps.map((a, i) => Math.max(Number(a) || 0, (prevMax && prevMax[i] || 0) * decay, floor));
    const levels = amps.map((a, i) => clamp01((Number(a) || 0) / max[i] * sens));
    return { max, levels };
  }

  // Ataque rápido, caída lenta (evita parpadeo y escrituras inútiles).
  function smoothLevels(prev, next, { attack = 0.7, decay = 0.3 } = {}) {
    return next.map((v, i) => {
      const p = prev && Number.isFinite(prev[i]) ? prev[i] : 0;
      const target = clamp01(v);
      return clamp01(target > p ? p + (target - p) * attack : p - (p - target) * decay);
    });
  }

  // Retención de pico: el máximo se mantiene holdFrames fotogramas y luego cae
  // `fall` por fotograma hasta alcanzar el nivel actual.
  function peakHold(state, levels, { holdFrames = 3, fall = 0.08 } = {}) {
    const peaks = [];
    const ages = [];
    const out = levels.map((v, i) => {
      const level = clamp01(v);
      const prevPeak = state && Number.isFinite(state.peaks?.[i]) ? state.peaks[i] : 0;
      const prevAge = state && Number.isFinite(state.ages?.[i]) ? state.ages[i] : 0;
      let peak;
      let age;
      if (level >= prevPeak) {
        peak = level;
        age = 0;
      } else if (prevAge < holdFrames) {
        peak = prevPeak;
        age = prevAge + 1;
      } else {
        peak = Math.max(level, prevPeak - fall);
        age = prevAge + 1;
      }
      peaks.push(peak);
      ages.push(age);
      return peak;
    });
    return { state: { peaks, ages }, out };
  }

  function quantize(level, steps = 5) {
    return Math.round(clamp01(level) * steps) / steps;
  }

  // Detección de golpe (beat) por energía de graves contra su media móvil.
  function detectBeat(state, energy, nowMs, { ratio = 1.4, minEnergy = 0.08, refractoryMs = 250, alpha = 0.1 } = {}) {
    const e = Math.max(0, Number(energy) || 0);
    const avg = state && Number.isFinite(state.avg) ? state.avg : e;
    const last = state && Number.isFinite(state.lastBeat) ? state.lastBeat : -Infinity;
    const beat = e >= minEnergy && e > avg * ratio && (nowMs - last) >= refractoryMs;
    return {
      beat,
      state: { avg: avg + (e - avg) * alpha, lastBeat: beat ? nowMs : last },
    };
  }

  // Fase del arcoíris en grados: deriva lenta con el tiempo + empujón por golpe.
  function advancePhase(phase, dtMs, beat, { degPerSec = 6, kickDeg = 24 } = {}) {
    const dt = Math.max(0, Math.min(2000, Number(dtMs) || 0));
    const next = (Number(phase) || 0) + degPerSec * dt / 1000 + (beat ? kickDeg : 0);
    return ((next % 360) + 360) % 360;
  }

  function rainbowHues(n, phase = 0) {
    const count = Math.max(1, Math.floor(n) || 1);
    return Array.from({ length: count }, (_, i) => (((Number(phase) || 0) + 360 * i / count) % 360 + 360) % 360);
  }

  function quantizeHue(h, step = 15) {
    return (Math.round((((Number(h) || 0) % 360) + 360) % 360 / step) * step) % 360;
  }

  /* ---------- fotogramas ---------- */

  // Nunca 'off' en silencio: el teclado se vería apagado/roto (igual que antes).
  function brightnessForLevel(level) {
    const l = clamp01(level);
    return l < 0.05 ? 'low' : (l < 0.15 ? 'med' : 'high');
  }

  // Modo música de siempre (1 zona, color base).
  function singleZoneFrame(level, baseColour) {
    const l = clamp01(level);
    return {
      colour: brighten(baseColour || 'ff5500', Math.min(1, Math.round(l * 5) / 5 * 1.4)),
      brightness: brightnessForLevel(l),
    };
  }

  // Color de una zona con color base: atenuado en niveles bajos (nunca negro)
  // y aclarado hacia blanco en los altos. 6 niveles para limitar escrituras.
  function zoneBaseColour(baseColour, level) {
    const q = quantize(level);
    if (q <= 0.4) return dim(baseColour || 'ff5500', 0.35 + q * 1.625);
    return brighten(baseColour || 'ff5500', (q - 0.4) / 0.6 * 0.84);
  }

  function zoneColours({ levels, baseColour, rainbow = false, phase = 0 }) {
    const list = Array.isArray(levels) && levels.length ? levels : [0];
    if (!rainbow) return list.map((l) => zoneBaseColour(baseColour, l));
    const hues = rainbowHues(list.length, phase);
    return list.map((l, i) => hsvToHex(quantizeHue(hues[i]), 1, 0.35 + 0.65 * quantize(l)));
  }

  // Siguiente zona a escribir: la que más se aleja de lo último escrito
  // (empate: la de más a la izquierda). -1 si todas están al día.
  function pickZoneWrite(desired, written) {
    let best = -1;
    let bestDist = 0;
    for (let i = 0; i < desired.length; i++) {
      if (desired[i] === (written ? written[i] : undefined)) continue;
      const d = colourDistance(desired[i], written ? written[i] : null);
      if (d > bestDist) {
        best = i;
        bestDist = d;
      }
    }
    return best;
  }

  /* ---------- opciones / soporte ---------- */

  // Solo zonas Key1..Key4 ("1".."4") que el backend descubrió; nada más llega
  // a `asusctl --zone`.
  function sanitizeZoneIds(ids) {
    if (!Array.isArray(ids)) return [];
    const out = [];
    for (const id of ids) {
      const s = String(id);
      if (/^[1-4]$/.test(s) && !out.includes(s)) out.push(s);
      if (out.length >= MAX_ZONES) break;
    }
    return out;
  }

  function normalizeMusicOptions(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      zones: src.zones === true,
      rainbow: src.rainbow === true,
      sensitivity: normalizeSensitivity(src.sensitivity ?? 1),
    };
  }

  const ZONE_REASON_KEYS = {
    zones_unknown: 'aura.zones_reason_unknown',
    zone_flag_missing: 'aura.zones_reason_flag',
    single_zone: 'aura.zones_reason_single',
  };

  // Vista del soporte de zonas a partir de snapshot.music.zones del backend.
  function zoneView(info) {
    const ids = sanitizeZoneIds(info?.ids);
    if (info?.supported === true && ids.length >= 2) {
      return { supported: true, count: ids.length, ids, reasonKey: null };
    }
    return {
      supported: false,
      count: 1,
      ids: [],
      reasonKey: ZONE_REASON_KEYS[info?.reason_code] || 'aura.zones_reason_unknown',
    };
  }

  // Celdas de la vista previa (colores a nivel pleno): N si las zonas están
  // activas y soportadas, si no 1.
  function previewCells({ view, zonesOn, rainbow, baseColour, phase = 0 }) {
    const count = zonesOn && view?.supported ? view.count : 1;
    const levels = Array.from({ length: count }, () => 1);
    if (rainbow) return zoneColours({ levels, rainbow: true, phase });
    return levels.map(() => String(baseColour || 'ff5500').replace('#', '').toLowerCase());
  }

  const api = {
    SAMPLE_RATE, FFT_SIZE, BAND_MIN_HZ, BAND_MAX_HZ, SENSITIVITY_MIN, SENSITIVITY_MAX, MAX_ZONES,
    clamp01, hexToRgb, rgbToHex, brighten, dim, hsvToHex, colourDistance,
    fft, fftMagnitudes, logBandEdges, bandAmplitudes,
    normalizeSensitivity, applyAgc, smoothLevels, peakHold, quantize, detectBeat, advancePhase,
    rainbowHues, quantizeHue, brightnessForLevel, singleZoneFrame, zoneBaseColour, zoneColours,
    pickZoneWrite, sanitizeZoneIds, normalizeMusicOptions, zoneView, previewCells,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogAuraZones = api;
})(typeof window !== 'undefined' ? window : null);
