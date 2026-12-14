'use strict';
// Dashboard that uses the space: pure model in renderer/layout-pack.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const L = require(path.join(__dirname, '..', 'renderer', 'layout-pack.js'));

const item = (key, col, h, span = 1) => ({ key, col, h, span });
const placedIn = (res, t) => Object.values(res.place)
  .filter((p) => p.track <= t && t < p.track + p.span).sort((a, b) => a.top - b.top);
const bottom = (p) => p.top + p.hU + p.extraU;

/* No card overlaps another (in units, counting the spacing). */
function assertNoOverlap(res) {
  const ps = Object.values(res.place);
  for (const a of ps) {
    for (const b of ps) {
      if (a === b) continue;
      const sharesTrack = a.track < b.track + b.span && b.track < a.track + a.span;
      if (!sharesTrack) continue;
      const apart = bottom(a) + res.gapU <= b.top || bottom(b) + res.gapU <= a.top;
      assert.ok(apart, `${a.key} and ${b.key} overlap`);
    }
  }
}

test('trackCount: tracks of at least 360 px, between 1 and 6', () => {
  assert.equal(L.trackCount(1236), 3);   // 1280 px window
  assert.equal(L.trackCount(1556), 4);   // 1600
  assert.equal(L.trackCount(1876), 5);   // 1920
  assert.equal(L.trackCount(2516), 6);   // 2560
  assert.equal(L.trackCount(9999), 6);
  assert.equal(L.trackCount(300), 1);
  assert.equal(L.trackCount(0), 1);
  assert.equal(L.trackCount('x'), 1);
  assert.equal(L.trackCount(1000, { minTrack: 480, gap: 20 }), 2);
});

test('trackWidth shares out the width minus the spacing', () => {
  assert.equal(L.trackWidth(1556, 4, 16), 377);
  assert.equal(L.trackWidth(400, 1), 400);
  assert.equal(L.trackWidth(400, 0, 16), 400);
});

test('spanFor: wide only with 3+ tracks, with "wide" and if the track falls short', () => {
  assert.equal(L.spanFor('history', 4, 377, true, 16), 2);
  assert.equal(L.spanFor('history', 3, 506, true, 16), 1);   // fits in one
  assert.equal(L.spanFor('history', 4, 377, false, 16), 1);  // variant without wide cards
  assert.equal(L.spanFor('history', 2, 300, true, 16), 1);   // with 2 it would go below everything
  assert.equal(L.spanFor('cpu', 6, 200, true, 16), 1);       // not wide
  assert.equal(L.spanFor('procs', 3, 100, true), 2);         // never all the tracks
  assert.equal(L.spanFor('procs', 3, 0, true), 1);
});

test('candidates: n and n-1 (n-2 only if it stays at 3 or more), with and without wide cards', () => {
  assert.deepEqual(L.candidates(1), [{ n: 1, wide: true }]);
  assert.deepEqual(L.candidates(2), [{ n: 2, wide: true }, { n: 1, wide: true }]);
  assert.deepEqual(L.candidates(3).map((c) => c.n), [3, 3, 2]);
  assert.deepEqual(L.candidates(5).map((c) => `${c.n}${c.wide ? 'w' : ''}`), ['5w', '5', '4w', '4', '3w', '3']);
  assert.deepEqual(L.candidates(0), [{ n: 1, wide: true }]);
});

test('candidatesKeeping: a growing card repeats the previous choice; another width, all', () => {
  const last = { nMax: 4, n: 3, wide: false };
  assert.deepEqual(L.candidatesKeeping(4, last), [{ n: 3, wide: false }]);
  assert.deepEqual(L.candidatesKeeping(4, { nMax: 4, n: 4, wide: 1 }), [{ n: 4, wide: true }]);
  assert.deepEqual(L.candidatesKeeping(5, last), L.candidates(5)); // the width changed
  assert.deepEqual(L.candidatesKeeping(4, null), L.candidates(4)); // no previous choice
  assert.deepEqual(L.candidatesKeeping(2, { nMax: 2, n: 3, wide: true }), L.candidates(2)); // incoherente
  assert.deepEqual(L.candidatesKeeping(0, undefined), [{ n: 1, wide: true }]);
});

test('pack with fixed: each card stays in its track and only the ones below move down', () => {
  const items = [item('cpu', 'left', 300), item('gpu', 'left', 200), item('fans', 'left', 100),
    item('history', 'right', 400), item('procs', 'right', 250)];
  const first = L.pack(items, 3, { gap: 16, unit: 4 });
  const fixed = {};
  Object.values(first.place).forEach((p) => { fixed[p.key] = p.track; });
  // gpu grows a lot: without fixed the search could move cards between tracks; with fixed it does not.
  const grown = items.map((it) => (it.key === 'gpu' ? { ...it, h: 700 } : it));
  const res = L.pack(grown, 3, { gap: 16, unit: 4, fixed });
  Object.values(res.place).forEach((p) => assert.equal(p.track, fixed[p.key], p.key));
  assertNoOverlap(res);
  assert.ok(res.place.gpu.hU >= 175);
  // fixed incomplete or with tracks out of range: ignored and searched as usual
  const partial = L.pack(grown, 3, { gap: 16, unit: 4, fixed: { cpu: 0 } });
  assert.deepEqual(partial, L.pack(grown, 3, { gap: 16, unit: 4 }));
  const bad = L.pack(grown, 3, { gap: 16, unit: 4, fixed: { ...fixed, procs: 5 } });
  assert.deepEqual(bad, L.pack(grown, 3, { gap: 16, unit: 4 }));
});

test('choose: with no large stretches the lowest wins; otherwise the one with the smallest stretch', () => {
  const a = { id: 'a', score: 5, rows: 300 };
  const b = { id: 'b', score: 10, rows: 250 };
  const c = { id: 'c', score: 90, rows: 100 };
  assert.equal(L.choose([a, b, c]).id, 'b');
  assert.equal(L.choose([c, { id: 'd', score: 40, rows: 900 }]).id, 'd');
  assert.equal(L.choose([{ id: 'x', score: 1, rows: 10 }, { id: 'y', score: 2, rows: 10 }]).id, 'x');
  assert.equal(L.choose([]), null);
  assert.equal(L.choose(null), null);
});

test('pack: one track stacks hardware first and then data, in the user order', () => {
  const res = L.pack([item('history', 'right', 100), item('cpu', 'left', 40), item('procs', 'right', 20), item('gpu', 'left', 40)], 1, { gap: 16, unit: 4 });
  assert.deepEqual(placedIn(res, 0).map((p) => p.key), ['cpu', 'gpu', 'history', 'procs']);
  assert.equal(res.place.cpu.top, 0);
  assert.equal(res.place.gpu.top, 10 + 4);   // 40 px = 10 u + 4 u spacing
  assert.equal(res.score, 0);
  assertNoOverlap(res);
});

test('pack: the order is kept inside each track and the hardware stays on top', () => {
  const its = [
    item('cpu', 'left', 400), item('gpu', 'left', 230), item('fans', 'left', 100), item('aura', 'left', 560),
    item('history', 'right', 420), item('system', 'right', 180), item('events', 'right', 220), item('procs', 'right', 250),
  ];
  const res = L.pack(its, 3, { gap: 16 });
  const rank = Object.fromEntries(its.map((it, i) => [it.key, i]));
  for (let t = 0; t < 3; t++) {
    const keys = placedIn(res, t).map((p) => p.key);
    assert.deepEqual(keys, [...keys].sort((a, b) => rank[a] - rank[b]), `track ${t}`);
  }
  assertNoOverlap(res);
  // These heights allow an almost perfect split: the worst empty stretch is small.
  assert.ok(res.score <= L.OK_GAP_U, `score ${res.score}`);
  // Equal bottoms after evening out.
  const ends = [0, 1, 2].map((t) => Math.max(...placedIn(res, t).map(bottom)));
  assert.equal(new Set(ends).size, 1);
});

test('pack: fills the gap of a short hardware column (Lighting case)', () => {
  // Before: CPU+GPU+Fans in a fixed column and everything else in another → huge gap.
  const its = [
    item('cpu', 'left', 400), item('gpu', 'left', 240), item('fans', 'left', 120),
    item('history', 'right', 390), item('bench', 'right', 170), item('system', 'right', 135),
    item('battery', 'right', 200), item('disks', 'right', 170), item('events', 'right', 250), item('procs', 'right', 250),
  ];
  const res = L.pack(its, 3, { gap: 16 });
  assertNoOverlap(res);
  assert.ok(res.score <= L.OK_GAP_U, `score ${res.score}`);
  // Some data card shares a track with the hardware (there is no fixed column any more).
  const hwTracks = new Set(['cpu', 'gpu', 'fans'].map((k) => res.place[k].track));
  assert.ok(Object.values(res.place).some((p) => p.col === 'right' && hwTracks.has(p.track)));
});

test('pack: a wide card takes two tracks without overlapping or going past the edge', () => {
  const res = L.pack([
    item('cpu', 'left', 100), item('gpu', 'left', 100), item('fans', 'left', 100),
    item('history', 'right', 200, 2), item('procs', 'right', 80, 9),
  ], 3, { gap: 16 });
  assertNoOverlap(res);
  assert.equal(res.place.history.span, 2);
  assert.ok(res.place.history.track + 2 <= 3);
  assert.equal(res.place.procs.span, 3);     // span cut to the number of tracks
  assert.equal(res.place.procs.track, 0);
});

test('pack: leaves no empty tracks and does not stack everything in one', () => {
  const res = L.pack([item('a', 'left', 40), item('b', 'left', 40), item('c', 'left', 400), item('w', 'right', 40, 2)], 3, { gap: 0, unit: 4 });
  assertNoOverlap(res);
  for (let t = 0; t < 3; t++) assert.ok(placedIn(res, t).length > 0, `track ${t} empty`);
  assert.ok(res.rows <= 100, `rows ${res.rows}`);  // the tall one (100 u) sets the bottom
});

test('balance: the last wide card grows if it is the last in all its tracks', () => {
  // Wide card over tracks 0-1 below two short ones, tall track 2: the wide one stretches to the bottom.
  const res = L.pack([item('a', 'left', 40), item('b', 'left', 40), item('c', 'left', 400), item('w', 'right', 40, 2)], 3, { gap: 0, unit: 4 });
  const w = res.place.w;
  assert.equal(w.span, 2);
  assert.equal(bottom(w), Math.max(...Object.values(res.place).map(bottom)));
});

test('score: an empty track or one that starts low counts in full', () => {
  const res = { tracks: 2, gapU: 0, place: { a: { track: 0, span: 1, top: 0, hU: 50, extraU: 0 } } };
  assert.equal(L.score(res), 50);
  res.place.b = { track: 1, span: 1, top: 30, hU: 20, extraU: 0 };
  assert.equal(L.score(res), 30);
});

test('pack: odd input does not break it (no keys, non-numeric heights, no options)', () => {
  const res = L.pack([null, { col: 'left' }, { key: 'x', h: 'abc' }, { key: 'y', col: 'left', h: 8 }], 2);
  assert.deepEqual(Object.keys(res.place).sort(), ['x', 'y']);
  assert.equal(res.place.x.hU, 1);           // at least one unit
  assert.equal(res.place.y.col, 'left');
  assert.equal(L.pack([], 3).rows, 0);
  assert.equal(L.pack(null, 0).tracks, 1);
  assert.equal(L.pack([item('a', 'left', 10)], 1, { unit: -1 }).unit, L.DEFAULTS.unit);
});

test('score: padding + gap below, per track', () => {
  const res = {
    tracks: 2, gapU: 2,
    place: {
      a: { track: 0, span: 1, top: 0, hU: 10, extraU: 3 },
      b: { track: 0, span: 1, top: 20, hU: 10, extraU: 0 },   // gap of 5 below a
      c: { track: 1, span: 1, top: 0, hU: 20, extraU: 0 },    // fondo 20 vs 30
    },
  };
  assert.equal(L.score(res), 10);
  assert.equal(L.score(null), 0);
});

test('onResize: only relayouts if the card no longer fits in its slot', () => {
  assert.equal(L.onResize(300, 320), 'none');      // grows within its space: nothing moves
  assert.equal(L.onResize(200, 320), 'none');      // shrinks: nothing either (no jumps on refresh)
  assert.equal(L.onResize(320.4, 320), 'none');
  assert.equal(L.onResize(330, 320), 'relayout');
  assert.equal(L.onResize(10, 0), 'relayout');
  assert.equal(L.onResize(10, undefined), 'relayout');
});

test('moveBlock: before/after the target, takes its group; without a target it goes to the end', () => {
  const order = [{ key: 'cpu', col: 'left' }, { key: 'gpu', col: 'left' }, { key: 'system', col: 'right' }, { key: 'procs', col: 'right' }];
  assert.deepEqual(L.moveBlock(order, 'system', 'cpu', false),
    [{ key: 'system', col: 'left' }, { key: 'cpu', col: 'left' }, { key: 'gpu', col: 'left' }, { key: 'procs', col: 'right' }]);
  assert.deepEqual(L.moveBlock(order, 'cpu', 'procs', true).map((o) => `${o.key}:${o.col}`),
    ['gpu:left', 'system:right', 'procs:right', 'cpu:right']);
  assert.deepEqual(L.moveBlock(order, 'gpu', null, true).map((o) => o.key), ['cpu', 'system', 'procs', 'gpu']);
  assert.equal(L.moveBlock(order, 'gpu', null, true)[3].col, 'left');
  assert.deepEqual(L.moveBlock(order, 'nope', 'cpu', false), order);
  assert.deepEqual(L.moveBlock(order, 'cpu', 'cpu', false), order);
  assert.deepEqual(L.moveBlock(order, 'cpu', 'missing', false).map((o) => o.key), ['gpu', 'system', 'procs', 'cpu']);
  assert.deepEqual(L.moveBlock(null, 'a', 'b'), []);
  // the original order is not mutated
  assert.equal(order[0].key, 'cpu');
});

test('blankEdges: empty space inside a card beyond its padding, above and below its content', () => {
  const card = { top: 100, bottom: 400 };
  const pad = { top: 20, bottom: 20 };
  // Normal card: the content starts and ends at the padding (a few px of line spacing do not count).
  assert.deepEqual(L.blankEdges(card, [{ top: 124, bottom: 200 }, { top: 210, bottom: 374 }], pad), { top: 0, bottom: 0 });
  // Centered empty state: blank above and below the message.
  assert.deepEqual(L.blankEdges(card, [{ top: 220, bottom: 280 }], pad), { top: 100, bottom: 100 });
  // No painted content at all: the whole inside counts once.
  assert.deepEqual(L.blankEdges(card, [], pad), { top: 260, bottom: 0 });
  // Odd input.
  assert.deepEqual(L.blankEdges(null, [], pad), { top: 0, bottom: 0 });
  assert.deepEqual(L.blankEdges({ top: 5, bottom: 5 }, [], pad), { top: 0, bottom: 0 });
  assert.deepEqual(L.blankEdges(card, [null, { top: 150, bottom: 140 }, { top: 120, bottom: 380 }]), { top: 20, bottom: 20 });
});

test('score: the blank inside the cards on both sides of a gap counts', () => {
  const res = {
    tracks: 1, gapU: 2,
    place: {
      a: { track: 0, span: 1, top: 0, hU: 10, extraU: 3, blankTopU: 0, blankBottomU: 4 },
      b: { track: 0, span: 1, top: 15, hU: 10, extraU: 0, blankTopU: 6, blankBottomU: 0 },
    },
  };
  assert.equal(L.score(res), 3 + 4 + 6);
  // pack() carries the measured blanks (px → units) to the placement.
  const placed = L.pack([{ key: 'g', col: 'left', h: 200, blankTop: 41, blankBottom: 7 }], 1, { unit: 4 });
  assert.equal(placed.place.g.blankTopU, 10);
  assert.equal(placed.place.g.blankBottomU, 1);
  assert.equal(placed.score, 10);
});

test('pack: a tall card late in the order (Processes with its fixed page of rows) still evens out the tracks', () => {
  // Heights measured in the e2e smoke at 1600x1000 (4 tracks, no ASUS hardware): the beam
  // alone left a 29-unit stretch here (and the e2e saw gaps over 150 px).
  const U = 4;
  const its = [
    ['cpu', 'left', 100], ['gpu', 'left', 59, 9, 9], ['fans', 'left', 30, 0, 4], ['aura', 'left', 144],
    ['history', 'right', 104], ['bench', 'right', 59], ['system', 'right', 45], ['battery', 'right', 64],
    ['disks', 'right', 60], ['events', 'right', 64], ['procs', 'right', 108, 0, 5],
  ].map(([key, col, h, bt = 0, bb = 0]) => ({ key, col, h: h * U, blankTop: bt * U, blankBottom: bb * U, span: 1 }));
  const res = L.pack(its, 4, { gap: 16, unit: U });
  assertNoOverlap(res);
  assert.ok(res.score <= 12, `score ${res.score}`);
  const rank = Object.fromEntries(its.map((it, i) => [it.key, i]));
  for (let t = 0; t < 4; t++) {
    const keys = placedIn(res, t).map((p) => p.key);
    assert.deepEqual(keys, [...keys].sort((a, b) => rank[a] - rank[b]), `track ${t}`);
    // Hardware stays on top of every track.
    const cols = placedIn(res, t).map((p) => p.col);
    assert.deepEqual(cols, [...cols].sort(), `track ${t}`);
  }
  // Fixed tracks (a card grew) are not searched again.
  const fixed = Object.fromEntries(Object.values(res.place).map((p) => [p.key, p.track]));
  const again = L.pack(its, 4, { gap: 16, unit: U, fixed });
  assert.deepEqual(Object.values(again.place).map((p) => p.track), Object.values(res.place).map((p) => p.track));
});
