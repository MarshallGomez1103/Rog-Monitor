'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Z = require('../renderer/aura-zones-model');
const { brighten: legacyBrighten } = require('../aura-color');

function sine(freq, amp = 1, n = Z.FFT_SIZE, rate = Z.SAMPLE_RATE) {
  return Float64Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * freq * i / rate));
}

test('colours: hex, hsv, dim and the brighten mix identical to aura-color', () => {
  assert.deepEqual(Z.hexToRgb('#0a0B0c'), { r: 10, g: 11, b: 12 });
  assert.deepEqual(Z.hexToRgb(null), { r: 255, g: 85, b: 0 });
  assert.deepEqual(Z.hexToRgb('zz'), { r: 0, g: 0, b: 0 });
  assert.equal(Z.rgbToHex({ r: -3, g: 300, b: 15.6 }), '00ff10');
  for (const [hex, f] of [['ff5500', 0], ['000000', 1], ['123456', 0.4], ['ffffff', 0.5]]) {
    assert.equal(Z.brighten(hex, f), legacyBrighten(hex, f));
  }
  assert.equal(Z.dim('ff8000', 0.5), '804000');
  assert.equal(Z.dim('ff8000', 7), 'ff8000');
  assert.equal(Z.hsvToHex(0, 1, 1), 'ff0000');
  assert.equal(Z.hsvToHex(120, 1, 1), '00ff00');
  assert.equal(Z.hsvToHex(240, 1, 1), '0000ff');
  assert.equal(Z.hsvToHex(-120, 1, 1), '0000ff');
  assert.equal(Z.hsvToHex(420, 1, 0.5), '808000');
  assert.equal(Z.hsvToHex(300, 0, 1), 'ffffff');
  assert.equal(Z.hsvToHex(30, 1, 1), 'ff8000');
  assert.equal(Z.hsvToHex(180, 1, 1), '00ffff');
  assert.equal(Z.colourDistance('000000', '010203'), 6);
  assert.equal(Z.colourDistance(null, '000000'), Infinity);
  assert.equal(Z.clamp01('x'), 0);
  assert.equal(Z.clamp01(-1), 0);
  assert.equal(Z.clamp01(2), 1);
});

test('fft: rejects lengths that are not a power of 2 and finds the bin of a sine', () => {
  assert.throws(() => Z.fft(new Float64Array(6), new Float64Array(6)), /power of two/);
  assert.throws(() => Z.fft(new Float64Array(8), new Float64Array(4)), /power of two/);
  assert.throws(() => Z.fft(new Float64Array(1), new Float64Array(1)), /power of two/);
  const binHz = Z.SAMPLE_RATE / Z.FFT_SIZE;
  const freq = 100 * binHz; // centred on bin 100
  const mags = Z.fftMagnitudes(sine(freq, 0.5));
  assert.equal(mags.length, Z.FFT_SIZE / 2);
  let best = 0;
  for (let i = 1; i < mags.length; i++) if (mags[i] > mags[best]) best = i;
  assert.equal(best, 100);
  assert.ok(Math.abs(mags[100] - 0.5) < 0.02, `amplitud ${mags[100]}`);
  // silence, empty or short input (zero-padded)
  assert.equal(Math.max(...Z.fftMagnitudes(new Float64Array(Z.FFT_SIZE))), 0);
  assert.equal(Math.max(...Z.fftMagnitudes(null, 64)), 0);
  assert.equal(Z.fftMagnitudes([1, 'x', 0.5], 8).length, 4);
});

test('logBandEdges: log, no overlaps, >= 1 bin per band and no DC', () => {
  for (const n of [1, 2, 4]) {
    const edges = Z.logBandEdges(n, Z.FFT_SIZE / 2);
    assert.equal(edges.length, n);
    let prev = edges[0][0];
    assert.ok(prev >= 1);
    for (const [lo, hi] of edges) {
      assert.ok(hi > lo, `${lo}..${hi}`);
      assert.equal(lo, prev);
      prev = hi;
    }
  }
  const four = Z.logBandEdges(4, Z.FFT_SIZE / 2);
  const widths = four.map(([lo, hi]) => hi - lo);
  for (let i = 1; i < widths.length; i++) assert.ok(widths[i] > widths[i - 1], 'higher bands are wider');
  const binHz = Z.SAMPLE_RATE / Z.FFT_SIZE;
  assert.ok(Math.abs(four[0][0] * binHz - Z.BAND_MIN_HZ) < binHz);
  assert.ok(Math.abs(four[3][1] * binHz - Z.BAND_MAX_HZ) < binHz);
  // few bins: each band keeps at least one
  const tight = Z.logBandEdges(4, 5);
  assert.deepEqual(tight.map(([lo, hi]) => hi - lo).every((w) => w >= 1), true);
  assert.equal(tight[3][1], 5);
  // odd inputs are sanitized
  assert.equal(Z.logBandEdges(0, 0).length, 1);
  assert.equal(Z.logBandEdges(2, 1024, 22050, 9000, 100).length, 2);
});

test('bandAmplitudes: a bass tone lands in band 0 and a treble tone in band 3', () => {
  const edges = Z.logBandEdges(4, Z.FFT_SIZE / 2);
  const low = Z.bandAmplitudes(Z.fftMagnitudes(sine(90, 0.8)), edges);
  const high = Z.bandAmplitudes(Z.fftMagnitudes(sine(5000, 0.8)), edges);
  assert.equal(low.indexOf(Math.max(...low)), 0);
  assert.equal(high.indexOf(Math.max(...high)), 3);
  assert.deepEqual(Z.bandAmplitudes([1, 2], [[0, 10]]), [2]);
});

test('sensitivity and AGC: percentage or factor, floor in silence, decay', () => {
  assert.equal(Z.normalizeSensitivity(150), 1.5);
  assert.equal(Z.normalizeSensitivity(1.2), 1.2);
  assert.equal(Z.normalizeSensitivity(0.1), Z.SENSITIVITY_MIN);
  assert.equal(Z.normalizeSensitivity(900), Z.SENSITIVITY_MAX);
  assert.equal(Z.normalizeSensitivity('nope'), 1);
  const first = Z.applyAgc(null, [0.5, 0, 0.001]);
  assert.deepEqual(first.levels, [1, 0, 0.05]);
  assert.deepEqual(first.max, [0.5, 0.02, 0.02]);
  const second = Z.applyAgc(first.max, [0.25, 0, 0.001], { decay: 0.5, sensitivity: 1 });
  assert.deepEqual(second.max, [0.25, 0.02, 0.02]);
  const quiet = Z.applyAgc([1, 1, 1], [0.25, 'x', 0.5], { decay: 1, sensitivity: 2 });
  assert.deepEqual(quiet.levels, [0.5, 0, 1]);
});

test('smoothLevels: fast attack, slow decay', () => {
  assert.deepEqual(Z.smoothLevels(null, [1, 0]), [0.7, 0]);
  const down = Z.smoothLevels([1, 0.5], [0, 2], { attack: 0.5, decay: 0.25 });
  assert.deepEqual(down, [0.75, 0.75]);
  assert.deepEqual(Z.smoothLevels([NaN], [0.5], { attack: 1 }), [0.5]);
});

test('peakHold: holds for holdFrames and then falls to the level', () => {
  let r = Z.peakHold(null, [1, 0.2], { holdFrames: 2, fall: 0.25 });
  assert.deepEqual(r.out, [1, 0.2]);
  r = Z.peakHold(r.state, [0, 0.4], { holdFrames: 2, fall: 0.25 });
  assert.deepEqual(r.out, [1, 0.4]);
  r = Z.peakHold(r.state, [0, 0], { holdFrames: 2, fall: 0.25 });
  assert.deepEqual(r.out, [1, 0.4]);
  r = Z.peakHold(r.state, [0, 0], { holdFrames: 2, fall: 0.25 });
  assert.deepEqual(r.out, [0.75, 0.4]);
  r = Z.peakHold(r.state, [0.6, 0], { holdFrames: 2, fall: 0.25 });
  assert.deepEqual(r.out, [0.6, 0.15000000000000002]);
  r = Z.peakHold({ peaks: [0.1], ages: [9] }, [0.05]);
  assert.deepEqual(r.out, [0.05]);
});

test('quantize, brightness and a 1-zone frame identical to the original music mode', () => {
  assert.equal(Z.quantize(0.33), 0.4);
  assert.equal(Z.quantize(2), 1);
  assert.equal(Z.quantize(0.26, 4), 0.25);
  assert.equal(Z.brightnessForLevel(0), 'low');
  assert.equal(Z.brightnessForLevel(0.1), 'med');
  assert.equal(Z.brightnessForLevel(0.9), 'high');
  for (const level of [0, 0.04, 0.1, 0.33, 0.7, 1, 3]) {
    const f = Z.singleZoneFrame(level, '3366ff');
    const l = Math.min(1, level);
    assert.equal(f.colour, legacyBrighten('3366ff', Math.min(1, Math.round(l * 5) / 5 * 1.4)));
    assert.equal(f.brightness, l < 0.05 ? 'low' : l < 0.15 ? 'med' : 'high');
  }
  assert.equal(Z.singleZoneFrame(0, null).colour, 'ff5500');
});

test('beat and rainbow phase', () => {
  let b = Z.detectBeat(null, 0.1, 0);
  assert.equal(b.beat, false); // the average starts at the energy itself
  b = Z.detectBeat({ avg: 0.1, lastBeat: -Infinity }, 0.5, 1000);
  assert.equal(b.beat, true);
  assert.equal(b.state.lastBeat, 1000);
  const again = Z.detectBeat(b.state, 0.9, 1100);
  assert.equal(again.beat, false, 'periodo refractario');
  assert.equal(Z.detectBeat({ avg: 0.01 }, 0.05, 5000).beat, false, 'below the minimum');
  assert.equal(Z.detectBeat(undefined, 'x', 0).state.avg, 0);
  assert.equal(Z.advancePhase(0, 1000, false), 6);
  assert.equal(Z.advancePhase(350, 0, true), 14);
  assert.equal(Z.advancePhase(10, 60000, false), 22, 'dt acotado a 2 s');
  assert.equal(Z.advancePhase('x', -5, false), 0);
  assert.deepEqual(Z.rainbowHues(4, 10), [10, 100, 190, 280]);
  assert.deepEqual(Z.rainbowHues(0, -30), [330]);
  assert.equal(Z.quantizeHue(359), 0);
  assert.equal(Z.quantizeHue(-8), 345);
  assert.equal(Z.quantizeHue(52, 20), 60);
});

test('zoneColours: base dimmed/lightened by level and rainbow spread', () => {
  assert.equal(Z.zoneBaseColour('ff0000', 0), Z.dim('ff0000', 0.35));
  assert.equal(Z.zoneBaseColour('ff0000', 0.4), 'ff0000');
  assert.equal(Z.zoneBaseColour('ff0000', 1), Z.brighten('ff0000', 0.84));
  assert.equal(Z.zoneBaseColour(null, 0.4), 'ff5500');
  const base = Z.zoneColours({ levels: [0, 1], baseColour: '00ff00' });
  assert.notEqual(base[0], base[1]);
  const rb = Z.zoneColours({ levels: [1, 1, 1, 1], rainbow: true, phase: 0 });
  assert.deepEqual(rb, ['ff0000', '80ff00', '00ffff', '8000ff']);
  const dark = Z.zoneColours({ levels: [0], rainbow: true, phase: 120 });
  assert.deepEqual(dark, [Z.hsvToHex(120, 1, 0.35)]);
  assert.equal(Z.zoneColours({ levels: [], baseColour: 'ff0000' }).length, 1);
  assert.equal(Z.zoneColours({ baseColour: 'ff0000' }).length, 1);
});

test('pickZoneWrite picks the zone most out of date, -1 if everything is up to date', () => {
  assert.equal(Z.pickZoneWrite(['000000', '111111'], []), 0);
  assert.equal(Z.pickZoneWrite(['000000', 'ffffff'], ['000000', '000000']), 1);
  assert.equal(Z.pickZoneWrite(['000000', 'ffffff'], ['000000', 'ffffff']), -1);
  assert.equal(Z.pickZoneWrite(['101010', 'ff0000'], ['000000', 'fe0000']), 0);
  assert.equal(Z.pickZoneWrite(['abcdef'], null), 0);
});

test('zones and options: only "1".."4", a view with reasons and fallback to 1 zone', () => {
  assert.deepEqual(Z.sanitizeZoneIds(['1', 2, '2', 'Key3', '--zone', '5', '0', '4', '3']), ['1', '2', '4', '3']);
  assert.deepEqual(Z.sanitizeZoneIds('1,2'), []);
  assert.deepEqual(Z.normalizeMusicOptions(null), { zones: false, rainbow: false, sensitivity: 1, band: 'peak' });
  assert.deepEqual(Z.normalizeMusicOptions({ zones: 'yes', rainbow: true, sensitivity: 200 }),
    { zones: false, rainbow: true, sensitivity: 2, band: 'peak' });
  assert.deepEqual(Z.zoneView({ supported: true, ids: ['1', '2', '3', '4'] }),
    { supported: true, count: 4, ids: ['1', '2', '3', '4'], reasonKey: null });
  assert.deepEqual(Z.zoneView({ supported: true, ids: ['1'] }).reasonKey, 'aura.zones_reason_unknown');
  assert.equal(Z.zoneView({ supported: false, reason_code: 'single_zone' }).reasonKey, 'aura.zones_reason_single');
  assert.equal(Z.zoneView({ reason_code: 'zone_flag_missing' }).reasonKey, 'aura.zones_reason_flag');
  assert.equal(Z.zoneView({ reason_code: 'zones_unknown' }).reasonKey, 'aura.zones_reason_unknown');
  assert.equal(Z.zoneView(undefined).count, 1);
});

test('previewCells: N cells only with supported and active zones', () => {
  const view = Z.zoneView({ supported: true, ids: ['1', '2', '3', '4'] });
  assert.deepEqual(Z.previewCells({ view, zonesOn: true, rainbow: false, baseColour: '#AA0000' }),
    ['aa0000', 'aa0000', 'aa0000', 'aa0000']);
  assert.deepEqual(Z.previewCells({ view, zonesOn: false, rainbow: false, baseColour: 'aa0000' }), ['aa0000']);
  assert.deepEqual(Z.previewCells({ view: Z.zoneView(null), zonesOn: true, rainbow: true }), ['ff0000']);
  assert.deepEqual(Z.previewCells({ view, zonesOn: true, rainbow: true }), ['ff0000', '80ff00', '00ffff', '8000ff']);
  assert.deepEqual(Z.previewCells({ view, zonesOn: false, rainbow: false }), ['ff5500']);
});
