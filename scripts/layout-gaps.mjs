// Medidor de "espacio muerto" del tablero (roadmap: Smarter, space-aware layout).
// Lo usa scripts/e2e-smoke.mjs dentro de Electron y lo prueban desktop/test/layout-gaps.test.js.
//
// Idea: se barre <main> con líneas verticales cada `step` px. En cada línea se juntan los
// tramos verticales con CONTENIDO PINTADO (texto, canvas, svg, botones, barras… dentro de
// los bloques visibles; cada tramo cubre el ancho entero de su tarjeta) y se mide el tramo vacío más largo entre el borde superior del
// contenido y el fondo de la tarjeta más baja. Así cuenta igual un hueco entre tarjetas,
// el interior vacío de una tarjeta estirada o la franja vacía bajo la columna más corta.
//
// gapsFromRects es pura (sin DOM) para poder probarla en node:test; collectContentRects
// se serializa con .toString() y se evalúa en la página.

/**
 * @param {{left:number,top:number,right:number,bottom:number}[]} rects contenido pintado
 * @param {{left:number,top:number,right:number,bottom:number}} area zona útil de <main>
 * @param {{step?:number, minWidth?:number, bigGap?:number}} [opts]
 *   step: separación entre líneas de barrido (px). minWidth: un tramo vacío solo cuenta si
 *   está vacío en todo un ancho de minWidth px alrededor de la línea (así el canal de 16 px
 *   entre dos tarjetas vecinas no cuenta como hueco). bigGap: desde qué alto un tramo suma
 *   a deadArea.
 * @returns {{maxGap:number, at:{x:number,top:number,bottom:number}|null, deadArea:number,
 *            deadRatio:number, lines:number}}
 *   maxGap: tramo vacío vertical más largo (px); deadArea: suma de tramos >= bigGap por el
 *   paso de línea (px²); deadRatio: deadArea / área útil; lines: líneas con contenido.
 */
export function gapsFromRects(rects, area, opts = {}) {
  const step = opts.step || 8;
  const half = (opts.minWidth ?? 48) / 2;
  const bigGap = opts.bigGap ?? 120;
  const out = { maxGap: 0, at: null, deadArea: 0, deadRatio: 0, lines: 0 };
  const w = area.right - area.left;
  const h = area.bottom - area.top;
  if (!(w > 0) || !(h > 0)) return out;
  const valid = (rects || []).filter((r) => r && r.right > r.left && r.bottom > r.top);
  const lines = [];
  for (let x = area.left + step / 2; x < area.right; x += step) {
    const spans = valid
      .filter((r) => r.left <= x && r.right >= x)
      .map((r) => [Math.max(r.top, area.top), Math.min(r.bottom, area.bottom)])
      .filter(([a, b]) => b > a);
    // Líneas sin ningún contenido (márgenes, el canal entre columnas) no cuentan.
    if (spans.length) lines.push({ x, spans });
  }
  out.lines = lines.length;
  for (const line of lines) {
    const spans = lines
      .filter((o) => Math.abs(o.x - line.x) <= half)
      .flatMap((o) => o.spans)
      .sort((p, q) => p[0] - q[0]);
    // Desde el borde superior útil de <main>: así cuenta también una pista que empieza
    // muy abajo (el padding de cabecera de una tarjeta son ~20-30 px, muy por debajo de
    // cualquier umbral).
    let cursor = area.top;
    const gaps = [];
    for (const [a, b] of spans) {
      if (a > cursor) gaps.push([cursor, a]);
      cursor = Math.max(cursor, b);
    }
    if (area.bottom > cursor) gaps.push([cursor, area.bottom]);
    for (const [a, b] of gaps) {
      const g = b - a;
      if (g > out.maxGap) out.maxGap = g, out.at = { x: Math.round(line.x), top: Math.round(a), bottom: Math.round(b) };
      if (g >= bigGap) out.deadArea += g * step;
    }
  }
  out.maxGap = Math.round(out.maxGap);
  out.deadArea = Math.round(out.deadArea);
  out.deadRatio = Math.round((out.deadArea / (w * h)) * 1000) / 1000;
  return out;
}

/* Se evalúa en la página (sin closures): devuelve {rects, area} en coordenadas de documento. */
export function collectContentRects() {
  const main = document.querySelector('main');
  const cs = getComputedStyle(main);
  const mr = main.getBoundingClientRect();
  const sy = window.scrollY;
  const sx = window.scrollX;
  const area = {
    left: mr.left + sx + parseFloat(cs.paddingLeft),
    right: mr.right + sx - parseFloat(cs.paddingRight),
    top: mr.top + sy + parseFloat(cs.paddingTop),
    bottom: mr.bottom + sy - parseFloat(cs.paddingBottom),
  };
  const rects = [];
  // Cada rect de contenido se ensancha a todo el ancho de SU tarjeta: lo que se mide es la
  // banda vertical ocupada, no si una línea de texto corto llega al borde derecho.
  let band = null;
  const push = (r) => {
    if (r.width > 0 && r.height > 0) rects.push({ left: band.left + sx, right: band.right + sx, top: r.top + sy, bottom: r.bottom + sy });
  };
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const REPLACED = new Set(['CANVAS', 'SVG', 'IMG', 'INPUT', 'SELECT', 'BUTTON', 'PROGRESS', 'METER', 'TEXTAREA']);
  let lowest = -Infinity;
  for (const block of main.querySelectorAll('[data-block]')) {
    if (!visible(block)) continue;
    band = block.getBoundingClientRect();
    lowest = Math.max(lowest, band.bottom + sy);
    // Texto: un rect por línea de cada nodo de texto no vacío.
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement || !visible(n.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) push(r);
    }
    // Elementos que pintan algo sin texto: reemplazados y hojas con tamaño (barras, celdas de color).
    for (const el of block.querySelectorAll('*')) {
      const tag = el.tagName.toUpperCase();
      const replaced = REPLACED.has(tag);
      if (!replaced && el.children.length) continue;
      if (!visible(el)) continue;
      if (!replaced && !el.textContent.trim()) {
        // Hoja sin texto: solo cuenta si pinta (fondo o borde); un div espaciador vacío no.
        const st = getComputedStyle(el);
        const bg = st.backgroundColor;
        const paints = (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg))
          || parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderBottomWidth) > 0;
        if (!paints) continue;
      }
      push(el.getBoundingClientRect());
    }
  }
  // El fondo útil es el de la tarjeta más baja: lo que queda por debajo hasta el borde de
  // la ventana (cuando todo cabe) no es un hueco, es que no hay nada más que enseñar.
  if (Number.isFinite(lowest)) area.bottom = Math.min(area.bottom, lowest);
  return { rects, area };
}
