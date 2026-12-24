'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'disk-usage.js');
const M = require(file);

const area = (r) => r.w * r.h;
const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

test('squarify: fills the rectangle, proportional areas, no overlaps and in input order', () => {
  const values = [6, 6, 4, 3, 2, 2, 1];
  const rect = { x: 10, y: 20, w: 600, h: 400 };
  const out = M.squarify(values, rect);
  assert.equal(out.length, values.length);
  assert.deepEqual(out.map((r) => r.i), [0, 1, 2, 3, 4, 5, 6]);
  const total = values.reduce((a, b) => a + b, 0);
  out.forEach((r) => {
    assert.ok(close(area(r), (values[r.i] / total) * rect.w * rect.h, 1e-9), `area ${r.i}`);
    assert.ok(r.x >= rect.x - 1e-9 && r.y >= rect.y - 1e-9);
    assert.ok(r.x + r.w <= rect.x + rect.w + 1e-9 && r.y + r.h <= rect.y + rect.h + 1e-9);
  });
  assert.ok(close(out.reduce((a, r) => a + area(r), 0), rect.w * rect.h, 1e-9));
  for (let a = 0; a < out.length; a++) for (let b = a + 1; b < out.length; b++) {
    const A = out[a]; const B = out[b];
    const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
    const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
    assert.ok(ox <= 1e-9 || oy <= 1e-9, `solape ${a}/${b}`);
  }
  // the paper's classic example gives reasonable ratios (worst < 3)
  const worst = Math.max(...out.map((r) => Math.max(r.w / r.h, r.h / r.w)));
  assert.ok(worst < 3, `aspect ${worst}`);
});

test('squarify: entradas degeneradas', () => {
  assert.deepEqual(M.squarify([], { w: 10, h: 10 }), []);
  assert.deepEqual(M.squarify([0, -1, NaN, 'x'], { w: 10, h: 10 }), []);
  assert.deepEqual(M.squarify([1], { w: 0, h: 10 }), []);
  assert.deepEqual(M.squarify(null, null), []);
  const one = M.squarify([0, 5], { x: 1, y: 2, w: 30, h: 10 });
  assert.deepEqual(one, [{ i: 1, x: 1, y: 2, w: 30, h: 10 }]);
  // height > width: rows on top; unordered values are sorted by size but keep their index
  const tall = M.squarify([1, 3], { x: 0, y: 0, w: 10, h: 40 });
  assert.equal(tall.length, 2);
  assert.ok(close(area(tall[1]), 300));
  assert.ok(close(tall[1].w, 10));
});

function tree() {
  return { name: '/r', size: 1000, kind: 'dir', children: [
    { name: 'a', size: 600, kind: 'dir', files: 3, dirs: 1, children: [
      { name: 'a1', size: 400, kind: 'dir', children: [{ name: 'x.bin', size: 400, kind: 'file' }] },
      { name: 'a2.txt', size: 200, kind: 'file' }] },
    { name: 'b.iso', size: 300, kind: 'file' },
    { name: '', size: 100, kind: 'other', count: 7 },
  ] };
}

test('layoutTreemap: nested with a header, 1 px gap and maximum depth', () => {
  const blocks = M.layoutTreemap(tree(), { x: 0, y: 0, w: 401, h: 301 }, { maxDepth: 3 });
  const byName = Object.fromEntries(blocks.map((b) => [b.node.name || 'other', b]));
  assert.deepEqual(Object.keys(byName).sort(), ['a', 'a1', 'a2.txt', 'b.iso', 'other', 'x.bin']);
  assert.equal(byName.a.depth, 1); assert.equal(byName.a.header, true);
  assert.deepEqual(byName.a1.path, [0, 0]);
  assert.equal(byName['x.bin'].depth, 3);
  assert.equal(byName['b.iso'].header, false);
  // the children stay inside the parent, under its header
  const a = byName.a; const a1 = byName.a1;
  assert.ok(a1.y >= a.y + 16 && a1.x >= a.x && a1.x + a1.w <= a.x + a.w + 1e-9 && a1.y + a1.h <= a.y + a.h + 1e-9);
  // level 1: proportional areas once the 1 px gap is added
  const tot = 401 * 301;
  assert.ok(close((a.w + 1) * (a.h + 1), tot * 0.6, 1e-9));
  const shallow = M.layoutTreemap(tree(), { x: 0, y: 0, w: 401, h: 301 }, { maxDepth: 1 });
  assert.equal(shallow.length, 3);
  assert.ok(shallow.every((b) => !b.header));
  const capped = M.layoutTreemap(tree(), { x: 0, y: 0, w: 401, h: 301 }, { maxRects: 2 });
  assert.equal(capped.length, 2);
  const tiny = M.layoutTreemap(tree(), { x: 0, y: 0, w: 4, h: 4 });
  assert.ok(tiny.length <= 1);
  assert.deepEqual(M.layoutTreemap({ name: 'e', size: 0 }, { x: 0, y: 0, w: 10, h: 10 }), []);
});

test('helpers: bytes, counts, paths, nodes, top files per folder and pager', () => {
  assert.equal(M.fmtBytes(0), '0 B');
  assert.equal(M.fmtBytes(1536), '1.5 KiB');
  assert.equal(M.fmtBytes(5 * 1024 ** 3), '5.0 GiB');
  assert.equal(M.fmtBytes(300 * 1024 ** 2), '300 MiB');
  assert.equal(M.fmtBytes(-1), '—');
  assert.equal(M.fmtBytes('x'), '—');
  assert.equal(M.fmtCount(1234567), '1 234 567');
  assert.equal(M.fmtCount('x'), '0');
  assert.equal(M.joinPath('/', ['usr', 'lib']), '/usr/lib');
  assert.equal(M.joinPath('/home/u', ['a']), '/home/u/a');
  assert.equal(M.nodeAt(tree(), [0, 0]).name, 'a1');
  assert.equal(M.nodeAt(tree(), [5]), null);
  assert.equal(M.nodeAt(tree(), []).name, '/r');
  const top = [{ path: '/r/a/x', size: 3 }, { path: '/r/ab/y', size: 2 }, { path: '/r/a/z', size: 1 }, null];
  assert.deepEqual(M.filesUnder(top, '/r/a').map((f) => f.path), ['/r/a/x', '/r/a/z']);
  assert.equal(M.filesUnder(top, '/').length, 3);
  assert.deepEqual(M.pageInfo(50, 10), { visible: 10, remaining: 40, next: 10 });
  assert.deepEqual(M.pageInfo(14, 10), { visible: 10, remaining: 4, next: 4 });
  assert.deepEqual(M.pageInfo(3, 10), { visible: 3, remaining: 0, next: 0 });
});

test('i18n: every du.* key has the 8 languages and keeps the placeholders', () => {
  for (const [key, langs] of Object.entries(M.TEXT)) {
    assert.deepEqual(Object.keys(langs), ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'], key);
    const marks = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
    for (const v of Object.values(langs)) {
      assert.ok(v && v.trim(), key);
      assert.equal(marks(v), marks(langs.en), key);
    }
  }
});

/* ------------------------------------------------------------ minimal fake DOM */
function makeDom() {
  const listeners = new WeakMap();
  function matchesSimple(node, sel) {
    let s = sel;
    const not = /:not\(\[(\w[\w-]*)\]\)/.exec(s);
    if (not) { if (node.attrs[not[1]] !== undefined) return false; s = s.replace(not[0], ''); }
    const attr = /\[([\w-]+)="([^"]*)"\]/.exec(s);
    if (attr) { if (node.attrs[attr[1]] !== attr[2]) return false; s = s.replace(attr[0], ''); }
    const m = /^([a-z0-9]*)((?:[#.][\w-]+)*)$/i.exec(s);
    if (!m) throw new Error('unsupported selector: ' + sel);
    if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
    for (const part of m[2].match(/[#.][\w-]+/g) || []) {
      if (part[0] === '#' && node.attrs.id !== part.slice(1)) return false;
      if (part[0] === '.' && !node.className.split(/\s+/).includes(part.slice(1))) return false;
    }
    return true;
  }
  function matches(node, sel) {
    const parts = sel.trim().split(/\s+/);
    if (!matchesSimple(node, parts[parts.length - 1])) return false;
    if (parts.length === 1) return true;
    for (let p = node.parentNode; p; p = p.parentNode) if (p.attrs && matchesSimple(p, parts[0])) return true;
    return false;
  }
  function all(rootNode, selector) {
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (selector.split(',').some((s) => matches(c, s))) out.push(c); walk(c); } };
    walk(rootNode);
    return out;
  }
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {};
      this.style = {}; this.dataset = {}; this._text = ''; this.disabled = false;
      const self = this;
      this.classList = {
        add: (c) => { if (!self.classList.contains(c)) self.className = (self.className + ' ' + c).trim(); },
        remove: (c) => { self.className = self.className.split(/\s+/).filter((x) => x && x !== c).join(' '); },
        contains: (c) => self.className.split(/\s+/).includes(c),
      };
    }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = v; }
    get id() { return this.attrs.id; }
    get ownerDocument() { return doc; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; }
    append(...cs) { cs.forEach((c) => this.appendChild(c)); }
    prepend(c) { this.appendChild(c); this.children.unshift(this.children.pop()); }
    remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; } }
    contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }
    get isConnected() { return doc.body.contains(this); }
    get offsetParent() { return this.isConnected && !this.closestHidden() ? this.parentNode : null; }
    closestHidden() { for (let p = this; p; p = p.parentNode) if (p.classList.contains('hidden')) return true; return false; }
    get clientWidth() { return this.classList.contains('du-map') ? 500 : 0; }
    get clientHeight() { return this.classList.contains('du-map') ? 300 : 0; }
    querySelector(s) { return all(this, s)[0] || null; }
    querySelectorAll(s) { return all(this, s); }
    addEventListener(type, fn) { const m = listeners.get(this) || {}; (m[type] = m[type] || []).push(fn); listeners.set(this, m); }
    focus() { doc.activeElement = this; }
    async dispatch(type, extra = {}) {
      const ev = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
      for (let n = this; n && !ev.stopped; n = n.parentNode) for (const fn of ((listeners.get(n) || {})[type] || [])) await fn(ev);
      return ev;
    }
  }
  const doc = { readyState: 'complete', activeElement: null, createElement: (t) => new El(t) };
  doc.body = new El('body');
  const btn = new El('button'); btn.setAttribute('id', 'disk-usage-open'); doc.body.appendChild(btn);
  doc.getElementById = (id) => all(doc.body, '#' + id)[0] || null;
  return doc;
}

function browser(rogOverrides = {}) {
  const document = makeDom();
  const subs = {};
  const calls = [];
  const rog = {
    diskUsagePickFolder: async () => { calls.push('pick'); return { ok: true, path: '/r' }; },
    diskUsageStart: async (p) => { calls.push(['start', p]); return { ok: true, id: 1, path: '/r' }; },
    diskUsageCancel: async () => { calls.push('cancel'); return { ok: true }; },
    onDiskUsageProgress: (fn) => { subs.progress = fn; return () => {}; },
    onDiskUsageDone: (fn) => { subs.done = fn; return () => {}; },
    ...rogOverrides,
  };
  const i18nCbs = [];
  const window = { rog, t: (k) => 'T:' + k, i18n: { register() {}, onChange: (fn) => i18nCbs.push(fn) } };
  let ro = null;
  window.ResizeObserver = function (cb) { ro = { cb, observed: null }; return { observe: (n) => { ro.observed = n; }, disconnect: () => { ro.observed = null; } }; };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document }, { filename: file });
  const host = document.createElement('div');
  host.setAttribute('id', 'page-map');
  document.body.appendChild(host);
  const enter = () => window.RogDiskUsage.enter(host);
  const leave = () => window.RogDiskUsage.leave();
  // the sidebar item of the layout: clicking it shows the page
  document.querySelector = (s) => (s.includes('data-v25-page="map"') ? { click: enter } : null);
  const q = (s) => document.body.querySelector(s);
  const qa = (s) => document.body.querySelectorAll(s);
  return { window, document, subs, calls, q, qa, i18nCbs, enter, leave, ro: () => ro,
    key: (key, extra = {}) => q('.du-root').dispatch('keydown', { key, target: document.activeElement || q('.du-root'), ...extra }) };
}

const RESULT = {
  type: 'result', ok: true, root: '/r', total_bytes: 1000, files: 4, dirs: 3, elapsed_s: 0.5,
  partial: true, stop_reason: 'time', errors: { permission: 2, other: 1 }, skipped: { mount_count: 1 },
  tree: tree(),
  top_files: Array.from({ length: 14 }, (_, i) => ({ path: i < 12 ? `/r/a/a1/f${i}` : `/r/b${i}`, size: 100 - i })),
  extensions: [{ ext: 'bin', bytes: 400, count: 1 }, { ext: '', bytes: 300, count: 1 }],
  extensions_other: { bytes: 5, count: 2, kinds: 2 },
};

test('UI: the panel button opens the page; scan with progress, result, drill-down, breadcrumbs and pager', async () => {
  const b = browser();
  await b.document.getElementById('disk-usage-open').dispatch('click');
  assert.ok(b.q('#du-pick'));
  assert.deepEqual(b.calls, []);
  await b.q('#du-pick').dispatch('click');
  assert.deepEqual(b.calls, ['pick', ['start', '/r']]);
  assert.equal(b.document.activeElement, b.q('#du-cancel'));
  assert.equal(b.q('#du-cancel').textContent, 'T:du.cancel');
  b.subs.progress({ id: 99, entries: 5 }); // another scan: ignored
  b.subs.progress({ id: 1, entries: 1234, bytes: 2048, elapsed_s: 1.25, current: '/r/a' });
  assert.equal(b.q('#du-status').title, '/r/a');
  b.subs.done({ id: 99, ok: true, result: RESULT }); // ignorado
  assert.ok(b.q('#du-cancel'));
  b.subs.done({ id: 1, ok: true, result: RESULT });
  assert.ok(b.q('#du-pick'));
  // notices: partial, errors, mounts (amber only on notices)
  assert.ok(b.qa('.du-notes li').length >= 3);
  assert.equal(b.qa('.du-warn').length, 2);
  // map: level-1 blocks are buttons with an accessible label
  const level1 = b.qa('.du-map button');
  assert.equal(level1.length, 3);
  assert.match(level1[0].getAttribute('aria-label'), /^a, /);
  assert.equal(level1[1].getAttribute('aria-disabled'), null); // a file: it can be selected
  assert.equal(level1[2].getAttribute('aria-disabled'), null); // "other": it opens into its list
  assert.match(b.q('.du-other').title, /du\.other/);
  assert.ok(b.qa('.du-blk').length > 3); // anidados
  assert.ok(b.qa('.du-blk').every((n) => n.style.left.endsWith('px')));
  // side list: 10 of 14 + "show more" (4)
  assert.equal(b.qa('.du-list')[0].children.length, 10);
  await b.q('.du-more').dispatch('click');
  assert.equal(b.qa('.du-list')[0].children.length, 14);
  assert.equal(b.document.activeElement.getAttribute('tabindex'), '-1');
  assert.equal(b.qa('.du-list')[1].children.length, 3); // 2 extensiones + "otras"
  // drill down with a double click and back with Backspace / breadcrumbs
  await level1[0].dispatch('dblclick');
  assert.equal(b.qa('.du-crumb').length, 2);
  assert.equal(b.qa('.du-list')[0].children.length, 10); // /r/a has 12 of the top files
  assert.equal(b.document.activeElement, b.q('.du-map button'));
  const nested = b.qa('.du-blk').find((n) => n.tagName === 'DIV' && n.classList.contains('du-dir'));
  if (nested) { await nested.dispatch('dblclick'); assert.equal(b.qa('.du-crumb').length, 3); await b.q('.du-up').dispatch('click'); }
  await b.key('Backspace');
  assert.equal(b.qa('.du-crumb').length, 1);
  await level1[0].dispatch('dblclick');
  await b.qa('.du-crumb')[0].dispatch('click');
  assert.equal(b.qa('.du-crumb').length, 1);
  await b.q('.du-map button').dispatch('dblclick');
  await b.key('ArrowUp', { altKey: true });
  assert.equal(b.qa('.du-crumb').length, 1);
  // resize: draws again; i18n onChange too
  b.ro().cb([{ contentRect: { width: 800 } }]);
  b.i18nCbs.forEach((fn) => fn());
  assert.equal(b.qa('.du-map button').length, 3);
  // a page traps nothing: Tab and Escape are left alone
  b.q('#du-pick').focus();
  assert.ok(!(await b.key('Tab')).defaultPrevented);
  assert.ok(!(await b.key('Escape')).defaultPrevented);
  assert.ok(b.q('.du-map'));
});

test('UI: start-up errors, cancel on close, final failure and missing API', async () => {
  const b = browser({ diskUsageStart: async () => ({ ok: false, reason: 'virtual_fs' }) });
  b.enter();
  await b.q('#du-pick').dispatch('click');
  assert.equal(b.q('#du-status').textContent, 'T:du.err_virtual_fs');

  const c = browser();
  c.enter();
  await c.q('#du-pick').dispatch('click');
  c.leave();
  assert.ok(c.calls.includes('cancel'));
  c.leave(); // already left: nothing
  c.enter();
  await c.q('#du-cancel').dispatch('click');
  c.subs.done({ id: 1, ok: false, cancelled: true, reason: 'cancelled' });
  assert.equal(c.q('#du-status').textContent, 'T:du.cancelled');
  for (const [reason, key] of [['busy', 'err_busy'], ['not_absolute', 'err_path'], ['missing', 'err_missing'], ['not_directory', 'err_not_directory'], ['crashed', 'err_generic']]) {
    await c.q('#du-pick').dispatch('click');
    c.subs.done({ id: 1, ok: false, reason });
    assert.equal(c.q('#du-status').textContent, 'T:du.' + key);
  }

  const d = browser({ diskUsagePickFolder: undefined });
  d.enter();
  await d.q('#du-pick').dispatch('click');
  assert.equal(d.q('#du-status').textContent, 'T:du.err_unavailable');

  const e = browser({ diskUsagePickFolder: async () => ({ ok: false, cancelled: true }) });
  e.enter();
  await e.q('#du-pick').dispatch('click');
  assert.ok(!e.calls.some((x) => Array.isArray(x)));

  // empty folder or no detail
  const f = browser();
  f.enter();
  await f.q('#du-pick').dispatch('click');
  f.subs.done({ id: 1, ok: true, result: { ...RESULT, partial: false, errors: {}, skipped: {}, extensions_other: null,
    tree: { name: '/r', size: 0, kind: 'dir', children: [] }, top_files: [] } });
  assert.equal(f.q('.du-map .du-empty').textContent, 'T:du.empty');
  assert.equal(f.q('.du-side .du-empty').textContent, 'T:du.none_here');
  f.subs.done({ id: 1, ok: true, result: { ...RESULT, tree: { name: '/r', size: 5, kind: 'dir', collapsed: true, children: [] } } });
  assert.equal(f.q('.du-map .du-empty').textContent, 'T:du.not_detailed');
});

/* ------------------------------------------------------------ owners, types, trash */

function mineTree() {
  return { name: '/r', size: 1000, kind: 'dir', mine: 700, files: 5, dirs: 2, children: [
    { name: 'a', size: 600, kind: 'dir', mine: 600, files: 3, dirs: 1, children: [
      { name: 'a1', size: 400, kind: 'dir', mine: 400, files: 1, dirs: 0, children: [{ name: 'x.bin', size: 400, kind: 'file', mine: 400 }] },
      { name: 'a2.txt', size: 200, kind: 'file', mine: 200 }] },
    { name: 'b.iso', size: 300, kind: 'file', mine: 0 },
    { name: '', size: 100, kind: 'other', count: 7, mine: 100 },
  ] };
}

test('types: extensions grouped by file type, biggest first, unknown ones under "other"', () => {
  assert.equal(M.categoryOf('MKV'), 'video');
  assert.equal(M.categoryOf('jpg'), 'image');
  assert.equal(M.categoryOf('iso'), 'disk');
  assert.equal(M.categoryOf('so'), 'program');
  assert.equal(M.categoryOf('weird'), 'other');
  assert.equal(M.categoryOf(''), 'other');
  assert.ok(M.CATEGORIES.includes('other'));
  const t = M.typeTree({
    extensions: [{ ext: 'mkv', bytes: 500, count: 2 }, { ext: 'mp4', bytes: 100, count: 1 }, { ext: 'jpg', bytes: 300, count: 30 },
      { ext: '', bytes: 50, count: 4 }, { ext: 'zzz', bytes: 0, count: 1 }],
    extensions_other: { bytes: 20, count: 9, kinds: 3 },
  }, (c) => 'C:' + c);
  assert.deepEqual(t.children.map((g) => [g.name, g.size, g.count]), [['C:video', 600, 3], ['C:image', 300, 30], ['C:other', 70, 7]]);
  assert.deepEqual(t.children[0].children.map((c) => c.name), ['.mkv', '.mp4']);
  assert.equal(t.size, 970);
  const other = t.children[2].children.find((c) => c.kind === 'other');
  assert.deepEqual([other.size, other.count, other.files], [20, 3, 9]);
  assert.deepEqual(M.typeTree({}).children, []);
});

test('owners: mine, system or mixed from the bytes the scan marked as the user\'s', () => {
  assert.equal(M.ownerOf({ size: 100, mine: 100 }), 'mine');
  assert.equal(M.ownerOf({ size: 100, mine: 95 }), 'mine');
  assert.equal(M.ownerOf({ size: 100, mine: 0 }), 'sys');
  assert.equal(M.ownerOf({ size: 100, mine: 50 }), 'mixed');
  assert.equal(M.ownerOf({ size: 100 }), null); // older scans did not say
  assert.equal(M.ownerOf({ size: 0, mine: 0 }), null);
});

test('removeFromResult: takes a file or folder out and fixes sizes, counts, top files and extensions', () => {
  const res = { root: '/r', tree: mineTree(), total_bytes: 1000, mine_bytes: 700, files: 5, dirs: 2,
    top_files: [{ path: '/r/a/a1/x.bin', size: 400, mine: true }, { path: '/r/b.iso', size: 300, mine: false }],
    extensions: [{ ext: 'bin', bytes: 400, count: 1 }, { ext: 'txt', bytes: 200, count: 1 }] };
  assert.ok(M.removeFromResult(res, { path: '/r/a/a2.txt', size: 200, mine: 200, kind: 'file' }));
  assert.equal(res.tree.size, 800);
  assert.equal(res.tree.children[0].size, 400);
  assert.deepEqual(res.tree.children[0].children.map((c) => c.name), ['a1']);
  assert.deepEqual([res.total_bytes, res.mine_bytes, res.files], [800, 500, 4]);
  assert.deepEqual(res.extensions[1], { ext: 'txt', bytes: 0, count: 0 });
  // a folder: everything below it leaves the top files
  assert.ok(M.removeFromResult(res, { path: '/r/a/a1', size: 400, mine: 400, kind: 'dir', files: 1, dirs: 0 }));
  assert.deepEqual(res.top_files.map((f) => f.path), ['/r/b.iso']);
  assert.deepEqual([res.tree.size, res.files, res.dirs, res.tree.children[0].size], [400, 3, 1, 0]);
  // a file that only the top list knew: it was inside "other"
  const r2 = { root: '/r', tree: mineTree(), total_bytes: 1000, top_files: [{ path: '/r/hidden.bin', size: 60 }] };
  assert.ok(M.removeFromResult(r2, { path: '/r/hidden.bin', size: 60, mine: 60, kind: 'file' }));
  const other = r2.tree.children.find((c) => c.kind === 'other');
  assert.deepEqual([other.size, other.count, other.mine, r2.tree.size], [40, 6, 40, 940]);
  assert.deepEqual(r2.top_files, []);
  // outside the scan or the scan root itself: refused
  assert.equal(M.removeFromResult(r2, { path: '/x/y', size: 1 }), false);
  assert.equal(M.removeFromResult(r2, { path: '/r', size: 1 }), false);
  assert.equal(M.removeFromResult(r2, { path: '/r/', size: 1 }), false);
  assert.equal(M.removeFromResult(null, { path: '/r/a' }), false);
});

async function scanned(overrides = {}, result = {}) {
  const b = browser(overrides);
  b.enter();
  await b.q('#du-pick').dispatch('click');
  b.subs.done({ id: 1, ok: true, result: { ...RESULT, tree: mineTree(), mine_bytes: 700,
    top_files: [{ path: '/r/a/a1/x.bin', size: 400, mine: true }, { path: '/r/b.iso', size: 300, mine: false }], ...result } });
  return b;
}

test('UI: owner summary, legend, hatched system blocks and the info bar', async () => {
  const b = await scanned();
  assert.ok(b.qa('.du-notes li').some((li) => li.textContent === 'T:du.owner_summary'));
  assert.ok(b.q('.du-sw-mine') && b.q('.du-sw-sys'));
  const iso = b.qa('.du-map button')[1];
  assert.ok(iso.classList.contains('du-own-sys'));
  assert.match(iso.getAttribute('aria-label'), /T:du\.owner_sys$/);
  // the bar shows the folder on screen, then the block under the pointer
  assert.equal(b.q('.du-info-path').textContent, '/r');
  assert.equal(b.q('.du-trash'), null); // the scanned folder itself never goes to the trash
  await iso.dispatch('mouseover');
  assert.equal(b.q('.du-info-path').textContent, '/r/b.iso');
  assert.equal(b.q('.du-info-note').textContent, 'T:du.trash_not_mine');
  const other = b.qa('.du-map button')[2];
  await other.dispatch('mouseover');
  assert.equal(b.q('.du-info-path').textContent, '/r · T:du.other');
  assert.equal(b.q('.du-trash'), null);
  await b.q('.du-map').dispatch('mouseleave');
  assert.equal(b.q('.du-info-path').textContent, '/r');
});

test('UI: the trash is offered only for what the scan says is yours', async () => {
  const b = await scanned({}, { top_files: [{ path: '/r/unknown.bin', size: 400 }] });
  await b.qa('.du-pick')[0].dispatch('click');
  assert.equal(b.q('.du-trash'), null);
  assert.equal(b.q('.du-info-note').textContent, 'T:du.trash_unknown');
  const m = await scanned({}, { tree: { name: '/r', size: 100, kind: 'dir', mine: 50, children: [
    { name: 'half', size: 100, kind: 'dir', mine: 50, children: [{ name: 'x.bin', size: 100, kind: 'file', mine: 50 }] }] } });
  await m.qa('.du-map button')[0].dispatch('click'); // choose "half"
  assert.equal(m.q('.du-trash'), null);
  assert.equal(m.q('.du-info-note').textContent, 'T:du.trash_mixed');
});

test('UI: tabbing from the map to the info bar keeps the button being focused', async () => {
  const b = await scanned({ diskUsageReveal: async () => ({ ok: true }) });
  const iso = b.qa('.du-map button')[1];
  await iso.dispatch('focus');
  const reveal = b.q('.du-reveal');
  await b.q('.du-map').dispatch('focusout', { relatedTarget: reveal });
  assert.equal(b.q('.du-reveal'), reveal);
});

test('UI: types view groups by file type and keeps its own list', async () => {
  const b = await scanned({}, { extensions: [{ ext: 'mkv', bytes: 600, count: 2 }, { ext: 'jpg', bytes: 300, count: 9 }] });
  const views = b.qa('.du-view');
  assert.deepEqual(views.map((v) => v.getAttribute('aria-pressed')), ['true', 'false']);
  await views[1].dispatch('click');
  assert.ok(b.q('.du-map.du-types'));
  assert.equal(b.qa('.du-crumb').length, 0);
  assert.equal(b.q('.du-side h4').textContent, 'T:du.by_type');
  const groups = b.qa('.du-map button');
  assert.equal(groups.length, 3); // video, image, other ("otras" extensions)
  assert.match(groups[0].getAttribute('aria-label'), /^T:du\.cat_video, /);
  await groups[0].dispatch('mouseover');
  assert.equal(b.q('.du-info-path').textContent, 'T:du.cat_video');
  assert.equal(b.q('.du-trash'), null);
  await b.qa('.du-view')[0].dispatch('click');
  assert.ok(b.qa('.du-crumb').length >= 1);
});

test('UI: a file goes to the trash only after the confirmation; Escape and Cancel keep it', async () => {
  const trashed = [];
  const b = await scanned({ diskUsageTrash: async (p) => { trashed.push(p); return { ok: true, path: p }; } });
  // select the file from the list of largest files
  const row = b.qa('.du-pick')[0];
  await row.dispatch('click');
  assert.equal(row.getAttribute('aria-pressed'), 'true');
  assert.equal(b.q('.du-info-path').textContent, '/r/a/a1/x.bin');
  await b.q('.du-trash').dispatch('click');
  assert.ok(b.q('.du-confirm'));
  assert.equal(b.document.activeElement, b.q('#du-confirm-no')); // the safe answer has the focus
  assert.equal(b.q('.du-confirm-path').textContent, '/r/a/a1/x.bin');
  const tab = await b.key('Tab');
  assert.ok(tab.defaultPrevented);
  assert.equal(b.document.activeElement, b.q('#du-confirm-yes'));
  await b.key('Escape'); // closes the question, not the window
  assert.equal(b.q('.du-confirm'), null);
  assert.ok(b.q('.du-map'));
  await b.q('.du-trash').dispatch('click');
  await b.q('#du-confirm-no').dispatch('click');
  assert.deepEqual(trashed, []);
  await b.q('.du-trash').dispatch('click');
  await b.q('#du-confirm-yes').dispatch('click');
  assert.deepEqual(trashed, ['/r/a/a1/x.bin']);
  assert.equal(b.q('#du-status').textContent, 'T:du.trashed');
  assert.ok(!b.qa('.du-pick').some((r) => r.textContent.includes('x.bin')));
});

test('UI: a folder can be moved from inside it; refusals are explained and nothing changes', async () => {
  const answers = [{ ok: false, reason: 'not_mine' }, { ok: false, reason: 'no_trash' }, { ok: false, reason: 'protected' },
    { ok: false, reason: 'missing' }, { ok: false, reason: 'whatever' }, { ok: true }];
  const b = await scanned({ diskUsageTrash: async () => answers.shift() });
  await b.qa('.du-map button')[0].dispatch('dblclick'); // into "a"
  assert.equal(b.q('.du-info-path').textContent, '/r/a');
  for (const key of ['err_trash_not_mine', 'err_trash_no_trash', 'err_trash_protected', 'err_trash_missing', 'err_trash_failed']) {
    await b.q('.du-trash').dispatch('click');
    assert.equal(b.q('.du-trash'), b.q('.du-trash')); // still there
    await b.q('#du-confirm-yes').dispatch('click');
    assert.equal(b.q('#du-status').textContent, 'T:du.' + key);
    assert.equal(b.qa('.du-crumb').length, 2);
  }
  await b.q('.du-trash').dispatch('click');
  await b.q('#du-confirm-yes').dispatch('click');
  assert.equal(b.q('#du-status').textContent, 'T:du.trashed');
  assert.equal(b.qa('.du-crumb').length, 1); // back to the parent, "a" is gone
  assert.equal(b.qa('.du-map button').length, 2);

  const old = await scanned({ diskUsageTrash: undefined });
  await old.qa('.du-pick')[0].dispatch('click');
  await old.q('.du-trash').dispatch('click');
  await old.q('#du-confirm-yes').dispatch('click');
  assert.equal(old.q('#du-status').textContent, 'T:du.err_unavailable');
});

test('UI: with the trash question open the other keys leave the map behind it alone', async () => {
  const b = await scanned();
  await b.qa('.du-map button')[0].dispatch('dblclick'); // into "a"
  await b.q('.du-trash').dispatch('click');
  for (const [key, extra] of [['Backspace'], ['ArrowUp', { altKey: true }]]) {
    await b.key(key, extra);
    assert.equal(b.qa('.du-crumb').length, 2, `${key}: the folder does not change`);
    assert.ok(b.document.activeElement === b.q('#du-confirm-no'), `${key}: the focus stays in the question`);
  }
  await b.key('Escape');
  await b.key('Backspace');
  assert.equal(b.qa('.du-crumb').length, 1); // answered: the key works again
});

test('UI: the folder opened while another one is being moved is still the open one afterwards', async () => {
  const dir = (name, size) => ({ name, size, kind: 'dir', mine: size, files: 1, dirs: 0,
    children: [{ name: name + '.bin', size, kind: 'file', mine: size }] });
  let moved;
  const b = await scanned({ diskUsageTrash: () => new Promise((resolve) => { moved = resolve; }) }, { top_files: [],
    tree: { name: '/r', size: 600, kind: 'dir', mine: 600, files: 3, dirs: 3, children: [dir('one', 300), dir('two', 200), dir('three', 100)] } });
  const openFolder = () => b.qa('.du-crumb').map((c) => c.textContent).join('/');
  await b.qa('.du-map button')[0].dispatch('dblclick'); // into "one"
  await b.q('.du-trash').dispatch('click');
  const answer = b.q('#du-confirm-yes').dispatch('click');
  await b.qa('.du-crumb')[0].dispatch('click');
  await b.qa('.du-map button')[2].dispatch('dblclick'); // into "three", the last one, while it moves
  assert.equal(openFolder(), '/r/three');
  moved({ ok: true });
  await answer;
  assert.equal(openFolder(), '/r/three');
  assert.equal(b.q('.du-info-path').textContent, '/r/three');
});

test('UI: a move that ends while another question is open leaves the focus in that question', async () => {
  let moved;
  const b = await scanned({ diskUsageTrash: () => new Promise((resolve) => { moved = resolve; }) });
  await b.qa('.du-pick')[0].dispatch('click');
  await b.q('.du-trash').dispatch('click');
  const answer = b.q('#du-confirm-yes').dispatch('click');
  await b.q('#du-pick').dispatch('click'); // a new scan ends before the move does
  b.subs.done({ id: 1, ok: true, result: { ...RESULT, tree: mineTree(), top_files: [{ path: '/r/a/a2.txt', size: 200, mine: true }] } });
  await b.qa('.du-pick')[0].dispatch('click');
  await b.q('.du-trash').dispatch('click');
  moved({ ok: true });
  await answer;
  assert.ok(b.q('.du-confirm'));
  assert.ok(b.document.activeElement === b.q('#du-confirm-no'));
});

test('UI: the focus stays on the page while an item is being moved, and is not taken back from elsewhere', async () => {
  let moved;
  const b = await scanned({ diskUsageTrash: () => new Promise((resolve) => { moved = resolve; }) });
  const move = async () => {
    await b.qa('.du-pick')[0].dispatch('click');
    await b.q('.du-trash').dispatch('click');
    b.q('#du-confirm-yes').focus();
    return { answer: b.q('#du-confirm-yes').dispatch('click') };
  };
  let { answer } = await move();
  assert.ok(b.document.activeElement === b.q('.du-map button'), 'while it moves');
  moved({ ok: false, reason: 'missing' });
  await answer;
  assert.ok(b.document.activeElement === b.q('.du-map button'), 'afterwards');
  ({ answer } = await move());
  const outside = b.document.getElementById('disk-usage-open');
  outside.focus();
  moved({ ok: false });
  await answer;
  assert.ok(b.document.activeElement === outside);
  ({ answer } = await move());
  await b.q('#du-pick').dispatch('click'); // a new scan is running when the move ends
  moved({ ok: false });
  await answer;
  assert.ok(b.document.activeElement === b.q('#du-cancel'));
});

test('UI: "Show in folder" opens the selected item in the file manager and explains a failure', async () => {
  const shown = [];
  const answers = [{ ok: true, method: 'filemanager1' }, { ok: false, reason: 'missing' }, { ok: false, reason: 'no_opener' }];
  const b = await scanned({ diskUsageReveal: async (p) => { shown.push(p); return answers.shift(); } });
  await b.qa('.du-pick')[0].dispatch('click');
  await b.q('.du-reveal').dispatch('click');
  assert.deepEqual(shown, ['/r/a/a1/x.bin']);
  assert.equal(b.q('.du-reveal-err'), null);
  await b.q('.du-reveal').dispatch('click');
  assert.equal(b.q('.du-reveal-err').textContent, 'T:du.err_reveal_missing');
  await b.q('.du-reveal').dispatch('click');
  assert.equal(b.qa('.du-reveal-err').length, 1);
  assert.equal(b.q('.du-reveal-err').textContent, 'T:du.err_reveal');
  // the types view has no path to show; an app without the call shows no button
  await b.qa('.du-view')[1].dispatch('click');
  await b.qa('.du-map button')[0].dispatch('mouseover');
  assert.equal(b.q('.du-reveal'), null);
  const old = await scanned({});
  await old.qa('.du-pick')[0].dispatch('click');
  assert.equal(old.q('.du-reveal'), null);
});

test('helpers: file type of a name, bar widths and the disks offered as shortcuts', () => {
  assert.equal(M.extensionOf('Movie.MKV'), 'mkv');
  assert.equal(M.extensionOf('.bashrc'), '');
  assert.equal(M.extensionOf('weird.ext-with-dash'), '');
  assert.equal(M.fileCategory('song.flac'), 'audio');
  assert.equal(M.fileCategory('noext'), 'other');
  assert.deepEqual([...M.barWidths([200, 100, 0])], [100, 50, 0.5]);
  assert.deepEqual([...M.barWidths([])], []);
  assert.deepEqual([...M.barWidths([0, 0])], [0, 0]);
  const disks = M.diskShortcuts([
    { mount: '/', label: 'root', used_gb: 100, total_gb: 500 },
    { mount: '/run/media/me/Data', label: 'Data', used_gb: 1, total_gb: 2 },
    { mount: '/', label: 'dup' },
    { mount: '/run/user/1000/doc' },
    { mount: '/proc' },
    { mount: 'relative' },
    null,
  ]);
  assert.deepEqual(disks.map((d) => d.mount), ['/', '/run/media/me/Data']);
  assert.equal(disks[0].used, 100e9);
  assert.equal(disks[1].label, 'Data');
});

test('UI: a mounted disk scans in one click; files, bars and the type view are coloured by type', async () => {
  const b = browser();
  b.window.RogDiskUsage.setDisks([{ mount: '/', label: 'root', used_gb: 10, total_gb: 20 },
    { mount: '/run/media/me/Data', label: 'Data', used_gb: 1, total_gb: 2 }]);
  b.enter();
  const shortcuts = b.qa('.du-disk');
  assert.equal(shortcuts.length, 2);
  assert.match(shortcuts[1].getAttribute('aria-label'), /du\.scan_disk/);
  await shortcuts[1].dispatch('click');
  assert.deepEqual(b.calls, [['start', '/run/media/me/Data']]);
  assert.equal(b.qa('.du-disk').length, 0); // while scanning only Cancel is offered
  b.subs.done({ id: 1, ok: true, result: RESULT });
  // file blocks carry the colour of their type
  const files = b.qa('.du-blk.du-file');
  assert.ok(files.length > 0);
  assert.ok(files.every((n) => /du-cat-[a-z]+/.test(n.className) && /du-sh-[0-2]/.test(n.className)));
  // folders are coloured too: one hue per folder on screen, the same hue inside it
  const dirs = b.qa('.du-blk.du-dir');
  assert.ok(dirs.length > 0);
  assert.ok(dirs.every((n) => /du-fc-\d+/.test(n.className)));
  // every list row has a bar; the biggest is full width
  const rows = b.qa('.du-list')[0].children;
  assert.ok(rows.every((li) => li.querySelector('.du-bar')));
  assert.equal(rows[0].querySelector('.du-bar i').style.width, '100%');
  // types view: blocks and legend by type
  await b.qa('.du-view')[1].dispatch('click');
  assert.ok(b.qa('.du-types .du-blk').every((n) => /du-cat-/.test(n.className)));
  assert.ok(b.qa('.du-cats .du-sw').length >= 1);
  assert.ok(b.qa('.du-list')[0].children.every((li) => li.querySelector('.du-bar')));
  // a new list of disks redraws the page on screen
  b.window.RogDiskUsage.setDisks([{ mount: '/home', label: 'home' }]);
  assert.equal(b.qa('.du-disk').length, 1);
});

test('UI: a redraw after a size change keeps the keyboard focus on the map', async () => {
  const b = await scanned();
  b.q('.du-map button').focus();
  b.ro().cb([{ contentRect: { width: 640, height: 300 } }]);
  assert.ok(b.document.activeElement.isConnected);
  assert.equal(b.document.activeElement, b.q('.du-map button'));
});

test('folder hues cycle and extension shades are stable', () => {
  assert.equal(M.FOLDER_HUES, 12);
  assert.deepEqual([0, 1, 11, 12, 25, -1].map(M.folderHue), [0, 1, 11, 0, 1, 11]);
  assert.equal(M.extShade('mp4'), M.extShade('mp4'));
  const shades = new Set(['mp4', 'mkv', 'avi', 'mov', 'webm', 'jpg', 'png', 'gif', 'py', 'js'].map(M.extShade));
  assert.ok(shades.size >= 2);
  for (const v of shades) assert.ok([0, 1, 2].includes(v));
});

test('UI: "Other" stays chosen when something else disappears', async () => {
  let gone = [];
  let tick = null;
  const b = browser({ diskUsageCheck: async (paths) => ({ ok: true, missing: paths.filter((p) => gone.includes(p)) }) });
  b.window.setInterval = (fn) => { tick = fn; return 1; };
  b.enter();
  await b.q('#du-pick').dispatch('click');
  b.subs.done({ id: 1, ok: true, result: { ...RESULT, tree: mineTree(), top_files: [] } });
  await b.q('.du-map .du-other').dispatch('click');
  gone = ['/r/b.iso'];
  await tick();
  assert.equal(b.qa('.du-map button').length, 2);
  assert.equal(b.q('.du-map .du-other').getAttribute('aria-pressed'), 'true');
  assert.ok(b.q('.du-enter'));
});
