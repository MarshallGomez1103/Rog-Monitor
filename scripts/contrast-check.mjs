#!/usr/bin/env node
// ROG Monitor — WCAG contrast check for the 13 themes x dark/light, plus the overlay skins.
// Parses the palette variables straight out of desktop/renderer/style.css (no deps). The overlay
// card has its own fixed palette (desktop/renderer/overlay-metrics.js, skinContrast()): every text
// colour of every skin is checked against its worst background (85 % panel over a white scene, or
// the black glyph outline for the "plain" skin, which has no panel).
// Alert text (--hot, --crit and the warning tone --state-warn) on --panel is checked for every
// theme and mode: it must reach 4.5:1 in the Thomas theme (and its dashed --hair-strong edges
// 3:1); for the other themes the ratios are printed as information only.
//   node scripts/contrast-check.mjs          -> table + summary, exit 1 if any text pair < 4.5
//   node scripts/contrast-check.mjs --all    -> print every pair, not only the failures
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(root, 'desktop/renderer/style.css'), 'utf8');
const tokensCss = readFileSync(join(root, 'desktop/renderer/styles/tokens.css'), 'utf8');
// themes whose alert colors are enforced (the others are reported, not failed)
const ALERT_ENFORCED = new Set(['thomas']);
const showAll = process.argv.includes('--all');

// ---- parse `html[data-mode="x"][data-theme="y"] { --a: #hex; ... }` blocks ----
const blocks = {}; // key "dark|" (mode base) or "dark|magma"
const re = /html\[data-mode="(dark|light)"\](?:\[data-theme="([a-z-]+)"\])?\s*\{([^}]*)\}/g;
for (let m; (m = re.exec(css));) {
  const key = `${m[1]}|${m[2] || ''}`;
  blocks[key] = blocks[key] || {};
  const body = m[3].replace(/\/\*[^]*?\*\//g, ''); // comments may mention --tokens
  for (const d of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) blocks[key][d[1]] = d[2].trim();
}
const themes = [...new Set(Object.keys(blocks).map((k) => k.split('|')[1]).filter(Boolean))];
// universal semantic colours (:root)
const root0 = {};
const rm = css.match(/:root\s*\{([^}]*)\}/);
for (const d of rm[1].matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)) root0[d[1]] = d[2];
// the default warning tone lives in styles/tokens.css (:root --state-warn)
const warn0 = (tokensCss.match(/--state-warn\s*:\s*(#[0-9a-fA-F]{6})/) || [])[1];
if (warn0) root0['--state-warn'] = warn0;

// ---- colour maths ----
const hex = (h) => {
  h = h.replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a, b, pa) => a.map((v, i) => v * pa + b[i] * (1 - pa)); // srgb color-mix(a pa%, b)

const rows = [];
const alertRows = []; // alert text on --panel: enforced for ALERT_ENFORCED, info for the rest
for (const mode of ['dark', 'light']) {
  for (const theme of themes) {
    const v = { ...root0, ...blocks[`${mode}|`], ...blocks[`${mode}|${theme}`] };
    if (!v['--bg']) continue;
    const c = (k) => hex(v[k]);
    const [bg, panel, chip, ink, dim, accent, accent2] =
      ['--bg', '--panel', '--chip', '--ink', '--dim', '--accent', '--accent2'].map(c);
    const ghost = mix(ink, dim, 0.8); // .ghost colour: color-mix(ink 80%, dim)
    const focus = accent2;            // --focus-ring candidate (see tokens.css)
    const add = (pair, fg, bgc, min, kind) => {
      const r = ratio(fg, bgc);
      rows.push({ mode, theme, pair, r, min, kind, ok: r >= min });
    };
    add('ink/bg', ink, bg, 4.5, 'text');
    add('ink/panel', ink, panel, 4.5, 'text');
    add('ink/chip', ink, chip, 4.5, 'text');
    add('dim/bg', dim, bg, 4.5, 'text');
    add('dim/panel', dim, panel, 4.5, 'text');
    add('dim/chip', dim, chip, 4.5, 'text');
    add('ghost/chip', ghost, chip, 4.5, 'text');
    add('accent/panel', accent, panel, 4.5, 'text');
    add('accent2/panel', accent2, panel, 4.5, 'text');
    add('bg/accent (active chip)', bg, accent, 4.5, 'text');
    add('focus(accent2)/panel', focus, panel, 3, 'ui');
    add('focus(accent2)/bg', focus, bg, 3, 'ui');
    const lvl = mode === 'dark'
      ? { cold: '#4db8ff', ok: '#3ce087', hot: '#ffb13c', crit: '#ff4d4d' }
      : { cold: '#0a6dc2', ok: '#157a3f', hot: '#b35a00', crit: '#c01818' };
    for (const [n, h] of Object.entries(lvl)) add(`lvl-${n}/panel (big number)`, hex(v[`--lvl-${n}`] || h), panel, 3, 'large');
    const enforced = ALERT_ENFORCED.has(theme);
    const addAlert = (pair, fg, bgc, min) => {
      const r = ratio(fg, bgc);
      alertRows.push({ mode, theme, pair, r, min, enforced, ok: r >= min });
    };
    addAlert('hot/panel (warning text)', c('--hot'), panel, 4.5);
    addAlert('crit/panel (critical text)', c('--crit'), panel, 4.5);
    addAlert('state-warn/panel (warning tone)', c('--state-warn'), panel, 4.5);
    if (v['--hair-strong']) { // dashed "Show 10 more" edge: on cards (--panel) and modals (--bg)
      addAlert('hair-strong/panel (dashed edge)', c('--hair-strong'), panel, 3);
      addAlert('hair-strong/bg (dashed edge)', c('--hair-strong'), bg, 3);
    }
    if (enforced) { // a single warning tone: --hot and --state-warn are the same color
      const same = v['--hot'].toLowerCase() === v['--state-warn'].toLowerCase();
      alertRows.push({ mode, theme, pair: 'one warning tone (--hot == --state-warn)', r: same ? 1 : 0, min: 1, enforced, ok: same });
    }
  }
}

const f = (n) => n.toFixed(2).padStart(5);
const fails = rows.filter((r) => !r.ok);
const list = showAll ? rows : fails;
console.log(`themes: ${themes.length} (${themes.join(', ')}) x dark/light = ${themes.length * 2} palettes, ${rows.length} pairs checked`);
console.log('mode   theme         pair                              ratio  min  kind');
for (const r of list) {
  console.log(`${r.mode.padEnd(6)} ${r.theme.padEnd(13)} ${r.pair.padEnd(33)} ${f(r.r)}  ${r.min}  ${r.kind}${r.ok ? '' : '  FAIL'}`);
}
// per-pair worst-case summary
console.log('\nworst case per pair:');
const byPair = {};
for (const r of rows) if (!byPair[r.pair] || r.r < byPair[r.pair].r) byPair[r.pair] = r;
for (const [p, r] of Object.entries(byPair)) {
  console.log(`  ${p.padEnd(33)} min ${f(r.r)} (${r.mode}/${r.theme}) need ${r.min} ${r.ok ? 'ok' : 'FAIL'}`);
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

// ---- alert text colors on --panel ----
const alertFails = alertRows.filter((r) => r.enforced && !r.ok);
console.log(`\nalert colors on --panel (${alertRows.length} pairs; enforced for ${[...ALERT_ENFORCED].join(', ')}, info for the rest):`);
for (const r of alertRows) {
  if (!r.enforced && !showAll) continue;
  const val = r.pair.startsWith('one warning tone') ? (r.ok ? '  yes' : '   no') : f(r.r);
  console.log(`  ${r.mode.padEnd(6)} ${r.theme.padEnd(13)} ${r.pair.padEnd(41)} ${val}  ${r.min}  ${r.ok ? 'ok' : 'FAIL'}`);
}
const infoLow = alertRows.filter((r) => !r.enforced && !r.ok);
console.log(`  other themes (info only): ${alertRows.filter((r) => !r.enforced).length} pairs, ${infoLow.length} below the minimum`
  + (showAll ? '' : ' (--all lists them)'));
if (!showAll) {
  const worst = {};
  for (const r of alertRows.filter((x) => !x.enforced)) if (!worst[r.pair] || r.r < worst[r.pair].r) worst[r.pair] = r;
  for (const [p, r] of Object.entries(worst)) console.log(`    worst ${p.padEnd(33)} ${f(r.r)} (${r.mode}/${r.theme})`);
}

const textFails = fails.filter((r) => r.kind === 'text');
console.log(`\n${rows.length - fails.length}/${rows.length} pass; ${fails.length} fail (${textFails.length} text, ${fails.length - textFails.length} ui/large)`);
console.log(`overlay: ${overlayRows.length - overlayFails.length}/${overlayRows.length} pass`);
const enforcedAlerts = alertRows.filter((r) => r.enforced);
console.log(`alert colors (${[...ALERT_ENFORCED].join(', ')}): ${enforcedAlerts.length - alertFails.length}/${enforcedAlerts.length} pass`);
process.exit(textFails.length || overlayFails.length || alertFails.length ? 1 : 0);
