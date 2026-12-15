#!/usr/bin/env node
// ROG Monitor — WCAG contrast check for the 3 v25 themes (neon, dark, light) + overlay skins.
// Parses palette and resource variables directly out of desktop/renderer/styles/adw.css (no deps).
//   node scripts/contrast-check.mjs          -> table + summary, exit 1 if any pair fails
//   node scripts/contrast-check.mjs --all    -> print every pair, not only the failures
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const adwCss = readFileSync(join(root, 'desktop/renderer/styles/adw.css'), 'utf8');
const showAll = process.argv.includes('--all');

// ---- parse `html[data-theme="x"] { --var: val; ... }` blocks from adw.css ----
const THEME_IDS = ['neon', 'dark', 'light'];
const themes = {};
for (const name of THEME_IDS) {
  const re = new RegExp(`html\\[data-theme="${name}"\\][^{]*\\{([^}]*)\\}`, 'g');
  const vars = {};
  let matched = false;
  for (const match of adwCss.matchAll(re)) {
    matched = true;
    const body = match[1].replace(/\/\*[^]*?\*\//g, '');
    for (const d of body.matchAll(/(--[a-z-]+)\s*:\s*([^;]+);/g)) {
      vars[d[1]] = d[2].trim();
    }
  }
  if (!matched) {
    console.error(`Missing theme block in adw.css: ${name}`);
    process.exit(2);
  }
  themes[name] = vars;
}

// ---- colour maths (supports #hex, #rgb, and alpha-composited rgba()) ----
const parseColor = (spec) => {
  const s = String(spec).trim();
  if (s.startsWith('#')) {
    let h = s.slice(1);
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6) throw new Error(`Invalid hex color: ${spec}`);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1);
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(s);
  if (!m) throw new Error(`Unsupported color syntax: ${spec}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
};

const compositeOver = (fgSpec, bgSpec) => {
  const [fr, fg, fb, fa] = parseColor(fgSpec);
  const [br, bg, bb, ba] = parseColor(bgSpec);
  if (ba !== 1) throw new Error(`Background must be opaque: ${bgSpec}`);
  if (fa >= 1) return [fr, fg, fb];
  return [fr * fa + br * (1 - fa), fg * fa + bg * (1 - fa), fb * fa + bb * (1 - fa)];
};

const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (fgSpec, bgSpec) => {
  const l1 = lum(compositeOver(fgSpec, bgSpec));
  const l2 = lum(parseColor(bgSpec).slice(0, 3));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

const rows = [];
for (const theme of THEME_IDS) {
  const v = themes[theme];
  const add = (pair, fg, bg, min, kind) => {
    const r = ratio(fg, bg);
    rows.push({ theme, pair, r, min, kind, ok: r >= min });
  };
  for (const surf of ['bg', 'side', 'view', 'card', 'head']) {
    add(`fg/${surf}`, v['--fg'], v[`--${surf}`], 4.5, 'text');
  }
  for (const tok of ['dim', 'acc', 'warn', 'bad', 'ok']) {
    for (const surf of ['card', 'bg']) {
      add(`${tok}/${surf}`, v[`--${tok}`], v[`--${surf}`], 4.5, 'text');
    }
  }
  add('accfg/acc', v['--accfg'], v['--acc'], 4.5, 'text');
  for (const res of ['cpu', 'mem', 'gpu', 'disk', 'net', 'fan', 'bat', 'tmp']) {
    for (const surf of ['card', 'bg']) {
      add(`${res}/${surf}`, v[`--${res}`], v[`--${surf}`], 3.0, 'ui');
    }
  }
}

const f = (n) => n.toFixed(2).padStart(5);
const fails = rows.filter((r) => !r.ok);
const list = showAll ? rows : fails;
console.log(`themes: ${THEME_IDS.length} (${THEME_IDS.join(', ')}), ${rows.length} pairs checked`);
console.log('theme   pair            ratio  min  kind');
for (const r of list) {
  console.log(`${r.theme.padEnd(7)} ${r.pair.padEnd(15)} ${f(r.r)}  ${r.min}  ${r.kind}${r.ok ? '' : '  FAIL'}`);
}
console.log('\nworst case per pair:');
const byPair = {};
for (const r of rows) if (!byPair[r.pair] || r.r < byPair[r.pair].r) byPair[r.pair] = r;
for (const [p, r] of Object.entries(byPair)) {
  console.log(`  ${p.padEnd(15)} min ${f(r.r)} (${r.theme}) need ${r.min} ${r.ok ? 'ok' : 'FAIL'}`);
}

// ---- overlay skins (fixed palette, independent of the app theme) ----
const OM = createRequire(import.meta.url)(join(root, 'desktop/renderer/overlay-metrics.js'));
const overlayRows = OM.SKIN_IDS.flatMap((skin) => OM.skinContrast(skin).map((p) => ({ skin, ...p, ok: p.ratio >= 4.5 })));
const overlayFails = overlayRows.filter((r) => !r.ok);
console.log(`\noverlay skins: ${OM.SKIN_IDS.join(', ')} — ${overlayRows.length} text pairs`);
for (const skin of OM.SKIN_IDS) {
  const mine = overlayRows.filter((r) => r.skin === skin);
  const worst = mine.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  console.log(`  ${skin.padEnd(8)} worst ${worst.name.padEnd(14)} ${worst.fg} on ${worst.bg} ${f(worst.ratio)} need 4.5 ${worst.ok ? 'ok' : 'FAIL'}`);
}
for (const r of (showAll ? overlayRows : overlayFails)) {
  console.log(`  ${r.skin.padEnd(8)} ${r.name.padEnd(14)} ${r.fg} on ${r.bg} ${f(r.ratio)}${r.ok ? '' : '  FAIL'}`);
}

console.log(`\n${rows.length - fails.length}/${rows.length} pass; ${fails.length} fail`);
console.log(`overlay: ${overlayRows.length - overlayFails.length}/${overlayRows.length} pass`);
process.exit(fails.length || overlayFails.length ? 1 : 0);
