'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LANGS, TABLE, msg, normLang, configLang } = require('../main-messages');

test('every message has the 8 languages', () => {
  for (const [key, row] of Object.entries(TABLE)) {
    for (const l of LANGS) assert.ok(typeof row[l] === 'string' && row[l].length, `${key}/${l}`);
  }
});

test('every key used by main.js and the Tauri shell exists, and every key is used', () => {
  const used = new Set();
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  for (const m of main.matchAll(/\bM\('([a-z_]+)'/g)) used.add(m[1]);
  const src = path.join(__dirname, '..', 'src-tauri', 'src');
  for (const f of fs.readdirSync(src).filter((n) => n.endsWith('.rs') && n !== 'messages.rs')) {
    const text = fs.readFileSync(path.join(src, f), 'utf8');
    for (const m of text.matchAll(/messages::msg\(\s*(?:if [^{]*\{\s*)?"([a-z_]+)"/g)) used.add(m[1]);
    for (const m of text.matchAll(/"(asusd_[a-z]+)"/g)) used.add(m[1]);
  }
  for (const k of used) assert.ok(TABLE[k], `missing ${k}`);
  for (const k of Object.keys(TABLE)) assert.ok(used.has(k), `unused ${k}`);
});

test('params, unknown keys and language fallbacks', () => {
  assert.strictEqual(msg('es-CO', 'json_invalid', { err: 'x' }), 'JSON inválido: x');
  assert.strictEqual(msg('de', 'json_invalid', { err: 'x' }), 'Invalid JSON: x');
  assert.strictEqual(msg('en', 'nope'), 'nope');
  assert.strictEqual(normLang('pt_BR.UTF-8'), 'pt');
});

test('configLang reads config.json, then the locale', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-msg-'));
  try {
    const env = { XDG_CONFIG_HOME: dir, LANG: 'ja_JP.UTF-8' };
    assert.strictEqual(configLang(env), 'ja');
    fs.mkdirSync(path.join(dir, 'rog-monitor'));
    fs.writeFileSync(path.join(dir, 'rog-monitor', 'config.json'), JSON.stringify({ lang: 'ko' }));
    assert.strictEqual(configLang(env), 'ko');
    fs.writeFileSync(path.join(dir, 'rog-monitor', 'config.json'), JSON.stringify({ lang: 'auto' }));
    assert.strictEqual(configLang(env, 'fr-FR'), 'fr');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
