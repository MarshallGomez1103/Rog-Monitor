'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'disk-depth.js');
const D = require(file);

test('temperaturas de todos los discos con su fuente (hwmon, drivetemp, caché SMART, sin sensor)', () => {
  const sys = { disk_io: [
    { dev: 'nvme0n1', temp_info: { c: 41.4, source: 'hwmon', path: '/sys/block/nvme0n1/device/hwmon1/temp1_input' } },
    { dev: 'sda', temp_info: { c: 35, source: 'drivetemp' } },
    { dev: 'sdb', temp_info: { c: 33, source: 'smart_cache', age_s: 7300 } },
    { dev: 'sdc', temp_info: { c: null, source: null } },
    { dev: 'sdd' }, null,
  ] };
  const items = D.temps(sys);
  assert.equal(items.length, 4);
  assert.equal(items[0].text, 'nvme0n1 41°C');
  assert.equal(items[1].text, 'sda 35°C drivetemp');
  assert.equal(items[2].text, 'sdb 33°C SMART cache 2 h');
  assert.equal(items[3].text, 'sdc no sensor');
  assert.equal(D.tempLine(sys), 'Temperatures: nvme0n1 41°C · sda 35°C drivetemp · sdb 33°C SMART cache 2 h · no sensor: sdc');
  const many = { disk_io: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((dev) => ({ dev, temp_info: { c: null } })) };
  assert.equal(D.tempLine(many), 'Temperatures: no sensor: a, b, c, d, e, f …');
  assert.equal(D.tempLine({}), '');
  assert.equal(D.temps({ disk_io: [{ temp_info: { c: 30, source: 'smart_cache', age_s: 90000 } }] })[0].text, '? 30°C SMART cache 1 d');
  assert.equal(D.temps({ disk_io: [{ dev: 'x', temp_info: { c: 30, source: 'smart_cache' } }] })[0].text, 'x 30°C SMART cache 1 min');
});

test('TRIM: temporizador activo, inactivo, nunca, texto crudo, sin systemd, no instalado y continuo', () => {
  const last = new Date(2026, 11, 7, 1, 0, 0).getTime() / 1000;
  const next = new Date(2026, 11, 14, 0, 30, 0).getTime() / 1000;
  const base = { available: true, active_state: 'active', last_epoch: last, next_epoch: next };
  assert.equal(D.trimLine({ timer: base, continuous: [] }), 'TRIM: periodic (fstrim.timer) · last 2026-12-07 · next 2026-12-14');
  assert.equal(D.trimLine({ timer: { ...base, last_epoch: null, next_epoch: null } }), 'TRIM: periodic (fstrim.timer) · last never');
  assert.equal(D.trimLine({ timer: { ...base, last_epoch: null, last_raw: 'Mon 2026-12-07', next_epoch: null, next_raw: 'Mon 2026-12-14' } }),
    'TRIM: periodic (fstrim.timer) · last Mon 2026-12-07 · next Mon 2026-12-14');
  assert.equal(D.trimLine({ timer: { ...base, active_state: 'inactive' } }), 'TRIM: timer inactive');
  assert.equal(D.trimLine({ timer: { available: false, reason: 'no_systemd' } }), 'TRIM: no systemd: the timer cannot be read');
  assert.equal(D.trimLine({ timer: { available: false, reason: 'not_found' } }), 'TRIM: fstrim.timer not installed');
  assert.equal(D.trimLine({ timer: { available: false, reason: 'error' },
    continuous: [{ mount: '/' }, { mount: '/home' }, null, { mount: 3 }] }),
  'TRIM: could not read fstrim.timer · continuous (discard): /, /home');
  assert.equal(D.trimLine({}), 'TRIM: could not read fstrim.timer');
  assert.equal(D.trimLine(null), '');
});

test('autoprueba: desconocida, ninguna, en curso, aprobada con horas, fallida y abortada', () => {
  assert.deepEqual(D.selfTest(null), { text: 'not in the saved SMART data (refresh SMART)', passed: null });
  assert.equal(D.selfTest({ count: 0, last: null }).text, 'none logged');
  assert.equal(D.selfTest({ in_progress: true, remaining_percent: 70 }).text, 'in progress (70% left)');
  assert.equal(D.selfTest({ in_progress: true }).text, 'in progress (?% left)');
  const ok = D.selfTest({ count: 2, last: { type: 'Short offline', result: 'Completed without error', passed: true, power_on_hours: 1200, hours_ago: 34 } });
  assert.deepEqual(ok, { text: '✓ Short offline · Completed without error · at power-on hour 1200 (34 powered-on h ago)', passed: true });
  const computed = D.selfTest({ last: { type: 'Short', result: 'Completed: read failure', passed: false, power_on_hours: 100 } }, null, 150);
  assert.equal(computed.text, '✗ Short · Completed: read failure · at power-on hour 100 (50 powered-on h ago)');
  assert.equal(computed.passed, false);
  assert.equal(D.selfTest({ last: { type: 'Extended', passed: null, power_on_hours: 9 } }, null, 5).text, '? Extended · at power-on hour 9');
  assert.equal(D.selfTest({ last: {} }).text, '?');
  assert.equal(D.selfTestHint('/dev/sda'), 'Starting a self-test needs root (the app does not do it): sudo smartctl -t short /dev/sda');
  assert.ok(D.selfTestHint('nvme0n1').endsWith('/dev/nvme0n1'));
  assert.ok(D.selfTestHint('').endsWith('/dev/<disk>'));
});

test('traducción inyectada y registro solo de claves disk.* en el navegador', () => {
  const t = (key, vars) => (key === 'disk.temps' ? 'Temperaturas' : key === 'prov.ago' ? `hace ${vars.x}` : key);
  assert.ok(D.tempLine({ disk_io: [{ dev: 'a', temp_info: { c: 1, source: 'smart_cache', age_s: 60 } }] }, t)
    .startsWith('Temperaturas: a 1°C SMART cache hace 1 min'));
  let registered = null;
  const window = { i18n: { register: (d) => { registered = d; } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  assert.ok(window.RogDiskDepth);
  assert.ok(Object.keys(registered).every((k) => k.startsWith('disk.')));
  assert.equal(Object.keys(registered['disk.trim']).length, 8);
});
