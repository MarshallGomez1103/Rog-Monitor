'use strict';
// Modal DRIVERS: inventario de solo lectura, órdenes para copiar (nunca se ejecutan) y
// etiqueta del perfil de plataforma genérico. DOM falso mínimo, sin Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'drivers-info.js');
const M = require(file);
const U = require('../renderer/ui-utils.js');
const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

const inventory = (extra = {}) => ({
  distro: { name: 'Arch Linux', id: 'arch', package_manager: 'pacman' },
  kernel: { release: '6.12.1-arch1-1', status: 'outdated', reason_code: 'kernel_modules_missing', update: 'sudo pacman -Syu linux' },
  mesa: { version: '24.3.1', source: 'pacman' },
  drivers: [
    { category: 'gpu', device: 'NVIDIA <GA106M>', slot: '0000:01:00.0', driver: 'nvidia', version: '560.35.03',
      userspace: '565.77', status: 'outdated', reason_code: 'nvidia_mismatch', update: 'sudo pacman -Syu nvidia-utils' },
    { category: 'wifi', device: 'Intel AX211', slot: '0000:00:14.3', driver: 'iwlwifi', version: '6.12.1',
      firmware: '89.202a2f7b.0', status: 'unchecked', update: null },
    { category: 'bridge', device: 'Intel PCH', slot: '0000:00:1f.0', driver: 'lpc_ich', version: '6.12.1',
      status: 'bogus', update: 'sudo pacman -Syu linux' },
    { category: 'mystery', device: null, slot: '0000:00:1f.5', driver: null, status: 'no_driver' },
    null,
  ],
  asus: { asus_nb_wmi: true, asus_wmi: false, asusd: null, asusd_installed: true, update: 'sudo pacman -Syu asusctl' },
  ...extra,
});

test('cada texto existe en los 8 idiomas y no está vacío', () => {
  for (const [key, map] of Object.entries(M.TEXT)) {
    assert.deepEqual(Object.keys(map), LANGS, key);
    for (const lang of LANGS) assert.ok(map[lang] && map[lang].trim(), `${key}.${lang}`);
  }
});

test('viewModel: versiones, estado honesto, firmware y órdenes solo en GPU/red', () => {
  const view = M.viewModel(inventory(), null);
  assert.equal(view.distro, 'Arch Linux · pacman');
  assert.equal(view.kernel.status, 'outdated');
  assert.match(view.kernel.reason, /running kernel/);
  const [gpu, wifi, bridge, orphan] = view.rows;
  assert.equal(view.rows.length, 4);
  assert.equal(gpu.value, 'nvidia 560.35.03');
  assert.equal(gpu.userspace, '565.77');
  assert.match(gpu.reason, /NVIDIA kernel module/);
  assert.equal(gpu.command, 'sudo pacman -Syu nvidia-utils');
  assert.equal(wifi.firmware, '89.202a2f7b.0');
  assert.equal(wifi.command, null);
  assert.equal(wifi.showCommand, true);
  assert.equal(bridge.status, 'unchecked');
  assert.equal(bridge.showCommand, false);
  assert.equal(orphan.status, 'no_driver');
  assert.equal(orphan.category, 'other');
  assert.match(orphan.label, /^Other · unknown/);
  assert.match(view.asus.text, /asusd installed/);
  for (const data of [null, [], 'x', {}]) {
    const empty = M.viewModel(data, null);
    assert.deepEqual(empty.rows, []);
    assert.equal(empty.kernel.release, 'unknown');
    assert.equal(empty.kernel.status, 'unchecked');
  }
});

test('render escapa todo, marca desactualizados y ofrece copiar o el actualizador de la distro', () => {
  const html = M.render(inventory(), null);
  assert.ok(html.includes('NVIDIA &lt;GA106M&gt;'));
  assert.ok(!html.includes('<GA106M>'));
  assert.ok(html.includes('class="drivers-row drivers-outdated" data-driver="kernel"'));
  assert.ok(html.includes('class="drivers-row drivers-outdated" data-driver="drv0"'));
  assert.ok(html.includes('data-copy="drv0"'));
  assert.ok(html.includes('data-copy="kernel"'));
  assert.ok(html.includes('data-copy="asus"'));
  assert.ok(!html.includes('data-copy="drv2"'));
  assert.ok(html.includes("Use your distribution’s updater"));
  assert.ok(html.includes('drivers-note'));
  const es = M.render(inventory(), (key) => M.TEXT[key]?.es);
  assert.ok(es.includes('Copiar'));
  assert.ok(es.includes('desactualizado'));
});

test('render corta en 10 filas de drivers', () => {
  const many = inventory({ drivers: Array.from({ length: 23 }, (_, i) => ({ category: 'usb', device: 'USB ' + i, driver: 'xhci_hcd', slot: 's' + i })) });
  const count = (html) => (html.match(/data-driver="drv/g) || []).length;
  assert.equal(count(M.render(many, null)), 10);
  assert.equal(count(M.render(many, null, 20)), 20);
  assert.equal(count(M.render(many, null, 0)), 0);
});

test('commandFor devuelve solo órdenes que el inventario trae', () => {
  const inv = inventory();
  assert.equal(M.commandFor(inv, 'kernel'), 'sudo pacman -Syu linux');
  assert.equal(M.commandFor(inv, 'asus'), 'sudo pacman -Syu asusctl');
  assert.equal(M.commandFor(inv, 'drv0'), 'sudo pacman -Syu nvidia-utils');
  assert.equal(M.commandFor(inv, 'drv1'), null);
  assert.equal(M.commandFor(inv, 'drv2'), null);
  assert.equal(M.commandFor(null, 'kernel'), null);
});

test('profileView: genérico con opciones sin asus-wmi; ASUS en el resto', () => {
  const generic = M.profileView({ asus_profile: 'balanced', platform_profile: { asus_wmi: false, choices: ['low-power', 'balanced', '<x>', 'performance'] } }, null);
  assert.equal(generic.generic, true);
  assert.equal(generic.labelKey, 'common.platform_profile');
  assert.equal(generic.value, 'balanced');
  assert.equal(generic.choices, 'choices: low-power / balanced / performance');
  assert.match(generic.title, /read-only/);
  for (const stats of [{ asus_profile: 'quiet', platform_profile: { asus_wmi: true, choices: ['quiet'] } },
    { asus_profile: 'quiet' }, { asus_profile: null, platform_profile: { asus_wmi: false } }, null]) {
    const view = M.profileView(stats, null);
    assert.equal(view.labelKey, 'common.asus_profile');
    assert.equal(view.choices, '');
    assert.equal(view.title, '');
  }
  assert.equal(M.profileView({ asus_profile: 'quiet', platform_profile: { asus_wmi: false, choices: 'bad' } }, null).choices, '');
  assert.equal(M.profileView(null, null).value, '--');
});

test('copyText usa el portapapeles y, si falla, el respaldo execCommand', async () => {
  const written = [];
  assert.equal(await M.copyText('sudo pacman -Syu', null, { clipboard: { writeText: async (v) => { written.push(v); } } }), true);
  assert.deepEqual(written, ['sudo pacman -Syu']);
  assert.equal(await M.copyText('', null, null), false);
  let removed = false, selected = false;
  const doc = { body: { appendChild() {} }, execCommand: (cmd) => cmd === 'copy',
    createElement: () => ({ style: {}, setAttribute() {}, select() { selected = true; }, remove() { removed = true; } }) };
  const failing = { clipboard: { writeText: async () => { throw new Error('denied'); } } };
  assert.equal(await M.copyText('x', doc, failing), true);
  assert.ok(selected && removed);
  assert.equal(await M.copyText('x', { ...doc, execCommand() { throw new Error('no'); } }, null), false);
  assert.equal(await M.copyText('x', null, null), false);
});

function browser({ getDrivers } = {}) {
  const ids = new Map(), listeners = {}, changes = [];
  const document = { readyState: 'complete', activeElement: null,
    addEventListener: (key, fn) => { (listeners[key] ||= []).push(fn); } };
  function element() {
    const classes = new Set(), callbacks = {}, attrs = {};
    const node = { dataset: {}, textContent: '', disabled: false, isConnected: true, style: {},
      classList: { add: (v) => classes.add(v), remove: (v) => classes.delete(v), contains: (v) => classes.has(v),
        toggle: (v, on) => (on ? classes.add(v) : classes.delete(v)) },
      setAttribute: (key, value) => { attrs[key] = value; }, getAttribute: (key) => attrs[key],
      appendChild() {}, focus() { document.activeElement = node; }, querySelector: (selector) => ids.get(selector.slice(1)),
      addEventListener: (key, fn) => { (callbacks[key] ||= []).push(fn); },
      async dispatch(key, event = {}) { for (const fn of callbacks[key] || []) await fn({ target: node, ...event }); } };
    Object.defineProperty(node, 'id', { set(id) { ids.set(id, node); }, get() { return [...ids].find(([, n]) => n === node)?.[0]; } });
    Object.defineProperty(node, 'className', { set(value) { value.split(' ').forEach((v) => classes.add(v)); } });
    let html = '';
    Object.defineProperty(node, 'innerHTML', { get() { return html; }, set(value) { html = value; for (const [, id] of value.matchAll(/id="([^"]+)"/g)) element().id = id; } });
    return node;
  }
  document.createElement = element; document.body = element();
  const written = [];
  const window = { RogUiUtils: U, t: (key) => M.TEXT[key]?.en || key,
    navigator: { clipboard: { writeText: async (v) => { written.push(v); } } },
    i18n: { register() {}, onChange: (fn) => changes.push(fn) },
    rog: getDrivers ? { getDrivers } : {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document, Date }, { filename: file });
  return { window, document, written, get: (id) => ids.get('drivers-' + id), changes,
    async key(key) { for (const fn of listeners.keydown || []) await fn({ key }); } };
}

test('modal: abre, lee una vez (caché), copia, pagina, relee y cierra con Escape', async () => {
  let calls = 0;
  const many = inventory({ drivers: [...inventory().drivers, ...Array.from({ length: 12 }, (_, i) => ({ category: 'usb', device: 'U' + i, driver: 'xhci_hcd' }))] });
  const b = browser({ getDrivers: async () => { calls++; return many; } });
  const trigger = { focus() { trigger.focused = true; }, isConnected: true };
  await b.window.RogDrivers.open(trigger);
  assert.equal(calls, 1);
  assert.equal(b.get('modal').classList.contains('hidden'), false);
  assert.equal(b.get('sub').textContent, 'Arch Linux · pacman');
  assert.ok(b.get('body').innerHTML.includes('data-copy="drv0"'));
  assert.equal(b.get('more').classList.contains('hidden'), false);
  await b.get('more').dispatch('click');
  assert.equal(b.get('more').classList.contains('hidden'), true);
  const copyButton = { closest: () => ({ getAttribute: () => 'drv0' }) };
  await b.get('body').dispatch('click', { target: copyButton });
  assert.deepEqual(b.written, ['sudo pacman -Syu nvidia-utils']);
  assert.equal(b.get('status').textContent, M.TEXT['drivers.copied'].en);
  await b.get('body').dispatch('click', { target: { closest: () => null } });
  await b.window.RogDrivers.open(trigger);
  assert.equal(calls, 1, 'la segunda apertura usa la caché');
  await b.get('refresh').dispatch('click');
  assert.equal(calls, 2);
  b.changes.forEach((fn) => fn());
  await b.key('Escape');
  assert.equal(b.get('modal').classList.contains('hidden'), true);
  assert.ok(trigger.focused);
  b.window.RogDrivers.close();
  await b.get('modal').dispatch('click');
});

test('modal: error del backend o sin canal muestra el aviso, sin filas', async () => {
  const b = browser({ getDrivers: async () => ({ ok: false, err: 'boom' }) });
  await b.window.RogDrivers.open();
  assert.equal(b.get('status').textContent, M.TEXT['drivers.error'].en);
  assert.equal(b.get('body').innerHTML, '');
  const none = browser();
  await none.window.RogDrivers.open();
  assert.equal(none.get('status').textContent, M.TEXT['drivers.error'].en);
  const throwing = browser({ getDrivers: async () => { throw new Error('ipc'); } });
  await throwing.window.RogDrivers.open();
  assert.equal(throwing.get('status').textContent, M.TEXT['drivers.error'].en);
});
