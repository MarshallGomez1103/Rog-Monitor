'use strict';
// Thomas Design System guard rails (static checks on the renderer sources):
//  - styles/thomas.css only targets the Thomas theme and is the last stylesheet, so the other
//    12 themes render exactly as before;
//  - it draws no gradient, glow or round shape itself;
//  - the Thomas palette has one warning tone, red/amber alerts and ink for normal/cold, and no
//    other theme overrides the shared alert tokens;
//  - the dashboard Processes card is paged (10 rows + "Show 10 more") with RogPagedList.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.join(__dirname, '..', 'renderer');
const read = (f) => fs.readFileSync(path.join(R, f), 'utf8');
const THOMAS = read('styles/thomas.css');
const STYLE = read('style.css');
const HTML = read('index.html');
const APP = read('app.js');
const noComments = (css) => css.replace(/\/\*[^]*?\*\//g, '');

/* selectors of every rule in a flat stylesheet (thomas.css has no at-rules) */
function selectors(css) {
  const out = [];
  const re = /([^{}]+)\{[^{}]*\}/g;
  let m;
  while ((m = re.exec(noComments(css)))) {
    // split on top-level commas only (commas inside :is()/:where()/:not() stay)
    let depth = 0; let cur = '';
    for (const ch of m[1]) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

/* custom properties of html[data-mode="<mode>"][data-theme="<theme>"] in style.css */
function palette(mode, theme) {
  const re = new RegExp(`html\\[data-mode="${mode}"\\]\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`);
  const body = noComments((re.exec(STYLE) || [])[1] || '');
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1], d[2].trim().toLowerCase()]));
}

test('thomas.css: every selector is scoped to the Thomas theme', () => {
  const css = noComments(THOMAS);
  assert.doesNotMatch(css, /@(media|supports|keyframes|import)/, 'no at-rules: they could leak out of the theme scope');
  const sel = selectors(THOMAS);
  assert.ok(sel.length > 30, `expected many rules, found ${sel.length}`);
  const bad = sel.filter((s) => !s.startsWith('html[data-theme="thomas"]'));
  assert.deepEqual(bad, []);
});

test('thomas.css is the last stylesheet of index.html (its overrides win over the shared layer)', () => {
  const links = [...HTML.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(links[links.length - 1], 'styles/thomas.css');
});

test('thomas.css draws no gradient, glow, pulse or round shape', () => {
  const css = noComments(THOMAS);
  assert.doesNotMatch(css, /gradient\(/);
  assert.doesNotMatch(css, /border-radius:\s*(50%|[3-9]px|\d{2,}px)/);
  assert.doesNotMatch(css, /drop-shadow\(/);
  for (const m of css.matchAll(/box-shadow:\s*([^;!}]+)/g)) {
    const v = m[1].trim();
    // only "none" or solid rings: 0 0 0 <spread> (optionally inset), never a blur radius
    assert.match(v, /^(none|(inset )?0 0 0 \d+px var\(--[\w-]+\))$/, `box-shadow "${v}" is not none or a solid ring`);
  }
  for (const m of css.matchAll(/text-shadow:\s*([^;!}]+)/g)) assert.equal(m[1].trim(), 'none');
  for (const m of css.matchAll(/animation:\s*([^;!}]+)/g)) assert.equal(m[1].trim(), 'none');
});

test('Thomas palette: one warning tone, red/amber alerts >= 4.5:1, normal and cold are plain ink', () => {
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (h) => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const mode of ['dark', 'light']) {
    const p = palette(mode, 'thomas');
    assert.equal(p['--hot'], p['--state-warn'], `${mode}: --hot and --state-warn differ`);
    assert.equal(p['--lvl-hot'], p['--hot'], `${mode}: big-number warning differs from --hot`);
    assert.equal(p['--lvl-crit'], p['--crit'], `${mode}: big-number critical differs from --crit`);
    for (const k of ['--okstate', '--cold', '--lvl-ok', '--lvl-cold']) assert.equal(p[k], p['--ink'], `${mode}: ${k} is not ink`);
    for (const k of ['--hot', '--crit']) assert.ok(ratio(p[k], p['--panel']) >= 4.5, `${mode}: ${k} below 4.5:1 on --panel`);
    for (const k of ['--panel', '--bg']) assert.ok(ratio(p['--hair-strong'], p[k]) >= 3, `${mode}: --hair-strong below 3:1 on ${k}`);
  }
});

test('no other theme overrides the shared alert tokens (their colors stay as they were)', () => {
  const re = /html\[data-mode="(dark|light)"\]\[data-theme="([a-z-]+)"\]\s*\{([^}]*)\}/g;
  const offenders = [];
  for (const m of STYLE.matchAll(re)) {
    if (m[2] === 'thomas') continue;
    if (/--(hot|crit|okstate|cold|state-warn|hair-strong)\s*:/.test(noComments(m[3]))) offenders.push(`${m[1]}/${m[2]}`);
  }
  assert.deepEqual(offenders, []);
});

test('dashboard Processes card: 10 rows and "Show 10 more" through RogPagedList', () => {
  const block = HTML.slice(HTML.indexOf('id="procs-block"'), HTML.indexOf('</article>', HTML.indexOf('id="procs-block"')));
  assert.match(block, /<button type="button" id="procs-more" class="ghost list-more" hidden><\/button>/);
  assert.doesNotMatch(APP, /procsFit|fitProcsRows/, 'the card no longer fills its height with extra rows');
  assert.match(APP, /procsPaged\.visible\(procsPager, sortedProcs\)/);
  assert.match(APP, /procsPaged\.syncButton\(\$\('procs-more'\), procsPager, sortedProcs\.length, t\)/);
  // sort by a column (CPU, RAM...) goes back to the first 10 of that order
  assert.match(APP, /procsSort = toggleSort\(procsSort, th\.dataset\.sort\);\s*procsPager = procsPaged\.reset\(procsPager\);/);
  assert.match(APP, /\$\('procs-more'\)\.addEventListener\('click'[^]*?procsPager = procsPaged\.more\(procsPager\);/);
  // the paging state is part of the redraw signature, so "Show 10 more" repaints at once
  assert.match(APP, /const procsSig = `[^`]*procsPager \? procsPager\.limit/);
});

test('dashboard Processes card: its height does not depend on the live process count', () => {
  // Filler rows up to one page (also before the first data) and the hidden "Show 10 more"
  // keeps its row: the dashboard packer measures this card.
  assert.match(APP, /const PROCS_RESERVED_ROWS = procsPager \? procsPager\.step : 10;/);
  assert.match(APP, /\$\('procs-body'\)\.innerHTML = padRowsHtml\(0, PROCS_RESERVED_ROWS\)/);
  assert.match(APP, /\}\)\.join\(''\) \+ padRowsHtml\(shownProcs\.length, PROCS_RESERVED_ROWS\);/);
  assert.match(STYLE, /#procs-more\[hidden\] \{ display: block; visibility: hidden; \}/);
  // One line per row: a long name is cut, it never wraps to a second line.
  assert.match(STYLE, /#procs td \{ white-space: nowrap; \}/);
  assert.match(STYLE, /#procs td\.pname \{ max-width: 0; overflow: hidden; text-overflow: ellipsis; \}/);
});

test('Thomas canvas charts are flat and only Thomas asks for it', () => {
  // ui-utils.js reads --chart-style: "flat" = solid tint, no glow, square markers
  assert.match(noComments(THOMAS), /--chart-style:\s*flat;/);
  for (const f of ['style.css', 'styles/extras.css', 'styles/onboarding.css', 'styles/power.css']) {
    assert.doesNotMatch(noComments(read(f)), /--chart-style\s*:/, `${f} must not set the chart style of every theme`);
  }
  const UI = read('ui-utils.js');
  for (const fn of ['chartFlat', 'areaFill', 'lineGlow', 'dot']) assert.match(UI, new RegExp(`const api = \\{[^}]*\\b${fn}\\b`));
  // the charts go through the helpers (or the same switch) instead of their own gradients/arcs
  assert.match(APP, /RogUiUtils\.areaFill\(/);
  assert.match(APP, /RogUiUtils\.dot\(/);
  assert.match(read('bench-detail.js'), /_ui\(\)\.areaFill\(/);
  assert.match(read('game-session.js'), /function flatChart\(\)/);
});

test('Thomas hides leading pictographs of translations (fan dialog excluded) and squares controls', () => {
  const css = noComments(THOMAS);
  assert.match(css, /html\[data-theme="thomas"\]\[data-mode\] :not\(#fan-modal \*\) > \.i18n-glyph \{ display: none; \}/);
  // selects and the game-session buttons follow the square-corner token, not their own radius
  assert.match(css, /:where\(select, \.gs-start-btn, \.gs-stop-btn, \.gs-compare-run-btn\) \{\s*border-radius: var\(--radius\) !important;/);
  // bullets of the roadmap and event-detail lists are squares
  assert.match(css, /:is\(\.roadmap-current-list, \.roadmap-item-body ul, \.event-detail-body ul\) \{ list-style-type: square; \}/);
  // skeleton shimmer (a gradient sweep) is switched off
  assert.match(css, /:is\(\.skel-line, \.skel-bignum\)::after \{ display: none; \}/);
});
