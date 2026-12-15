'use strict';
// fleet-stream.js: the process behind the Servers view (started on open, stopped on close).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createFleetStream, parseFrame, commandLine } = require('../fleet-stream.js');

function fakeSpawn() {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stdout.setEncoding = () => {};
    p.written = []; p.ended = false; p.killed = false;
    p.stdin = { write: (l) => p.written.push(l), end: () => { p.ended = true; }, on: () => {} };
    p.kill = () => { p.killed = true; };
    calls.push({ cmd, args, opts, p });
    return p;
  };
  return { spawn, calls };
}

test('frames are checked before they reach the window', () => {
  assert.equal(parseFrame(''), null);
  assert.equal(parseFrame('nope'), null);
  assert.equal(parseFrame('{"schema":2,"servers":[]}'), null);
  assert.equal(parseFrame('{"schema":1}'), null);
  const f = parseFrame('{"schema":1,"t":3,"servers":[{"alias":"a","state":"online"},{"alias":1},"x",null]}');
  assert.deepEqual(f.servers.map((s) => s.alias), ['a']);
  assert.equal(f.t, 3);
  assert.equal(parseFrame('x'.repeat(4 * 1024 * 1024 + 1)), null);
});

test('only retry and silence can be sent, with a sane alias', () => {
  assert.equal(commandLine('retry', 'Casa'), '{"cmd":"retry","alias":"Casa"}\n');
  assert.ok(commandLine('silence', 'AWS db'));
  assert.equal(commandLine('rm', 'Casa'), null);
  assert.equal(commandLine('retry', ''), null);
  assert.equal(commandLine('retry', 'x'.repeat(65)), null);
  assert.equal(commandLine('retry', { toString: () => 'a' }), null);
});

test('start spawns --fleet-json once, splits lines, stop closes stdin', () => {
  const { spawn, calls } = fakeSpawn();
  const frames = []; const states = [];
  const s = createFleetStream({ spawn, command: 'py', env: { A: '1' }, cwd: '/r', onFrame: (f) => frames.push(f), onState: (x) => states.push(x) });
  assert.deepEqual(s.start(), { ok: true });
  assert.equal(s.start().already, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['-m', 'rog_monitor', '--fleet-json', '--interval', '2']);
  assert.deepEqual(calls[0].opts.stdio, ['pipe', 'pipe', 'ignore']);
  const p = calls[0].p;
  p.stdout.emit('data', '{"schema":1,"servers":[{"alias":"a","st');
  p.stdout.emit('data', 'ate":"online"}]}\ngarbage\n{"schema":1,"servers":[]}\n');
  assert.equal(frames.length, 2);
  assert.equal(frames[0].servers[0].state, 'online');
  assert.deepEqual(s.send('retry', 'a'), { ok: true });
  assert.deepEqual(p.written, ['{"cmd":"retry","alias":"a"}\n']);
  assert.equal(s.send('kill', 'a').reason, 'invalid');
  s.stop();
  assert.equal(p.ended, true);
  assert.equal(s.running(), false);
  assert.equal(s.send('retry', 'a').reason, 'not_running');
  assert.deepEqual(states.map((x) => x.running), [true, false]);
  // A late line from the stopped process is ignored.
  p.stdout.emit('data', '{"schema":1,"servers":[]}\n');
  assert.equal(frames.length, 2);
});

test('a process that dies is reported and can be started again', () => {
  const { spawn, calls } = fakeSpawn();
  const states = [];
  const s = createFleetStream({ spawn, command: 'py', onState: (x) => states.push(x) });
  s.start();
  calls[0].p.emit('exit', 1);
  assert.equal(s.running(), false);
  assert.equal(states.at(-1).reason, 'exited');
  s.start();
  assert.equal(calls.length, 2);
});

test('a spawn that throws is a clean failure', () => {
  const s = createFleetStream({ spawn: () => { throw new Error('ENOENT'); }, command: 'py' });
  assert.deepEqual(s.start(), { ok: false, reason: 'spawn_failed' });
});

test('main.js wires the three channels and stops the process on quit', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('const fleetStream = createFleetStream(');
  const end = source.indexOf('/* ---------- disk space usage', start);
  assert.ok(start > 0 && end > start);
  const handlers = {}; const sent = []; const { spawn, calls } = fakeSpawn();
  vm.runInNewContext(source.slice(start, end), {
    createFleetStream, spawn, PYTHON: '/venv/python', PY_ENV: { P: '1' }, REPO: '/repo',
    sendToWin: (ch, payload) => sent.push([ch, payload]),
    ipcMain: { handle: (key, fn) => { handlers[key] = fn; } },
  });
  assert.deepEqual(Object.keys(handlers).sort(), ['fleet-command', 'fleet-start', 'fleet-stop']);
  handlers['fleet-start']();
  assert.equal(calls[0].cmd, '/venv/python');
  assert.equal(calls[0].opts.cwd, '/repo');
  calls[0].p.stdout.emit('data', '{"schema":1,"servers":[]}\n');
  assert.deepEqual(sent.map((x) => x[0]), ['fleet-state', 'fleet-update']);
  assert.deepEqual(handlers['fleet-command'](null, { cmd: 'silence', alias: 'a' }), { ok: true });
  assert.equal(handlers['fleet-command'](null, null).reason, 'invalid');
  handlers['fleet-stop']();
  assert.equal(calls[0].p.ended, true);
  assert.match(source, /app\.on\('before-quit', \(\) => \{ isQuitting = true; fleetStream\.stop\(\); \}\)/);
});
