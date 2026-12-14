'use strict';
// External keyboards/mice in music mode: the helper process is faked; checks the
// status line, the frame filter and cadence, back-pressure and the stop.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createExternalRgb, frameLine, MIN_GAP_MS } = require('../external-rgb');

function fakeSpawn({ writeOk = true } = {}) {
  const calls = [];
  const proc = new EventEmitter();
  proc.stdin = new EventEmitter();
  proc.stdin.lines = [];
  proc.stdin.ended = false;
  proc.stdin.write = (line) => { proc.stdin.lines.push(line); return writeOk; };
  proc.stdin.end = () => { proc.stdin.ended = true; setImmediate(() => proc.emit('exit', 0)); };
  proc.stdout = new EventEmitter();
  proc.killed = [];
  proc.kill = (sig) => proc.killed.push(sig);
  const spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return proc; };
  return { spawn, proc, calls };
}

function make(opts = {}) {
  let clock = 0;
  const statuses = [];
  const f = fakeSpawn(opts);
  const ext = createExternalRgb({
    spawn: f.spawn, command: 'py', args: ['-m', 'rog_monitor.openrgb_music'], env: { A: '1' }, cwd: '/r',
    now: () => clock, onStatus: (s) => statuses.push(s),
  });
  return { ...f, ext, statuses, tick(ms) { clock += ms; } };
}

const red = { colours: ['#FF0000'], brightness: 'high' };
const green = { colours: ['00ff00', 'nothex', '0000ff'], brightness: 'weird' };

test('frameLine keeps hex colours only, caps them and defaults the brightness', () => {
  assert.equal(frameLine(red), '{"colours":["ff0000"],"brightness":"high"}\n');
  assert.equal(frameLine(green), '{"colours":["00ff00","0000ff"],"brightness":"high"}\n');
  assert.equal(frameLine({ colours: ['zz'] }), null);
  assert.equal(frameLine(null), null);
  const many = frameLine({ colours: Array(40).fill('ffffff'), brightness: 'low' });
  assert.equal(JSON.parse(many).colours.length, 16);
});

test('the helper runs as a Python module and frames wait for its status', () => {
  const h = make();
  assert.deepEqual(h.calls[0].args, ['-m', 'rog_monitor.openrgb_music']);
  assert.deepEqual(h.calls[0].opts.stdio, ['pipe', 'pipe', 'ignore']);
  assert.equal(h.ext.send(red), false);              // no status yet
  h.proc.stdout.emit('data', Buffer.from('{"ok":true,"devi'));
  h.proc.stdout.emit('data', Buffer.from('ces":["USB keyboard"]}\n'));
  assert.deepEqual(h.statuses, [{ ok: true, devices: ['USB keyboard'] }]);
  assert.equal(h.ext.send(red), true);
  assert.equal(h.ext.send(red), false);              // same frame
  h.tick(MIN_GAP_MS - 1);
  assert.equal(h.ext.send(green), false);            // too soon
  h.tick(1);
  assert.equal(h.ext.send(green), true);
  assert.equal(h.proc.stdin.lines.length, 2);
});

test('a helper that found nothing gets no frames, and says why', () => {
  const h = make();
  h.proc.stdout.emit('data', Buffer.from('{"ok":false,"reason":"openrgb_not_running"}\n'));
  assert.deepEqual(h.statuses, [{ ok: false, reason: 'openrgb_not_running' }]);
  assert.equal(h.ext.send(red), false);
  const g = make();
  g.proc.stdout.emit('data', Buffer.from('garbage\n'));
  assert.deepEqual(g.statuses, [{ ok: false, reason: 'openrgb_error' }]);
});

test('a full pipe drops frames until it drains', () => {
  const h = make({ writeOk: false });
  h.proc.stdout.emit('data', Buffer.from('{"ok":true,"devices":["M"]}\n'));
  assert.equal(h.ext.send(red), true);
  h.tick(100);
  assert.equal(h.ext.send(green), false);
  h.proc.stdin.emit('drain');
  assert.equal(h.ext.send(green), true);
});

test('stop closes stdin so the helper restores the devices', async () => {
  const h = make();
  h.proc.stdout.emit('data', Buffer.from('{"ok":true,"devices":["M"]}\n'));
  await h.ext.stop();
  assert.equal(h.proc.stdin.ended, true);
  assert.deepEqual(h.proc.killed, []);
  assert.equal(h.ext.send(red), false);
  await h.ext.stop();                                  // twice is fine
});

test('a spawn that throws reports spawn_failed and never sends', () => {
  const statuses = [];
  const ext = createExternalRgb({ spawn: () => { throw new Error('no python'); }, command: 'x', args: [], onStatus: (s) => statuses.push(s) });
  assert.deepEqual(statuses, [{ ok: false, reason: 'spawn_failed' }]);
  assert.equal(ext.send(red), false);
  return ext.stop();
});
