'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'cpu-info.js');
const M = require(file);
const U = require('../renderer/ui-utils.js');
const intel = () => ({ cpu: { model: 'Intel snapshot', info: { model: 'Intel Core', sockets: 1,
  physical_cores: 14, logical_cpus: 20, performance_cores: 6, efficiency_cores: 8,
  microcode: '0x125', cache_totals_kib: { l1d: 544, l1i: 704, l2: 12288, l3: 24576 },
  base_ghz: 2.6, max_ghz: 4.9, virtualization: { supported: true, firmware_enabled: null, nested: false },
  source: { model: '/proc/cpuinfo', topology: 'sysfs', caches: 'sysfs cache', cpufreq: 'cpufreq', virtualization: 'flags' } } },
  sys: { uptime_s: 90061 } });
const byKey = (rows) => Object.fromEntries(rows.map((row) => [row.key, row]));

test('Intel: datos explícitos y unidades; virtualización soportada no implica firmware habilitado', () => {
  const rows = byKey(M.viewModel(intel()));
  assert.equal(rows.model.value, 'Intel Core'); assert.equal(rows.sockets.value, '1');
  assert.equal(rows.physical_cores.value, '14'); assert.equal(rows.logical_cpus.value, '20');
  assert.equal(rows.performance_cores.value, '6'); assert.equal(rows.efficiency_cores.value, '8');
  assert.equal(rows.l1d.value, '544 KiB'); assert.equal(rows.l3.value, '24 MiB');
  assert.equal(rows.base_ghz.value, '2.60 GHz'); assert.equal(rows.max_ghz.value, '4.90 GHz');
  assert.equal(rows.microcode.value, '0x125'); assert.equal(rows.uptime.value, '1 d 1 h 1 min');
  assert.equal(rows.virtualization_supported.value, 'Yes');
  assert.equal(rows.virtualization_firmware.value, 'Not available');
  assert.equal(rows.virtualization_nested.value, 'No');
  assert.equal(rows.model.source, '/proc/cpuinfo'); assert.equal(rows.l3.source, 'sysfs cache');
});

test('AMD sin P/E ni cpufreq: no inventa topología ni turbo; fuentes ausentes no se fabrican', () => {
  const data = { cpu: { model: 'AMD Ryzen', core_grid: [{ core_id: 0 }, { core_id: 0 }, { core_id: 1 }], info: {
    sockets: 1, physical_cores: 8, logical_cpus: 16, performance_cores: null, efficiency_cores: null,
    base_ghz: null, max_ghz: null, virtualization: { supported: true, firmware_enabled: null, nested: null } } }, sys: {} };
  const rows = byKey(M.viewModel(data));
  assert.equal(rows.model.value, 'AMD Ryzen');
  for (const key of ['performance_cores', 'efficiency_cores', 'base_ghz', 'max_ghz', 'uptime']) {
    assert.equal(rows[key].value, 'Not available', key);
    assert.equal(rows[key].source, '', key);
  }
  assert.equal(rows.virtualization_supported.value, 'Yes');
  assert.equal(rows.virtualization_firmware.value, 'Not available');
});

test('ausencias, tipos inválidos y no finitos son desconocidos; cero y false son datos', () => {
  for (const snapshot of [null, {}, { cpu: null }, { cpu: { info: null } }]) {
    assert.ok(M.viewModel(snapshot).every((row) => row.value === 'Not available'));
  }
  const snapshot = intel();
  Object.assign(snapshot.cpu.info, { sockets: 0, physical_cores: '8', logical_cpus: NaN,
    performance_cores: -1, efficiency_cores: Infinity, base_ghz: 0, max_ghz: -2, microcode: {} });
  snapshot.cpu.info.virtualization = { supported: false, firmware_enabled: true, nested: 1 };
  snapshot.cpu.info.cache_totals_kib = { l1d: 0, l1i: '64', l2: NaN, l3: -1 };
  snapshot.sys.uptime_s = 0;
  const rows = byKey(M.viewModel(snapshot));
  assert.equal(rows.sockets.value, '0'); assert.equal(rows.l1d.value, '0 KiB');
  assert.equal(rows.base_ghz.value, '0.00 GHz'); assert.equal(rows.uptime.value, '0 d 0 h 0 min');
  assert.equal(rows.virtualization_supported.value, 'No'); assert.equal(rows.virtualization_firmware.value, 'Yes');
  for (const key of ['physical_cores', 'logical_cpus', 'performance_cores', 'efficiency_cores', 'max_ghz',
    'microcode', 'virtualization_nested', 'l1i', 'l2', 'l3']) assert.equal(rows[key].value, 'Not available', key);
});

test('cachés usan los totales deduplicados del backend; no suman shared_cpus ni repiten cachés', () => {
  const snapshot = intel();
  snapshot.cpu.info.caches = [{ level: 3, type: 'Unified', size_kib: 24576, shared_cpus: [0, 1] },
    { level: 3, type: 'Unified', size_kib: 24576, shared_cpus: [0, 1] }];
  assert.equal(byKey(M.viewModel(snapshot)).l3.value, '24 MiB');
  snapshot.cpu.info.source.cache_totals_kib = 'sysfs cache deduplicated';
  snapshot.cpu.info.source['virtualization.supported'] = 'procfs flags';
  snapshot.cpu.info.source['virtualization.nested'] = 'sysfs kvm';
  const rows = byKey(M.viewModel(snapshot));
  assert.equal(rows.l3.source, 'sysfs cache deduplicated');
  assert.equal(rows.virtualization_supported.source, 'procfs flags');
  assert.equal(rows.virtualization_nested.source, 'sysfs kvm');
});

test('render escapa valores y procedencia; no modifica snapshots', () => {
  const snapshot = intel(); snapshot.cpu.info.model = '<img src=x onerror=1>'; snapshot.cpu.info.source.model = '<script>';
  const before = JSON.stringify(snapshot);
  const html = M.render(snapshot);
  assert.ok(html.includes('&lt;img src=x onerror=1&gt;')); assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<img')); assert.equal(JSON.stringify(snapshot), before);
  assert.ok(html.includes('<dl')); assert.ok(html.includes('data-cpu-info="model"'));
});

test('UMD registra ocho idiomas, traduce etiquetas/estado y usa window.t sin claves crudas', () => {
  const registered = {};
  const window = { RogUiUtils: U, i18n: { register: (map) => Object.assign(registered, map) } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  const langs = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  assert.ok(Object.keys(registered).length >= 24);
  for (const [key, map] of Object.entries(registered)) {
    assert.deepEqual(Object.keys(map).sort(), [...langs].sort(), key);
    for (const lang of langs) assert.ok(typeof map[lang] === 'string' && map[lang].trim(), key + '.' + lang);
  }
  for (const lang of langs) {
    window.t = (key, vars) => registered[key][lang].replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? '{' + name + '}');
    const rows = byKey(window.RogCpuInfo.viewModel(intel()));
    assert.equal(rows.model.label, registered['cpu.info.model'][lang]);
    assert.equal(rows.virtualization_firmware.value, registered['cpu.info.unknown'][lang]);
    assert.equal(rows.virtualization_supported.value, registered['cpu.info.yes'][lang]);
    assert.ok(!window.RogCpuInfo.render(intel()).includes('cpu.info.'));
  }
  assert.ok(!M.render(intel(), (key) => key).includes('cpu.info.'));
});

test('pestañas horizontales: flechas alternan, Home/End seleccionan bordes y otras teclas no cambian', () => {
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    assert.equal(M.tabAfterKey(key, 'grid'), 'info'); assert.equal(M.tabAfterKey(key, 'info'), 'grid');
  }
  assert.equal(M.tabAfterKey('Home', 'info'), 'grid'); assert.equal(M.tabAfterKey('End', 'grid'), 'info');
  for (const key of ['Tab', 'Escape', 'ArrowDown']) assert.equal(M.tabAfterKey(key, 'grid'), null);
});
