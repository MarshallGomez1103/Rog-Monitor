'use strict';
// Music-mode engine with FAKE writers: checks the cadence, one zone per
// batch, the fallback to 1 zone and that the original mode (1 zone, no rainbow) has not
// changed. Nothing touches hardware.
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

test('readPcm: absolute peak and normalized samples, ignores the odd byte', () => {
  const buf = Buffer.alloc(7);
  buf.writeInt16LE(16384, 0);
  buf.writeInt16LE(-32768, 2);
  buf.writeInt16LE(0, 4);
  const { samples, peak } = readPcm(buf, 2);
  assert.equal(peak, 1);
  assert.deepEqual(Array.from(samples), [0.5, -1]);
  assert.equal(MIN_GAP_MS, 90);
});

test('1 zone without rainbow = the original music mode (same colour and brightness)', async () => {
  const h = harness();
  await h.engine.feed(tone(440, 0.62));
  const level = 0.62; // peak of the sine (far from a quantization edge)
  const [b, c] = h.writes;
  assert.equal(b[0], 'b');
  assert.equal(b[1], 'high');
  assert.equal(c[0], 'c');
  assert.equal(c[1], null, 'no --zone');
  assert.equal(c[2], brighten('ff0000', Math.min(1, Math.round(level * 5) / 5 * 1.4)));
  assert.deepEqual(h.engine.zoneIds, []);
});

test('cadence: never two batches in flight nor less than 90 ms apart', async () => {
  const h = harness();
  h.hold();
  const first = h.engine.feed(tone(440));
  assert.ok(first);
  h.tick(500);
  assert.equal(h.engine.feed(silence()), null, 'write still in flight');
  h.release();
  await first;
  const second = h.engine.feed(silence());
  assert.ok(second, 'more than 90 ms have passed since the start of the previous batch');
  await second;
  h.tick(10);
  assert.equal(h.engine.feed(tone(440)), null, 'less than 90 ms since the last batch');
  h.tick(MIN_GAP_MS);
  const third = h.engine.feed(tone(440));
  assert.ok(third);
  await third;
  // each batch: at most 1 brightness + 1 colour
  assert.deepEqual(h.writes.map((w) => w[0]), ['b', 'c', 'b', 'c', 'b', 'c']);
});

test('nothing to write if the frame did not change', async () => {
  const h = harness();
  await h.engine.feed(silence());
  const n = h.writes.length;
  h.tick(200);
  assert.equal(await h.engine.feed(silence()), undefined);
  assert.equal(h.writes.length, n);
});

test('zones: one zone per batch, only sanitized ids and bands to their zone', async () => {
  const h = harness({ options: { zones: true }, zoneIds: ['1', '2', '3', '4', '9', 'Key1'] });
  assert.deepEqual(h.engine.zoneIds, ['1', '2', '3', '4']);
  const seen = new Set();
  for (let i = 0; i < 6; i++) {
    const before = h.writes.length;
    const p = h.engine.feed(tone(90));
    if (p) await p;
    // per batch, at most one colour (and at most one brightness)
    const batch = h.writes.slice(before);
    assert.ok(batch.filter((w) => w[0] === 'c').length <= 1);
    assert.ok(batch.filter((w) => w[0] === 'b').length <= 1);
    h.tick(MIN_GAP_MS);
  }
  h.writes.filter((w) => w[0] === 'c').forEach((w) => seen.add(w[1]));
  assert.deepEqual([...seen].sort(), ['1', '2', '3', '4']);
  // a bass tone leaves zone 1 (left) brighter than zone 4
  const written = h.engine.state.written;
  const sum = (hex) => { const c = Z.hexToRgb(hex); return c.r + c.g + c.b; };
  assert.ok(sum(written[0]) > sum(written[3]), `${written[0]} vs ${written[3]}`);
});

test('fallback to 1 zone: option off, fewer than 2 zones or invalid ids', () => {
  assert.deepEqual(harness({ options: { zones: false }, zoneIds: ['1', '2'] }).engine.zoneIds, []);
  assert.deepEqual(harness({ options: { zones: true }, zoneIds: ['1'] }).engine.zoneIds, []);
  assert.deepEqual(harness({ options: { zones: true }, zoneIds: ['Key1', 'Key2'] }).engine.zoneIds, []);
  assert.deepEqual(harness({ options: { zones: true } }).engine.zoneIds, []);
});

test('if the keyboard rejects --zone, it goes back to 1 zone and does not retry zones', async () => {
  const h = harness({ options: { zones: true }, zoneIds: ['1', '2'], colourResult: (w) => (w.zone ? { ok: false, zoneFailed: true } : { ok: true }) });
  await h.engine.feed(tone(90));
  assert.equal(h.disabled, 1);
  assert.deepEqual(h.engine.zoneIds, []);
  h.tick(MIN_GAP_MS);
  await h.engine.feed(tone(90));
  const zoned = h.writes.filter((w) => w[0] === 'c' && w[1] !== null);
  assert.equal(zoned.length, 1, 'only the original attempt carried --zone');
  assert.equal(h.writes.filter((w) => w[0] === 'c').pop()[1], null);
});

test('a colour failure without a zone switches nothing off and does not mark the zone as written', async () => {
  const h = harness({ options: { zones: true }, zoneIds: ['1', '2'], colourResult: { ok: false } });
  await h.engine.feed(tone(90));
  assert.equal(h.disabled, 0);
  assert.deepEqual(h.engine.zoneIds, ['1', '2']);
  assert.deepEqual(h.engine.state.written, []);
  const h2 = harness({ colourResult: null });
  await h2.engine.feed(tone(90));
  assert.deepEqual(h2.engine.state.written, []);
});

test('failed brightness (no D-Bus) is retried later, without blocking the colour', async () => {
  const h = harness({ brightnessOk: false });
  await h.engine.feed(tone(440));
  assert.equal(h.engine.state.lastBrightness, 'high', 'the colour apply sets the brightness');
  const h2 = harness({ brightnessOk: false, colourResult: { ok: false } });
  await h2.engine.feed(tone(440));
  assert.equal(h2.engine.state.lastBrightness, null);
});

test('rainbow with zones: spread hues that drift over time', async () => {
  const h = harness({ options: { zones: true, rainbow: true }, zoneIds: ['1', '2', '3', '4'] });
  const f1 = h.engine.computeFrame(new Float64Array(2048).fill(0), 0, 0);
  assert.equal(f1.colours.length, 4);
  assert.equal(new Set(f1.colours).size, 4, 'one hue per zone');
  const f2 = h.engine.computeFrame(new Float64Array(2048).fill(0), 0, 10000);
  assert.ok(h.engine.state.phase > 0);
  assert.notDeepEqual(f2.colours, f1.colours);
});

test('rainbow with 1 zone: the zone rotates its hue, brightness follows the peak', () => {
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

test('sensitivity scales the 1-zone level', () => {
  const low = harness({ options: { sensitivity: 50 } }).engine.computeFrame(new Float64Array(2048), 0.2, 0);
  const high = harness({ options: { sensitivity: 200 } }).engine.computeFrame(new Float64Array(2048), 0.2, 0);
  assert.equal(low.colours[0], Z.singleZoneFrame(0.1, 'ff0000').colour);
  assert.equal(high.colours[0], Z.singleZoneFrame(0.4, 'ff0000').colour);
});

test('default options and empty base state', () => {
  const engine = createMusicEngine({ writeBrightness: async () => true, writeColour: async () => ({ ok: true }) });
  assert.deepEqual(engine.options, { zones: false, rainbow: false, sensitivity: 1, band: 'peak' });
  const f = engine.computeFrame(new Float64Array(2048), 0, Date.now());
  assert.equal(f.colours[0], 'ff5500');
});

test('band mode: a 120 BPM kick pulses the brightness and reports band and tempo', async () => {
  let clock = 1000;
  const writes = [];
  const statuses = [];
  const engine = createMusicEngine({
    baseState: { colour: 'ff0000', effect: 'static' },
    options: { band: 'auto' },
    now: () => clock,
    writeBrightness: async (b) => { writes.push(b); return true; },
    writeColour: async () => ({ ok: true }),
    onStatus: (s) => statuses.push(s),
  });
  assert.equal(engine.options.band, 'auto');
  const sr = 22050;
  const total = sr * 16;
  const sig = new Float64Array(total);
  for (let t = 0; t < 16; t += 0.5) {
    const at = Math.round(t * sr);
    for (let i = 0; i < sr * 0.12 && at + i < total; i++) sig[at + i] += 0.8 * Math.sin(2 * Math.PI * 60 * i / sr) * Math.exp(-i / (sr * 0.03));
  }
  for (let i = 0; i < total; i += 2048) {
    const p = engine.feed(pcm((k) => sig[i + k] || 0));
    if (p) await p;
    clock += 93;
  }
  const last = statuses[statuses.length - 1];
  assert.equal(last.choice, 'auto');
  assert.equal(last.clear, true);
  assert.ok(Math.abs(last.bpm - 120) <= 2, `bpm ${last.bpm}`);
  const tail = writes.slice(-30);
  assert.ok(tail.includes('high') && tail.includes('low'), `brightness ${tail.join(',')}`);
  // Statuses are sent on change only, never once per block.
  assert.ok(statuses.length < 20, `${statuses.length} statuses`);
});

test('band "peak" (or none) keeps the original engine: no tracker, no status', async () => {
  const statuses = [];
  const engine = createMusicEngine({
    options: { band: 'peak' },
    writeBrightness: async () => true,
    writeColour: async () => ({ ok: true }),
    onStatus: (s) => statuses.push(s),
  });
  await engine.feed(tone(440, 0.62));
  assert.equal(statuses.length, 0);
});

test('onFrame gets every frame, even while a write is in flight, and its errors are ignored', async () => {
  let clock = 1000;
  const frames = [];
  let release = null;
  const engine = createMusicEngine({
    baseState: { colour: 'ff0000', effect: 'static' },
    options: { band: 'peak' },
    now: () => clock,
    writeBrightness: async () => true,
    writeColour: () => new Promise((r) => { release = () => r({ ok: true }); }),
    onFrame: (f) => { frames.push(f); if (frames.length === 2) throw new Error('boom'); },
  });
  const first = engine.feed(tone(440));
  clock += 10;
  assert.equal(engine.feed(tone(440)), null);   // keyboard busy: no write …
  clock += 10;
  engine.feed(silence());
  assert.equal(frames.length, 3);                // … but every frame went out
  assert.ok(frames.every((f) => Array.isArray(f.colours) && typeof f.brightness === 'string'));
  await new Promise((r) => setImmediate(r));    // brightness written, colour now pending
  release();
  await first;
});

function kickSignal(seconds, bpm = 120) {
  const sr = 22050;
  const total = sr * seconds;
  const sig = new Float64Array(total);
  for (let t = 0; t < seconds; t += 60 / bpm) {
    const at = Math.round(t * sr);
    for (let i = 0; i < sr * 0.12 && at + i < total; i++) sig[at + i] += 0.8 * Math.sin(2 * Math.PI * 60 * i / sr) * Math.exp(-i / (sr * 0.03));
  }
  return sig;
}

test('beat mode: the brightness never waits behind a slow colour write', async () => {
  let clock = 1000;
  const bright = [];
  const colours = [];
  const engine = createMusicEngine({
    baseState: { colour: 'ff0000' },
    options: { band: 'kick', rainbow: true },
    now: () => clock,
    writeBrightness: async (b) => { bright.push([clock, b]); return true; },
    // a colour write that never finishes (asusctl can take about a second)
    writeColour: (w) => { colours.push(w.colour); return new Promise(() => {}); },
  });
  const sig = kickSignal(12);
  const step = engine.blockBytes / 2;
  for (let i = 0; i < sig.length; i += step) {
    engine.feed(pcm((k) => sig[i + k] || 0, step));
    await new Promise((r) => setImmediate(r));
    clock += step / 22050 * 1000;
  }
  assert.equal(colours.length, 1, 'one colour write in flight at most');
  const late = bright.filter(([t]) => t > 9000).map(([, b]) => b);
  assert.ok(late.includes('high') && late.includes('low'), `brightness kept pulsing: ${late.join(',')}`);
});

test('beat mode with one zone and no rainbow: only the brightness pulses, the colour stays', async () => {
  let clock = 1000;
  const colours = [];
  const engine = createMusicEngine({
    baseState: { colour: '00ff88' },
    options: { band: 'auto' },
    now: () => clock,
    writeBrightness: async () => true,
    writeColour: async (w) => { colours.push(w.colour); return { ok: true }; },
  });
  assert.equal(engine.blockBytes, 1024 * 2);
  const sig = kickSignal(10);
  for (let i = 0; i < sig.length; i += 1024) {
    const p = engine.feed(pcm((k) => sig[i + k] || 0, 1024));
    if (p) await p;
    clock += 46;
  }
  assert.deepEqual([...new Set(colours)], ['00ff88']);
});

test('block size: long blocks for the classic mode and for zones', () => {
  const opts = { writeBrightness: async () => true, writeColour: async () => ({ ok: true }) };
  assert.equal(createMusicEngine({ ...opts, options: { band: 'peak' } }).blockBytes, 4096);
  assert.equal(createMusicEngine({ ...opts, options: { band: 'auto', zones: true }, zoneIds: ['1', '2'] }).blockBytes, 4096);
  assert.equal(createMusicEngine({ ...opts, options: { band: 'auto' } }).blockBytes, 2048);
});
