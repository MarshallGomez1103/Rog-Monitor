'use strict';
// i18n.apply(): a leading pictograph goes in its own span (so a theme can hide it) and
// data-i18n-vars fills the variables of a string applied from the markup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.join(__dirname, '..', 'renderer', 'i18n.js');
const SOURCE = fs.readFileSync(file, 'utf8');

function load(lang = 'en') {
  const elements = [];
  const document = {
    readyState: 'complete',
    documentElement: {},
    querySelectorAll: (sel) => elements.filter((el) => (sel === '[data-i18n]' ? el.dataset.i18n : el.dataset.i18nAttr)),
    addEventListener() {},
  };
  const store = new Map([['lang', lang]]);
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  const window = {};
  vm.runInNewContext(SOURCE, { window, document, localStorage }, { filename: file });
  const el = (dataset) => {
    const node = { dataset, textContent: '', innerHTML: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    elements.push(node);
    return node;
  };
  return { i18n: window.i18n, t: window.t, el };
}

test('a leading pictograph is wrapped in .i18n-glyph and the rest stays escaped text', () => {
  const { i18n, el } = load('en');
  i18n.register({
    'x.glyph': { en: '🌡 CPU temp < 5 & more', es: '🌡 Alerta' },
    'x.vs16': { en: '⚠️ Low RPM', es: '⚠️ RPM bajas' },
    'x.tagged': { en: '⚡ Power <b>limit</b>', es: '⚡ <b>Límite</b>' },
    'x.plain': { en: 'Plain text', es: 'Texto' },
    'x.inner': { en: 'Unlock 🔒 later', es: 'Luego 🔒' },
  });
  const glyph = el({ i18n: 'x.glyph' });
  const vs16 = el({ i18n: 'x.vs16' });
  const tagged = el({ i18n: 'x.tagged' });
  const plain = el({ i18n: 'x.plain' });
  const inner = el({ i18n: 'x.inner' });
  i18n.apply();
  assert.equal(glyph.innerHTML, '<span class="i18n-glyph" aria-hidden="true">🌡</span> CPU temp &lt; 5 &amp; more');
  assert.equal(vs16.innerHTML, '<span class="i18n-glyph" aria-hidden="true">⚠️</span> Low RPM');
  assert.equal(tagged.innerHTML, '<span class="i18n-glyph" aria-hidden="true">⚡</span> Power <b>limit</b>');
  // no leading pictograph: plain text as before, and a pictograph in the middle is left alone
  assert.equal(plain.textContent, 'Plain text');
  assert.equal(plain.innerHTML, '');
  assert.equal(inner.textContent, 'Unlock 🔒 later');
});

test('data-i18n-vars fills the variables; bad JSON falls back to the raw string', () => {
  const { i18n, t, el } = load('en');
  i18n.register({ 'x.count': { en: 'Unique keys pressed: {n}', es: 'Teclas únicas pulsadas: {n}' } });
  const ok = el({ i18n: 'x.count', i18nVars: '{"n":7}' });
  const bad = el({ i18n: 'x.count', i18nVars: '{n:' });
  const none = el({ i18n: 'x.count' });
  i18n.apply();
  assert.equal(ok.textContent, 'Unique keys pressed: 7');
  assert.equal(bad.textContent, 'Unique keys pressed: {n}');
  assert.equal(none.textContent, 'Unique keys pressed: {n}');
  i18n.set('es');
  assert.equal(ok.textContent, 'Teclas únicas pulsadas: 7');
  assert.equal(t('x.count', { n: 3 }), 'Teclas únicas pulsadas: 3');
});

test('new strings of the UI audit exist in the 8 languages', () => {
  const { i18n } = load('en');
  const dict = i18n.dump();
  for (const key of ['theme.size_normal', 'wizard.step0_sub']) {
    for (const lang of i18n.LANGS) assert.ok(dict[key] && dict[key][lang], `${key} missing in ${lang}`);
  }
  // the language button shows the language code in some themes: the hint names it in words
  for (const lang of i18n.LANGS) assert.doesNotMatch(dict['wizard.step0_sub'][lang], /A文|🌐/);
});
