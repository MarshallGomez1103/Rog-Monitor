'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { settingsNeedBackendRestart } = require('../settings-model');

test('reinicia al cambiar claves del backend aunque el valor sea falso', () => {
  for (const key of ['alerts', 'temp_colors', 'notifications', 'lang', 'history']) {
    for (const value of [undefined, null, false, 0, '']) {
      assert.equal(settingsNeedBackendRestart({ [key]: value }), true, key);
    }
  }
});

test('ajustes visuales y payloads vacíos no reinician backend', () => {
  for (const payload of [undefined, null, false, 0, '', {}, { theme: 'ice' }, []]) {
    assert.equal(settingsNeedBackendRestart(payload), false);
  }
});

test('solo cuentan propiedades propias sin depender de hasOwnProperty del payload', () => {
  assert.equal(settingsNeedBackendRestart(Object.create({ lang: 'es', alerts: {} })), false);
  const noPrototype = Object.create(null);
  noPrototype.notifications = false;
  assert.equal(settingsNeedBackendRestart(noPrototype), true);
  assert.equal(settingsNeedBackendRestart({ hasOwnProperty: false, lang: 'en' }), true);
});
