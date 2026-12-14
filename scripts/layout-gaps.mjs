// Dashboard "dead space" meter (roadmap: Smarter, space-aware layout).
// scripts/e2e-smoke.mjs uses it inside Electron and desktop/test/layout-gaps.test.js tests it.
//
// Idea: <main> is swept with vertical lines every `step` px. On each line the vertical
// spans with PAINTED CONTENT (text, canvas, svg, buttons, bars… inside the visible
// blocks; each span covers the full width of its card) are merged, and the longest empty span between the top edge of the
// content and the bottom of the lowest card is measured. That way a gap between cards,
// the empty inside of a stretched card or the empty strip under the shortest column all count the same.
//
// gapsFromRects is pure (no DOM) so it can be tested with node:test; collectContentRects
// is serialized with .toString() and evaluated in the page.

/**
 * @param {{left:number,top:number,right:number,bottom:number}[]} rects painted content
 * @param {{left:number,top:number,right:number,bottom:number}} area usable area of <main>
 * @param {{step?:number, minWidth?:number, bigGap?:number}} [opts]
 *   step: spacing between sweep lines (px). minWidth: an empty span only counts if it is
 *   empty across a full minWidth px around the line (so the 16 px channel between two
 *   neighbouring cards does not count as a gap). bigGap: from what height a span adds
 *   to deadArea.
 * @returns {{maxGap:number, at:{x:number,top:number,bottom:number}|null, deadArea:number,
 *            deadRatio:number, lines:number}}
 *   maxGap: longest empty vertical span (px); deadArea: sum of spans >= bigGap times the
 *   line step (px²); deadRatio: deadArea / usable area; lines: lines with content.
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
    // Lines with no content at all (margins, the channel between columns) do not count.
    if (spans.length) lines.push({ x, spans });
  }
  out.lines = lines.length;
  for (const line of lines) {
    const spans = lines
      .filter((o) => Math.abs(o.x - line.x) <= half)
      .flatMap((o) => o.spans)
      .sort((p, q) => p[0] - q[0]);
    // From the usable top edge of <main>: that way a track that starts very low also
    // counts (a card's header padding is ~20-30 px, far below any threshold).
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

/* Evaluated in the page (no closures): returns {rects, area} in document coordinates. */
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
  // Each content rect is widened to the full width of ITS card: what is measured is the
  // occupied vertical band, not whether a short line of text reaches the right edge.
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
    // Text: one rect per line of each non-empty text node.
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement || !visible(n.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) push(r);
    }
    // Elements that paint something without text: replaced elements and sized leaves (bars, color cells).
    for (const el of block.querySelectorAll('*')) {
      const tag = el.tagName.toUpperCase();
      const replaced = REPLACED.has(tag);
      if (!replaced && el.children.length) continue;
      if (!visible(el)) continue;
      if (!replaced && !el.textContent.trim()) {
        // Leaf without text: only counts if it paints (background or border); an empty spacer div does not.
        const st = getComputedStyle(el);
        const bg = st.backgroundColor;
        const paints = (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg))
          || parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderBottomWidth) > 0;
        if (!paints) continue;
      }
      push(el.getBoundingClientRect());
    }
  }
  // The usable bottom is that of the lowest card: what is left below it down to the window
  // edge (when everything fits) is not a gap, there is simply nothing more to show.
  if (Number.isFinite(lowest)) area.bottom = Math.min(area.bottom, lowest);
  return { rects, area };
}
