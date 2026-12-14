/*
 * Dashboard that uses the space (roadmap "Smarter, space-aware layout").
 * Pure model: how many tracks fit, how much each card takes and where each one goes.
 * dashboard.js measures the cards and applies the result with a CSS grid (thin rows of
 * `unit` px), only when the window size, the order or the hidden blocks change,
 * or when a card no longer fits in its slot; never on every 1 s refresh.
 *
 * Rules:
 *   - All tracks have the same width; the cards that need it (WIDE) may
 *     take two.
 *   - Order: first the left group (hardware) and then the right one (data), each in
 *     the user's order. Inside each track that order is always kept, so the
 *     hardware stays on top in every track.
 *   - The track for each card is searched among many combinations (beam search,
 *     a few thousand sums, without touching the DOM): the one that leaves the most even
 *     bottoms and the fewest gaps.
 *   - At the end the bottoms are evened out: each track's slack is shared among its
 *     cards, so there is no empty strip at the bottom and no badly stretched card.
 *
 * Classic script (window.RogLayoutPack) with a CommonJS export to test it without Electron.
 */
(function (root) {
  'use strict';

  const DEFAULTS = { minTrack: 360, maxTracks: 6, gap: 16, unit: 4 };
  // Comfortable width (px) of the cards that need it: History with two charts per
  // row, Processes with its five columns not squeezed. If a track is narrower, the
  // card may take two (see spanFor and candidates).
  const WIDE = { history: 460, procs: 420 };
  // Acceptable empty stretch (units): 20 × 4 px = 80 px of padding or gap. With the cards'
  // padding and the spacing (~50-60 px) the e2e sees at most ~140 px (threshold 150).
  const OK_GAP_U = 20;
  const BEAM = 64;
  const MAX_ROUNDS = 40; // local-search rounds after the beam (each one strictly improves)

  /* Tracks that fit in `width` px with tracks of at least minTrack and spacing gap. */
  function trackCount(width, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const w = Number(width);
    if (!(w > 0)) return 1;
    const n = Math.floor((w + o.gap) / (o.minTrack + o.gap));
    return Math.max(1, Math.min(o.maxTracks, n));
  }

  /* Width of one track with n tracks in `width` px. */
  function trackWidth(width, n, gap) {
    const k = Math.max(1, n | 0);
    return (Number(width) - (k - 1) * (gap ?? DEFAULTS.gap)) / k;
  }

  /* Tracks a card takes: 1, or as many as it needs for its comfortable width when
     `wide` is on and there are 3+ tracks (with 2, a wide card would go below everything). */
  function spanFor(key, tracks, trackW, wide, gap) {
    const need = WIDE[key];
    if (!wide || !need || tracks < 3 || !(trackW > 0)) return 1;
    const g = gap ?? DEFAULTS.gap;
    const span = Math.ceil((need + g) / (trackW + g));
    return Math.max(1, Math.min(span, tracks - 1));
  }

  /* Variants to try: the number of tracks that fits and one fewer (wider ones sometimes
     fit better); in large windows also two fewer, but never below 3
     tracks that way. Each one with and without wide cards. `choose` picks. */
  function candidates(nMax) {
    const top = Math.max(1, nMax | 0);
    const low = top - 2 >= 3 ? top - 2 : Math.max(1, top - 1);
    const out = [];
    for (let n = top; n >= low; n--) {
      out.push({ n, wide: true });
      if (n >= 3) out.push({ n, wide: false });
    }
    return out;
  }

  /* Variants when a card grows beyond its slot (the width did not change): the
     previous choice is repeated (same tracks, same wide cards) so that the dashboard does not change
     shape because of a new value; only the heights are recomputed. If the available width changed
     (nMax) or there is no previous choice, all variants. */
  function candidatesKeeping(nMax, last) {
    const top = Math.max(1, nMax | 0);
    if (last && last.nMax === top && last.n >= 1 && last.n <= top) return [{ n: last.n, wide: !!last.wide }];
    return candidates(top);
  }

  /* Among variants already placed ({score, rows}): first those that do not leave an empty stretch
     larger than OK_GAP_U and, among them, the lowest one (more is seen without scrolling); if none
     qualifies, the one with the smallest empty stretch. On a tie, the first one (more tracks). */
  function choose(cands) {
    const list = (cands || []).filter(Boolean);
    if (!list.length) return null;
    const ok = list.filter((c) => c.score <= OK_GAP_U);
    const pool = ok.length ? ok : list;
    const key = ok.length ? (c) => c.rows : (c) => c.score;
    return pool.reduce((b, c) => (key(c) < key(b) ? c : b));
  }

  const covers = (p, t) => p.track <= t && t < p.track + p.span;
  const bottomOf = (p) => p.top + p.hU + p.extraU;

  /* Empty space inside a card beyond its own padding, in px: above its first painted
     content and below its last (a centered empty-state message, a reserved row). The e2e
     meter (scripts/layout-gaps.mjs) sees it as part of the gap between two cards, so
     score() adds it. card: {top, bottom}; content: [{top, bottom}] painted rects; pad:
     {top, bottom} the card's padding. A few px of line spacing (tol) do not count.
     With no content the whole inside is blank and counts once (as top). */
  function blankEdges(card, content, pad, tol = 8) {
    const out = { top: 0, bottom: 0 };
    if (!card || !(card.bottom > card.top)) return out;
    const pt = (pad && pad.top) || 0;
    const pb = (pad && pad.bottom) || 0;
    const rects = (content || []).filter((r) => r && r.bottom > r.top);
    if (!rects.length) {
      out.top = Math.max(0, Math.round(card.bottom - card.top - pt - pb));
      return out;
    }
    const first = Math.min(...rects.map((r) => r.top));
    const last = Math.max(...rects.map((r) => r.bottom));
    const top = first - card.top - pt;
    const bottom = card.bottom - last - pb;
    out.top = top > tol ? Math.round(top) : 0;
    out.bottom = bottom > tol ? Math.round(bottom) : 0;
    return out;
  }

  /* Worst empty stretch of a placement, in units: in each track, the padding of each
     card (extraU) plus the free gap left below it down to the next one or down to the
     common bottom; also the gap above the first one and a whole empty track. The blank
     inside the cards on each side of a gap (blankTopU/blankBottomU, see blankEdges) is
     added too. This is what the e2e measures (scripts/layout-gaps.mjs). Lower is better. */
  function score(res) {
    const ps = Object.values((res && res.place) || {});
    const gapU = (res && res.gapU) || 0;
    const end = ps.reduce((m, p) => Math.max(m, bottomOf(p)), 0);
    let worst = 0;
    for (let t = 0; t < ((res && res.tracks) || 0); t++) {
      const chain = ps.filter((p) => covers(p, t)).sort((a, b) => a.top - b.top);
      let prevExtra = 0;
      let free = 0; // where the next card could start
      for (const p of chain) {
        worst = Math.max(worst, prevExtra + Math.max(0, p.top - free) + (p.blankTopU || 0));
        prevExtra = p.extraU + (p.blankBottomU || 0);
        free = bottomOf(p) + gapU;
      }
      const last = chain.length ? free - gapU : 0;
      worst = Math.max(worst, prevExtra + Math.max(0, end - last));
    }
    return worst;
  }

  function cmpPicks(a, b) {
    for (let i = 0; i < a.length; i++) if (a[i][0] !== b[i][0]) return a[i][0] - b[i][0];
    return 0;
  }

  /*
   * items: [{ key, col: 'left'|'right', h: natural height in px, span, blankTop?, blankBottom? }],
   * in the user's order (blankTop/blankBottom: px from blankEdges, only used by score()).
   * Returns { tracks, unit, gapU, rows, score, place: { key: { key, col, track, span, top, hU,
   * extraU, blankTopU, blankBottomU } } } with top/hU/extraU in units of `unit` px. The card
   * takes hU + extraU units and leaves gapU of spacing below.
   * opts.fixed ({ key: track }): if it covers every card with valid tracks, nothing
   * is searched: each card stays in its track (dashboard.js uses it when a card
   * grows, so that the dashboard does not change shape). Otherwise it is ignored.
   */
  function pack(items, tracks, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const n = Math.max(1, tracks | 0);
    const unit = o.unit > 0 ? o.unit : DEFAULTS.unit;
    const gapU = Math.max(0, Math.round(o.gap / unit));
    const list = (items || []).filter((it) => it && typeof it.key === 'string');
    const order = [...list.filter((it) => it.col === 'left'), ...list.filter((it) => it.col !== 'left')]
      .map((it) => ({
        key: it.key,
        col: it.col === 'left' ? 'left' : 'right',
        span: Math.max(1, Math.min(n, it.span | 0 || 1)),
        hU: Math.max(1, Math.ceil((Number(it.h) || 0) / unit)),
        blankTopU: Math.max(0, Math.floor((Number(it.blankTop) || 0) / unit)),
        blankBottomU: Math.max(0, Math.floor((Number(it.blankBottom) || 0) / unit)),
      }));

    /* Places each card on its track (tracksOf[i] for order[i]): its top is the lowest
       bottom of the tracks it covers. */
    const placeOn = (tracksOf) => {
      const ends = new Array(n).fill(0);
      return order.map((it, i) => {
        const c = tracksOf[i];
        let top = 0;
        for (let t = c; t < c + it.span; t++) top = Math.max(top, ends[t]);
        for (let t = c; t < c + it.span; t++) ends[t] = top + it.hU + gapU;
        return [c, top];
      });
    };
    /* A complete placement after evening out the bottoms, with its score. */
    const finish = (picks) => {
      const place = {};
      const placed = order.map((it, i) => {
        const [track, top] = picks[i];
        const p = {
          key: it.key, col: it.col, track, span: it.span, top, hU: it.hU, extraU: 0,
          blankTopU: it.blankTopU, blankBottomU: it.blankBottomU,
        };
        place[it.key] = p;
        return p;
      });
      balance(placed, n);
      const rows = placed.reduce((m, p) => Math.max(m, bottomOf(p) + gapU), 0);
      const res = { tracks: n, unit, gapU, rows, place };
      res.score = score(res);
      return res;
    };
    const better = (a, b) => !b || a.score < b.score || (a.score === b.score && a.rows < b.rows);

    const fixed = o.fixed && order.every((it) => {
      const c = o.fixed[it.key];
      return Number.isInteger(c) && c >= 0 && c + it.span <= n;
    }) ? o.fixed : null;
    // Fixed tracks (a card grew): each one stays in its track, only the tops move down.
    if (fixed) return finish(placeOn(order.map((it) => fixed[it.key])));

    /* Beam search: each state = bottom of each track + gaps left + track chosen
       for each card. Partial cost: highest bottom + gaps; on a tie, tracks further
       left first (so the first card goes top left). */
    let beam = [{ ends: new Array(n).fill(0), holes: 0, picks: [] }];
    for (const it of order) {
      const seen = new Map();
      for (const st of beam) {
        for (let c = 0; c + it.span <= n; c++) {
          let top = 0;
          for (let t = c; t < c + it.span; t++) top = Math.max(top, st.ends[t]);
          let holes = st.holes;
          const ends = st.ends.slice();
          for (let t = c; t < c + it.span; t++) { holes += top - ends[t]; ends[t] = top + it.hU + gapU; }
          const key = ends.join(',');
          const prev = seen.get(key);
          if (prev && prev.holes <= holes) continue;
          seen.set(key, { ends, holes, picks: st.picks.concat([[c, top]]) });
        }
      }
      const cost = (s) => Math.max(...s.ends) + s.holes;
      beam = [...seen.values()].sort((a, b) => cost(a) - cost(b) || cmpPicks(a.picks, b.picks)).slice(0, BEAM);
    }

    /* Of the final states, the one that looks best after evening out the bottoms. */
    let best = null;
    for (const st of beam) {
      const res = finish(st.picks);
      if (better(res, best)) best = res;
    }

    /* The partial cost only sees the highest bottom, so the beam can miss even placements
       (a tall card, such as Processes, late in the order). Local search from the best one:
       move one card to another track or swap the tracks of two cards, while the result
       improves (score, then height). A few hundred placements, no DOM. */
    let tracksOf = order.map((it) => best.place[it.key].track);
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let next = null;
      let nextTracks = null;
      const tryTracks = (cand) => {
        const res = finish(placeOn(cand));
        if (better(res, next)) { next = res; nextTracks = cand; }
      };
      order.forEach((it, i) => {
        for (let c = 0; c + it.span <= n; c++) {
          if (c !== tracksOf[i]) tryTracks(tracksOf.map((t, k) => (k === i ? c : t)));
        }
      });
      for (let i = 0; i < order.length; i++) {
        for (let j = i + 1; j < order.length; j++) {
          const a = tracksOf[i];
          const b = tracksOf[j];
          if (a === b || b + order[i].span > n || a + order[j].span > n) continue;
          tryTracks(tracksOf.map((t, k) => (k === i ? b : k === j ? a : t)));
        }
      }
      if (!next || !better(next, best)) break;
      best = next;
      tracksOf = nextTracks;
    }
    return best;
  }

  /* Evens out the bottom of the tracks by sharing the slack (mutates extraU/top). */
  function balance(placed, n) {
    if (!placed.length) return;
    const trackEnd = (t) => placed.filter((p) => covers(p, t)).reduce((m, p) => Math.max(m, bottomOf(p)), 0);
    const maxEnd = placed.reduce((m, p) => Math.max(m, bottomOf(p)), 0);
    const done = new Set();
    for (let t = 0; t < n; t++) {
      if (done.has(t)) continue;
      const chain = placed.filter((p) => covers(p, t)).sort((a, b) => a.top - b.top);
      const slack = maxEnd - trackEnd(t);
      if (!chain.length || slack <= 0) continue;
      let lastWide = -1;
      chain.forEach((p, i) => { if (p.span > 1) lastWide = i; });
      const tail = chain.slice(lastWide + 1);
      if (tail.length) {
        // Single-track cards below the last wide one: they grow and move down together.
        const per = Math.floor(slack / tail.length);
        let shift = 0;
        tail.forEach((p, i) => {
          const add = i === tail.length - 1 ? slack - per * (tail.length - 1) : per;
          p.top += shift;
          p.extraU += add;
          shift += add;
        });
        done.add(t);
        continue;
      }
      // The last one is wide: it only grows if it is the last one in ALL its tracks.
      const wide = chain[chain.length - 1];
      const own = [];
      for (let u = wide.track; u < wide.track + wide.span; u++) own.push(u);
      if (own.every((u) => trackEnd(u) === bottomOf(wide))) {
        wide.extraU += slack;
        own.forEach((u) => done.add(u));
      }
    }
  }

  /*
   * What to do when the height of an already placed card changes (ResizeObserver):
   *   'relayout' if it no longer fits in its slot (it would cover the one below);
   *   'none' if it fits (it stays where it is: so the 1 s refresh moves nothing).
   */
  function onResize(natural, allocated) {
    if (!(allocated > 0)) return 'relayout';
    return natural > allocated + 0.5 ? 'relayout' : 'none';
  }

  /*
   * Move `src` before/after `target` in the saved order ([{key, col}]). The card
   * takes the group of the target (dropping it on a hardware card moves it to that group).
   * Without a target it goes to the end, keeping its group. Returns a new order.
   */
  function moveBlock(order, src, target, after) {
    const list = (order || []).map((o) => ({ key: o.key, col: o.col }));
    const from = list.findIndex((o) => o.key === src);
    if (from < 0 || src === target) return list;
    const [moved] = list.splice(from, 1);
    const at = target == null ? -1 : list.findIndex((o) => o.key === target);
    if (at < 0) { list.push(moved); return list; }
    moved.col = list[at].col;
    list.splice(after ? at + 1 : at, 0, moved);
    return list;
  }

  const api = {
    DEFAULTS, WIDE, OK_GAP_U, trackCount, trackWidth, spanFor, candidates, candidatesKeeping, choose, score,
    blankEdges, pack, onResize, moveBlock,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogLayoutPack = api;
})(typeof window !== 'undefined' ? window : null);
