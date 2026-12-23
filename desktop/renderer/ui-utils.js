/* Utilidades compartidas del renderer; sin dependencias del DOM. */
(function (root) {
  'use strict';

  function escapeHtml(value, nullAsEmpty = true) {
    return String(nullAsEmpty && value == null ? '' : value).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function lsGet(key, fallback = null, storage) {
    try {
      const value = (storage === undefined ? root.localStorage : storage).getItem(key);
      return value == null ? fallback : value;
    } catch (_) { return fallback; }
  }

  function lsSet(key, value, storage) {
    try { (storage === undefined ? root.localStorage : storage).setItem(key, String(value)); }
    catch (_) { /* El almacenamiento puede estar bloqueado. */ }
  }

  function tempClass(temp, limits = [70, 85, 92], classes = ['t-cold', 't-normal', 't-hot', 't-critical'], missing = '') {
    if (temp == null) return missing;
    const [lo, mid, hi] = limits || [70, 85, 92];
    if (temp < lo) return classes[0];
    if (temp < mid) return classes[1];
    if (temp < hi) return classes[2];
    return classes[3];
  }

  /*
   * Canvas charts follow the theme through the CSS custom property --chart-style:
   * "flat" (the New UI theme: no gradients, no glow, square markers) or anything else for
   * the default look (fade under the line, soft glow, round markers).
   */
  function chartFlat() {
    try { return root.getComputedStyle(root.document.documentElement).getPropertyValue('--chart-style').trim() === 'flat'; }
    catch (_) { return false; }
  }

  /* Fill under a line: one faint solid tint (flat) or a fade from `topAlpha` to transparent.
     `color` is #rrggbb and the alphas are two hex digits, as the callers already used them. */
  function areaFill(ctx, y0, y1, color, topAlpha = '55', flat = chartFlat()) {
    if (flat) return color + '1f';
    const grad = ctx.createLinearGradient(0, y0, 0, y1);
    grad.addColorStop(0, color + topAlpha);
    grad.addColorStop(1, color + '00');
    return grad;
  }

  /* Glow (shadowBlur) of a line: none when flat. */
  function lineGlow(px, flat = chartFlat()) {
    return flat ? 0 : px;
  }

  /* Adds a point marker to the current path: a square of side 2r (flat) or a circle of radius r. */
  function dot(ctx, x, y, r, flat = chartFlat()) {
    if (flat) ctx.rect(x - r, y - r, 2 * r, 2 * r);
    else ctx.arc(x, y, r, 0, Math.PI * 2);
  }

  /* A network rate, written the same way wherever one is shown. */
  function fmtRate(mbps, noData) {
    if (typeof mbps !== 'number' || !Number.isFinite(mbps) || mbps < 0) return noData;
    if (mbps === 0) return '0 kb/s';
    if (mbps < 1) return `${Math.round(mbps * 1000)} kb/s`;
    if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gb/s`;
    return `${mbps.toFixed(1)} Mb/s`;
  }

  const api = { escapeHtml, fmtRate, lsGet, lsSet, tempClass, chartFlat, areaFill, lineGlow, dot };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogUiUtils = api;
})(typeof window !== 'undefined' ? window : null);
