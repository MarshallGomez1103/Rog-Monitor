'use strict';
// Listas de 10 en 10 (eventos, "Todos los procesos"): modelo puro de renderer/paged-list.js.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const P = require(path.join(__dirname, '..', 'renderer', 'paged-list.js'));
const rows = (n) => Array.from({ length: n }, (_, i) => i);
const t = (k, v) => `${k}:${JSON.stringify(v)}`;

test('empieza en 10 y cada clic suma 10', () => {
  let p = P.createPager();
  assert.deepStrictEqual(P.visible(p, rows(35)), rows(10));
  p = P.more(p);
  assert.strictEqual(P.visible(p, rows(35)).length, 20);
  p = P.more(P.more(p));
  assert.strictEqual(P.visible(p, rows(35)).length, 35);
  assert.strictEqual(P.hidden(p, 35), 0);
});

test('el botón dice cuántas añade y se oculta al final', () => {
  let p = P.createPager();
  assert.deepStrictEqual(P.buttonState(p, 8, t), { hidden: true, label: '', title: '' });
  assert.strictEqual(P.buttonState(p, 25, t).label, 'list.more:{"n":10}');
  p = P.more(p);
  assert.strictEqual(P.buttonState(p, 25, t).label, 'list.more:{"n":5}');
  assert.strictEqual(P.buttonState(p, 25, t).title, 'list.more_title:{"shown":20,"total":25}');
  assert.strictEqual(P.buttonState(P.more(p), 25, t).hidden, true);
});

test('reset vuelve a 10; paso inválido cae a 10; filas nulas no rompen', () => {
  assert.strictEqual(P.reset(P.more(P.createPager())).limit, 10);
  assert.strictEqual(P.createPager(0).step, 10);
  assert.strictEqual(P.createPager(2.5).step, 10);
  assert.strictEqual(P.createPager(5).limit, 5);
  assert.deepStrictEqual(P.visible(P.createPager(), null), []);
  assert.strictEqual(P.hidden(P.createPager(), undefined), 0);
});

test('syncButton pinta el botón y tolera que no exista', () => {
  const attrs = {};
  const btn = { setAttribute: (k, v) => { attrs[k] = v; } };
  P.syncButton(btn, P.createPager(), 12, t);
  assert.strictEqual(btn.hidden, false);
  assert.strictEqual(btn.textContent, 'list.more:{"n":2}');
  assert.strictEqual(attrs['aria-hidden'], 'false');
  P.syncButton(btn, P.createPager(), 3, t);
  assert.strictEqual(btn.hidden, true);
  assert.doesNotThrow(() => P.syncButton(null, P.createPager(), 3, t));
});
