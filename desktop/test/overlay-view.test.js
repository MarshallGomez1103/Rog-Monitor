'use strict';
// Tarjeta del overlay compartida (desktop/renderer/overlay-view.js, UMD): la ventana del overlay y la
// vista previa del editor pintan los mismos nodos; aquí se prueban con un document mínimo falso.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../renderer/overlay-view.js');
const M = require('../renderer/overlay-metrics.js');

function fakeDoc() {
  const el = (tag) => ({
    tag, className: '', textContent: '', style: {}, dataset: {}, children: [],
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren(...cs) { this.children = cs; },
  });
  return { createElement: el };
}

const tree = (n) => ({ cls: n.className, text: n.textContent || undefined, color: n.style.color || undefined,
  data: Object.keys(n.dataset).length ? { ...n.dataset } : undefined, kids: n.children.length ? n.children.map(tree) : undefined });

test('buildRow: etiqueta con su color y una celda por métrica (clave, valor, unidad); nivel solo sobre umbral', () => {
  const doc = fakeDoc();
  const [cpu] = M.rows({ cpu: { usage: 37, avg: 95 } }, ['cpu_usage', 'cpu_temp']);
  const row = V.buildRow(doc, cpu);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tree(row))), {
    cls: 'row', data: { row: 'cpu' }, kids: [
      { cls: 'row-label', text: 'CPU', color: '#4fb3ff' },
      { cls: 'cell', data: { metric: 'cpu_usage' }, kids: [{ cls: 'v', text: '37' }, { cls: 'u', text: '%' }] },
      { cls: 'cell', data: { metric: 'cpu_temp' }, kids: [{ cls: 'v', text: '95', color: M.PALETTE.levels.crit }, { cls: 'u', text: '°C' }] },
    ] });
  const [disk] = M.rows({ sys: { disk_io: [{ read_mbps: 1 }] } }, ['disk_read']);
  const cell = V.buildRow(doc, disk).children[1];
  assert.deepStrictEqual(cell.children.map((c) => [c.className, c.textContent]), [['k', 'RD'], ['v', '1.0'], ['u', 'MB/s']]);
});

test('paint: reemplaza las filas del host en el orden recibido; sin host o sin filas no rompe', () => {
  const doc = fakeDoc();
  const host = doc.createElement('div');
  V.paint(host, M.rows(M.SAMPLE_STATS, ['fps', 'cpu_temp'], null, ['fps', 'cpu']), doc);
  assert.deepStrictEqual(host.children.map((r) => r.dataset.row), ['fps', 'cpu']);
  V.paint(host, null, doc);
  assert.deepStrictEqual(host.children, []);
  assert.doesNotThrow(() => V.paint(null, [], doc));
});

test('cardClass / profileText: clases de la tarjeta por piel; perfil en mayúsculas o "—"', () => {
  assert.strictEqual(V.cardClass('compact'), 'card ovc skin-compact');
  assert.strictEqual(V.cardClass(undefined), 'card ovc skin-mango');
  assert.strictEqual(V.profileText({ asus_profile: 'balanced' }), 'BALANCED');
  assert.strictEqual(V.profileText({}), '—');
  assert.strictEqual(V.profileText(null), '—');
});
