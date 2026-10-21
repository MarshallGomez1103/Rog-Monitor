'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hexToRgb, rgbToHex, lerp, brighten } = require('../aura-color');

test('hexToRgb convierte colores y conserva fallback naranja para falsos', () => {
  assert.deepEqual(hexToRgb('#a0B1c2'), { r: 160, g: 177, b: 194 });
  assert.deepEqual(hexToRgb('000000'), { r: 0, g: 0, b: 0 });
  for (const value of [undefined, null, false, 0, '']) {
    assert.deepEqual(hexToRgb(value), { r: 255, g: 85, b: 0 });
  }
});

test('hexToRgb conserva canales inválidos como cero', () => {
  assert.deepEqual(hexToRgb('zz11xx'), { r: 0, g: 17, b: 0 });
  assert.deepEqual(hexToRgb('a'), { r: 10, g: 0, b: 0 });
});

test('rgbToHex redondea, limita canales y añade ceros', () => {
  assert.equal(rgbToHex({ r: -1, g: 1.5, b: 300 }), '0002ff');
  assert.equal(rgbToHex({ r: 255, g: 85, b: 0 }), 'ff5500');
});

test('lerp interpola conservando extremos y extrapolación', () => {
  assert.equal(lerp(10, 20, 0), 10);
  assert.equal(lerp(10, 20, 1), 20);
  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(lerp(10, 20, 2), 30);
});

test('brighten conserva mezcla asimétrica y color base', () => {
  assert.equal(brighten('ff5500', 0), 'ff5500');
  assert.equal(brighten('000000', 1), 'ff8c33');
  assert.equal(brighten('ffffff', 0.5), 'ffffff');
  assert.equal(brighten(null, 0), 'ff5500');
});
