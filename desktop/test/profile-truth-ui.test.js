'use strict';
// The profile buttons tell the truth. app.js runs on the DOM shim with its own clock and a
// fake window.rog.setProfile whose replies are sent by the test:
//   success: { ok: true, profile, applied: true }
//   failure: { ok: false, code, err, requested, profile: <real profile or null>, applied: false }
//   code: profile_not_held | profile_set_failed | profile_read_failed | superseded
// Observed: the buttons of #profile-seg, the profile given to the v25 top bar, and the toast.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeEl, createEnv } = require('./helpers/dom-shim.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const PROFILES = ['power-saver', 'balanced', 'performance'];
const LABEL_KEY = {
  'power-saver': 'profile.power_saver', balanced: 'profile.balanced', performance: 'profile.performance',
};
const SCRIPTS = [
  'i18n.js', 'v25-i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js',
  'drivers-info.js', 'capability-reasons.js', 'process-action-view.js',
  'battery.js', 'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js',
  'procs-table.js', 'paged-list.js', 'widget-status-view.js',
  'chart-editor-model.js', 'charts-catalog.js', 'fan-curve-model.js',
  'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js', 'overlay-prefs.js',
  'v25-graph.js', 'v25-shell.js', 'v25-summary.js',
  'v25-page-cpu.js', 'v25-page-mem.js', 'v25-page-gpu.js', 'v25-page-disk.js', 'v25-page-net.js',
  'v25-credits.js',
];

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

const stats = (ppdProfile) => ({
  ppd_profile: ppdProfile, cpu: {}, gpu: {}, sys: {}, battery: null, events: [], procs: [], rapl_available: false,
});

// Date and timers of the renderer follow one clock that only the test moves.
function installClock(win) {
  let now = Date.parse('2026-01-01T12:00:00Z');
  let id = 0;
  const timers = new Map();
  win.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  win.setTimeout = (fn, ms = 0, ...args) => { timers.set(++id, { at: now + ms, every: 0, fn: () => fn(...args) }); return id; };
  win.setInterval = (fn, ms = 1, ...args) => {
    timers.set(++id, { at: now + ms, every: Math.max(1, ms), fn: () => fn(...args) });
    return id;
  };
  win.clearTimeout = (t) => { timers.delete(t); };
  win.clearInterval = win.clearTimeout;
  win.performance = { now: () => now };
  return (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [key, timer] of timers) if (timer.at <= end && (!next || timer.at < next[1].at)) next = [key, timer];
      if (!next) break;
      const [key, timer] = next;
      now = timer.at;
      if (timer.every) timer.at += timer.every;
      else timers.delete(key);
      timer.fn();
    }
    now = end;
  };
}

async function openApp(lang = 'en') {
  const requests = [];
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      setProfile: (profile) => new Promise((resolve) => requests.push({ profile, resolve })),
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
    },
  });
  const { window: win, document: doc } = env;
  Object.assign(win, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } },
    URLSearchParams,
    CSS: { escape: (s) => String(s) },
    open: () => {},
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  doc.hidden = false;

  const buttons = PROFILES.map((profile) => {
    const button = new FakeEl('button', doc);
    button.dataset.profile = profile;
    return button;
  });
  const querySelector = doc.querySelector.bind(doc);
  doc.querySelector = (sel) => buttons.find((b) => sel === `#profile-seg button[data-profile="${b.dataset.profile}"]`)
    || querySelector(sel);
  doc.querySelectorAll = (sel) => (sel === '#profile-seg button' ? buttons : []);

  const advance = installClock(win);
  env.load(...SCRIPTS);

  let topBar = null;
  let shellOptions = null;
  const createShell = win.RogV25Shell.createShell;
  win.RogV25Shell.createShell = (options) => {
    const shell = createShell(options);
    const setProfile = shell.setProfile;
    shell.setProfile = (profile, silent) => { topBar = profile; return setProfile(profile, silent); };
    shellOptions = options;
    return shell;
  };
  env.load('app.js');
  await settle();
  win.i18n.set(lang);

  const messages = [];
  const slot = env.el('toast').querySelector('.toast-msg');
  Object.defineProperty(slot, 'textContent', {
    get: () => messages.at(-1) || '',
    set: (v) => { messages.push(String(v)); },
  });
  env.pushStats(stats('balanced'));

  return {
    t: (key) => win.t(key),
    messages,
    advance,
    tick: (profile) => env.pushStats(stats(profile)),
    // A click on the v25 top bar: the shell marks its own button and hands the click to app.js.
    press(profile) {
      topBar = profile;
      shellOptions.onProfileChange(profile);
    },
    async answer(index, reply) {
      assert.ok(requests[index], `no profile request number ${index + 1}`);
      messages.length = 0; // from here on: only what the reply makes the app say
      requests[index].resolve(reply);
      await settle();
    },
    pressed: () => buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.profile),
    shows(profile, why) {
      assert.deepEqual(this.pressed(), [profile], why);
      assert.equal(topBar, profile, why);
    },
  };
}

const RAW_ERROR = 'busctl: /usr/bin/busctl exited with status 1';
const success = (profile) => ({ ok: true, profile, applied: true });
const failure = (requested, profile, code = 'profile_not_held') => (
  { ok: false, code, err: RAW_ERROR, requested, profile, applied: false }
);

function assertPlainMessage(text, code) {
  assert.ok(!text.includes(code), `internal code in "${text}"`);
  assert.ok(!text.includes(RAW_ERROR) && !text.includes('busctl'), `command error in "${text}"`);
  assert.doesNotMatch(text, /\bundefined\b|\bnull\b|\{|\}/);
}

test('the pressed profile is marked at once', async () => {
  const app = await openApp();
  app.press('performance');
  app.shows('performance');
});

test('with no reply the chosen profile stays up to 20 s, then the stream wins', async () => {
  const app = await openApp();
  app.press('performance');
  app.advance(19000);
  app.tick('balanced');
  app.shows('performance', 'dropped before 20 s');
  app.advance(2000);
  app.tick('balanced');
  app.shows('balanced', 'still pending after 20 s');
});

test('a confirmed profile stays 5 s over a stale stream, then the stream wins', async () => {
  const app = await openApp();
  app.press('performance');
  app.advance(3000);
  await app.answer(0, success('performance'));
  app.advance(4000);
  app.tick('balanced');
  app.shows('performance', 'a stale value moved the button right after the confirmation');
  app.advance(2000);
  app.tick('balanced');
  app.shows('balanced', 'the confirmed pending state never expired');
});

test('a failed switch moves the button to the real profile and one message names it', async () => {
  const app = await openApp();
  app.press('performance');
  app.advance(3000);
  await app.answer(0, failure('performance', 'power-saver'));
  app.shows('power-saver');
  assert.equal(app.messages.length, 1);
  assert.ok(app.messages[0].toLowerCase().includes(app.t('profile.power_saver').toLowerCase()), app.messages[0]);
  assertPlainMessage(app.messages[0], 'profile_not_held');
  app.advance(1000);
  app.tick('balanced');
  app.shows('power-saver', 'a stale value hid the real profile');
  app.advance(4500);
  app.tick('balanced');
  app.shows('balanced', 'the stream does not win 5 s after the reply');
});

test('a failure is still reported when the stream had already shown the requested profile', async () => {
  const app = await openApp();
  app.press('performance');
  app.advance(1000);
  app.tick('performance');
  app.advance(2000);
  await app.answer(0, failure('performance', 'balanced'));
  app.shows('balanced');
  assert.equal(app.messages.length, 1);
  assert.ok(app.messages[0].toLowerCase().includes(app.t('profile.balanced').toLowerCase()), app.messages[0]);
  app.tick('performance');
  app.shows('balanced', 'the cached stream value moved the button back to the failed profile');
});

test('a failure with no readable profile does not leave the requested one marked', async () => {
  const app = await openApp();
  app.press('performance');
  await app.answer(0, failure('performance', null, 'profile_read_failed'));
  assert.ok(!app.pressed().includes('performance'));
  assert.equal(app.messages.length, 1);
  assertPlainMessage(app.messages[0], 'profile_read_failed');
  app.advance(5500);
  app.tick('balanced');
  app.shows('balanced');
});

test('an older click that fails does not clear the newer one', async () => {
  const app = await openApp();
  app.press('performance');
  app.press('power-saver');
  await app.answer(0, failure('performance', 'balanced'));
  app.shows('power-saver');
  assert.deepEqual(app.messages, []);
  app.tick('balanced');
  app.shows('power-saver');
});

test('an older failed click for the same profile does not clear the newer one', async () => {
  const app = await openApp();
  app.press('performance');
  app.press('balanced');
  app.press('performance');
  await app.answer(0, failure('performance', 'balanced'));
  app.shows('performance');
  assert.deepEqual(app.messages, []);
  app.tick('balanced');
  app.shows('performance');
});

test('a superseded reply changes nothing and says nothing', async () => {
  const app = await openApp();
  app.press('performance');
  app.press('power-saver');
  await app.answer(0, failure('performance', 'balanced', 'superseded'));
  app.shows('power-saver');
  assert.deepEqual(app.messages, []);
  app.tick('balanced');
  app.shows('power-saver');
  await app.answer(1, success('power-saver'));
  app.shows('power-saver');
});

for (const [code, real] of [
  ['profile_not_held', 'power-saver'],
  ['profile_set_failed', 'balanced'],
  ['profile_read_failed', null],
]) {
  test(`the ${code} message exists in the 8 languages`, async () => {
    const templates = [];
    for (const lang of LANGS) {
      const app = await openApp(lang);
      app.press('performance');
      await app.answer(0, failure('performance', real, code));
      assert.equal(app.messages.length, 1, lang);
      let text = app.messages[0];
      assertPlainMessage(text, code);
      assert.doesNotMatch(text, /^[\w.]+$/, `${lang}: raw key`);
      const label = real && app.t(LABEL_KEY[real]);
      if (real) assert.ok(text.toLowerCase().includes(label.toLowerCase()), `${lang}: ${text}`);
      // Take the profile names out, so a text that fell back to another language shows as a repeat.
      for (const name of [label, app.t('profile.performance')]) {
        if (name) text = text.toLowerCase().split(name.toLowerCase()).join('*');
      }
      templates.push(text.toLowerCase());
    }
    assert.equal(new Set(templates).size, LANGS.length, templates.join(' | '));
  });
}

test('an unconfirmed switch that ended on the requested profile is not called a failure, in every language', async () => {
  for (const lang of LANGS) {
    const app = await openApp(lang);
    app.press('performance');
    await app.answer(0, failure('performance', 'performance', 'profile_set_failed'));
    app.shows('performance');
    assert.equal(app.messages.length, 1);
    const [message] = app.messages;
    assertPlainMessage(message, 'profile_set_failed');
    assert.equal(message, app.t('profile.not_sure').replace('{p}', app.t(LABEL_KEY.performance)), lang);
    assert.equal(message.split(app.t(LABEL_KEY.performance)).length, 2, `${lang}: the profile is named once: "${message}"`);
  }
});
