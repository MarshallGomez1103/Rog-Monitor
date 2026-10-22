'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'ui-utils.js');
const U = require(file);

test('escapeHtml conserva los contratos de null y escapa los cinco caracteres de HTML', () => {
  assert.equal(U.escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  for (const value of [null, undefined]) assert.equal(U.escapeHtml(value), '');
  assert.equal(U.escapeHtml(null, false), 'null');
  assert.equal(U.escapeHtml(undefined, false), 'undefined');
  for (const value of [0, false, 'normal', 'á漢글']) assert.equal(U.escapeHtml(value), String(value));
});

test('lsGet/lsSet conservan vacío y cero, aplican fallback y aíslan almacenamiento bloqueado', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.equal(U.lsGet('missing', null, storage), null);
  assert.equal(U.lsGet('missing', 850, storage), 850);
  U.lsSet('empty', '', storage); U.lsSet('zero', 0, storage);
  assert.equal(U.lsGet('empty', 'fallback', storage), '');
  assert.equal(U.lsGet('zero', 850, storage), '0');
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  assert.equal(U.lsGet('x', 10, blocked), 10);
  assert.doesNotThrow(() => U.lsSet('x', 10, blocked));
  assert.equal(U.lsGet('x'), null);
  assert.doesNotThrow(() => U.lsSet('x', 10));
});

test('clasificación de temperatura conserva umbrales exactos, clases y ausencia de app y núcleos', () => {
  for (const [temp, expected] of [[null, ''], [undefined, ''], [69.9, 't-cold'], [70, 't-normal'],
    [84.9, 't-normal'], [85, 't-hot'], [91.9, 't-hot'], [92, 't-critical'], [NaN, 't-critical']]) {
    assert.equal(U.tempClass(temp), expected, String(temp));
  }
  const limits = Object.freeze([60, 78, 90]);
  const classes = Object.freeze(['c-cold', 'c-normal', 'c-hot', 'c-crit']);
  for (const [temp, expected] of [[null, 'c-na'], [59.9, 'c-cold'], [60, 'c-normal'],
    [77.9, 'c-normal'], [78, 'c-hot'], [89.9, 'c-hot'], [90, 'c-crit']]) {
    assert.equal(U.tempClass(temp, limits, classes, 'c-na'), expected);
  }
});

test('script clásico expone RogUiUtils y resuelve localStorage dentro del try', () => {
  const window = {};
  Object.defineProperty(window, 'localStorage', { get() { throw Error('denied'); } });
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  assert.equal(window.RogUiUtils.lsGet('x', 'fallback'), 'fallback');
  assert.doesNotThrow(() => window.RogUiUtils.lsSet('x', 1));
  const values = new Map();
  const store = { getItem: (k) => values.get(k), setItem: (k, v) => values.set(k, v) };
  const normal = { localStorage: store };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window: normal }, { filename: file });
  normal.RogUiUtils.lsSet('x', 25);
  assert.equal(normal.RogUiUtils.lsGet('x'), '25');
});

test('adaptadores locales delegan al módulo compartido conservando sus parámetros', () => {
  function adapter(name, fileName, api, globals = {}) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', fileName), 'utf8');
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    let end = source.indexOf('{', start), depth = 1;
    while (depth) { end++; if (source[end] === '{') depth++; if (source[end] === '}') depth--; }
    return vm.runInNewContext('(' + source.slice(start, end + 1) + ')', { window: { RogUiUtils: api }, ...globals });
  }
  const calls = [];
  const api = Object.fromEntries(['escapeHtml', 'tempClass', 'lsGet', 'lsSet'].map((name) =>
    [name, (...args) => { calls.push([name, ...args]); return 'shared'; }]));
  assert.equal(adapter('escapeHtml', 'cores.js', api)(null), 'shared');
  assert.deepEqual(calls.pop(), ['escapeHtml', null]);
  assert.equal(adapter('escapeHtml', 'game-session.js', api)(null), 'shared');
  assert.deepEqual(calls.pop(), ['escapeHtml', null, false]);
  assert.equal(adapter('escapeHtmlLocal', 'power.js', api)(null), 'shared');
  assert.deepEqual(calls.pop(), ['escapeHtml', null, false]);
  assert.equal(adapter('escapeHtmlLocal', 'power.js', api, { escapeHtml: () => 'global' })(null), 'global');
  assert.equal(adapter('lsGet', 'game-session.js', api)('key', 850), 'shared');
  assert.deepEqual(calls.pop(), ['lsGet', 'key', 850]);
  assert.equal(adapter('lsSet', 'game-session.js', api)('key', 0), 'shared');
  assert.deepEqual(calls.pop(), ['lsSet', 'key', 0]);
  assert.equal(adapter('tempClass', 'cores.js', api)(78), 'shared');
  const [name, temp, limits, classes, missing] = calls.pop();
  assert.equal(name, 'tempClass'); assert.equal(temp, 78);
  assert.deepEqual(Array.from(limits), [60, 78, 90]);
  assert.deepEqual(Array.from(classes), ['c-cold', 'c-normal', 'c-hot', 'c-crit']);
  assert.equal(missing, 'c-na');
});
