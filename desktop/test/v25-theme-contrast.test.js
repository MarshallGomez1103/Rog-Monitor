'use strict';
// WCAG 2.1 contrast verification parsed directly from desktop/renderer/styles/adw.css
// across all three v25 themes (neon, dark, light), including #hex and rgba() tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADW_CSS_PATH = path.resolve(__dirname, '..', 'renderer', 'styles', 'adw.css');
const THEME_IDS = ['neon', 'dark', 'light'];
const SURFACES = ['bg', 'side', 'view', 'card', 'head'];
const SEMANTICS = ['dim', 'acc', 'warn', 'bad', 'ok'];
const RESOURCES = ['cpu', 'mem', 'gpu', 'disk', 'net', 'fan', 'bat', 'tmp'];

function parseAdwThemes() {
  const css = fs.readFileSync(ADW_CSS_PATH, 'utf8');
  const out = {};
  for (const name of THEME_IDS) {
    const re = new RegExp(`html\\[data-theme="${name}"\\][^{]*\\{([^}]*)\\}`, 'g');
    const vars = {};
    let matched = false;
    for (const match of css.matchAll(re)) {
      matched = true;
      const body = match[1].replace(/\/\*[^]*?\*\//g, '');
      for (const d of body.matchAll(/(--[a-z-]+)\s*:\s*([^;]+);/g)) {
        vars[d[1]] = d[2].trim();
      }
    }
    assert.ok(matched, `Missing html[data-theme="${name}"] block in adw.css`);
    out[name] = vars;
  }
  return out;
}

function parseColor(spec) {
  const s = String(spec).trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
    assert.equal(hex.length, 6, `Invalid hex color: ${spec}`);
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      1,
    ];
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(s);
  assert.ok(m, `Unsupported color syntax: ${spec}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOver(fgSpec, bgSpec) {
  const [fr, fg, fb, fa] = parseColor(fgSpec);
  const [br, bg, bb, ba] = parseColor(bgSpec);
  assert.equal(ba, 1, `Background must be opaque: ${bgSpec}`);
  if (fa >= 1) return [fr, fg, fb];
  return [
    fr * fa + br * (1 - fa),
    fg * fa + bg * (1 - fa),
    fb * fa + bb * (1 - fa),
  ];
}

function linearize(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb) {
  return 0.2126 * linearize(rgb[0]) + 0.7152 * linearize(rgb[1]) + 0.0722 * linearize(rgb[2]);
}

function contrastRatio(fgSpec, bgSpec) {
  const fgRgb = compositeOver(fgSpec, bgSpec);
  const bgRgb = parseColor(bgSpec).slice(0, 3);
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgRgb);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

test('WCAG math handles #hex, #rgb and alpha-composited rgba() accurately', () => {
  assert.equal(Math.round(contrastRatio('#ffffff', '#000000') * 100) / 100, 21);
  assert.equal(Math.round(contrastRatio('#fff', '#fff') * 100) / 100, 1);
  const mid = contrastRatio('rgba(255,255,255,.5)', '#000000');
  assert.ok(mid > 5.2 && mid < 5.35, `expected ~5.26, got ${mid}`);
});

test('adw.css defines all surface, semantic, and resource tokens for neon, dark, and light', () => {
  const themes = parseAdwThemes();
  for (const name of THEME_IDS) {
    const v = themes[name];
    for (const k of [...SURFACES, 'fg', ...SEMANTICS, 'accfg', ...RESOURCES]) {
      assert.ok(v[`--${k}`], `${name} missing --${k} in adw.css`);
    }
    for (const r of RESOURCES) {
      assert.ok(v[`--${r}f`], `${name} missing --${r}f fill in adw.css`);
    }
  }
});

test('primary foreground fg meets WCAG AA (>= 4.5:1) across all 5 surfaces in neon, dark, and light', () => {
  const themes = parseAdwThemes();
  for (const [theme, v] of Object.entries(themes)) {
    for (const surface of SURFACES) {
      const r = contrastRatio(v['--fg'], v[`--${surface}`]);
      assert.ok(r >= 4.5, `${theme} fg on ${surface} = ${r.toFixed(2)}:1 (< 4.5)`);
    }
  }
});

test('accent button foreground accfg on acc meets WCAG AA (>= 4.5:1) in neon, dark, and light', () => {
  const themes = parseAdwThemes();
  for (const [theme, v] of Object.entries(themes)) {
    const r = contrastRatio(v['--accfg'], v['--acc']);
    assert.ok(r >= 4.5, `${theme} accfg on acc = ${r.toFixed(2)}:1 (< 4.5)`);
  }
});

test('semantic tokens (dim, acc, warn, bad, ok) meet WCAG AA (>= 4.5:1) on card and bg in all themes', () => {
  const themes = parseAdwThemes();
  for (const [theme, v] of Object.entries(themes)) {
    for (const tok of SEMANTICS) {
      for (const surf of ['card', 'bg']) {
        const r = contrastRatio(v[`--${tok}`], v[`--${surf}`]);
        assert.ok(r >= 4.5, `${theme} ${tok} on ${surf} = ${r.toFixed(2)}:1 (< 4.5)`);
      }
    }
  }
});

test('resource stroke tokens meet >= 3.0:1 graphical contrast on card and bg across all themes', () => {
  const themes = parseAdwThemes();
  for (const [theme, v] of Object.entries(themes)) {
    for (const res of RESOURCES) {
      for (const surf of ['card', 'bg']) {
        const r = contrastRatio(v[`--${res}`], v[`--${surf}`]);
        assert.ok(r >= 3.0, `${theme} ${res} on ${surf} = ${r.toFixed(2)}:1 (< 3.0)`);
      }
    }
  }
});
