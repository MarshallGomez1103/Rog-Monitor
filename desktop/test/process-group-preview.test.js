'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareProcessGroup, MAX_GROUP_SIZE } = require('../process-group-preview.js');

const row = (pid, ppid = 1, extra = {}) => ({ pid, ppid, uid: 1000, starttime: String(100 + pid), ...extra });
const identity = (pid, extra = {}) => ({ pid, name: `app-${pid}`, starttime: String(100 + pid),
  uids: [1000, 1000, 1000, 1000], exe: `/usr/bin/app-${pid}`, ...extra });
const tree = () => ({ rows: [row(10), row(11, 10), row(12, 11), row(90)], complete: true });
const deps = (extra = {}) => ({ uid: 1000, readTree: tree, readIdentity: identity,
  confirm: () => true, sendSignal: () => { throw Error('must never signal'); }, ...extra });

test('vista previa enumera todo y revalida antes de devolver simulación sin señales', async () => {
  const order = [];
  const savedKill = process.kill;
  process.kill = () => { throw Error('real signal forbidden'); };
  try {
    const result = await prepareProcessGroup('10', deps({
      readTree: () => { order.push('tree'); return tree(); },
      readIdentity: (pid) => { order.push(`identity:${pid}`); return identity(pid); },
      confirm: (preview) => {
        order.push('confirm');
        assert.equal(preview.mode, 'simulated'); assert.equal(preview.executes, false);
        assert.equal(preview.title_key, 'process.group.preview_title');
        assert.equal(preview.message_key, 'process.group.preview_message');
        assert.equal(preview.count, 3);
        assert.deepEqual(preview.targets.map((p) => p.pid), [10, 11, 12]);
        assert.ok(Object.isFrozen(preview) && Object.isFrozen(preview.targets));
        assert.ok(preview.targets.every(Object.isFrozen));
        return true;
      },
    }));
    assert.deepEqual(result, { ok: true, reason_code: 'preview_ready', mode: 'simulated', executes: false,
      targets: [10, 11, 12].map((pid) => ({ pid, name: `app-${pid}` })), would_signal: 'SIGTERM' });
    assert.deepEqual(order, ['tree', 'identity:10', 'identity:11', 'identity:12', 'confirm',
      'tree', 'identity:10', 'identity:11', 'identity:12']);
  } finally { process.kill = savedKill; }
});

test('PID, dueño y adaptadores faltantes fallan antes de leer', async () => {
  const options = deps({ readTree: () => { throw Error('must not read'); } });
  for (const pid of [1, 0, -10, 1.5, true, null, '10abc', '01', ' 10', 2147483648]) {
    assert.equal((await prepareProcessGroup(pid, options)).reason_code, 'invalid_pid');
  }
  assert.equal((await prepareProcessGroup(10)).reason_code, 'action_unavailable');
  assert.equal((await prepareProcessGroup(10, null)).reason_code, 'action_unavailable');
  assert.equal((await prepareProcessGroup(10, deps({ uid: undefined }))).reason_code, 'owner_unavailable');
});

test('árbol debe ser completo y verificable, no un top ni un ciclo', async () => {
  for (const snapshot of [null, [], { rows: tree().rows }, { ...tree(), complete: false },
    { rows: [row(90)], complete: true }, { rows: [row(10), row(10)], complete: true },
    { rows: [row(10, 11), row(11, 10)], complete: true },
    { rows: [row(10, undefined, { ppid: null })], complete: true },
    { rows: [row(10, 1, { starttime: null })], complete: true }]) {
    const result = await prepareProcessGroup(10, deps({ readTree: () => snapshot }));
    assert.equal(result.reason_code, 'group_unavailable');
  }
  assert.equal((await prepareProcessGroup(10, deps({ readTree: () => { throw Error('/private'); } }))).reason_code,
    'group_unavailable');
});

test('no se omiten miembros ajenos; cualquier UID no propio bloquea la vista previa', async () => {
  for (let index = 0; index < 4; index++) {
    const result = await prepareProcessGroup(10, deps({ readIdentity: (pid) => {
      const uids = [1000, 1000, 1000, 1000];
      if (pid === 12) uids[index] = 0;
      return identity(pid, { uids });
    }, confirm: () => { throw Error('must not confirm'); } }));
    assert.equal(result.reason_code, 'not_owner');
  }
});

test('identidad faltante, UID incompleto o PID cambiado no llega al diálogo', async () => {
  for (const value of [null, {}, identity(99), identity(10, { uids: [1000] }),
    identity(10, { exe: '' }), identity(10, { starttime: '999' })]) {
    const result = await prepareProcessGroup(10, deps({ readIdentity: () => value }));
    assert.ok(['process_unavailable', 'process_changed'].includes(result.reason_code));
  }
  assert.equal((await prepareProcessGroup(10, deps({ readIdentity: () => { throw Error('denied'); } }))).reason_code,
    'process_unavailable');
});

test('cancelación estricta y fallo del diálogo no vuelven a leer ni aprueban', async () => {
  for (const value of [false, undefined, 1, 'yes']) {
    let reads = 0;
    const result = await prepareProcessGroup(10, deps({ readTree: () => { reads++; return tree(); }, confirm: () => value }));
    assert.equal(result.reason_code, 'cancelled'); assert.equal(reads, 1);
  }
  assert.equal((await prepareProcessGroup(10, deps({ confirm: () => { throw Error('dialog'); } }))).reason_code,
    'confirmation_failed');
});

test('nuevo hijo, miembro desaparecido y cambio de PPID invalidan toda la selección', async () => {
  for (const changed of [
    { rows: [...tree().rows, row(13, 10)], complete: true },
    { rows: tree().rows.filter((p) => p.pid !== 12), complete: true },
    { rows: tree().rows.map((p) => p.pid === 10 ? { ...p, ppid: 999 } : p), complete: true },
    { rows: tree().rows.filter((p) => p.pid !== 10), complete: true },
    { ...tree(), complete: false },
  ]) {
    let reads = 0;
    assert.equal((await prepareProcessGroup(10, deps({ readTree: () => ++reads === 1 ? tree() : changed }))).reason_code,
      'group_changed');
  }
});

test('PID reciclado, exec, nombre y dueño cambiados tras confirmar cierran la vista previa', async () => {
  for (const [extra, code] of [[{ starttime: '999' }, 'process_changed'], [{ exe: '/bin/new' }, 'process_changed'],
    [{ name: 'new' }, 'process_changed'], [{ uids: [1000, 0, 1000, 1000] }, 'not_owner']]) {
    let confirmed = false;
    const result = await prepareProcessGroup(10, deps({ confirm: () => { confirmed = true; return true; },
      readIdentity: (pid) => identity(pid, confirmed && pid === 11 ? extra : {}) }));
    assert.equal(result.reason_code, code);
  }
  let confirmed = false;
  assert.equal((await prepareProcessGroup(10, deps({ confirm: () => { confirmed = true; return true; },
    readIdentity: (pid) => confirmed && pid === 12 ? null : identity(pid) }))).reason_code, 'process_unavailable');
});

test('cambio starttime en árbol y mutación de snapshot durante diálogo no pasan', async () => {
  const shared = tree();
  const result = await prepareProcessGroup(10, deps({ readTree: () => shared, confirm: () => {
    shared.rows.find((p) => p.pid === 11).starttime = '999'; return true;
  } }));
  assert.equal(result.reason_code, 'process_changed');
});

test('límite explícito no trunca ni confirma listas incompletas', async () => {
  const make = (count) => ({ rows: Array.from({ length: count }, (_, i) => row(i + 10, i ? 10 : 1)), complete: true });
  assert.equal(MAX_GROUP_SIZE, 64);
  assert.equal((await prepareProcessGroup(10, deps({ readTree: () => make(MAX_GROUP_SIZE + 1),
    readIdentity: () => { throw Error('must not read'); }, confirm: () => { throw Error('must not confirm'); } }))).reason_code,
    'group_too_large');
  const result = await prepareProcessGroup(10, deps({ readTree: () => make(MAX_GROUP_SIZE), confirm: (preview) => {
    assert.equal(preview.targets.length, MAX_GROUP_SIZE); return true;
  } }));
  assert.equal(result.targets.length, MAX_GROUP_SIZE);
  let reads = 0;
  assert.equal((await prepareProcessGroup(10, deps({
    readTree: () => ++reads === 1 ? tree() : make(MAX_GROUP_SIZE + 1),
  }))).reason_code, 'group_too_large');
});

test('nombre seguro, huérfano y PID aislado mantienen la vista previa explícita', async () => {
  const result = await prepareProcessGroup(10, deps({ readTree: () => ({ rows: [row(10, 999)], complete: true }),
    readIdentity: (pid) => identity(pid, { name: 'a\n\u202eb' }) }));
  assert.deepEqual(result.targets, [{ pid: 10, name: 'ab' }]);
  assert.equal(result.executes, false);
});

test('vista previa pendiente bloquea duplicados y cancelación libera el bloqueo', async () => {
  let finish;
  const first = prepareProcessGroup(10, deps({ confirm: () => new Promise((resolve) => { finish = resolve; }) }));
  await new Promise(setImmediate);
  assert.equal((await prepareProcessGroup(10, deps())).reason_code, 'action_in_progress');
  finish(false);
  assert.equal((await first).reason_code, 'cancelled');
  assert.equal((await prepareProcessGroup(10, deps())).ok, true);
});
