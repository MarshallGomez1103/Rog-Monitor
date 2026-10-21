'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeAtomic } = require('../fsutil.js');

test('writeAtomic reemplaza el archivo completo y no deja temporales', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-atomic-'));
  const f = path.join(dir, 'config.json');
  fs.writeFileSync(f, '{"old":true}\n');
  writeAtomic(f, '{"new":true}\n');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"new":true}\n');
  assert.deepStrictEqual(fs.readdirSync(dir), ['config.json']);
  fs.rmSync(dir, { recursive: true });
});

test('writeAtomic: si la escritura falla, el archivo anterior queda intacto', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-atomic-'));
  const f = path.join(dir, 'fan-curves.json');
  fs.writeFileSync(f, 'ORIGINAL');
  assert.throws(() => writeAtomic(f, Symbol('no serializable')));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'ORIGINAL');
  assert.deepStrictEqual(fs.readdirSync(dir), ['fan-curves.json']);
  fs.rmSync(dir, { recursive: true });
});

for (const failure of ['writeFileSync', 'fsyncSync', 'renameSync']) {
  test(`writeAtomic limpia temporal y conserva archivo si falla ${failure}`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-atomic-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, 'ORIGINAL');
    const error = new Error(failure);
    const fsImpl = { ...fs, [failure]: () => { throw error; } };
    assert.throws(() => writeAtomic(file, 'NEW', { mode: 0o600 }, fsImpl), (e) => e === error);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
    assert.deepStrictEqual(fs.readdirSync(dir), ['config.json']);
  });
}

test('writeAtomic inyecta fs, conserva opciones y fsync precede rename', () => {
  const calls = [];
  const fsImpl = {
    openSync: (file, flag, mode) => { calls.push(['open', file, flag, mode]); return 7; },
    writeFileSync: (fd, data) => calls.push(['write', fd, data]),
    fsyncSync: (fd) => calls.push(['fsync', fd]),
    closeSync: (fd) => calls.push(['close', fd]),
    renameSync: (source, dest) => calls.push(['rename', source, dest]),
  };
  writeAtomic('/cache/config.json', 'value', { mode: 0o600 }, fsImpl);
  assert.deepStrictEqual(calls.map(([name]) => name), ['open', 'write', 'fsync', 'close', 'rename']);
  assert.strictEqual(calls[0][3], 0o600);
  assert.deepStrictEqual(calls[1], ['write', 7, 'value']);
  assert.strictEqual(calls.at(-1)[2], '/cache/config.json');
});

test('writeAtomic conserva error de apertura y tolera temporal inexistente', () => {
  const error = new Error('open failed');
  const calls = [];
  const fsImpl = {
    openSync: () => { throw error; },
    closeSync: () => calls.push('close'),
    unlinkSync: () => { calls.push('unlink'); throw new Error('missing'); },
  };
  assert.throws(() => writeAtomic('/cache/config.json', 'NEW', undefined, fsImpl), (e) => e === error);
  assert.deepStrictEqual(calls, ['unlink']);
});

test('writeAtomic conserva archivo anterior y limpia temporal si falla cerrar', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-atomic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, 'ORIGINAL');
  const error = new Error('close failed');
  let first = true;
  const fsImpl = { ...fs, closeSync: (fd) => {
    if (first) { first = false; throw error; }
    fs.closeSync(fd);
  } };
  assert.throws(() => writeAtomic(file, 'NEW', undefined, fsImpl), (e) => e === error);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
  assert.deepStrictEqual(fs.readdirSync(dir), ['config.json']);
});
