'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { StringDecoder } = require('node:string_decoder');
const { MAX_SERIES, createTelemetryDecoder } = require('../telemetry-protocol');
const { DEFAULT_MAX_BUFFER, createParserState, parseNdjson } = require('../backend-bridge');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randInt = (rng, max) => Math.floor(rng() * max);
const pick = (rng, arr) => arr[randInt(rng, arr.length)];
const validSnapshot = (stream, seq, series, ts = 1700000000 + seq) => ({
  schema: 2,
  type: 'snapshot',
  stream,
  seq,
  data: { schema: 1, ts, unit: '°C', cpu: { usage: seq % 101, note: null }, series },
});
const clone = (v) => structuredClone(v);

function makeUnsafeProtoDelta(stream, seq) {
  const msg = { schema: 2, type: 'delta', stream, seq, data: { schema: 1, ts: 1700000000 + seq }, series: {} };
  Object.defineProperty(msg.series, '__proto__', { value: { replace: [1] }, enumerable: true, configurable: true });
  return msg;
}

function makeSeriesMap(count) {
  const out = {};
  for (let i = 0; i < count; i++) out[`s${i}`] = [i, null];
  return out;
}

function makeAdversarial(rng, stream, seq, curSeries, isSynced) {
  const keys = Object.keys(curSeries);
  const target = keys.length ? pick(rng, keys) : 'cpu_temp';
  const curLen = Array.isArray(curSeries[target]) ? curSeries[target].length : 0;
  const badDelta = (series, data = { schema: 1, ts: 1700000000 + seq }, s = stream, q = seq) => ({
    schema: 2, type: 'delta', stream: s, seq: q, data, series,
  });
  const staleSeq = isSynced ? Math.max(0, seq - 1) : -1;
  const kinds = [
    () => ({ kind: 'invalidate', msg: badDelta({}, undefined, stream, seq + 2) }),
    () => ({ kind: 'invalidate', msg: badDelta({}, undefined, stream, seq - 1) }),
    () => ({ kind: 'invalidate', msg: badDelta({}, undefined, 'other', seq) }),
    () => ({ kind: 'invalidate', msg: validSnapshot(stream, staleSeq, { cpu_temp: [1] }) }),
    () => ({ kind: 'invalidate', msg: badDelta({}, { schema: 1, ts: 1, series: {} }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ constructor: { replace: [1] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ prototype: { replace: [1] } }) }),
    () => ({ kind: 'invalidate', msg: makeUnsafeProtoDelta(stream, seq) }),
    () => ({ kind: 'invalidate', msg: badDelta({ CPU_TEMP: { replace: [1] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ ['a'.repeat(65)]: { replace: [1] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { replace: [NaN] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { replace: [Infinity] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { replace: [-Infinity] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { replace: ['55'] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { replace: [{ v: 1 }] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { drop: curLen + 1, append: [1] } }) }),
    () => ({ kind: 'invalidate', msg: badDelta({ [target]: { drop: -1, append: [1] } }) }),
    () => ({ kind: 'invalidate', msg: validSnapshot(stream, seq, makeSeriesMap(MAX_SERIES + 1)) }),
    () => ({ kind: 'invalidate', msg: null }),
    () => ({ kind: 'invalidate', msg: [1, 2, 3] }),
    () => ({ kind: 'invalidate', msg: 'raw' }),
    () => ({ kind: 'invalidate', msg: 42 }),
    () => ({ kind: 'ignore', msg: { schema: 99, type: 'snapshot' } }),
    () => ({ kind: 'ignore', msg: { schema: 2, type: 'unknown', stream, seq } }),
  ];
  return pick(rng, kinds)();
}

test('createTelemetryDecoder: 800 deterministic seeded messages reconstruct valid state and recover', () => {
  const rng = mulberry32(20261217);
  const decoder = createTelemetryDecoder();
  let ref = { synced: false, stream: null, seq: -1, current: null };
  let nextSeq = 0;
  let streamIdx = 0;
  const stats = { s1: 0, snap: 0, delta: 0, bad: 0, ignored: 0, recovered: 0 };

  const applySnap = (stream, seq, series, ts) => {
    const msg = validSnapshot(stream, seq, series, ts);
    const out = decoder.accept(msg);
    assert.deepEqual(out, msg.data);
    ref = { synced: true, stream, seq, current: clone(msg.data) };
    stats.snap += 1;
    return out;
  };

  applySnap(`s${streamIdx}`, nextSeq++, { cpu_temp: [40, null, 0], gpu_temp: [50] }, 0);

  for (let i = 0; i < 800; i++) {
    const r = rng();
    if (r < 0.12) {
      // Valid schema 1 (or schema-less legacy) snapshot including null, 0, nested objects, unicode
      const msg = rng() < 0.8
        ? { schema: 1, ts: i === 0 ? 0 : 1700000000 + i, cpu: { usage: 0, label: 'CPU °C' }, extra: null, nested: { a: [0, null, i] } }
        : { hello: 'legacy', unit: '°C', zero: 0, empty: null };
      const out = decoder.accept(msg);
      assert.deepEqual(out, msg);
      ref = { synced: false, stream: null, seq: -1, current: null };
      stats.s1 += 1;
    } else if (r < 0.30) {
      // Valid schema 2 snapshot (sometimes rotating stream)
      if (rng() < 0.25) { streamIdx += 1; nextSeq = 0; }
      const wasUnsynced = !ref.synced;
      const base = { cpu_temp: [randInt(rng, 90), null, 0], mem_gb: [16] };
      const seq = ref.stream === `s${streamIdx}` ? Math.max(nextSeq, ref.seq + 1) : nextSeq;
      applySnap(`s${streamIdx}`, seq, base);
      nextSeq = seq + 1;
      if (wasUnsynced) stats.recovered += 1;
    } else if (r < 0.68 && ref.synced) {
      // Valid schema 2 delta with replace, remove, append+drop
      const ops = {};
      const nextSeries = clone(ref.current.series);
      const ids = Object.keys(nextSeries);
      if (ids.length && rng() < 0.6) {
        const id = pick(rng, ids);
        const mode = randInt(rng, 3);
        if (mode === 0) {
          const val = rng() < 0.3 ? null : randInt(rng, 100);
          const rep = [val, 0];
          ops[id] = { replace: rep };
          nextSeries[id] = rep;
        } else if (mode === 1) {
          ops[id] = { remove: true };
          delete nextSeries[id];
        } else {
          const drop = randInt(rng, nextSeries[id].length + 1);
          const append = Array.from({ length: randInt(rng, 3) }, () => (rng() < 0.25 ? null : randInt(rng, 95)));
          ops[id] = { drop, append };
          nextSeries[id] = nextSeries[id].slice(drop).concat(append);
        }
      }
      if (Object.keys(nextSeries).length < MAX_SERIES && rng() < 0.35) {
        const newId = `m_${randInt(rng, 30)}`;
        const rep = [randInt(rng, 50), null];
        ops[newId] = { replace: rep };
        nextSeries[newId] = rep;
      }
      const seq = ref.seq + 1;
      const data = { schema: 1, ts: 1700000000 + i, unit: '°C', cpu: { usage: i % 101, note: null } };
      const msg = { schema: 2, type: 'delta', stream: ref.stream, seq, data, series: ops };
      const out = decoder.accept(msg);
      const expected = { ...clone(data), series: nextSeries };
      assert.deepEqual(out, expected);
      ref = { synced: true, stream: ref.stream, seq, current: expected };
      nextSeq = seq + 1;
      stats.delta += 1;
    } else {
      // Adversarial / malformed / unknown schema or type
      const curSeq = ref.synced ? ref.seq + 1 : nextSeq;
      const curStream = ref.stream || `s${streamIdx}`;
      const { kind, msg } = makeAdversarial(rng, curStream, curSeq, ref.current ? ref.current.series : {}, ref.synced);
      let out;
      assert.doesNotThrow(() => { out = decoder.accept(msg); });
      assert.equal(out, null);
      if (kind === 'invalidate') {
        ref.synced = false;
        stats.bad += 1;
        // A delta immediately following invalidation must be rejected
        const follow = { schema: 2, type: 'delta', stream: curStream, seq: curSeq, data: { schema: 1, ts: 1 }, series: {} };
        assert.equal(decoder.accept(follow), null);
      } else {
        stats.ignored += 1;
      }
    }
  }

  // Final recovery snapshot with strictly higher seq must always succeed
  const finalStream = ref.stream || `s${streamIdx}`;
  const finalSeq = Math.max(nextSeq, ref.seq + 1);
  applySnap(finalStream, finalSeq, { cpu_temp: [61, 0, null] });

  assert.equal({}.polluted, undefined);
  assert.ok(stats.s1 > 0 && stats.snap > 0 && stats.delta > 0 && stats.bad > 0 && stats.ignored > 0 && stats.recovered > 0);
});

test('createTelemetryDecoder: explicit adversarial matrix invalidates cleanly and recovers', () => {
  const baseSeries = { cpu_temp: [40, 41] };
  const badDelta = (series, data = { schema: 1, ts: 2 }, stream = 'main', seq = 1) => ({
    schema: 2, type: 'delta', stream, seq, data, series,
  });
  const invalidating = [
    ['seq gap', badDelta({}, undefined, 'main', 3)],
    ['wrong stream', badDelta({}, undefined, 'other', 1)],
    ['stale snapshot equal', validSnapshot('main', 0, baseSeries)],
    ['series inside delta data', badDelta({}, { schema: 1, ts: 2, series: {} })],
    ['constructor series id', badDelta({ constructor: { replace: [1] } })],
    ['prototype series id', badDelta({ prototype: { replace: [1] } })],
    ['__proto__ series id', makeUnsafeProtoDelta('main', 1)],
    ['uppercase series id', badDelta({ CPU_TEMP: { replace: [1] } })],
    ['>64-char series id', badDelta({ ['x'.repeat(65)]: { replace: [1] } })],
    ['NaN point', badDelta({ cpu_temp: { replace: [NaN] } })],
    ['Infinity point', badDelta({ cpu_temp: { replace: [Infinity] } })],
    ['-Infinity point', badDelta({ cpu_temp: { replace: [-Infinity] } })],
    ['string point', badDelta({ cpu_temp: { replace: ['42'] } })],
    ['object point', badDelta({ cpu_temp: { replace: [{}] } })],
    ['drop > length', badDelta({ cpu_temp: { drop: 3, append: [1] } })],
    ['negative drop', badDelta({ cpu_temp: { drop: -1, append: [1] } })],
    ['MAX_SERIES + 1 snapshot', validSnapshot('main', 5, makeSeriesMap(MAX_SERIES + 1))],
    ['MAX_SERIES + 1 delta', badDelta(makeSeriesMap(MAX_SERIES + 1))],
    ['null message', null],
    ['array message', []],
    ['primitive number', 123],
    ['primitive string', 'bad'],
    ['primitive boolean', true],
  ];

  for (const [label, badMsg] of invalidating) {
    const d = createTelemetryDecoder();
    assert.deepEqual(d.accept(validSnapshot('main', 0, baseSeries)), validSnapshot('main', 0, baseSeries).data);
    assert.equal(d.accept(badMsg), null, label);
    assert.equal(d.accept(badDelta({})), null, `${label}: delta must fail while unsynced`);
    const recovery = validSnapshot('main', 10, { cpu_temp: [77, null, 0] });
    assert.deepEqual(d.accept(recovery), recovery.data, `${label}: recovery snapshot must succeed`);
  }

  // Strictly lower snapshot seq also invalidates
  const dLower = createTelemetryDecoder();
  assert.deepEqual(dLower.accept(validSnapshot('main', 5, baseSeries)), validSnapshot('main', 5, baseSeries).data);
  assert.equal(dLower.accept(validSnapshot('main', 4, baseSeries)), null, 'stale snapshot lower');
  assert.equal(dLower.accept(badDelta({}, undefined, 'main', 6)), null, 'delta must fail after lower snapshot');

  // Unknown schema and unknown type are ignored without invalidating sync
  for (const ignored of [{ schema: 99 }, { schema: 2, type: 'future', stream: 'main', seq: 1 }]) {
    const d = createTelemetryDecoder();
    d.accept(validSnapshot('main', 0, baseSeries));
    assert.equal(d.accept(ignored), null);
    assert.ok(d.accept(badDelta({ cpu_temp: { drop: 1, append: [42] } })));
  }
  assert.equal({}.polluted, undefined);
});

test('parseNdjson + StringDecoder: random byte splits across UTF-8, CRLF, malformed, and overflow', () => {
  assert.equal(DEFAULT_MAX_BUFFER, 1024 * 1024);
  const rng = mulberry32(20261217 ^ 0x5A5A5A5A);
  const maxBuffer = 256;

  const lines = [];
  const expectedValid = [];
  let expectedBad = 0;
  let expectedOverflows = 0;

  for (let i = 0; i < 420; i++) {
    const sep = pick(rng, ['\n', '\r\n']);
    const r = rng();
    if (r < 0.45) {
      const obj = {
        id: i,
        temp: pick(rng, [0, null, 55.5, 82]),
        label: pick(rng, ['CPU °C', 'GPU 🎮🔥', '温度監視', 'a"b\\c']),
        nested: { ok: true, list: [0, null, '°C'] },
      };
      expectedValid.push(obj);
      lines.push(JSON.stringify(obj) + sep);
    } else if (r < 0.58) {
      lines.push(pick(rng, ['', '   ', '\t']) + sep);
    } else if (r < 0.72) {
      lines.push(pick(rng, ['{broken', '{"a":}', '{"u":"\u00e9', '{']) + sep);
      expectedBad += 1;
    } else if (r < 0.88) {
      lines.push(pick(rng, ['[1,2]', 'null', '42', '"str"', 'true']) + sep);
      expectedBad += 1;
    } else {
      const big = JSON.stringify({ id: i, pad: '温度'.repeat(160) });
      assert.ok(big.length > maxBuffer);
      lines.push(big + sep);
      expectedOverflows += 1;
      // Follow every oversized line immediately with a valid line to prove clean recovery
      const recovery = { id: `rec_${i}`, label: '恢复 °C 🔥', zero: 0, nil: null };
      expectedValid.push(recovery);
      lines.push(JSON.stringify(recovery) + '\n');
    }
  }

  const rawBuf = Buffer.from(lines.join(''), 'utf8');
  const utf8 = new StringDecoder('utf8');
  let state = createParserState();
  const gotValid = [];
  const gotBad = [];
  let seenOverflow = 0;

  let offset = 0;
  while (offset < rawBuf.length) {
    const size = 1 + randInt(rng, 17);
    const chunk = rawBuf.subarray(offset, offset + size);
    offset += size;
    const prevState = { ...state };
    let res;
    assert.doesNotThrow(() => { res = parseNdjson(state, utf8.write(chunk), maxBuffer); });
    assert.deepEqual(state, prevState, 'parseNdjson must not mutate input state');
    state = res.state;
    gotValid.push(...res.messages);
    gotBad.push(...res.bad);
    if (res.overflow) seenOverflow += 1;
  }

  const tail = utf8.end();
  if (tail) {
    const res = parseNdjson(state, tail, maxBuffer);
    state = res.state;
    gotValid.push(...res.messages);
    gotBad.push(...res.bad);
    if (res.overflow) seenOverflow += 1;
  }

  assert.deepEqual(gotValid, expectedValid);
  assert.equal(gotBad.length, expectedBad);
  assert.ok(seenOverflow >= expectedOverflows && expectedOverflows > 0);
  assert.equal(state.buffer, '');
  assert.equal(state.discarding, false);
});

test('parseNdjson + createTelemetryDecoder: streaming chunk fuzz recovers cleanly', () => {
  const rng = mulberry32(20261217 ^ 0x13579BDF);
  const maxBuffer = 256;
  const utf8 = new StringDecoder('utf8');
  let state = createParserState();
  const decoder = createTelemetryDecoder();

  const wire = [
    JSON.stringify(validSnapshot('s1', 0, { cpu_temp: [40, null] })),
    JSON.stringify({ schema: 2, type: 'delta', stream: 's1', seq: 1, data: { schema: 1, ts: 2, unit: '°C' }, series: { cpu_temp: { drop: 1, append: [42] } } }),
    '{bad-json',
    JSON.stringify({ pad: 'x'.repeat(300) }),
    JSON.stringify({ schema: 2, type: 'delta', stream: 's1', seq: 2, data: { schema: 1, ts: 3 }, series: {} }),
    JSON.stringify(validSnapshot('s1', 10, { cpu_temp: [55, 0, null] })),
  ].join('\r\n') + '\n';

  const buf = Buffer.from(wire, 'utf8');
  const accepted = [];
  for (let off = 0; off < buf.length; ) {
    const size = 1 + randInt(rng, 11);
    const res = parseNdjson(state, utf8.write(buf.subarray(off, off + size)), maxBuffer);
    off += size;
    state = res.state;
    for (const frame of res.frames) {
      if (frame === null) { decoder.invalidate(); continue; }
      const out = decoder.accept(frame);
      if (out) accepted.push(out);
    }
  }
  assert.equal(accepted.length, 3);
  assert.deepEqual(accepted[1].series.cpu_temp, [null, 42]);
  assert.deepEqual(accepted[2], validSnapshot('s1', 10, { cpu_temp: [55, 0, null] }).data);
  assert.equal(state.buffer, '');
  assert.equal(state.discarding, false);
});
