'use strict';
// WCAG 2.1 contrast verification for the three v25 theme palettes (light, dark, neon)
// including #hex and alpha-composited rgba(...) values over surface tokens.
const test = require('node:test');
const assert = require('node:assert/strict');

const V25_PALETTES = {
  light: {
    bg: '#fafafb',
    side: '#ebebed',
    view: '#ffffff',
    card: '#ffffff',
    head: '#ffffff',
    fg: 'rgba(0,0,6,.82)',
    dim: 'rgba(0,0,6,.56)',
    acc: '#3584e4',
    accfg: '#ffffff',
    warn: '#9c6e03',
    bad: '#c01c28',
    ok: '#1b8553',
  },
  dark: {
    bg: '#222226',
    side: '#2e2e32',
    view: '#1d1d20',
    card: '#36363a',
    head: '#303034',
    fg: '#ffffff',
    dim: 'rgba(255,255,255,.60)',
    acc: '#78aeed',
    accfg: '#1d1d20',
    warn: '#f8e45c',
    bad: '#ff7b63',
    ok: '#8ff0a4',
  },
  neon: {
    bg: '#000000',
    side: '#050505',
    view: '#000000',
    card: '#0b0b0d',
    head: '#000000',
    fg: '#eaeaea',
    dim: '#8a8a8f',
    acc: '#ff2fd6',
    accfg: '#000000',
    warn: '#ffe600',
    bad: '#ff3355',
    ok: '#39ff14',
  },
};

const V25_RESOURCES = {
  light: {
    cpu: '#1c71d8',
    mem: '#a347ba',
    gpu: '#e01b24',
    disk: '#e66100',
    net: '#1f8b9b',
    fan: '#813d9c',
    bat: '#26a269',
    tmp: '#c88800',
  },
  dark: {
    cpu: '#78aeed',
    mem: '#dc8add',
    gpu: '#f66151',
    disk: '#ffa348',
    net: '#5bc8d4',
    fan: '#c061cb',
    bat: '#8ff0a4',
    tmp: '#f8e45c',
  },
  neon: {
    cpu: '#00e5ff',
    mem: '#ff2fd6',
    gpu: '#ff5c33',
    disk: '#39ff14',
    net: '#ffe600',
    fan: '#b26bff',
    bat: '#39ff14',
    tmp: '#ff9f1c',
  },
};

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
  // 50% white over black composites to rgb(127.5, 127.5, 127.5) (~5.26:1)
  const mid = contrastRatio('rgba(255,255,255,.5)', '#000000');
  assert.ok(mid > 5.2 && mid < 5.35, `expected ~5.26, got ${mid}`);
});

test('primary foreground fg meets WCAG AA (>= 4.5:1) across all surfaces in light, dark and neon', () => {
  for (const [theme, pal] of Object.entries(V25_PALETTES)) {
    for (const surface of ['bg', 'side', 'view', 'card', 'head']) {
      const r = contrastRatio(pal.fg, pal[surface]);
      assert.ok(r >= 4.5, `${theme} fg on ${surface} = ${r.toFixed(2)}:1 (< 4.5)`);
    }
  }
});

test('accent foreground accfg on acc meets WCAG AA in dark/neon and documents light demo gap', () => {
  assert.ok(contrastRatio(V25_PALETTES.dark.accfg, V25_PALETTES.dark.acc) >= 4.5);
  assert.ok(contrastRatio(V25_PALETTES.neon.accfg, V25_PALETTES.neon.acc) >= 4.5);

  // Light demo accent (#3584e4 with #ffffff) measures ~3.77:1 (passes 3.0 large/UI, below 4.5 AA normal text)
  const lightBtn = contrastRatio(V25_PALETTES.light.accfg, V25_PALETTES.light.acc);
  assert.ok(lightBtn >= 3.0 && lightBtn < 4.5, `expected light accfg/acc ~3.77, got ${lightBtn.toFixed(2)}`);

  // Accessible light blue (#1c71d8, used by light.cpu) clears 4.5:1 with #ffffff
  assert.ok(contrastRatio('#ffffff', V25_RESOURCES.light.cpu) >= 4.5);
});

test('semantic tokens (dim, acc, warn, bad, ok) meet WCAG ratios against card and bg', () => {
  for (const theme of ['dark', 'neon']) {
    const pal = V25_PALETTES[theme];
    for (const tok of ['dim', 'acc', 'warn', 'bad', 'ok']) {
      for (const surf of ['card', 'bg']) {
        const r = contrastRatio(pal[tok], pal[surf]);
        assert.ok(r >= 4.5, `${theme} ${tok} on ${surf} = ${r.toFixed(2)}:1 (< 4.5)`);
      }
    }
  }

  // Light theme: dim & bad pass >= 4.5 on both card and bg; warn & ok pass >= 4.5 on card (#ffffff)
  const lp = V25_PALETTES.light;
  for (const tok of ['dim', 'bad']) {
    for (const surf of ['card', 'bg']) {
      assert.ok(contrastRatio(lp[tok], lp[surf]) >= 4.5, `light ${tok} on ${surf}`);
    }
  }
  assert.ok(contrastRatio(lp.warn, lp.card) >= 4.5);
  assert.ok(contrastRatio(lp.ok, lp.card) >= 4.5);

  // Document exact demo ratios on light.bg (#fafafb) and light.acc (#3584e4) that fall below 4.5:1
  const warnBg = contrastRatio(lp.warn, lp.bg);
  const okBg = contrastRatio(lp.ok, lp.bg);
  const accCard = contrastRatio(lp.acc, lp.card);
  const accBg = contrastRatio(lp.acc, lp.bg);
  assert.ok(warnBg >= 4.3 && warnBg < 4.5, `light warn/bg = ${warnBg.toFixed(2)}`);
  assert.ok(okBg >= 4.4 && okBg < 4.5, `light ok/bg = ${okBg.toFixed(2)}`);
  assert.ok(accCard >= 3.7 && accCard < 4.5, `light acc/card = ${accCard.toFixed(2)}`);
  assert.ok(accBg >= 3.5 && accBg < 4.5, `light acc/bg = ${accBg.toFixed(2)}`);
});

test('resource stroke tokens meet >= 3.0:1 graphical/large-number contrast on card across all themes', () => {
  for (const [theme, res] of Object.entries(V25_RESOURCES)) {
    const pal = V25_PALETTES[theme];
    for (const [name, stroke] of Object.entries(res)) {
      const onCard = contrastRatio(stroke, pal.card);
      assert.ok(onCard >= 3.0, `${theme} ${name} on card = ${onCard.toFixed(2)}:1 (< 3.0)`);
      if (theme !== 'light') {
        const onBg = contrastRatio(stroke, pal.bg);
        assert.ok(onBg >= 4.5 || (theme === 'dark' && (name === 'gpu' || name === 'fan') && onBg >= 3.0),
          `${theme} ${name} on bg = ${onBg.toFixed(2)}:1`);
      }
    }
  }
  // Light tmp (#c88800) reaches 3.01:1 on card (#ffffff) and drops to ~2.89:1 on bg (#fafafb)
  const tmpCard = contrastRatio(V25_RESOURCES.light.tmp, V25_PALETTES.light.card);
  const tmpBg = contrastRatio(V25_RESOURCES.light.tmp, V25_PALETTES.light.bg);
  assert.ok(tmpCard >= 3.0 && tmpCard < 3.1, `light tmp/card = ${tmpCard.toFixed(2)}`);
  assert.ok(tmpBg >= 2.8 && tmpBg < 3.0, `light tmp/bg = ${tmpBg.toFixed(2)}`);
});
