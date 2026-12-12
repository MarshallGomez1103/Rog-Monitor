/*
 * Tablero que aprovecha el espacio (roadmap «Smarter, space-aware layout»).
 * Modelo puro: cuántas pistas caben, cuánto ocupa cada tarjeta y dónde va cada una.
 * dashboard.js mide las tarjetas y aplica el resultado con CSS grid (filas finas de
 * `unit` px), solo al cambiar el tamaño de la ventana, el orden o los bloques ocultos,
 * o cuando una tarjeta ya no cabe en su sitio; nunca en cada refresco de 1 s.
 *
 * Reglas:
 *   - Las pistas tienen todas el mismo ancho; las tarjetas que lo necesitan (WIDE) pueden
 *     ocupar dos.
 *   - Orden: primero el grupo izquierdo (hardware) y luego el derecho (datos), cada uno en
 *     el orden del usuario. Dentro de cada pista ese orden se respeta siempre, así que el
 *     hardware queda arriba en todas las pistas.
 *   - Qué pista toca a cada tarjeta se busca entre muchas combinaciones (búsqueda en haz,
 *     unas pocas miles de sumas, sin tocar el DOM): la que deja los fondos más parejos y
 *     menos huecos.
 *   - Al final se igualan los fondos: la holgura de cada pista se reparte entre sus
 *     tarjetas, para que no quede una franja vacía al pie ni una tarjeta muy estirada.
 *
 * Script clásico (window.RogLayoutPack) con export CommonJS para probarlo sin Electron.
 */
(function (root) {
  'use strict';

  const DEFAULTS = { minTrack: 360, maxTracks: 6, gap: 16, unit: 4 };
  // Ancho cómodo (px) de las tarjetas que lo necesitan: Historial con dos gráficas por
  // fila, Procesos con sus cinco columnas sin apretar. Si una pista es más estrecha, la
  // tarjeta puede ocupar dos (ver spanFor y candidates).
  const WIDE = { history: 460, procs: 420 };
  // Tramo vacío aceptable (unidades): 20 × 4 px = 80 px de relleno o hueco. Con el padding
  // de las tarjetas y la separación (~50-60 px) el e2e ve como mucho ~140 px (umbral 150).
  const OK_GAP_U = 20;
  const BEAM = 64;

  /* Pistas que caben en `width` px con pistas de al menos minTrack y separación gap. */
  function trackCount(width, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const w = Number(width);
    if (!(w > 0)) return 1;
    const n = Math.floor((w + o.gap) / (o.minTrack + o.gap));
    return Math.max(1, Math.min(o.maxTracks, n));
  }

  /* Ancho de una pista con n pistas en `width` px. */
  function trackWidth(width, n, gap) {
    const k = Math.max(1, n | 0);
    return (Number(width) - (k - 1) * (gap ?? DEFAULTS.gap)) / k;
  }

  /* Pistas que ocupa una tarjeta: 1, o las que necesite para su ancho cómodo cuando
     `wide` está activo y hay 3+ pistas (con 2, una ancha iría debajo de todo). */
  function spanFor(key, tracks, trackW, wide, gap) {
    const need = WIDE[key];
    if (!wide || !need || tracks < 3 || !(trackW > 0)) return 1;
    const g = gap ?? DEFAULTS.gap;
    const span = Math.ceil((need + g) / (trackW + g));
    return Math.max(1, Math.min(span, tracks - 1));
  }

  /* Variantes a probar: la cantidad de pistas que cabe y una menos (más anchas a veces
     encajan mejor); en ventanas grandes también dos menos, pero nunca por debajo de 3
     pistas por esa vía. Cada una con y sin tarjetas anchas. Elige `choose`. */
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

  /* Variantes cuando una tarjeta crece más que su sitio (no cambió el ancho): se repite
     la elección anterior (mismas pistas, mismas anchas) para que el tablero no cambie de
     forma por un dato nuevo; solo se recalculan los altos. Si cambió el ancho disponible
     (nMax) o no hay elección previa, todas las variantes. */
  function candidatesKeeping(nMax, last) {
    const top = Math.max(1, nMax | 0);
    if (last && last.nMax === top && last.n >= 1 && last.n <= top) return [{ n: last.n, wide: !!last.wide }];
    return candidates(top);
  }

  /* Entre variantes ya colocadas ({score, rows}): primero las que no dejan un tramo vacío
     mayor que OK_GAP_U y, entre ellas, la más baja (se ve más sin desplazar); si ninguna
     cumple, la de menor tramo vacío. A igualdad, la primera (más pistas). */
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

  /* Peor tramo vacío de una colocación, en unidades: en cada pista, el relleno de cada
     tarjeta (extraU) más el hueco libre que quede debajo hasta la siguiente o hasta el
     fondo común; también el hueco sobre la primera y una pista vacía entera. Es lo que
     mide el e2e (scripts/layout-gaps.mjs). Menor es mejor. */
  function score(res) {
    const ps = Object.values((res && res.place) || {});
    const gapU = (res && res.gapU) || 0;
    const end = ps.reduce((m, p) => Math.max(m, bottomOf(p)), 0);
    let worst = 0;
    for (let t = 0; t < ((res && res.tracks) || 0); t++) {
      const chain = ps.filter((p) => covers(p, t)).sort((a, b) => a.top - b.top);
      let prevExtra = 0;
      let free = 0; // dónde podría empezar la siguiente tarjeta
      for (const p of chain) {
        worst = Math.max(worst, prevExtra + Math.max(0, p.top - free));
        prevExtra = p.extraU;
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
   * items: [{ key, col: 'left'|'right', h: alto natural en px, span }], en el orden del
   * usuario. Devuelve { tracks, unit, gapU, rows, score, place: { key: { key, col, track,
   * span, top, hU, extraU } } } con top/hU/extraU en unidades de `unit` px. La tarjeta
   * ocupa hU + extraU unidades y deja gapU de separación debajo.
   * opts.fixed ({ key: pista }): si cubre todas las tarjetas con pistas válidas, no se
   * busca nada: cada tarjeta se queda en su pista (lo usa dashboard.js cuando una tarjeta
   * crece, para que el tablero no cambie de forma). Si no, se ignora.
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
      }));

    /* Búsqueda en haz: cada estado = fondo de cada pista + huecos dejados + pista elegida
       para cada tarjeta. Coste parcial: fondo más alto + huecos; a igualdad, pistas más a
       la izquierda primero (así la primera tarjeta va arriba a la izquierda). */
    const fixed = o.fixed && order.every((it) => {
      const c = o.fixed[it.key];
      return Number.isInteger(c) && c >= 0 && c + it.span <= n;
    }) ? o.fixed : null;
    let beam = [{ ends: new Array(n).fill(0), holes: 0, picks: [] }];
    for (const it of order) {
      if (fixed) {
        // Pistas fijas (una tarjeta creció): cada una sigue en su pista, solo bajan los tops.
        const st = beam[0];
        const c = fixed[it.key];
        let top = 0;
        for (let t = c; t < c + it.span; t++) top = Math.max(top, st.ends[t]);
        for (let t = c; t < c + it.span; t++) st.ends[t] = top + it.hU + gapU;
        st.picks.push([c, top]);
        continue;
      }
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

    /* De los estados finales, el que mejor queda tras igualar fondos. */
    let best = null;
    for (const st of beam) {
      const place = {};
      const placed = order.map((it, i) => {
        const [track, top] = st.picks[i];
        const p = { key: it.key, col: it.col, track, span: it.span, top, hU: it.hU, extraU: 0 };
        place[it.key] = p;
        return p;
      });
      balance(placed, n);
      const rows = placed.reduce((m, p) => Math.max(m, bottomOf(p) + gapU), 0);
      const res = { tracks: n, unit, gapU, rows, place };
      res.score = score(res);
      if (!best || res.score < best.score || (res.score === best.score && res.rows < best.rows)) best = res;
    }
    return best;
  }

  /* Iguala el fondo de las pistas repartiendo la holgura (muta extraU/top). */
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
        // Tarjetas de una pista por debajo de la última ancha: crecen y bajan juntas.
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
      // La última es ancha: solo crece si es la última en TODAS sus pistas.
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
   * Qué hacer cuando cambia el alto de una tarjeta ya colocada (ResizeObserver):
   *   'relayout' si ya no cabe en su sitio (taparía la de abajo);
   *   'none' si cabe (se queda donde está: así el refresco de 1 s no mueve nada).
   */
  function onResize(natural, allocated) {
    if (!(allocated > 0)) return 'relayout';
    return natural > allocated + 0.5 ? 'relayout' : 'none';
  }

  /*
   * Mover `src` antes/después de `target` en el orden guardado ([{key, col}]). La tarjeta
   * toma el grupo de la de destino (soltarla sobre una de hardware la pasa a ese grupo).
   * Sin destino va al final conservando su grupo. Devuelve un orden nuevo.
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
    pack, onResize, moveBlock,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogLayoutPack = api;
})(typeof window !== 'undefined' ? window : null);
