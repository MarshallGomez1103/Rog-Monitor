'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTelemetryDecoder } = require('../telemetry-protocol');
const legacy = require('../../tests/fixtures/snapshot-v1.json');
const sample = (n = 0) => ({schema: 1, ts: 1700000000 + n, cpu: {usage: n}, series: {cpu_temp: [0, null, n]}});
const full = (data = sample(), seq = 0, stream = 'a') => ({schema: 2, type: 'snapshot', stream, seq, data});
const delta = (seq, series, data = {schema: 1, ts: 1700000000 + seq, cpu: {usage: seq}}) => ({schema: 2, type: 'delta', stream: 'a', seq, data, series});

test('schema1 legacy sin ts ni series nuevas sigue intacto', () => {
  const d = createTelemetryDecoder();
  assert.deepEqual(d.accept(legacy), legacy);
  assert.equal(d.accept({schema: 17}), null);
  assert.equal(d.accept({hello: 'legacy'}).hello, 'legacy');
});
test('timestamp cero es válido y fixture Python schema2 se reconstruye', () => {
  const d = createTelemetryDecoder();
  assert.equal(d.accept(full({...sample(), ts: 0})).ts, 0);
  const shared = createTelemetryDecoder();
  const messages = require('../../tests/fixtures/telemetry-v2.json');
  for (let i = 0; i < messages.length; i++) {
    const out = shared.accept(messages[i]);
    assert.equal(out.ts, 1700000000 + i);
    assert.equal(out.schema, 1);
    assert.deepEqual(out.series.cpu_temp, [[0, null], [0, null, 55], [null, 55, 0]][i]);
  }
});
test('snapshot + delta conserva null, cero y ventana; nunca muta salida anterior', () => {
  const d = createTelemetryDecoder(); const original = full();
  const a = d.accept(original);
  const b = d.accept(delta(1, {cpu_temp: {drop: 1, append: [0]}}));
  assert.deepEqual(b.series.cpu_temp, [null, 0, 0]);
  assert.equal(b.ts, 1700000001);
  assert.deepEqual(a, sample()); assert.deepEqual(original, full());
  b.series.cpu_temp[0] = 99;
  assert.deepEqual(d.accept(delta(2, {})).series.cpu_temp, [null, 0, 0]);
});
test('series añadidas, reemplazadas y eliminadas sin conservar fantasmas', () => {
  const d = createTelemetryDecoder(); d.accept(full());
  const out = d.accept(delta(1, {cpu_temp: {remove: true}, ram_gb: {replace: [5, null]}}));
  assert.deepEqual(out.series, {ram_gb: [5, null]});
});
test('gap, repetido y orden inverso invalidan hasta snapshot nuevo', () => {
  for (const bad of [0, 2, 19]) {
    const d = createTelemetryDecoder(); d.accept(full());
    assert.equal(d.accept(delta(bad, {})), null);
    assert.equal(d.accept(delta(1, {})), null);
    assert.deepEqual(d.accept(full(sample(30), 30)), sample(30));
  }
});
test('nuevo stream exige snapshot, snapshot viejo nunca retrocede el reloj', () => {
  const d = createTelemetryDecoder(); d.accept(full());
  assert.equal(d.accept({...delta(1, {}), stream: 'b'}), null);
  assert.deepEqual(d.accept(full(sample(), 0, 'b')), sample());
  assert.equal(d.accept(full(sample(), 0, 'b')), null);
  assert.deepEqual(d.accept(full(sample(), 0, 'c')), sample());
});
test('mensajes desconocidos se ignoran sin consumir secuencia; invalidate rompe sync', () => {
  const d = createTelemetryDecoder(); d.accept(full());
  assert.equal(d.accept({...full(), type: 'future'}), null);
  assert.equal(d.accept({schema: 99}), null);
  assert.ok(d.accept(delta(1, {})));
  d.invalidate(); assert.equal(d.accept(delta(2, {})), null);
});
test('corruptos, no finitos, operaciones ambiguas y drop imposible exigen resincronización', () => {
  const bads = [null, [], full({}, -1), {...full(), stream: ''},
    full({...sample(), ts: NaN}), full({...sample(), series: {cpu_temp: [Infinity]}}),
    delta(1, {cpu_temp: {drop: 4, append: [2]}}), delta(1, {cpu_temp: {drop: 1.5, append: []}}),
    delta(1, {cpu_temp: {replace: [], remove: true}}), delta(1, {cpu_temp: {append: [NaN], drop: 0}}),
    delta(1, {cpu_temp: {append: [], drop: 0, extra: 1}}),
    delta(1, {cpu_temp: {append: 'x', drop: 0}}), delta(1, {}, {schema: 1, series: {}}),
    delta(1, {cpu_temp: {remove: false}}), delta(1, {cpu_temp: {replace: [true]}})];
  for (const msg of bads) {
    const d = createTelemetryDecoder(); d.accept(full());
    assert.equal(d.accept(msg), null, JSON.stringify(msg));
    assert.equal(d.accept(delta(1, {})), null);
  }
});
test('claves peligrosas y límites impiden contaminación y crecimiento ilimitado', () => {
  for (const series of [JSON.parse('{"__proto__":{"replace":[]}}'),
    {constructor: {replace: []}}, {cpu_temp: {replace: Array(86401).fill(0)}},
    Object.fromEntries(Array.from({length: 129}, (_, i) => ['s' + i, {replace: []}]))]) {
    const d = createTelemetryDecoder(); d.accept(full());
    assert.equal(d.accept(delta(1, series)), null);
  }
  assert.equal({}.polluted, undefined);
});
test('10000 mensajes con corrupción y resincronización conservan valores y ventanas acotadas', () => {
  const d = createTelemetryDecoder(); let values = []; let expected;
  for (let i = 0; i < 10000; i++) {
    values = [...values, i % 7 === 0 ? null : i].slice(-60);
    expected = {schema: 1, ts: 1700000000 + i, series: {cpu_temp: values}};
    if (i % 17 === 0) d.invalidate();
    const msg = i % 30 === 0 ? full(expected, i) : delta(i, {cpu_temp: {drop: i >= 60 ? 1 : 0, append: [values.at(-1)]}}, {schema: 1, ts: expected.ts});
    const out = d.accept(msg);
    if (out) assert.deepEqual(out, expected);
  }
  assert.deepEqual(d.accept(full(expected, 10000)), expected);
});
