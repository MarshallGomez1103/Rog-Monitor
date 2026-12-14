/* ROG Monitor — overlay card (DOM), shared by the overlay window (overlay.js) and the
 * editor preview (overlay-editor.js): both paint exactly the same nodes with the
 * same classes (styles/overlay-card.css), so the preview cannot drift from the real overlay.
 * Takes the rows already computed by overlay-metrics.js (rows()) and a `document`; stateless.
 * Classic script: exposes window.RogOverlayView and, under Node, module.exports. */
(function (root) {
  'use strict';

  const OM = (root && root.RogOverlayMetrics) || require('./overlay-metrics.js');

  function span(doc, cls, text) {
    const el = doc.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
  }

  // One row: colour label + one cell (optional key, white value, unit) per metric.
  // The level colour (yellow/orange/red) only appears above a threshold.
  function buildRow(doc, r) {
    const row = doc.createElement('div');
    row.className = 'row';
    row.dataset.row = r.id;
    const label = span(doc, 'row-label', r.label);
    label.style.color = r.color;
    row.appendChild(label);
    for (const c of r.cells) {
      const cell = doc.createElement('span');
      cell.className = 'cell';
      cell.dataset.metric = c.metric;
      if (c.key) cell.appendChild(span(doc, 'k', c.key));
      const v = span(doc, 'v', c.text);
      if (c.level && c.level !== 'ok') v.style.color = OM.PALETTE.levels[c.level];
      cell.appendChild(v);
      cell.appendChild(span(doc, 'u', c.unit));
      row.appendChild(cell);
    }
    return row;
  }

  // ponytail: the whole list is rebuilt on every sample (1 Hz, < 25 nodes); if one day there are
  // many more metrics, update only the texts.
  function paint(host, rows, doc) {
    if (!host) return;
    host.replaceChildren(...(rows || []).map((r) => buildRow(doc, r)));
  }

  // Card classes: `card` (what overlay.js measures), `ovc` (scope of the shared CSS) and the skin.
  function cardClass(skin) {
    return `card ovc ${OM.skinClass(skin)}`;
  }

  function profileText(stats) {
    return stats && stats.asus_profile ? String(stats.asus_profile).toUpperCase() : '—';
  }

  const api = { buildRow, paint, cardClass, profileText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogOverlayView = api;
})(typeof window !== 'undefined' ? window : null);
