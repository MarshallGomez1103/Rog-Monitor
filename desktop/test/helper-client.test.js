'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const hc = require('../helper-client');

test('only the three keep-helpers go through the daemon, never the fan path', () => {
  assert.equal(hc.eligible('rog-ctl.sh', ['battery-limit', '80']), true);
  assert.equal(hc.eligible('apply-gpu-clocks.sh', []), true);
  assert.equal(hc.eligible('rog-ctl.sh', ['fans-restart']), false);
  assert.equal(hc.eligible('calibrate-fans.sh', []), false);
  assert.equal(hc.eligible('rog-monitor-safe-mode.sh', ['uninstall']), false);
});

test('available needs a real socket at the path', () => {
  const sock = { statSync: () => ({ isSocket: () => true }) };
  const file = { statSync: () => ({ isSocket: () => false }) };
  const none = { statSync: () => { throw new Error('ENOENT'); } };
  assert.equal(hc.available('rog-ctl.sh', ['smart-summary'], { fsImpl: sock }), true);
  assert.equal(hc.available('rog-ctl.sh', ['smart-summary'], { fsImpl: file }), false);
  assert.equal(hc.available('rog-ctl.sh', ['smart-summary'], { fsImpl: none }), false);
  assert.equal(hc.available('rog-ctl.sh', ['fans-restart'], { fsImpl: sock }), false);
});

test('toResult keeps the run() shape and marks a dismissed prompt as cancelled', () => {
  assert.deepEqual(hc.toResult({ ok: true, code: 0, out: 'x', err: '' }), { ok: true, out: 'x', err: '' });
  assert.deepEqual(hc.toResult({ ok: false, denied: 'dismissed', err: 'not authorized (dismissed)' }),
    { ok: false, out: '', err: 'not authorized (dismissed)', denied: 'dismissed', cancelled: true });
  assert.equal(hc.toResult(null), null);
});

function tmpSock() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-hc-'));
  return path.join(dir, 'helper.sock');
}

test('request: one JSON line each way', async () => {
  const socketPath = tmpSock();
  let got = null;
  const server = net.createServer((c) => {
    c.setEncoding('utf8');
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      got = JSON.parse(buf.split('\n')[0]);
      c.end(JSON.stringify({ ok: true, code: 0, out: 'limit=80', err: '' }) + '\n');
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  const res = await hc.request('rog-ctl.sh', ['battery-limit', 80], 1000, { socketPath });
  server.close();
  assert.deepEqual(got, { helper: 'rog-ctl.sh', args: ['battery-limit', '80'] });
  assert.deepEqual(res, { ok: true, out: 'limit=80', err: '' });
});

test('request: no socket -> null (pkexec runs it); lost after sending -> an error, not a second run', async () => {
  assert.equal(await hc.request('rog-ctl.sh', ['smart-summary'], 1000, { socketPath: tmpSock() }), null);
  const socketPath = tmpSock();
  const server = net.createServer((c) => { c.on('data', () => c.destroy()); });
  await new Promise((r) => server.listen(socketPath, r));
  const res = await hc.request('rog-ctl.sh', ['smart-summary'], 1000, { socketPath });
  server.close();
  assert.equal(res.ok, false);
  assert.match(res.err, /helper/);
});
