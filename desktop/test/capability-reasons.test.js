'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'capability-reasons.js');
const R = require(file);
const LEGACY = {
  internal_keyboard_unsupported: 'not supported by the internal keyboard; an external zoned keyboard via OpenRGB can support it',
  external_keyboard_required: 'coming later; requires an external keyboard via OpenRGB',
  asusctl_unavailable: 'unknown state — asusctl is not responding',
  pipewire_unavailable: 'PipeWire / pw-record unavailable',
  nvml_unavailable: 'NVML unavailable (is the NVIDIA driver loaded?). Restart the app when the driver is active.',
};

test('código conocido tiene prioridad; esquema legacy conocido también se traduce', () => {
  for (const [code, reason] of Object.entries(LEGACY)) {
    const translate = (key) => 'traducido:' + key;
    const expected = 'traducido:capability.reason.' + code;
    assert.equal(R.reasonText({ reason_code: code, reason: 'legacy' }, '', translate), expected);
    assert.equal(R.reasonText({ reason }, '', translate), expected);
    assert.equal(R.reasonText({ reason_code: code }), reason);
  }
});

test('desconocidos conservan texto legacy o fallback sin filtrar claves ni propiedades heredadas', () => {
  assert.equal(R.reasonText({ reason_code: 'new', reason: 'custom' }), 'custom');
  assert.equal(R.reasonText({ reason_code: 'new' }, 'sin datos'), 'sin datos');
  for (const code of ['constructor', '__proto__', 'toString', null, undefined]) {
    assert.equal(R.reasonText({ reason_code: code }, 'fallback'), 'fallback');
  }
  for (const item of [null, undefined, {}, { reason: '' }, { reason: 42 }, { reason: {} }]) {
    assert.equal(R.reasonText(item, 'fallback'), 'fallback');
  }
  const capability = Object.freeze({ reason_code: 'pipewire_unavailable' });
  assert.equal(R.reasonText(capability, '', (key) => key), LEGACY.pipewire_unavailable);
  assert.equal(R.reasonText(capability, '', () => ''), LEGACY.pipewire_unavailable);
});

test('UMD registra cinco claves reales en ocho idiomas y usa window.t', () => {
  const registered = {};
  const window = { i18n: { register: (map) => Object.assign(registered, map) } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  const langs = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  assert.equal(Object.keys(registered).length, 5);
  for (const code of Object.keys(LEGACY)) {
    const map = registered['capability.reason.' + code];
    assert.deepEqual(Object.keys(map).sort(), [...langs].sort());
    for (const lang of langs) {
      assert.ok(typeof map[lang] === 'string' && map[lang].trim());
      if (lang !== 'en') assert.notEqual(map[lang], map.en);
      window.t = (key) => registered[key][lang];
      assert.equal(window.RogCapabilityReasons.reasonText({ reason_code: code }), map[lang]);
    }
    assert.match(map.zh, /[一-鿿]/); assert.match(map.ja, /[぀-ヿ一-鿿]/); assert.match(map.ko, /[가-힯]/);
  }
});

test('cambiar idioma actualiza el motivo bloqueado en el Centro de Poder abierto', () => {
  const power = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'power.js'), 'utf8');
  const start = power.indexOf('window.i18n.onChange(() => {');
  const end = power.indexOf('\n      });', start);
  assert.ok(start >= 0 && end > start);
  const reason = { textContent: 'texto anterior' };
  const block = { dataset: { key: 'base_clock_offset' }, querySelector: () => reason };
  const modal = { classList: { contains: () => false } };
  const window = {
    i18n: { onChange: (fn) => fn(), apply() {} },
    RogCapabilityReasons: { reasonText: (ctrl) => R.reasonText(ctrl, '', () => 'NVML traducido') },
  };
  const context = { window, document: { querySelectorAll: () => [block] }, $: () => modal,
    powerState: { controls: { base_clock_offset: { reason_code: 'nvml_unavailable', reason: 'LEGACY-TRAP' } } },
    CLOCK_OFFSET_KEYS: ['base_clock_offset', 'mem_clock_offset'],
    t: (key) => key, tf: (_key, fallback) => fallback, renderThermalGuardian() {} };
  vm.runInNewContext(power.slice(start, end) + '\n});', context);
  assert.equal(reason.textContent, 'NVML traducido');
});
