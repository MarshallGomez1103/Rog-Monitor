/* ROG Monitor — tarjeta del overlay (DOM), compartida por la ventana del overlay (overlay.js) y la
 * vista previa del editor (overlay-editor.js): las dos pintan exactamente los mismos nodos con las
 * mismas clases (styles/overlay-card.css), así la vista previa no puede desviarse del overlay real.
 * Recibe las filas ya calculadas por overlay-metrics.js (rows()) y un `document`; sin estado.
 * Script clásico: expone window.RogOverlayView y, bajo Node, module.exports. */
(function (root) {
  'use strict';

  const OM = (root && root.RogOverlayMetrics) || require('./overlay-metrics.js');

  function span(doc, cls, text) {
    const el = doc.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
  }

  // Una fila: etiqueta de color + una celda (clave opcional, valor blanco, unidad) por métrica.
  // El color de nivel (amarillo/naranja/rojo) solo aparece por encima de un umbral.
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

  // ponytail: se reconstruye la lista entera en cada muestra (1 Hz, < 25 nodos); si algún día hay
  // muchas más métricas, actualizar solo los textos.
  function paint(host, rows, doc) {
    if (!host) return;
    host.replaceChildren(...(rows || []).map((r) => buildRow(doc, r)));
  }

  // Clases de la tarjeta: `card` (lo que mide overlay.js), `ovc` (ámbito del CSS compartido) y la piel.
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
