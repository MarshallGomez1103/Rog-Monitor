'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { terminateProcess, readProcessIdentity } = require('../process-actions.js');

const identity = (over = {}) => ({
  pid: 321, name: 'editor', uids: [1000, 1000, 1000, 1000],
  starttime: '987654321012345678', exe: '/usr/bin/editor', ...over,
});

function dependencies(over = {}) {
  const signals = [];
  return {
    uid: 1000, readIdentity: () => identity(), confirm: async () => true,
    sendSignal: (...args) => signals.push(args), signals, ...over,
  };
}

function fakeProc(over = {}) {
  const stat = (name = 'editor', start = '987654321012345678') =>
    `321 (${name}) S ${Array(18).fill('0').join(' ')} ${start} 0 0\n`;
  const files = {
    '/fixture/321/stat': stat(), '/fixture/321/status': 'Name:\teditor\nUid:\t1000\t1000\t1000\t1000\n',
    ...over,
  };
  return {
    stat,
    readFileSync(file) {
      assert.ok(Object.hasOwn(files, file), `unexpected fixture path: ${file}`);
      const value = files[file];
      if (value instanceof Error) throw value;
      return value;
    },
    readlinkSync(file) {
      assert.equal(file, '/fixture/321/exe');
      return '/usr/bin/editor';
    },
  };
}

test('PID estricto rechaza coerciones, PID reservado y valores fuera de pid_t', async () => {
  for (const pid of ['123abc', '', ' 321', '321 ', '3.21', '03', '+321', '3e2', true,
    false, null, undefined, {}, [], 0, 1, -1, 2.5, NaN, Infinity, 2147483648]) {
    const deps = dependencies({ readIdentity: () => { throw Error('must not read'); } });
    assert.deepEqual(await terminateProcess(pid, deps), { ok: false, reason_code: 'invalid_pid' });
    assert.deepEqual(deps.signals, []);
  }
});

test('sin adaptadores explícitos no hay efectos; uid ausente cierra la acción', async () => {
  assert.deepEqual(await terminateProcess(321), { ok: false, reason_code: 'action_unavailable' });
  assert.deepEqual(await terminateProcess(321, dependencies({ uid: undefined })),
    { ok: false, reason_code: 'owner_unavailable' });
});

test('confirma identidad verificada y relee antes de una sola señal', async () => {
  const order = [];
  const deps = dependencies({
    readIdentity: (pid) => { order.push(`read:${pid}`); return identity(); },
    confirm: (target) => { order.push(`confirm:${target.name}`); return true; },
    sendSignal: (pid, signal) => order.push(`signal:${pid}:${signal}`),
  });
  assert.deepEqual(await terminateProcess('321', deps), { ok: true, reason_code: 'signal_sent' });
  assert.deepEqual(order, ['read:321', 'confirm:editor', 'read:321', 'signal:321:SIGTERM']);
});

test('rechaza cualquiera de los cuatro UID ajenos antes de confirmar', async () => {
  for (let index = 0; index < 4; index++) {
    const uids = [1000, 1000, 1000, 1000];
    uids[index] = 0;
    const deps = dependencies({ readIdentity: () => identity({ uids }),
      confirm: () => { throw Error('must not confirm'); } });
    assert.deepEqual(await terminateProcess(321, deps), { ok: false, reason_code: 'not_owner' });
    assert.deepEqual(deps.signals, []);
  }
});

test('proceso inexistente, inaccesible o identidad incompleta no se señala', async () => {
  for (const value of [null, {}, identity({ pid: 322 }), identity({ uids: [1000] }),
    identity({ uids: [1000, 1000, 1000, '1000'] }), identity({ starttime: '' }), identity({ exe: '' })]) {
    const deps = dependencies({ readIdentity: () => value });
    assert.equal((await terminateProcess(321, deps)).reason_code, 'process_unavailable');
    assert.deepEqual(deps.signals, []);
  }
  const deps = dependencies({ readIdentity: () => { throw Error('private path'); } });
  assert.deepEqual(await terminateProcess(321, deps), { ok: false, reason_code: 'process_unavailable' });
});

test('cancelar o fallar confirmación nunca envía señal', async () => {
  for (const value of [false, undefined, 1, 'yes']) {
    const deps = dependencies({ confirm: () => value });
    assert.equal((await terminateProcess(321, deps)).reason_code, 'cancelled');
    assert.deepEqual(deps.signals, []);
  }
  const deps = dependencies({ confirm: () => { throw Error('dialog'); } });
  assert.equal((await terminateProcess(321, deps)).reason_code, 'confirmation_failed');
  assert.deepEqual(deps.signals, []);
});

test('revalidación detecta PID reciclado, exec, nombre, dueño y desaparición', async () => {
  for (const changed of [identity({ starttime: '999' }), identity({ exe: '/bin/other' }),
    identity({ name: 'other' }), identity({ uids: [1000, 0, 1000, 1000] }), null]) {
    const reads = [identity(), changed];
    const deps = dependencies({ readIdentity: () => reads.shift() });
    const result = await terminateProcess(321, deps);
    assert.equal(result.ok, false);
    assert.ok(['process_changed', 'not_owner', 'process_unavailable'].includes(result.reason_code));
    assert.deepEqual(deps.signals, []);
  }
});

test('la identidad capturada no se puede mutar durante el diálogo', async () => {
  const shared = identity();
  const deps = dependencies({ readIdentity: () => shared, confirm: (target) => {
    assert.notEqual(target, shared);
    assert.ok(Object.isFrozen(target));
    shared.starttime = '999';
    return true;
  } });
  assert.equal((await terminateProcess(321, deps)).reason_code, 'process_changed');
  assert.deepEqual(deps.signals, []);
});

test('errores de señal se expresan como códigos y liberan el bloqueo', async () => {
  for (const [code, reason_code] of [['EPERM', 'permission_denied'], ['ESRCH', 'process_unavailable'],
    ['EIO', 'signal_failed']]) {
    const deps = dependencies({ sendSignal: () => { throw Object.assign(Error('/private'), { code }); } });
    assert.deepEqual(await terminateProcess(321, deps), { ok: false, reason_code });
  }
  assert.equal((await terminateProcess(321, dependencies())).ok, true);
});

test('adaptador de señal puede fallar sin Error o devolver false', async () => {
  for (const value of [null, undefined, 'failed']) {
    const deps = dependencies({ sendSignal: () => { throw value; } });
    assert.deepEqual(await terminateProcess(321, deps), { ok: false, reason_code: 'signal_failed' });
  }
  assert.equal((await terminateProcess(321, dependencies({ sendSignal: () => false }))).reason_code,
    'signal_failed');
});

test('una confirmación pendiente bloquea otra acción para el mismo PID', async () => {
  let finish;
  const deps = dependencies({ confirm: () => new Promise((resolve) => { finish = resolve; }) });
  const first = terminateProcess(321, deps);
  await Promise.resolve();
  assert.deepEqual(await terminateProcess(321, dependencies()),
    { ok: false, reason_code: 'action_in_progress' });
  finish(false);
  assert.equal((await first).reason_code, 'cancelled');
  assert.equal((await terminateProcess(321, dependencies())).ok, true);
});

test('lector obtiene UID4, starttime sin pérdida y ejecutable desde FS inyectado', () => {
  assert.deepEqual(readProcessIdentity('321', fakeProc(), '/fixture'), identity());
});

test('lector soporta paréntesis en comm y limpia controles para el diálogo', () => {
  const fake = fakeProc();
  assert.equal(readProcessIdentity(321, fakeProc({ '/fixture/321/stat': fake.stat('a (b)\n\t') }),
    '/fixture').name, 'a (b)');
  assert.equal(readProcessIdentity(321, fakeProc({ '/fixture/321/stat': fake.stat('a\u202eb\u2066') }),
    '/fixture').name, 'ab');
});

test('lector falla cerrado por stat/status/exe inválidos o inaccesibles', () => {
  const fake = fakeProc();
  for (const over of [
    { '/fixture/321/stat': 'not stat' }, { '/fixture/321/stat': fake.stat('x', 'not-number') },
    { '/fixture/321/stat': fake.stat().replace(/^321/, '322') },
    { '/fixture/321/status': 'Uid:\t1000\t1000\t1000\n' },
    { '/fixture/321/status': 'Uid:\t1000\tnope\t1000\t1000\n' },
    { '/fixture/321/stat': Error('denied') },
  ]) assert.equal(readProcessIdentity(321, fakeProc(over), '/fixture'), null);
  assert.equal(readProcessIdentity(321, { ...fake, readlinkSync() { throw Error('denied'); } }, '/fixture'), null);
  assert.equal(readProcessIdentity(321, { ...fake, readlinkSync: () => '' }, '/fixture'), null);
  assert.equal(readProcessIdentity('321abc', fake, '/fixture'), null);
});

test('lector rechaza cambio de proceso durante la captura', () => {
  const fake = fakeProc();
  let reads = 0;
  const fs = { ...fake, readFileSync(file, ...args) {
    if (file.endsWith('/stat') && ++reads === 2) return fake.stat('editor', '999');
    return fake.readFileSync(file, ...args);
  } };
  assert.equal(readProcessIdentity(321, fs, '/fixture'), null);
});
