'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { validateScanPath, cleanProgress, createDiskScanManager, isVirtual } = require('../disk-usage-runner');

function tmpTree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'du-'));
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'file.txt'), 'x');
  fs.symlinkSync(path.join(dir, 'sub'), path.join(dir, 'alias'));
  return dir;
}

function fakeProc() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.signals = [];
  proc.kill = (sig) => { proc.signals.push(sig); return true; };
  return proc;
}

function fakeTimers() {
  const pending = new Map();
  let n = 0;
  return {
    pending,
    setTimeout: (fn, ms) => { n += 1; pending.set(n, { fn, ms }); return n; },
    clearTimeout: (id) => { pending.delete(id); },
    fire(ms) { for (const [id, t] of [...pending]) if (t.ms === ms) { pending.delete(id); t.fn(); } },
  };
}

test('validateScanPath: rejects invalid input and resolves the root', () => {
  const dir = tmpTree();
  const real = fs.realpathSync(dir);
  assert.deepEqual(validateScanPath(dir, fs), { ok: true, path: real });
  assert.deepEqual(validateScanPath(path.join(dir, 'alias'), fs), { ok: true, path: path.join(real, 'sub') });
  assert.equal(validateScanPath(dir + '/sub/../sub/', fs).path, path.join(real, 'sub'));
  for (const bad of [null, 42, '', {}, 'a\0b', 'x'.repeat(5000)]) assert.equal(validateScanPath(bad, fs).reason, 'invalid_path');
  assert.equal(validateScanPath('relative/dir', fs).reason, 'not_absolute');
  assert.equal(validateScanPath('~', fs).reason, 'not_absolute');
  assert.equal(validateScanPath(path.join(dir, 'nope'), fs).reason, 'missing');
  assert.equal(validateScanPath(path.join(dir, 'file.txt'), fs).reason, 'not_directory');
  assert.equal(validateScanPath('/proc', fs).reason, 'virtual_fs');
  assert.equal(validateScanPath('/proc/self', fs).reason, 'virtual_fs');
  const statFails = { realpathSync: (p) => p, statSync: () => { throw new Error('EACCES'); } };
  assert.equal(validateScanPath('/x', statFails).reason, 'missing');
  assert.equal(isVirtual('/process'), false);
  assert.equal(isVirtual('/run/user/1000'), true);
  // secondary and removable disks mounted by udisks are real filesystems
  assert.equal(isVirtual('/run/media'), false);
  assert.equal(isVirtual('/run/media/me/Data'), false);
  assert.equal(isVirtual('/run/mediaX'), true);
});

test('cleanProgress: only finite numbers and a bounded path', () => {
  const p = cleanProgress({ entries: 5, bytes: -1, files: NaN, dirs: '3', errors: 2, elapsed_s: 1.5, current: 'x'.repeat(2000), extra: 1 }, 7);
  assert.deepEqual(Object.keys(p).sort(), ['bytes', 'current', 'dirs', 'elapsed_s', 'entries', 'errors', 'files', 'id']);
  assert.equal(p.id, 7); assert.equal(p.entries, 5); assert.equal(p.bytes, 0); assert.equal(p.files, 0); assert.equal(p.dirs, 0);
  assert.equal(p.current.length, 1024);
  assert.equal(cleanProgress({ current: 3 }, 1).current, '');
});

function manager(extra = {}) {
  const procs = [];
  const calls = [];
  const progress = [];
  const done = [];
  const timers = fakeTimers();
  const m = createDiskScanManager({
    fs, command: '/venv/python', env: { A: '1' }, cwd: '/repo',
    spawn: (cmd, args, opts) => { calls.push({ cmd, args, opts }); const p = fakeProc(); procs.push(p); return p; },
    onProgress: (p) => progress.push(p), onDone: (d) => done.push(d),
    logger: { warn() {} }, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    ...extra,
  });
  return { m, procs, calls, progress, done, timers };
}

test('start: argv without a shell, progress forwarded and final result', () => {
  const dir = tmpTree();
  const { m, procs, calls, progress, done, timers } = manager();
  const r = m.start(dir);
  assert.equal(r.ok, true);
  assert.equal(calls[0].cmd, '/venv/python');
  assert.deepEqual(calls[0].args, ['-m', 'rog_monitor.disk_usage', '--root', fs.realpathSync(dir)]);
  assert.equal(calls[0].opts.shell, undefined);
  assert.equal(calls[0].opts.cwd, '/repo');
  assert.equal(m.isRunning(), true);
  assert.equal(m.start(dir).reason, 'busy');
  const p = procs[0];
  const line = JSON.stringify({ type: 'progress', entries: 10, bytes: 99, current: '/a' }) + '\n';
  p.stdout.emit('data', Buffer.from(line.slice(0, 7)));
  p.stdout.emit('data', Buffer.from(line.slice(7) + 'garbage\n'));
  assert.equal(progress.length, 1);
  assert.equal(progress[0].entries, 10);
  assert.equal(progress[0].id, r.id);
  const result = { type: 'result', ok: true, tree: { name: dir, size: 1, children: [] }, total_bytes: 1 };
  p.stdout.emit('data', Buffer.from(JSON.stringify(result) + '\n'));
  p.emit('close', 0);
  p.emit('close', 0); // idempotente
  assert.equal(done.length, 1);
  assert.equal(done[0].ok, true);
  assert.equal(done[0].cancelled, false);
  assert.equal(done[0].result.total_bytes, 1);
  assert.equal(m.isRunning(), false);
  assert.equal(timers.pending.size, 0); // the safety timer is cleared
});

test('start: validates before launching anything', () => {
  const { m, calls } = manager();
  assert.equal(m.start('relative').reason, 'not_absolute');
  assert.equal(m.start({ path: '/' }).reason, 'invalid_path');
  assert.equal(calls.length, 0);
});

test('scanner error and crash without a result', () => {
  const dir = tmpTree();
  const { m, procs, done } = manager();
  m.start(dir);
  procs[0].stdout.emit('data', Buffer.from('{"type":"error","ok":false,"reason":"virtual_fs","err":"/proc"}\n'));
  procs[0].emit('close', 2);
  assert.deepEqual(done[0], { id: 1, ok: false, reason: 'virtual_fs', err: '/proc' });
  m.start(dir);
  procs[1].stderr.emit('data', Buffer.from('Traceback boom'));
  procs[1].emit('close', 1);
  assert.equal(done[1].reason, 'crashed');
  assert.match(done[1].err, /boom/);
  m.start(dir);
  procs[2].emit('error', new Error('ENOENT python'));
  assert.equal(done[2].reason, 'crashed');
  assert.match(done[2].err, /ENOENT/);
  m.start(dir);
  procs[3].emit('close', 9);
  assert.equal(done[3].err, 'exit 9');
});

test('cancel: SIGTERM, partial result and SIGKILL if it does not exit', () => {
  const dir = tmpTree();
  const { m, procs, done, timers } = manager({ killGraceMs: 50 });
  assert.equal(m.cancel().reason, 'idle');
  m.start(dir);
  assert.equal(m.cancel().ok, true);
  assert.equal(m.cancel().ok, true); // second time: does not repeat signals
  assert.deepEqual(procs[0].signals, ['SIGTERM']);
  timers.fire(50);
  assert.deepEqual(procs[0].signals, ['SIGTERM', 'SIGKILL']);
  procs[0].emit('close', null);
  assert.deepEqual([done[0].ok, done[0].cancelled, done[0].reason], [false, true, 'cancelled']);
  // cancelled, but the scanner managed to print the partial tree
  m.start(dir);
  m.cancel();
  procs[1].stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', ok: true, partial: true, stop_reason: 'cancelled', tree: {} }) + '\n'));
  procs[1].emit('close', 0);
  assert.equal(done[1].ok, true);
  assert.equal(done[1].cancelled, true);
  assert.equal(done[1].result.stop_reason, 'cancelled');
});

test('safety net: the hard deadline cancels', () => {
  const dir = tmpTree();
  const { m, procs, timers } = manager({ hardTimeoutMs: 999 });
  m.start(dir);
  timers.fire(999);
  assert.deepEqual(procs[0].signals, ['SIGTERM']);
});

test('spawn that throws: error without staying busy', () => {
  const dir = tmpTree();
  const { m } = manager({ spawn: () => { throw new Error('EACCES'); } });
  const r = m.start(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'spawn_failed']);
  assert.equal(m.isRunning(), false);
});

test('main.js: IPC channels wired to the manager (no shell, default folder = home)', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('const diskScan = createDiskScanManager(');
  const end = source.indexOf('/* ---------- settings (alert thresholds', start);
  assert.ok(start > 0 && end > start);
  const handlers = {};
  const sent = [];
  let dialogOpts = null;
  let dialogAnswer = { canceled: true, filePaths: [] };
  const procs = [];
  const modules = [];
  vm.runInNewContext(source.slice(start, end), {
    createDiskScanManager, fs, PYTHON: '/venv/python', PY_ENV: {}, REPO: '/repo', win: null,
    os: { homedir: () => '/home/tester' },
    spawn: (cmd, args, opts) => { const p = fakeProc(); p.args = args; p.opts = opts; procs.push(p); return p; },
    sendToWin: (ch, payload) => sent.push([ch, payload]),
    dialog: { showOpenDialog: async (_w, o) => { dialogOpts = o; return dialogAnswer; } },
    ipcMain: { handle: (key, fn) => { handlers[key] = fn; } },
    runJsonModule: async (module, args, ms) => { modules.push([module, args, ms]); return { ok: true, path: args[3] }; },
  });
  assert.deepEqual(Object.keys(handlers).sort(), ['disk-usage-cancel', 'disk-usage-check', 'disk-usage-pick-folder', 'disk-usage-reveal', 'disk-usage-start', 'disk-usage-trash']);
  // nothing can go to the trash before a scan has finished, nor a bad path
  assert.equal((await handlers['disk-usage-trash']({}, { path: '/home/tester/x' })).reason, 'no_scan');
  assert.equal((await handlers['disk-usage-trash']({}, { path: '' })).reason, 'invalid_path');
  assert.equal((await handlers['disk-usage-trash']({}, { path: 'a\0b' })).reason, 'invalid_path');
  assert.equal((await handlers['disk-usage-trash']({}, 7)).reason, 'invalid_path');
  assert.equal((await handlers['disk-usage-reveal']({}, { path: '/home/tester/x' })).reason, 'no_scan');
  assert.equal((await handlers['disk-usage-reveal']({}, { path: 'a\0b' })).reason, 'invalid_path');
  assert.equal(modules.length, 0);
  assert.deepEqual({ ...(await handlers['disk-usage-pick-folder']({})) }, { ok: false, cancelled: true });
  assert.equal(dialogOpts.defaultPath, '/home/tester');
  assert.ok(dialogOpts.properties.includes('openDirectory'));
  dialogAnswer = { canceled: false, filePaths: ['/tmp'] };
  assert.deepEqual({ ...(await handlers['disk-usage-pick-folder']({})) }, { ok: true, path: '/tmp' });
  assert.equal(handlers['disk-usage-start']({}, { path: 'rel' }).reason, 'not_absolute');
  assert.equal(handlers['disk-usage-start']({}, null).reason, 'invalid_path');
  const dir = tmpTree();
  assert.equal(handlers['disk-usage-start']({}, { path: dir }).ok, true);
  assert.equal(procs[0].opts.shell, undefined);
  procs[0].stdout.emit('data', Buffer.from('{"type":"progress","entries":1}\n'));
  assert.equal(sent[0][0], 'disk-usage-progress');
  assert.equal(handlers['disk-usage-cancel']({}).ok, true);
  procs[0].emit('close', null);
  assert.equal(sent[1][0], 'disk-usage-done');
  assert.equal(sent[1][1].reason, 'cancelled');
  assert.equal((await handlers['disk-usage-trash']({}, { path: dir + '/x' })).reason, 'no_scan');
  // a finished scan: its root (from main, never from the renderer) goes to disk_trash
  assert.equal(handlers['disk-usage-start']({}, { path: dir }).ok, true);
  procs[1].stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', ok: true, root: dir, tree: { name: dir, size: 0 } }) + '\n'));
  procs[1].emit('close', 0);
  assert.equal(sent[sent.length - 1][1].ok, true);
  const out = await handlers['disk-usage-trash']({}, { path: dir + '/x', root: '/' });
  assert.equal(out.ok, true);
  assert.equal(JSON.stringify(modules), JSON.stringify([['rog_monitor.disk_trash', ['--root', dir, '--path', dir + '/x'], 30000]]));
  // "Show in folder": the same root from main, to disk_reveal
  assert.equal((await handlers['disk-usage-reveal']({}, { path: dir + '/y', root: '/' })).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(modules[1])), ['rog_monitor.disk_reveal', ['--root', dir, '--path', dir + '/y'], 15000]);
});
