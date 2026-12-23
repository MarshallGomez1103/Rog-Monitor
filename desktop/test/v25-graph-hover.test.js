'use strict';
// Reading a chart with the cursor, and the axis that follows the data.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../renderer/v25-graph.js');

function fakeDocument() {
  const make = (tag) => {
    const attrs = {};
    const on = {};
    return {
      tagName: tag, className: '', textContent: '', hidden: false, style: {}, children: [], offsetWidth: 100, on,
      setAttribute(k, v) { attrs[k] = String(v); if (k === 'class') this.className = String(v); },
      getAttribute(k) { return k in attrs ? attrs[k] : null; },
      appendChild(c) { this.children.push(c); return c; },
      append(...c) { this.children.push(...c); },
      replaceChildren(...c) { this.children = c; },
      addEventListener(type, fn) { on[type] = fn; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    };
  };
  return { createElement: make, createElementNS: (_ns, tag) => make(tag) };
}
const all = (node, cls, out = []) => {
  if (String(node.className).split(' ').includes(cls)) out.push(node);
  node.children.forEach((c) => all(c, cls, out));
  return out;
};
const textOf = (node) => node.textContent + node.children.map(textOf).join('');

function chart(opts) {
  const doc = fakeDocument();
  const root = doc.createElement('div');
  const ctrl = G.createGraphController(root, { document: doc, resource: 'cpu', ...opts });
  const [box] = all(root, 'v25-graph-box');
  return { root, ctrl, box, at: (x) => box.on.pointermove({ clientX: x }), leave: () => box.on.pointerleave({}) };
}

test('the cursor shows the value under it and how long ago it was', () => {
  const c = chart({ tl: 'Temperature', tr: '100 °C' });
  c.ctrl.update([60, 61, 67.1, 64, 62]);
  c.at(100);
  const [tip] = all(c.root, 'v25-graph-tip');
  assert.equal(tip.hidden, false);
  assert.equal(textOf(tip), '67.1 °C · 2 s ago');
  const [dot] = all(c.root, 'v25-graph-dot');
  assert.equal(dot.style.left, '50%');
  assert.equal(dot.style.top, '32.9%');
  c.leave();
  assert.equal(tip.hidden, true);
  assert.equal(dot.hidden, true);
});

test('a still cursor follows new readings, and a gap says there is no data', () => {
  const c = chart({ unit: '%', mini: true });
  c.ctrl.update([10, 20, 30]);
  c.at(200);
  const [tip] = all(c.root, 'v25-graph-tip');
  assert.equal(textOf(tip), '30.0 % · now');
  c.ctrl.update([20, 30, 45]);
  assert.equal(textOf(tip), '45.0 % · now');
  c.ctrl.update([20, 30, NaN]);
  assert.equal(textOf(tip), 'no data · now');
  assert.equal(all(c.root, 'v25-graph-dot')[0].hidden, true);
});

test('the note stays inside the chart at both ends', () => {
  const c = chart({ tr: '100 %' });
  c.ctrl.update([1, 2, 3]);
  const [box] = all(c.root, 'v25-graph-box');
  c.at(0);
  const [tip] = all(box, 'v25-graph-tip');
  assert.equal(tip.style.left, '0px');
  c.at(200);
  assert.equal(tip.style.left, '100px');
});

test('two series show both values; a label that is not a scale gives no unit', () => {
  const c = chart({ tr: '50 MB/s', secondaryResource: 'mem' });
  c.ctrl.update([1, 12.34], [2, 4]);
  c.at(200);
  assert.equal(textOf(all(c.root, 'v25-graph-tip')[0]), '12.3 / 4.0 MB/s · now');
  c.ctrl.setLabels({ tr: 'Shared memory' });
  c.at(200);
  assert.equal(textOf(all(c.root, 'v25-graph-tip')[0]), '12.3 / 4.0 · now');
});

test('large values have no decimals and a caller can format its own', () => {
  const rpm = chart({ tr: '7000 rpm' });
  rpm.ctrl.update([3800, 3805.4], null, { max: 7000 });
  rpm.at(200);
  assert.equal(textOf(all(rpm.root, 'v25-graph-tip')[0]), '3805 rpm · now');
  const net = chart({ tr: '10 Mb/s', format: (v) => `${v * 1000} kb/s` });
  net.ctrl.update([0.1, 0.5]);
  net.at(200);
  assert.equal(textOf(all(net.root, 'v25-graph-tip')[0]), '500 kb/s · now');
});

test('the axis shows the range the chart is drawn with', () => {
  const c = chart({ axis: true });
  c.ctrl.update([66, 68, 71], null, { min: 60, max: 75 });
  assert.equal(all(c.root, 'v25-graph-hi')[0].textContent, '75');
  assert.equal(all(c.root, 'v25-graph-lo')[0].textContent, '60');
});

test('sidebar thumbnails have no cursor', () => {
  const doc = fakeDocument();
  const root = doc.createElement('div');
  G.createGraphController(root, { document: doc, thumb: true });
  assert.equal(all(root, 'v25-graph-box').length, 0);
});

test('zoomRange steps by 5, keeps at least 10 units and never invents a range', () => {
  assert.deepEqual(G.zoomRange([61.2, 72, NaN]), { min: 60, max: 75 });
  assert.deepEqual(G.zoomRange([57, 57]), { min: 55, max: 65 });
  assert.deepEqual(G.zoomRange([12.8, 3], 0), { min: 0, max: 15 });
  assert.equal(G.zoomRange([NaN, null]), null);
});

test('with two lines, a missing one keeps its place', () => {
  const c = chart({ unit: 'W', secondaryResource: 'gpu' });
  c.ctrl.update([NaN, NaN, 8], [1, 28, NaN]);
  c.at(100);
  assert.equal(textOf(all(c.root, 'v25-graph-tip')[0]), '— / 28.0 W · 1 s ago');
  c.at(200);
  assert.equal(textOf(all(c.root, 'v25-graph-tip')[0]), '8.0 / — W · now');
});
