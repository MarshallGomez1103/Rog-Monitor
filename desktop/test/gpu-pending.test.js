'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanGpuPending, cleanGpuAction } = require('../gpu-pending');

test('cleanGpuPending elimina vacíos, desconocidos y modo actual sin distinguir mayúsculas', () => {
  for (const value of [undefined, null, false, 0, '', ' ', 'None', ' UNKNOWN ', 'hYbRiD']) {
    assert.equal(cleanGpuPending(value, 'Hybrid'), null);
  }
});

test('cleanGpuPending recorta y conserva transición real', () => {
  assert.equal(cleanGpuPending(' Integrated \n', 'Hybrid'), 'Integrated');
  assert.equal(cleanGpuPending('AsusMuxDgpu', null), 'AsusMuxDgpu');
  assert.equal(cleanGpuPending(2, undefined), '2');
});

test('cleanGpuAction elimina marcadores y conserva acción recortada', () => {
  for (const value of [undefined, null, false, 0, '', ' ', 'NoNe', ' NOACTION ', 'unknown']) {
    assert.equal(cleanGpuAction(value), null);
  }
  assert.equal(cleanGpuAction(' Logout \n'), 'Logout');
  assert.equal(cleanGpuAction(2), '2');
});
