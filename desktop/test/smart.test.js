'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const smart = require('../smart');

const NVME = {
  smart_status: { passed: true },
  temperature: { current: 48 },
  nvme_smart_health_information_log: {
    power_on_hours: 1234, percentage_used: 3, media_errors: 0, critical_warning: 0, temperature: 321,
  },
};
const ATA = {
  smart_status: { passed: false },
  temperature: { current: 35 },
  ata_smart_attributes: { table: [{ name: 'Power_On_Hours', raw: { value: 999 } }] },
};

test('cachePath respeta XDG_CACHE_HOME y cae a ~/.cache', () => {
  assert.strictEqual(smart.cachePath({ XDG_CACHE_HOME: '/x' }, '/h'), '/x/rog-monitor/smart.json');
  assert.strictEqual(smart.cachePath({}, '/h'), '/h/.cache/rog-monitor/smart.json');
});

test('buildEntry NVMe y SATA', () => {
  const e = smart.buildEntry(NVME, 1_700_000_000_999);
  assert.deepStrictEqual(e, {
    ts_epoch: 1_700_000_000, ok: true, health_passed: true, temp_c: 48, percentage_used: 3,
    power_on_hours: 1234, media_errors: 0, critical_warning: 0, err: null,
    power_cycles: null, self_test: null,
    available_spare: null, available_spare_threshold: null, reallocated: null, pending_sectors: null, uncorrectable: null,
    unsafe_shutdowns: null, data_units_written: null, data_written_tb: null,
  });
  const a = smart.buildEntry(ATA, 0);
  assert.strictEqual(a.health_passed, false);
  assert.strictEqual(a.power_on_hours, 999);
  assert.strictEqual(a.percentage_used, null);
});

test('buildEntry rechaza JSON sin veredicto SMART', () => {
  assert.strictEqual(smart.buildEntry(null), null);
  assert.strictEqual(smart.buildEntry({}), null);
  assert.strictEqual(smart.buildEntry({ smartctl: { exit_status: 2 } }), null);
  assert.strictEqual(smart.buildEntry({ smart_status: {} }), null);
});

test('mergeEntry conserva otros discos y tolera caché corrupta', () => {
  const e = { ok: true };
  assert.deepStrictEqual(smart.mergeEntry({ '/dev/a': 1 }, '/dev/b', e), { '/dev/a': 1, '/dev/b': e });
  assert.deepStrictEqual(smart.mergeEntry([1, 2], '/dev/b', e), { '/dev/b': e });
  assert.deepStrictEqual(smart.mergeEntry('x', '/dev/b', e), { '/dev/b': e });
  assert.deepStrictEqual(smart.mergeEntry({ '/dev/a': 1 }, '/dev/b', null), { '/dev/a': 1 });
});

test('recordSmart escribe 0600 atómico, conserva discos y no pisa con fallos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rogsmart-'));
  const file = path.join(dir, 'sub', 'smart.json');
  try {
    assert.strictEqual(smart.recordSmart('/dev/nvme0n1', NVME, { file, nowMs: 5000 }), true);
    assert.strictEqual(smart.recordSmart('/dev/sda', ATA, { file, nowMs: 6000 }), true);
    assert.strictEqual(smart.recordSmart('/dev/sda', { smartctl: {} }, { file }), false);
    const got = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual(Object.keys(got).sort(), ['/dev/nvme0n1', '/dev/sda']);
    assert.strictEqual(got['/dev/sda'].ts_epoch, 6);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['smart.json']); // sin .tmp
    // caché corrupta previa: se reemplaza sin lanzar
    fs.writeFileSync(file, '{no json');
    assert.strictEqual(smart.recordSmart('/dev/sda', ATA, { file, nowMs: 7000 }), true);
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['/dev/sda']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyFailure distingue cancelado, denegado, smartctl ausente e instalación', () => {
  assert.strictEqual(smart.classifyFailure({ needsInstall: true, err: 'x' }), 'needs_install');
  assert.strictEqual(smart.classifyFailure({ err: 'Error executing command as another user: Request dismissed' }), 'cancelled');
  assert.strictEqual(smart.classifyFailure({ err: 'Error executing command as another user: Not authorized' }), 'denied');
  assert.strictEqual(smart.classifyFailure({ err: 'rog-ctl.sh: line 110: exec: smartctl: not found' }), 'no_smartctl');
  assert.strictEqual(smart.classifyFailure({ err: '' }), 'empty');
  assert.strictEqual(smart.classifyFailure(null), 'empty');
});

test('noDataReason: null con datos, mensaje de smartctl sin ellos', () => {
  assert.strictEqual(smart.noDataReason(NVME), null);
  assert.strictEqual(smart.noDataReason({ ata_smart_attributes: { table: [] } }), null);
  const denied = { smartctl: { messages: [{ string: 'Smartctl open device: /dev/sda failed: Permission denied' }] } };
  assert.match(smart.noDataReason(denied), /Permission denied/);
  assert.match(smart.noDataReason({}), /no devolvió/);
});

test('recordSmart no lanza si el directorio no es escribible', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rogsmart-'));
  try {
    fs.writeFileSync(path.join(dir, 'archivo'), 'x'); // un archivo donde debería ir el directorio
    assert.strictEqual(smart.recordSmart('/dev/sda', ATA, { file: path.join(dir, 'archivo', 'smart.json') }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeAtomic SMART usa fsync antes de rename y mantiene permisos', () => {
  const calls = [];
  const fsImpl = {
    mkdirSync: (dir, opts) => calls.push(['mkdir', dir, opts]),
    openSync: (file, flag, mode) => { calls.push(['open', file, flag, mode]); return 9; },
    writeFileSync: (fd, data) => calls.push(['write', fd, data]),
    fsyncSync: (fd) => calls.push(['fsync', fd]),
    closeSync: (fd) => calls.push(['close', fd]),
    renameSync: (source, dest) => calls.push(['rename', source, dest]),
  };
  smart.writeAtomic('/cache/rog-monitor/smart.json', { good: true }, fsImpl);
  assert.deepStrictEqual(calls.map(([name]) => name), ['mkdir', 'open', 'write', 'fsync', 'close', 'rename']);
  assert.deepStrictEqual(calls[0][2], { recursive: true, mode: 0o700 });
  assert.strictEqual(calls[1][3], 0o600);
  assert.strictEqual(calls[2][2], '{"good":true}\n');
});

for (const failure of ['fsyncSync', 'renameSync']) {
  test(`recordSmart conserva caché y limpia temporal al fallar ${failure}`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rogsmart-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'smart.json');
    fs.writeFileSync(file, '{"previous":true}\n');
    const fsImpl = { ...fs, [failure]: () => { throw new Error(failure); } };
    assert.strictEqual(smart.recordSmart('/dev/sda', ATA, { file, fsImpl }), false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"previous":true}\n');
    assert.deepStrictEqual(fs.readdirSync(dir), ['smart.json']);
  });
}

test('buildEntry keeps power cycles and the last NVMe self-test (additive)', () => {
  const json = {
    ...NVME,
    nvme_smart_health_information_log: { ...NVME.nvme_smart_health_information_log, power_cycles: 812 },
    nvme_self_test_log: {
      current_self_test_operation: { value: 0, string: 'No self-test in progress' },
      table: [
        { self_test_code: { value: 1, string: 'Short' }, self_test_result: { value: 0, string: 'Completed without error' }, power_on_hours: 1200 },
        { self_test_code: { value: 2, string: 'Extended' }, self_test_result: { value: 7, string: 'Completed: failed segment' }, power_on_hours: 900 },
      ],
    },
  };
  const e = smart.buildEntry(json, 0);
  assert.strictEqual(e.power_cycles, 812);
  assert.deepStrictEqual(e.self_test, {
    count: 2, in_progress: false, remaining_percent: null,
    last: { type: 'Short', result: 'Completed without error', passed: true, power_on_hours: 1200 },
  });
});

test('selfTest NVMe: in progress, failure, aborted and empty log', () => {
  const running = smart.selfTest({ nvme_self_test_log: { current_self_test_operation: { value: 1 }, current_self_test_completion_percent: 30, table: [] } });
  assert.deepStrictEqual(running, { count: 0, in_progress: true, remaining_percent: 70, last: null });
  const nv = (value) => smart.selfTest({ nvme_self_test_log: { table: [{ self_test_result: { value } }, null] } });
  assert.strictEqual(nv(7).last.passed, false);
  assert.strictEqual(nv(5).last.passed, false);
  assert.strictEqual(nv(1).last.passed, null);
  assert.strictEqual(nv(0).count, 1);
  assert.strictEqual(smart.selfTest({ nvme_self_test_log: {} }).count, 0);
  assert.strictEqual(smart.selfTest(null), null);
  assert.strictEqual(smart.selfTest({}), null);
});

test('selfTest ATA: standard table, test in progress and bounded strings', () => {
  const json = {
    ...ATA,
    power_cycle_count: 321,
    ata_smart_data: { self_test: { status: { value: 249, string: 'in progress, 90% remaining', remaining_percent: 90 } } },
    ata_smart_self_test_log: { standard: { count: 3, table: [
      { type: { value: 1, string: 'Short offline' }, status: { value: 0, string: 'Completed without error', passed: true }, lifetime_hours: 990 },
    ] } },
  };
  const e = smart.buildEntry(json, 0);
  assert.strictEqual(e.power_cycles, 321);
  assert.deepStrictEqual(e.self_test, {
    count: 3, in_progress: true, remaining_percent: 90,
    last: { type: 'Short offline', result: 'Completed without error', passed: true, power_on_hours: 990 },
  });
  const long = smart.selfTest({ ata_smart_self_test_log: { standard: { table: [{ type: { string: 'x'.repeat(200) }, status: {} }] } } });
  assert.strictEqual(long.last.type.length, 80);
  assert.strictEqual(long.last.passed, null);
  assert.strictEqual(long.count, 1);
  assert.strictEqual(long.in_progress, false);
  const cyclesAttr = smart.buildEntry({ ...ATA, ata_smart_attributes: { table: [{ name: 'Power_Cycle_Count', raw: { value: 55 } }] } }, 0);
  assert.strictEqual(cyclesAttr.power_cycles, 55);
  assert.strictEqual(smart.selfTest({ ata_smart_self_test_log: {} }).last, null);
});

test('buildEntry extracts unsafe_shutdowns, data_units_written and data_written_tb (NVMe, ATA, missing)', () => {
  const nvme = smart.buildEntry({
    ...NVME,
    nvme_smart_health_information_log: {
      ...NVME.nvme_smart_health_information_log,
      unsafe_shutdowns: 14,
      data_units_written: 74_609_375, // 74609375 * 512000 / 1e12 = 38.2 TB
    },
  }, 0);
  assert.strictEqual(nvme.unsafe_shutdowns, 14);
  assert.strictEqual(nvme.data_units_written, 74_609_375);
  assert.strictEqual(nvme.data_written_tb, 38.2);

  const nvmeZero = smart.buildEntry({
    ...NVME,
    nvme_smart_health_information_log: {
      ...NVME.nvme_smart_health_information_log,
      unsafe_shutdowns: 0,
      data_units_written: 0,
    },
  }, 0);
  assert.strictEqual(nvmeZero.unsafe_shutdowns, 0);
  assert.strictEqual(nvmeZero.data_units_written, 0);
  assert.strictEqual(nvmeZero.data_written_tb, 0);

  const ataPrimary = smart.buildEntry({
    ...ATA,
    ata_smart_attributes: {
      table: [
        { name: 'Unsafe_Shutdown_Count', raw: { value: 7 } },
        { name: 'Power-Off_Retract_Count', raw: { value: 99 } },
        { name: 'Total_LBAs_Written', raw: { value: 23_437_500_000 } }, // * 512 / 1e12 = 12.0 TB
      ],
    },
  }, 0);
  assert.strictEqual(ataPrimary.unsafe_shutdowns, 7);
  assert.strictEqual(ataPrimary.data_units_written, null);
  assert.strictEqual(ataPrimary.data_written_tb, 12);

  const ataFallback = smart.buildEntry({
    ...ATA,
    ata_smart_attributes: {
      table: [
        { name: 'Power-Off_Retract_Count', raw: { value: 19 } },
        { name: 'Total_LBAs_Written', raw: { value: 1_953_125_000 } }, // 1.0 TB
      ],
    },
  }, 0);
  assert.strictEqual(ataFallback.unsafe_shutdowns, 19);
  assert.strictEqual(ataFallback.data_units_written, null);
  assert.strictEqual(ataFallback.data_written_tb, 1);

  const missing = smart.buildEntry(ATA, 0);
  assert.strictEqual(missing.unsafe_shutdowns, null);
  assert.strictEqual(missing.data_units_written, null);
  assert.strictEqual(missing.data_written_tb, null);
});
