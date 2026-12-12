'use strict';
// Medidor de espacio muerto del e2e (scripts/layout-gaps.mjs, función pura gapsFromRects).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
let G;
test.before(async () => { G = await import(path.join(ROOT, 'scripts', 'layout-gaps.mjs')); });

const R = (left, top, right, bottom) => ({ left, top, right, bottom });
const AREA = R(0, 0, 400, 1000);

test('tarjetas pegadas sin hueco: tramo máximo = separación entre ellas', () => {
  const g = G.gapsFromRects([R(0, 0, 400, 480), R(0, 500, 400, 1000)], AREA);
  assert.equal(g.maxGap, 20);
  assert.equal(g.deadArea, 0);
  assert.ok(g.lines > 0);
});

test('franja vacía al pie de una columna corta cuenta hasta el fondo útil', () => {
  const area = R(0, 0, 800, 1000);
  const g = G.gapsFromRects([R(0, 0, 400, 1000), R(416, 0, 800, 300)], area);
  assert.equal(g.maxGap, 700);
  assert.ok(g.at.x > 416 && g.at.top === 300 && g.at.bottom === 1000);
  assert.ok(g.deadArea > 0 && g.deadRatio > 0);
});

test('el canal estrecho entre dos tarjetas vecinas no es un hueco', () => {
  // Arriba una tarjeta ancha; debajo dos con un canal de 16 px entre ellas.
  const g = G.gapsFromRects([R(0, 0, 800, 100), R(0, 120, 392, 1000), R(408, 120, 800, 1000)], R(0, 0, 800, 1000));
  assert.ok(g.maxGap < 50, `maxGap ${g.maxGap}`);
});

test('una pista que empieza muy abajo también es hueco (desde el borde superior)', () => {
  const g = G.gapsFromRects([R(0, 200, 400, 1000)], AREA);
  assert.equal(g.maxGap, 200);
  assert.equal(g.at.top, 0);
});

test('opciones: bigGap decide qué suma al área muerta; rects inválidos se ignoran', () => {
  const rects = [R(0, 0, 400, 400), R(0, 500, 400, 1000), null, R(10, 10, 5, 5)];
  assert.equal(G.gapsFromRects(rects, AREA, { bigGap: 200 }).deadArea, 0);
  assert.ok(G.gapsFromRects(rects, AREA, { bigGap: 50, step: 10, minWidth: 0 }).deadArea > 0);
});

test('área vacía o sin contenido devuelve ceros', () => {
  assert.deepEqual(G.gapsFromRects([], R(0, 0, 0, 0)), { maxGap: 0, at: null, deadArea: 0, deadRatio: 0, lines: 0 });
  assert.equal(G.gapsFromRects(null, AREA).lines, 0);
  assert.equal(G.gapsFromRects([R(500, 0, 600, 100)], AREA).maxGap, 0);
});

test('collectContentRects se puede serializar para evaluarlo en la página', () => {
  const src = G.collectContentRects.toString();
  assert.match(src, /^function collectContentRects\(\)/);
  assert.match(src, /checkVisibility/);
});

test('collectContentRects con un DOM falso: texto, hojas que pintan, ocultos y fondo útil', () => {
  const rect = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t });
  const el = (tag, r, opts = {}) => ({
    tagName: tag, children: opts.children || [], textContent: opts.text || '',
    style: opts.style || {}, hidden: !!opts.hidden,
    getBoundingClientRect: () => r,
    checkVisibility: () => !opts.hidden,
  });
  const bar = el('div', rect(10, 60, 200, 64), { style: { backgroundColor: 'rgb(1, 2, 3)' } });
  const spacer = el('div', rect(10, 70, 200, 300), { style: { backgroundColor: 'rgba(0, 0, 0, 0)' } });
  const bordered = el('hr', rect(10, 80, 200, 81), { style: { backgroundColor: 'transparent', borderTopWidth: '1px' } });
  const canvas = el('canvas', rect(10, 90, 200, 190));
  const label = el('span', rect(10, 20, 80, 36), { text: 'CPU' });
  const ghost = el('div', rect(10, 400, 200, 500), { text: 'x', hidden: true });
  const wrap = el('div', rect(0, 0, 0, 0), { children: [label] });
  const textNode = { textContent: 'CPU', parentElement: label };
  const blank = { textContent: '   ', parentElement: label };
  const block = el('article', rect(0, 0, 400, 250));
  block.querySelectorAll = () => [wrap, label, bar, spacer, bordered, canvas, ghost];
  const hiddenBlock = el('article', rect(0, 600, 400, 900), { hidden: true });
  const main = {
    getBoundingClientRect: () => rect(0, 0, 400, 1000),
    querySelectorAll: () => [block, hiddenBlock],
    style: { paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' },
  };
  const ctx = {
    window: { scrollX: 0, scrollY: 100 },
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: (e) => e.style,
    document: {
      querySelector: () => main,
      createTreeWalker: () => { const nodes = [textNode, blank]; return { nextNode: () => nodes.shift() || null }; },
      createRange: () => ({ selectNodeContents() {}, getClientRects: () => [rect(10, 20, 40, 36), rect(0, 0, 0, 0)] }),
    },
  };
  // Globales del navegador solo durante la llamada (la función no usa closures).
  const saved = {};
  for (const k of Object.keys(ctx)) { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); globalThis[k] = ctx[k]; }
  let out;
  try { out = G.collectContentRects(); } finally {
    for (const k of Object.keys(ctx)) {
      if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k];
    }
  }
  // fondo útil = la tarjeta visible más baja (250 + scroll 100), no el de <main>
  assert.deepEqual(out.area, { left: 0, right: 400, top: 100, bottom: 350 });
  const tops = out.rects.map((r) => r.top).sort((a, b) => a - b);
  // texto (120), label (120), barra (160), hr con borde (180), canvas (190); sin espaciador ni oculto
  assert.deepEqual(tops, [120, 120, 160, 180, 190]);
  assert.ok(out.rects.every((r) => r.left === 0 && r.right === 400), 'ensanchados al ancho de su tarjeta');
});
