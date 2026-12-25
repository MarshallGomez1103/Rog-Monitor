'use strict';
// The window paints before the scripts have built the page: nothing of the previous layout may show then.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const renderer = path.join(__dirname, '..', 'renderer');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(renderer, 'styles', 'adw.css'), 'utf8');

test('what is in the page before the scripts run is hidden, except the empty host of the new layout', () => {
  const rule = /([^{}]*)\{\s*display:\s*none;\s*\}/g;
  const hidden = [...css.matchAll(rule)].flatMap((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim()));
  const body = html.slice(html.indexOf('<body>'));
  const blocks = [...body.matchAll(/^ {2}<(div|main|footer|header|section|aside|nav)\b([^>]*)>/gm)];
  assert.ok(blocks.length > 5);
  const shown = blocks.filter(([, tag, attrs]) => !/class="[^"]*\bhidden\b/.test(attrs) && !/id="v25-shell-root"/.test(attrs)
    && !hidden.includes(`body > ${tag}`) && !hidden.includes(`body > #${(attrs.match(/id="([^"]+)"/) || [])[1]}`));
  assert.deepEqual(shown.map((m) => m[0]), []);
});
