'use strict';

// Disk usage: "Other" can be opened, one disk fills the page, maps are named by the model.
// The scans are the real output of the scanner (rog_monitor.disk_usage) over a folder made here.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const file = path.join(__dirname, '..', 'renderer', 'disk-usage.js');
const posix = { skip: process.platform === 'win32' && 'the paths of the page are POSIX' };

/* ---------- the real scanner ---------- */

const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

// Folders and files in 4 KiB blocks: {"games/world.pak": 60}
function folder(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'du-others-')));
  made.push(root);
  for (const [name, blocks] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), Buffer.alloc(4096 * blocks, 120));
  }
  return root;
}

function scanOf(root, top) {
  const out = cp.execFileSync('python3', ['-m', 'rog_monitor.disk_usage', '--root', root, '--top', String(top),
    '--no-progress', '--nice', '0'], { env: { ...process.env, PYTHONPATH: path.join(__dirname, '..', '..', 'src') } });
  return JSON.parse(out.toString().trim().split('\n').pop());
}

const FILES = {
  'games/world.pak': 90, 'videos/trip.mkv': 70, 'backup.iso': 50,
  'mods/skin.pak': 12, 'mods/map.pak': 10, 'notes.pdf': 9, 'clip.mkv': 6,
};

/* ---------- a small DOM ---------- */

function makeDom() {
  const listeners = new WeakMap();
  function simple(node, sel) {
    let s = sel;
    const attr = /\[([\w-]+)="([^"]*)"\]/.exec(s);
    if (attr) { if (node.attrs[attr[1]] !== attr[2]) return false; s = s.replace(attr[0], ''); }
    const m = /^([a-z0-9]*)((?:[#.][\w-]+)*)$/i.exec(s);
    if (!m) throw new Error('unsupported selector: ' + sel);
    if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
    return (m[2].match(/[#.][\w-]+/g) || []).every((part) => (part[0] === '#'
      ? node.attrs.id === part.slice(1) : node.className.split(/\s+/).includes(part.slice(1))));
  }
  function matches(node, sel) {
    const parts = sel.trim().split(/\s+/);
    if (!simple(node, parts.pop())) return false;
    for (let p = node.parentNode; p && parts.length; p = p.parentNode) if (simple(p, parts[parts.length - 1])) parts.pop();
    return !parts.length;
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
    get id() { return this.attrs.id || ''; }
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
    get clientWidth() { return this.classList.contains('du-map') ? 500 : 0; }
    // the heights of the sheet: two maps side by side are small, a single one is big
    get clientHeight() {
      if (!this.classList.contains('du-map')) return 0;
      for (let p = this.parentNode; p; p = p.parentNode) if (p.classList.contains('du-single')) return 360;
      return 196;
    }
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
  doc.getElementById = (id) => all(doc.body, '#' + id)[0] || null;
  return doc;
}

/* ---------- the page ---------- */

function page(disks) {
  const document = makeDom();
  const log = { starts: [], reveals: [], trash: [], gone: [] };
  const timers = [];
  let done = null;
  let picked = '';
  const rog = {
    diskUsagePickFolder: async () => ({ ok: true, path: picked }),
    diskUsageStart: async (p) => { log.starts.push(p); return { ok: true, id: log.starts.length, path: p }; },
    diskUsageCancel: async () => ({ ok: true }),
    diskUsageReveal: async (p) => { log.reveals.push(p); return { ok: true }; },
    diskUsageTrash: async (p) => { log.trash.push(p); return { ok: true }; },
    diskUsageCheck: async (paths) => ({ ok: true, missing: paths.filter((p) => log.gone.includes(p)) }),
    onDiskUsageProgress: () => () => {},
    onDiskUsageDone: (fn) => { done = fn; return () => {}; },
  };
  const window = { rog, setInterval: (fn) => timers.push(fn), clearInterval() {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document }, { filename: file });
  const host = document.createElement('div');
  host.setAttribute('id', 'page-map');
  document.body.appendChild(host);
  if (disks) window.RogDiskUsage.setDisks(disks);
  window.RogDiskUsage.enter(host);
  const q = (s) => document.body.querySelector(s);
  const qa = (s) => document.body.querySelectorAll(s);
  const click = async (el, what = 'the control') => { assert.ok(el, `${what} is on the page`); await el.dispatch('click'); };
  // the next disk of a chain starts on its own: its start must have answered before it can end
  const answer = async (result) => {
    await new Promise((resolve) => setImmediate(resolve));
    done({ id: log.starts.length, ok: true, result });
  };
  return {
    log, window, document, q, qa, click, answer,
    async pick(result) { picked = result.root; await click(q('#du-pick'), 'choose folder'); await answer(result); },
    async check() { for (const fn of timers) await fn(); },
    button: (name) => qa('button').find((b) => b.textContent.trim() === name) || null,
    block: (name) => qa('.du-map button').find((b) => (b.getAttribute('aria-label') || '').startsWith(name)) || null,
    rows: () => qa('.du-item').map((r) => r.children.map((c) => c.textContent)),
    row: (name) => qa('.du-item').find((r) => r.children[0].textContent === name) || null,
    crumbs: () => qa('.du-crumb').map((c) => c.textContent),
    bar: () => (q('#du-info') && !q('#du-info').hidden ? q('#du-info').textContent : ''),
    key: (key) => q('.du-root').dispatch('keydown', { key, target: document.activeElement }),
  };
}

const openOthers = async (p) => {
  const other = p.block('Other (');
  await p.click(other, 'the "Other" block');
  await other.dispatch('dblclick');
};

/* ---------- what a person sees and does ---------- */

test('"Other" is selected with one click and opens into a list with name, type and size', posix, async () => {
  const root = folder(FILES);
  const p = page();
  await p.pick(scanOf(root, 3));
  const other = p.block('Other (5 items)');
  assert.ok(other, 'the block that groups mods, its two files, the notes and the clip');
  assert.notEqual(other.getAttribute('aria-disabled'), 'true');
  await p.click(other);
  assert.equal(other.getAttribute('aria-pressed'), 'true');
  assert.match(p.bar(), /Other \(5 items\)/);
  assert.ok(p.button('Open'), 'it can be opened from the bar');
  assert.equal(p.q('.du-trash'), null, 'the group itself is never moved to the trash');

  await p.click(p.button('Open'));
  assert.deepEqual(p.rows().map((r) => r.slice(0, 2)), [['mods', 'Folder'], ['notes.pdf', 'Documents'], ['clip.mkv', 'Video']]);
  assert.match(p.rows()[1][2], /^36\.0 KiB$/);
  assert.deepEqual(p.crumbs(), [root, 'Other']);
  assert.equal(p.q('.du-map'), null, 'the list takes the place of the map');
  assert.ok(p.document.activeElement === p.q('.du-item'), 'the keyboard goes to the first row');

  await p.key('Backspace');
  assert.ok(p.block('Other (5 items)'), 'back on the map');
  assert.equal(p.q('.du-item'), null);
});

test('a listed item has the same actions: show in folder, open and trash', posix, async () => {
  const root = folder(FILES);
  const p = page();
  await p.pick(scanOf(root, 3));
  await openOthers(p);
  await p.click(p.row('clip.mkv'));
  await p.click(p.button('Show in folder'));
  assert.deepEqual(p.log.reveals, [`${root}/clip.mkv`]);

  await p.row('mods').dispatch('dblclick');
  assert.ok(p.block('skin.pak') && p.block('map.pak'), 'a listed folder opens');
  assert.deepEqual(p.crumbs(), [root, 'Other', 'mods']);
  await p.key('Backspace');
  assert.ok(p.row('mods'), 'going up returns to the list');

  await p.click(p.row('notes.pdf'));
  await p.click(p.button('Move to trash…'));
  await p.click(p.q('#du-confirm-yes'));
  assert.deepEqual(p.log.trash, [`${root}/notes.pdf`]);
  assert.equal(p.row('notes.pdf'), null);
  await p.key('Backspace');
  assert.ok(p.block('Other (4 items)'), 'the group got smaller');
});

test('small maps list the slivers too, and what the scan did not list is counted', posix, async () => {
  const files = { 'games/world.pak': 900, 'a.bin': 800, 'b.bin': 700, 'c.bin': 600, 'd.bin': 500, 'e.bin': 3, 'f.bin': 2,
    'g.bin': 2, 'h.bin': 2 };
  const [a, b] = [folder(files), folder(files)];
  const p = page([{ mount: a, label: 'home', used_gb: 1, total_gb: 2 }, { mount: b, label: 'vault', used_gb: 1, total_gb: 2 }]);
  const res = scanOf(a, 7);
  const grouped = res.tree.children.find((c) => c.kind === 'other');
  grouped.items.pop(); // as a cut list arrives: counted, not named
  await p.click(p.button('Scan all disks'));
  await p.answer(res);
  await p.answer(scanOf(b, 7));
  await openOthers(p);
  const names = p.rows().map((r) => r[0]);
  assert.equal(names[0], 'e.bin', 'a sliver of the small map');
  assert.equal(names.length, 3, 'two slivers and the one item the scan listed');
  assert.match(p.q('.du-left').textContent, /^1 more small item \(8\.0 KiB\) is not listed\.$/);
});

test('one disk: one map on the whole width and singular words', posix, async () => {
  const root = folder(FILES);
  const p = page([{ mount: root, label: 'home', model: 'Samsung SSD 990', used_gb: 1, total_gb: 2 }]);
  await p.click(p.button('Scan the disk'));
  await p.answer(scanOf(root, 20));
  assert.equal(p.qa('.du-disk-card').length, 1);
  assert.ok(p.q('.du-grid').classList.contains('du-single'));
  assert.equal(p.q('.du-disks-label').textContent, 'Disk:');
  assert.equal(p.q('.du-largest h3').textContent, 'Largest folders');
  assert.equal(p.button('Scan all disks'), null);
  assert.deepEqual(p.qa('.du-table th').map((th) => th.textContent), ['Folder', 'Size', 'Files']);
});

test('maps are named by the model of the disk; two of one model add their label', posix, async () => {
  const [a, b, c] = [folder(FILES), folder(FILES), folder(FILES)];
  const disk = (mount, label, model, dev) => ({ mount, label, model, block_dev: dev, used_gb: 1, total_gb: 2 });
  const p = page([disk(a, 'home', 'Samsung SSD 990', 'nvme0n1'), disk(b, 'games', 'WD SN770', 'nvme1n1'),
    disk(c, 'data', 'WD SN770', 'nvme2n1')]);
  await p.click(p.button('Scan all disks'));
  for (const root of [a, b, c]) await p.answer(scanOf(root, 20));
  assert.deepEqual(p.qa('.du-disk-card h3').map((h) => h.textContent), ['Samsung SSD 990', 'WD SN770 · games', 'WD SN770 · data']);
  const inTable = p.qa('.du-folder').map((r) => r.children[1].textContent);
  assert.ok(inTable.includes('Samsung SSD 990') && inTable.every((t) => !/nvme/.test(t)));
});

test('"Scan again" repeats what was scanned: a folder, or all disks', posix, async () => {
  const [a, b, c] = [folder(FILES), folder(FILES), folder(FILES)];
  const p = page([{ mount: a, label: 'home' }, { mount: b, label: 'vault' }]);
  await p.pick(scanOf(c, 20));
  await p.click(p.button('Scan again'));
  assert.deepEqual(p.log.starts, [c, c]);
  await p.answer(scanOf(c, 20));
  await p.click(p.button('Scan all disks'), 'all disks are still one click away');
  await p.answer(scanOf(a, 20));
  await p.answer(scanOf(b, 20));
  await p.click(p.button('Scan again'));
  assert.deepEqual(p.log.starts.slice(2), [a, b, a]);
});

test('a disk that is no longer mounted says so instead of "empty"', posix, async () => {
  const [a, b] = [folder(FILES), folder(FILES)];
  const disks = [{ mount: a, label: 'home' }, { mount: b, label: 'usb' }];
  const p = page(disks);
  await p.click(p.button('Scan all disks'));
  await p.answer(scanOf(a, 20));
  await p.answer(scanOf(b, 20));
  p.window.RogDiskUsage.setDisks([disks[0]]);
  p.log.gone = Object.keys(FILES).map((f) => `${b}/${f.split('/')[0]}`);
  await p.check();
  const card = p.qa('.du-disk-card')[1];
  assert.equal(card.querySelector('h3').textContent, 'usb');
  assert.match(card.textContent, /This disk is not connected\./);
  assert.doesNotMatch(card.textContent, /empty/);
  assert.ok(p.qa('.du-folder').every((r) => !r.textContent.includes(b)), 'its folders are not offered');
  p.window.RogDiskUsage.setDisks(disks);
  assert.ok(p.qa('.du-disk-card')[1].querySelector('.du-map button'), 'connected again: its map is back');
});

test('a disk is not taken for an empty one when the check comes before the next reading', posix, async () => {
  const [a, b] = [folder(FILES), folder(FILES)];
  const disks = [{ mount: a, label: 'home' }, { mount: b, label: 'usb' }];
  const p = page(disks);
  await p.click(p.button('Scan all disks'));
  await p.answer(scanOf(a, 20));
  await p.answer(scanOf(b, 20));
  const card = () => p.qa('.du-disk-card')[1];
  const blocks = card().querySelectorAll('.du-map button').length;
  p.log.gone = Object.keys(FILES).map((f) => `${b}/${f.split('/')[0]}`);
  await p.check();
  assert.doesNotMatch(card().textContent, /empty/);
  p.window.RogDiskUsage.setDisks([disks[0]]);
  assert.match(card().textContent, /This disk is not connected\./);
  p.log.gone = [];
  p.window.RogDiskUsage.setDisks(disks);
  assert.equal(card().querySelectorAll('.du-map button').length, blocks, 'connected again: the whole map is back');
});

test('a disk unplugged while one of its folders is open keeps its map', posix, async () => {
  const [a, b] = [folder(FILES), folder(FILES)];
  const disks = [{ mount: a, label: 'home' }, { mount: b, label: 'usb' }];
  const p = page(disks);
  await p.pick(scanOf(b, 20));
  const blocks = p.qa('.du-map button').length;
  await p.block('mods').dispatch('dblclick');
  assert.ok(p.block('skin.pak'));
  p.log.gone = [...Object.keys(FILES), ...Object.keys(FILES).map((f) => f.split('/')[0])].map((f) => `${b}/${f}`);
  await p.check();
  p.window.RogDiskUsage.setDisks([disks[0]]);
  assert.match(p.q('.du-disk-card').textContent, /This disk is not connected\./);
  p.log.gone = [];
  p.window.RogDiskUsage.setDisks(disks);
  assert.equal(p.qa('.du-map button').length, blocks, 'connected again: the whole map is back');
});

test('a scanned folder of an unplugged disk says it is not connected', posix, async () => {
  const [a, b] = [folder(FILES), folder({ 'pics/one.jpg': 5, 'pics/two.jpg': 9 })];
  const disks = [{ mount: a, label: 'home' }, { mount: b, label: 'usb' }];
  const p = page(disks);
  await p.pick(scanOf(`${b}/pics`, 20));
  p.log.gone = [`${b}/pics/one.jpg`, `${b}/pics/two.jpg`];
  p.window.RogDiskUsage.setDisks([disks[0]]);
  await p.check();
  assert.match(p.q('.du-disk-card').textContent, /This disk is not connected\./);
  p.log.gone = [];
  p.window.RogDiskUsage.setDisks(disks);
  assert.ok(p.block('one.jpg') && p.block('two.jpg'));
});

test('a folder emptied on a connected disk becomes empty after two more readings', posix, async () => {
  const a = folder(FILES);
  const disks = [{ mount: a, label: 'home' }];
  const p = page(disks);
  await p.pick(scanOf(a, 20));
  p.log.gone = Object.keys(FILES).map((f) => `${a}/${f.split('/')[0]}`);
  await p.check();
  p.window.RogDiskUsage.setDisks(disks);
  await p.check();
  assert.ok(p.block('games'), 'one reading is not enough: it may be older than the unplugging');
  p.window.RogDiskUsage.setDisks(disks);
  await p.check();
  assert.match(p.q('.du-disk-card').textContent, /This folder is empty\./);
});

test('"Other" with nothing listed says how much it holds and keeps the keyboard in the card', posix, async () => {
  const root = folder(FILES);
  const p = page();
  const res = scanOf(root, 3);
  delete res.tree.children.find((c) => c.kind === 'other').items;
  await p.pick(res);
  await openOthers(p);
  assert.equal(p.q('.du-others table'), null, 'no header over an empty table');
  assert.match(p.q('.du-left').textContent, /^5 more small items/);
  assert.ok(p.q('.du-disk-card').contains(p.document.activeElement));
});

test('the keyboard stays on the bottom bar when another item disappears', posix, async () => {
  const root = folder(FILES);
  const p = page();
  await p.pick(scanOf(root, 20));
  await p.click(p.block('games'));
  p.button('Show in folder').focus();
  p.log.gone = [`${root}/notes.pdf`];
  await p.check();
  assert.equal(p.block('notes.pdf'), null);
  assert.ok(p.document.activeElement === p.button('Show in folder'));
});
