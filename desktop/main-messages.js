'use strict';
/* Texts the main process sends to the window (errors, dialog titles, hints).
   The same table (main-messages.json) is compiled into the Tauri shell, so both
   shells say the same thing in the 8 languages. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const TABLE = require('./main-messages.json');

const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

function normLang(raw) {
  const code = String(raw || '').toLowerCase().split(/[-_.]/)[0];
  return LANGS.includes(code) ? code : 'en';
}

function msg(lang, key, params = {}) {
  const row = TABLE[key];
  if (!row) return key;
  const text = row[normLang(lang)] || row.en;
  return text.replace(/\{(\w+)\}/g, (all, name) => (name in params ? String(params[name]) : all));
}

/* The language saved in config.json ("lang"), or the system locale. */
function configLang(env = process.env, fallback = '') {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(base, 'rog-monitor', 'config.json'), 'utf8'));
    if (cfg && typeof cfg.lang === 'string' && cfg.lang && cfg.lang !== 'auto') return normLang(cfg.lang);
  } catch { /* no config yet */ }
  return normLang(fallback || env.LC_ALL || env.LC_MESSAGES || env.LANG || 'en');
}

module.exports = { LANGS, TABLE, msg, normLang, configLang };
