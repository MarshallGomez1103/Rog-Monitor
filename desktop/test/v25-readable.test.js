'use strict';
// Text must be readable in the three themes (WCAG 2.2 AA: 4.5 to 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'renderer');
const css = fs.readFileSync(path.join(DIR, 'styles', 'adw.css'), 'utf8');

function theme(name) {
  const block = css.slice(css.indexOf(`html[data-theme="${name}"]`), css.length).split('}')[0];
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
function rgba(value) {
  if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).concat(1);
  const n = value.match(/[\d.]+/g).map(Number);
  return n.length === 4 ? n : n.concat(1);
}
const over = (front, back) => [0, 1, 2].map((i) => front[i] * front[3] + back[i] * (1 - front[3])).concat(1);
function luminance(c) {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(text, back) {
  const [a, b] = [luminance(over(text, back)), luminance(back)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

for (const name of ['neon', 'dark', 'light']) {
  test(`${name}: texts and the coloured numbers reach 4.5 to 1`, () => {
    const v = theme(name);
    const card = rgba(v.card);
    for (const token of ['fg', 'dim', 'cpu', 'mem', 'gpu', 'disk', 'net', 'fan', 'bat', 'tmp', 'bad', 'warn', 'ok']) {
      const k = contrast(rgba(v[token]), card);
      assert.ok(k >= 4.5, `--${token} on a card: ${k.toFixed(2)}`);
    }
    const side = rgba(v.side);
    const selected = over(rgba(v.selb), side);
    for (const [where, back] of [['the sidebar', side], ['the selected page', selected]]) {
      const k = contrast(rgba(v.dim), back);
      assert.ok(k >= 4.5, `--dim on ${where}: ${k.toFixed(2)}`);
    }
  });
}

test('every text drawn inside an SVG has a theme colour, because its default is black', () => {
  const missing = [];
  for (const file of fs.readdirSync(DIR).filter((f) => /^v25-.*\.js$/.test(f))) {
    const src = fs.readFileSync(path.join(DIR, file), 'utf8');
    for (const [tag] of src.matchAll(/<text\b[^>]*>/g)) {
      const cls = /class="([\w-]+)/.exec(tag);
      const styled = cls && new RegExp(`\\.${cls[1]}\\s*\\{[^}]*fill:\\s*var\\(`).test(css);
      if (!styled && !/fill:\s*var\(/.test(tag)) missing.push(`${file}: ${tag.slice(0, 80)}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('no text of the new pages is smaller than 12 px', () => {
  const small = [...css.matchAll(/([^{}]+)\{[^{}]*font-size:\s*([\d.]+)px/g)]
    .filter((m) => Number(m[2]) < 12).map((m) => `${m[1].trim()}: ${m[2]}px`);
  assert.deepEqual(small, []);
});
