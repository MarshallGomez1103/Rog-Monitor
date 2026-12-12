'use strict';
// Motor del modo música con escritores FALSOS: comprueba cadencia, una zona por
// tanda, fallback a 1 zona y que el modo de siempre (1 zona, sin arcoíris) no
// cambió. Nada toca hardware.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMusicEngine, readPcm, MIN_GAP_MS } = require('../aura-music');
const Z = require('../renderer/aura-zones-model');
const { brighten } = require('../aura-color');

function pcm(fn, n = 2048) {
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(fn(i) * 32767))), i * 2);
  return buf;
}
const tone = (freq, amp = 0.8) => pcm((i) => amp * Math.sin(2 * Math.PI * freq * i / 22050));
const silence = () => pcm(() => 0);

function harness({ options = {}, zoneIds = [], brightnessOk = true, colourResult = { ok: true } } = {}) {
  let clock = 1000;
  const writes = [];
  let disabled = 0;
  let resolveColour = null;
  let holdColour = false;
  const engine = createMusicEngine({
    baseState: { colour: 'ff0000', effect: 'static' },
    options,
    zoneIds,
    now: () => clock,
    writeBrightness: async (b) => { writes.push(['b', b]); return brightnessOk; },
    writeColour: (w) => {
      writes.push(['c', w.zone, w.colour, w.brightness]);
      if (holdColour) return new Promise((r) => { resolveColour = () => r(colourResult); });
      return Promise.resolve(typeof colourResult === 'function' ? colourResult(w) : colourResult);
    },
    onZonesDisabled: () => { disabled += 1; },
  });
  return {
    engine,
    writes,
    tick(ms) { clock += ms; },
    get disabled() { return disabled; },
    hold() { holdColour = true; },
    release() { holdColour = false; if (resolveColour) resolveColour(); },
  };
}

test('readPcm: pico absoluto y muestras normalizadas, ignora el byte impar', () => {
  const buf = Buffer.alloc(7);
  buf.writeInt16LE(16384, 0);
  buf.writeInt16LE(-32768, 2);
  buf.writeInt16LE(0, 4);
  const { samples, peak } = readPcm(buf, 2);
  assert.equal(peak, 1);
  assert.deepEqual(Array.from(samples), [0.5, -1]);
  assert.equal(MIN_GAP_MS, 90);
});

test('1 zona sin arcoíris = modo música de siempre (mismo color y brillo)', async () => {
  const h = harness();
  await h.engine.feed(tone(440, 0.62));
  const level = 0.62; // pico del seno (lejos de un borde de cuantización)
  const [b, c] = h.writes;
  assert.equal(b[0], 'b');
  assert.equal(b[1], 'high');
  assert.equal(c[0], 'c');
  assert.equal(c[1], null, 'sin --zone');
  assert.equal(c[2], brighten('ff0000', Math.min(1, Math.round(level * 5) / 5 * 1.4)));
  assert.deepEqual(h.engine.zoneIds, []);
});

test('cadencia: nunca dos tandas en vuelo ni a menos de 90 ms', async () => {
  const h = harness();
  h.hold();
  const first = h.engine.feed(tone(440));
  assert.ok(first);
  h.tick(500);
  assert.equal(h.engine.feed(silence()), null, 'escritura aún en vuelo');
  h.release();
  await first;
  const second = h.engine.feed(silence());
  assert.ok(second, 'ya pasaron > 90 ms desde el inicio de la tanda anterior');
  await second;
  h.tick(10);
  assert.equal(h.engine.feed(tone(440)), null, 'menos de 90 ms desde la última tanda');
  h.tick(MIN_GAP_MS);
  const third = h.engine.feed(tone(440));
  assert.ok(third);
  await third;
  // cada tanda: como mucho 1 brillo + 1 color
  assert.deepEqual(h.writes.map((w) => w[0]), ['b', 'c', 'b', 'c', 'b', 'c']);
});

test('nada que escribir si el fotograma no cambió', async () => {
  const h = harness();
  await h.engine.feed(silence());
  const n = h.writes.length;
  h.tick(200);
  assert.equal(await h.engine.feed(silence()), undefined);
  assert.equal(h.writes.length, n);
});

test('zonas: una zona por tanda, solo ids saneados y bandas a su zona', async () => {
  const h = harness({ options: { zones: true }, zoneIds: ['1', '2', '3', '4', '9', 'Key1'] });
  assert.deepEqual(h.engine.zoneIds, ['1', '2', '3', '4']);
  const seen = new Set();
  for (let i = 0; i < 6; i++) {
    const before = h.writes.length;
    const p = h.engine.feed(tone(90));
    if (p) await p;
    // por tanda, como mucho un color (y como mucho un brillo)
    const batch = h.writes.slice(before);
    assert.ok(batch.filter((w) => w[0] === 'c').length <= 1);
    assert.ok(batch.filter((w) => w[0] === 'b').length <= 1);
    h.tick(MIN_GAP_MS);
  }
  h.writes.filter((w) => w[0] === 'c').forEach((w) => seen.add(w[1]));
  assert.deepEqual([...seen].sort(), ['1', '2', '3', '4']);
  // un grave deja la zona 1 (izquierda) más brillante que la 4
  const written = h.engine.state.written;
  const sum = (hex) => { const c = Z.hexToRgb(hex); return c.r + c.g + c.b; };
  assert.ok(sum(written[0]) > sum(written[3]), `${written[0]} vs ${written[3]}`);
});

test('fallback a 1 zona: opción apagada, menos de 2 zonas o ids inválidos', () => {
  assert.deepEqual(harness({ options: { zones: false }, zoneIds: ['1', '2'] }).engine.zoneIds, []);
  assert.deepEqual(harness({ options: { zones: true }, zoneIds: ['1'] }).engine.zoneIds, []);
  assert.deepEqual(harness({ options: { zones: true }, zoneIds: ['Key1', 'Key2'] }).engine.zoneIds, []);
  assert.deepEqual(harness({ options: { zones: true } }).engine.zoneIds, []);
});

test('si el teclado rechaza --zone, vuelve a 1 zona y no reintenta zonas', async () => {
  const h = harness({ options: { zones: true }, zoneIds: ['1', '2'], colourResult: (w) => (w.zone ? { ok: false, zoneFailed: true } : { ok: true }) });
  await h.engine.feed(tone(90));
  assert.equal(h.disabled, 1);
  assert.deepEqual(h.engine.zoneIds, []);
  h.tick(MIN_GAP_MS);
  await h.engine.feed(tone(90));
  const zoned = h.writes.filter((w) => w[0] === 'c' && w[1] !== null);
  assert.equal(zoned.length, 1, 'solo el intento original llevó --zone');
  assert.equal(h.writes.filter((w) => w[0] === 'c').pop()[1], null);
});

test('un fallo de color sin zona no apaga nada ni marca la zona como escrita', async () => {
  const h = harness({ options: { zones: true }, zoneIds: ['1', '2'], colourResult: { ok: false } });
  await h.engine.feed(tone(90));
  assert.equal(h.disabled, 0);
  assert.deepEqual(h.engine.zoneIds, ['1', '2']);
  assert.deepEqual(h.engine.state.written, []);
  const h2 = harness({ colourResult: null });
  await h2.engine.feed(tone(90));
  assert.deepEqual(h2.engine.state.written, []);
});

test('brillo fallido (sin D-Bus) se reintenta luego, sin bloquear el color', async () => {
  const h = harness({ brightnessOk: false });
  await h.engine.feed(tone(440));
  assert.equal(h.engine.state.lastBrightness, 'high', 'el apply de color fija el brillo');
  const h2 = harness({ brightnessOk: false, colourResult: { ok: false } });
  await h2.engine.feed(tone(440));
  assert.equal(h2.engine.state.lastBrightness, null);
});

test('arcoíris con zonas: tonos repartidos que derivan con el tiempo', async () => {
  const h = harness({ options: { zones: true, rainbow: true }, zoneIds: ['1', '2', '3', '4'] });
  const f1 = h.engine.computeFrame(new Float64Array(2048).fill(0), 0, 0);
  assert.equal(f1.colours.length, 4);
  assert.equal(new Set(f1.colours).size, 4, 'un tono por zona');
  const f2 = h.engine.computeFrame(new Float64Array(2048).fill(0), 0, 10000);
  assert.ok(h.engine.state.phase > 0);
  assert.notDeepEqual(f2.colours, f1.colours);
});

test('arcoíris con 1 zona: la zona rota de tono, el brillo sigue al pico', () => {
  const h = harness({ options: { rainbow: true, sensitivity: 100 } });
  const quiet = h.engine.computeFrame(new Float64Array(2048), 0, 0);
  assert.equal(quiet.brightness, 'low');
  assert.equal(quiet.colours.length, 1);
  const samples = Float64Array.from({ length: 2048 }, (_, i) => 0.9 * Math.sin(2 * Math.PI * 80 * i / 22050));
  const loud = h.engine.computeFrame(samples, 0.9, 5000);
  assert.equal(loud.brightness, 'high');
  assert.notEqual(loud.colours[0], quiet.colours[0]);
  assert.equal(h.engine.options.rainbow, true);
});

test('sensibilidad escala el nivel de 1 zona', () => {
  const low = harness({ options: { sensitivity: 50 } }).engine.computeFrame(new Float64Array(2048), 0.2, 0);
  const high = harness({ options: { sensitivity: 200 } }).engine.computeFrame(new Float64Array(2048), 0.2, 0);
  assert.equal(low.colours[0], Z.singleZoneFrame(0.1, 'ff0000').colour);
  assert.equal(high.colours[0], Z.singleZoneFrame(0.4, 'ff0000').colour);
});

test('opciones por defecto y estado base vacío', () => {
  const engine = createMusicEngine({ writeBrightness: async () => true, writeColour: async () => ({ ok: true }) });
  assert.deepEqual(engine.options, { zones: false, rainbow: false, sensitivity: 1 });
  const f = engine.computeFrame(new Float64Array(2048), 0, Date.now());
  assert.equal(f.colours[0], 'ff5500');
});
