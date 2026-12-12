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

test('squarify: llena el rectángulo, áreas proporcionales, sin solapes y en orden de entrada', () => {
  const values = [6, 6, 4, 3, 2, 2, 1];
  const rect = { x: 10, y: 20, w: 600, h: 400 };
  const out = M.squarify(values, rect);
  assert.equal(out.length, values.length);
  assert.deepEqual(out.map((r) => r.i), [0, 1, 2, 3, 4, 5, 6]);
  const total = values.reduce((a, b) => a + b, 0);
  out.forEach((r) => {
    assert.ok(close(area(r), (values[r.i] / total) * rect.w * rect.h, 1e-9), `área ${r.i}`);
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
  // el ejemplo clásico del artículo da proporciones razonables (peor < 3)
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
  // alto > ancho: filas arriba; valores sin orden se ordenan por tamaño pero conservan su índice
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

test('layoutTreemap: anidado con cabecera, separación de 1 px y profundidad máxima', () => {
  const blocks = M.layoutTreemap(tree(), { x: 0, y: 0, w: 401, h: 301 }, { maxDepth: 3 });
  const byName = Object.fromEntries(blocks.map((b) => [b.node.name || 'other', b]));
  assert.deepEqual(Object.keys(byName).sort(), ['a', 'a1', 'a2.txt', 'b.iso', 'other', 'x.bin']);
  assert.equal(byName.a.depth, 1); assert.equal(byName.a.header, true);
  assert.deepEqual(byName.a1.path, [0, 0]);
  assert.equal(byName['x.bin'].depth, 3);
  assert.equal(byName['b.iso'].header, false);
  // los hijos quedan dentro del padre, bajo su cabecera
  const a = byName.a; const a1 = byName.a1;
  assert.ok(a1.y >= a.y + 16 && a1.x >= a.x && a1.x + a1.w <= a.x + a.w + 1e-9 && a1.y + a1.h <= a.y + a.h + 1e-9);
  // nivel 1: áreas proporcionales una vez sumado el gap de 1 px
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

test('ayudantes: bytes, conteos, rutas, nodos, top-files por carpeta y paginador', () => {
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

test('i18n: cada clave du.* tiene los 8 idiomas y conserva los marcadores', () => {
  for (const [key, langs] of Object.entries(M.TEXT)) {
    assert.deepEqual(Object.keys(langs), ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'], key);
    const marks = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
    for (const v of Object.values(langs)) {
      assert.ok(v && v.trim(), key);
      assert.equal(marks(v), marks(langs.en), key);
    }
  }
});

/* ------------------------------------------------------------ DOM falso mínimo */
function makeDom() {
  const listeners = new WeakMap();
  function matchesSimple(node, sel) {
    let s = sel;
    const not = /:not\(\[(\w[\w-]*)\]\)/.exec(s);
    if (not) { if (node.attrs[not[1]] !== undefined) return false; s = s.replace(not[0], ''); }
    const attr = /\[([\w-]+)="([^"]*)"\]/.exec(s);
    if (attr) { if (node.attrs[attr[1]] !== attr[2]) return false; s = s.replace(attr[0], ''); }
    const m = /^([a-z0-9]*)((?:[#.][\w-]+)*)$/i.exec(s);
    if (!m) throw new Error('selector no soportado: ' + sel);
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
  const q = (s) => document.body.querySelector(s);
  const qa = (s) => document.body.querySelectorAll(s);
  return { window, document, subs, calls, q, qa, i18nCbs, ro: () => ro,
    key: (key, extra = {}) => q('#disk-usage-modal').dispatch('keydown', { key, target: document.activeElement || q('#disk-usage-modal'), ...extra }) };
}

const RESULT = {
  type: 'result', ok: true, root: '/r', total_bytes: 1000, files: 4, dirs: 3, elapsed_s: 0.5,
  partial: true, stop_reason: 'time', errors: { permission: 2, other: 1 }, skipped: { mount_count: 1 },
  tree: tree(),
  top_files: Array.from({ length: 14 }, (_, i) => ({ path: i < 12 ? `/r/a/a1/f${i}` : `/r/b${i}`, size: 100 - i })),
  extensions: [{ ext: 'bin', bytes: 400, count: 1 }, { ext: '', bytes: 300, count: 1 }],
  extensions_other: { bytes: 5, count: 2, kinds: 2 },
};

test('UI: botón del panel abre el modal; escaneo con progreso, resultado, drill, migas y pager', async () => {
  const b = browser();
  await b.document.getElementById('disk-usage-open').dispatch('click');
  const modal = b.q('#disk-usage-modal');
  assert.ok(!modal.classList.contains('hidden'));
  assert.equal(b.document.activeElement, b.q('#du-pick'));
  assert.equal(b.q('#du-title').textContent, 'T:du.title');
  await b.q('#du-pick').dispatch('click');
  assert.deepEqual(b.calls, ['pick', ['start', '/r']]);
  assert.equal(b.document.activeElement, b.q('#du-cancel'));
  assert.equal(b.q('#du-cancel').textContent, 'T:du.cancel');
  b.subs.progress({ id: 99, entries: 5 }); // otro escaneo: ignorado
  b.subs.progress({ id: 1, entries: 1234, bytes: 2048, elapsed_s: 1.25, current: '/r/a' });
  assert.equal(b.q('#du-status').title, '/r/a');
  b.subs.done({ id: 99, ok: true, result: RESULT }); // ignorado
  assert.ok(b.q('#du-cancel'));
  b.subs.done({ id: 1, ok: true, result: RESULT });
  assert.ok(b.q('#du-pick'));
  // avisos: parcial, errores, montajes (ámbar solo en avisos)
  assert.equal(b.qa('.du-notes li').length, 4);
  assert.equal(b.qa('.du-warn').length, 2);
  // mapa: bloques de nivel 1 son botones con etiqueta accesible
  const level1 = b.qa('.du-map button');
  assert.equal(level1.length, 3);
  assert.match(level1[0].getAttribute('aria-label'), /^a, /);
  assert.equal(level1[1].getAttribute('aria-disabled'), 'true');
  assert.match(b.q('.du-other').title, /du\.other/);
  assert.ok(b.qa('.du-blk').length > 3); // anidados
  assert.ok(b.qa('.du-blk').every((n) => n.style.left.endsWith('px')));
  // lista lateral: 10 de 14 + "mostrar más" (4)
  assert.equal(b.qa('.du-list')[0].children.length, 10);
  await b.q('.du-more').dispatch('click');
  assert.equal(b.qa('.du-list')[0].children.length, 14);
  assert.equal(b.document.activeElement.getAttribute('tabindex'), '-1');
  assert.equal(b.qa('.du-list')[1].children.length, 3); // 2 extensiones + "otras"
  // drill-down con clic y vuelta con Retroceso / migas
  await level1[0].dispatch('click');
  assert.equal(b.qa('.du-crumb').length, 2);
  assert.equal(b.qa('.du-list')[0].children.length, 10); // /r/a tiene 12 del top
  assert.equal(b.document.activeElement, b.q('.du-map button'));
  const nested = b.qa('.du-blk').find((n) => n.tagName === 'DIV' && n.classList.contains('du-dir'));
  if (nested) { await nested.dispatch('click'); assert.equal(b.qa('.du-crumb').length, 3); await b.q('.du-up').dispatch('click'); }
  await b.key('Backspace');
  assert.equal(b.qa('.du-crumb').length, 1);
  await level1[0].dispatch('click');
  await b.qa('.du-crumb')[0].dispatch('click');
  assert.equal(b.qa('.du-crumb').length, 1);
  await b.q('.du-map button').dispatch('click');
  await b.key('ArrowUp', { altKey: true });
  assert.equal(b.qa('.du-crumb').length, 1);
  // resize: vuelve a dibujar; i18n onChange también
  b.ro().cb([{ contentRect: { width: 800 } }]);
  b.i18nCbs.forEach((fn) => fn());
  assert.equal(b.qa('.du-map button').length, 3);
  // Tab atrapado en el modal
  b.q('#du-close').focus();
  const ev = await b.key('Tab');
  assert.ok(ev.defaultPrevented);
  assert.equal(b.document.activeElement, b.q('#du-pick'));
  const back = await b.key('Tab', { shiftKey: true });
  assert.ok(back.defaultPrevented);
  // Escape cierra y devuelve el foco al botón del panel
  await b.key('Escape');
  assert.ok(modal.classList.contains('hidden'));
  assert.equal(b.document.activeElement, b.document.getElementById('disk-usage-open'));
});

test('UI: errores de arranque, cancelar al cerrar, fallo final y API ausente', async () => {
  const b = browser({ diskUsageStart: async () => ({ ok: false, reason: 'virtual_fs' }) });
  b.window.RogDiskUsage.open();
  await b.q('#du-pick').dispatch('click');
  assert.equal(b.q('#du-status').textContent, 'T:du.err_virtual_fs');

  const c = browser();
  c.window.RogDiskUsage.open();
  await c.q('#du-pick').dispatch('click');
  c.window.RogDiskUsage.close();
  assert.ok(c.calls.includes('cancel'));
  c.window.RogDiskUsage.close(); // ya cerrado: nada
  c.window.RogDiskUsage.open();
  await c.q('#du-cancel').dispatch('click');
  c.subs.done({ id: 1, ok: false, cancelled: true, reason: 'cancelled' });
  assert.equal(c.q('#du-status').textContent, 'T:du.cancelled');
  for (const [reason, key] of [['busy', 'err_busy'], ['not_absolute', 'err_path'], ['missing', 'err_missing'], ['not_directory', 'err_not_directory'], ['crashed', 'err_generic']]) {
    await c.q('#du-pick').dispatch('click');
    c.subs.done({ id: 1, ok: false, reason });
    assert.equal(c.q('#du-status').textContent, 'T:du.' + key);
  }

  const d = browser({ diskUsagePickFolder: undefined });
  d.window.RogDiskUsage.open();
  await d.q('#du-pick').dispatch('click');
  assert.equal(d.q('#du-status').textContent, 'T:du.err_unavailable');

  const e = browser({ diskUsagePickFolder: async () => ({ ok: false, cancelled: true }) });
  e.window.RogDiskUsage.open();
  await e.q('#du-pick').dispatch('click');
  assert.ok(!e.calls.some((x) => Array.isArray(x)));

  // carpeta vacía o sin detalle
  const f = browser();
  f.window.RogDiskUsage.open();
  await f.q('#du-pick').dispatch('click');
  f.subs.done({ id: 1, ok: true, result: { ...RESULT, partial: false, errors: {}, skipped: {}, extensions_other: null,
    tree: { name: '/r', size: 0, kind: 'dir', children: [] }, top_files: [] } });
  assert.equal(f.q('.du-map .du-empty').textContent, 'T:du.empty');
  assert.equal(f.q('.du-side .du-empty').textContent, 'T:du.none_here');
  f.subs.done({ id: 1, ok: true, result: { ...RESULT, tree: { name: '/r', size: 5, kind: 'dir', collapsed: true, children: [] } } });
  assert.equal(f.q('.du-map .du-empty').textContent, 'T:du.not_detailed');
});
