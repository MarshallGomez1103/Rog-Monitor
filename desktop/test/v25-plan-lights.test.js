'use strict';
// The Lighting page as designed: mode segments, colour strip, swatches, devices and live tuning.
//
// Smallest interface these tests rely on, on top of the header of v25-page-lights.test.js:
//  - Five .v25-card with a .v25-ch heading, in this document order: "Mode", "Color", "Devices",
//    "Tune to the song that is playing", "Saved profiles". Color and Devices are alone in one
//    container (side by side).
//  - index.html keeps its aura-* elements and they stay the source of what is sent; a new control
//    may drive a hidden one.
//  - Mode: the segments are the [data-mode] buttons of #aura-mode-grid, only modes this keyboard has,
//    then data-mode="off"; the chosen one, and only it, has aria-pressed="true". Apply (aura-apply)
//    sends the choice; "off" goes as brightness "off" with an effect the keyboard has.
//  - Mode also holds #aura-zone-preview (the strip: children with an inline #rrggbb background) and
//    #aura-music-rainbow, inside a <label> that reads "Rainbow that follows the music".
//  - Color: at least six button[data-colour="#rrggbb"], each with a name and aria-pressed; the custom
//    #aura-colour; one input[type=range] for the brightness.
//  - Tune: two input[type=range], first the band, then the sensitivity (their own min and max, any
//    unit), and twenty [data-bar] elements, low to high, whose inline style.height follows the level.
//  - Devices holds #peripherals.
//  - Levels: rog.onMusicLevels(cb) with { levels: [20 x 0..1], lo_hz, hi_hz }. Draw in the callback,
//    in a requestAnimationFrame or in a timer of at most 200 ms. Ignore what it returns (the fake
//    gives no unsubscribe function).
//  - While music runs, the sliders, the rainbow switch and #aura-music-zones call
//    rog.setMusicOptions({ low_hz, high_hz, sensitivity, rainbow, zones }) (the changed keys at least)
//    on 'input' or 'change', within 500 ms, and do not call rog.setMusicMode again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const Z = require('../renderer/aura-zones-model');

// The page harness is the one of v25-page-lights.test.js: its part before the first test.
const file = require.resolve('./v25-page-lights.test.js');
const [harness, rest] = fs.readFileSync(file, 'utf8').split('/* ---------- cards and look ---------- */');
assert.ok(rest, 'the harness ends where the first group of tests starts');
const mod = new Module(file);
mod.filename = file;
mod.paths = Module._nodeModulePaths(__dirname);
mod._compile(`${harness}
module.exports = { bootApp, auraState, shown, textOf, clean, pageText, modeTile };`, file);
const { bootApp, auraState, shown, textOf, clean, pageText, modeTile } = mod.exports;

const TITLES = ['Mode', 'Color', 'Devices', 'Tune to the song that is playing', 'Saved profiles'];
const SWITCH = 'Rainbow that follows the music';
const tile = (id, label, kind = 'hardware', supported = true) => ({ id, label, icon: '*', kind, supported });
const GRID = [
  tile('static', 'Static'), tile('breathe', 'Breathing'), tile('rainbow-wave', 'Rainbow'),
  tile('music', 'Music', 'software'), tile('stars', 'Starry Night', 'hardware', false),
  tile('smart', 'Smart', 'future', false),
];
const ZONES = { available: true, source: 'pw-record', zones: { supported: true, ids: ['1', '2', '3', '4'] } };
const boot = () => bootApp({ aura: auraState({ mode_grid: GRID, music: ZONES }) });

/* ---------- what a person sees ---------- */

const headings = (app) => app.page.querySelectorAll('.v25-ch').filter((h) => shown(app, h)).map((h) => clean(textOf(h)));
function card(app, title) {
  const found = app.page.querySelectorAll('.v25-card')
    .find((c) => shown(app, c) && c.querySelector('.v25-ch') && clean(textOf(c.querySelector('.v25-ch'))) === title);
  assert.ok(found, `there is a "${title}" card`);
  return found;
}
const ranges = (app, title) => card(app, title).querySelectorAll('input[type=range]').filter((n) => shown(app, n));
const end = (slider, which) => String(slider[which] ?? slider.getAttribute(which) ?? (which === 'min' ? 0 : 100));
async function slide(app, title, index, which) {
  const slider = ranges(app, title)[index];
  assert.ok(slider, `${title}: slider ${index + 1}`);
  slider.value = end(slider, which);
  slider.dispatchEvent({ type: 'input' });
  slider.dispatchEvent({ type: 'change' });
  await app.wait(500);
}

const segments = (app) => app.el('aura-mode-grid').querySelectorAll('[data-mode]').filter((b) => shown(app, b));
const pressed = (app) => segments(app).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.mode);
const hex = (value) => String(value || '').replace('#', '').toLowerCase();
const stripColours = (app) => app.el('aura-zone-preview').children.map((cell) => {
  const style = `${cell.getAttribute('style') || ''};${cell.style.background || ''};${cell.style.backgroundColor || ''}`;
  return hex(/#[0-9a-f]{6}/i.exec(style)?.[0]);
});

const heard = (app, name) => app.env.rogCalls.filter(([method]) => method === name)
  .map(([, args]) => args[0]);
const changes = (app) => heard(app, 'setMusicOptions').map((o) => JSON.parse(JSON.stringify(o)));
const lastChange = (app) => {
  const all = changes(app);
  assert.ok(all.length, 'the running engine is told through rog.setMusicOptions');
  return all[all.length - 1];
};

async function apply(app) {
  await app.click(app.el('aura-apply'));
  assert.ok(app.calls.apply.length, 'something was applied');
  return app.calls.apply[app.calls.apply.length - 1];
}

/* ---------- blocks and order ---------- */

test('Mode, then Color beside Devices, then Tune to the song and Saved profiles, each with its controls', async () => {
  const app = await boot();
  assert.deepEqual(headings(app), TITLES);
  const [mode, colour, devices, tune, profiles] = TITLES.map((title) => card(app, title));
  assert.ok(colour.parentNode === devices.parentNode, 'Color and Devices share a row');
  assert.equal(colour.parentNode.children.filter((n) => shown(app, n)).length, 2, 'and the row is only theirs');

  const all = mode.querySelectorAll('*');
  const at = [app.el('aura-mode-grid'), app.el('aura-zone-preview'), app.el('aura-music-rainbow')].map((n) => {
    assert.ok(mode.contains(n) && shown(app, n), `#${n.id} is visible in Mode`);
    return all.indexOf(n);
  });
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'segments, then the strip, then the switch');
  const label = () => clean(textOf(app.el('aura-music-rainbow').closest('label')));
  assert.equal(label(), SWITCH);

  for (const id of ['aura-music-zones', 'aura-music-external']) {
    assert.ok(shown(app, app.el(id)), `#${id} is still offered`);
  }
  assert.ok(colour.contains(app.el('aura-colour')), 'the custom colour is in Color');
  assert.equal(ranges(app, 'Color').length, 1, 'one brightness slider');
  assert.equal(ranges(app, TITLES[3]).length, 2, 'band and sensitivity sliders');
  assert.ok(devices.contains(app.el('peripherals')));
  assert.match(clean(textOf(devices)), /Aura/, 'the laptop keyboard');
  assert.match(clean(textOf(devices)), /Keychron K2/, 'the external one');
  for (const id of ['aura-profile-list', 'aura-save-profile', 'aura-startup']) {
    assert.ok(profiles.contains(app.el(id)), `#${id} is in Saved profiles`);
  }
  assert.ok(tune && !tune.contains(app.el('aura-profile-list')));

  for (const lang of ['es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
    await app.lang(lang);
    assert.notEqual(label(), SWITCH, `${lang}: the switch is translated`);
  }
});

test('the modes are one row of what this keyboard has plus Off, with exactly the chosen one pressed', async () => {
  const app = await boot();
  assert.deepEqual(segments(app).map((b) => b.dataset.mode), ['static', 'breathe', 'rainbow-wave', 'music', 'off']);
  assert.doesNotMatch(pageText(app), /Coming later|Not on this keyboard|Starry Night/);
  assert.deepEqual(pressed(app), ['static']);

  await app.click(modeTile(app, 'music'));
  assert.equal(app.calls.music[0]?.enabled, true, 'the Music segment starts the music mode');
  assert.deepEqual(pressed(app), ['music']);
  await app.click(modeTile(app, 'static'));
  assert.deepEqual(pressed(app), ['static']);
  await apply(app);
  assert.equal(app.calls.music[app.calls.music.length - 1].enabled, false, 'applying another mode stops the music');
});

/* ---------- colour ---------- */

test('Off turns the keyboard off, and the brightness slider goes from there to full', async () => {
  const app = await boot();
  assert.ok(modeTile(app, 'off'), 'there is an Off segment');
  await app.click(modeTile(app, 'off'));
  if (!app.calls.apply.length) await app.click(app.el('aura-apply'));
  const off = app.calls.apply[app.calls.apply.length - 1];
  assert.equal(off?.brightness, 'off');
  assert.ok(['static', 'breathe', 'rainbow-wave'].includes(off.effect), `a real effect is sent, got ${off.effect}`);
  assert.deepEqual(pressed(app), ['off']);

  await app.click(modeTile(app, 'static'));
  assert.notEqual((await apply(app)).brightness, 'off', 'choosing a mode lights it again');

  assert.match(clean(textOf(card(app, 'Color'))), /Brightness/);
  await slide(app, 'Color', 0, 'min');
  assert.ok(['off', 'low'].includes((await apply(app)).brightness), 'the lowest end');
  await slide(app, 'Color', 0, 'max');
  assert.equal((await apply(app)).brightness, 'high', 'the highest end');
});

test('a swatch or the custom colour is what Apply sends and what the strip shows', async () => {
  const app = await boot();
  const swatches = () => card(app, 'Color').querySelectorAll('button[data-colour]').filter((b) => shown(app, b));
  const chosen = () => swatches().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => hex(b.dataset.colour));
  assert.ok(swatches().length >= 6, `six swatches, got ${swatches().length}`);
  assert.equal(new Set(swatches().map((b) => hex(b.dataset.colour))).size, swatches().length, 'all different');
  for (const b of swatches()) {
    const name = b.getAttribute('aria-label') || b.getAttribute('title') || clean(textOf(b));
    assert.ok(name, `the swatch ${b.dataset.colour} has a name`);
  }

  const swatch = swatches().find((b) => hex(b.dataset.colour) !== 'ff5500');
  const picked = hex(swatch.dataset.colour);
  await app.click(swatch);
  assert.deepEqual(chosen(), [picked]);
  assert.ok(stripColours(app).includes(picked), 'the strip shows it');
  assert.equal((await apply(app)).colour, picked);

  await app.choose('aura-colour', '#12ab34');
  assert.deepEqual(chosen(), [], 'no swatch is marked for a custom colour');
  assert.ok(stripColours(app).includes('12ab34'));
  assert.equal((await apply(app)).colour, '12ab34');

  await app.click(modeTile(app, 'rainbow-wave'));
  await apply(app);
  const shownColours = new Set(stripColours(app));
  assert.ok(shownColours.size >= 3, `in Rainbow the strip is a rainbow, got ${[...shownColours].join(' ')}`);
});

/* ---------- tune to the song ---------- */

test('twenty bars follow the live levels on the real frequency range, and go flat when the music stops', async () => {
  const app = await boot();
  await app.click(modeTile(app, 'music'));
  const [listen] = heard(app, 'onMusicLevels');
  assert.equal(typeof listen, 'function', 'the page listens to rog.onMusicLevels');
  const tune = () => card(app, TITLES[3]);
  const heights = () => tune().querySelectorAll('[data-bar]').map((bar) => {
    const inline = /(?:^|;)\s*height\s*:\s*([\d.]+)/.exec(bar.getAttribute('style') || '');
    return parseFloat(bar.style.height || inline?.[1] || '0');
  });
  const push = async (levels) => {
    listen({ levels, lo_hz: 40, hi_hz: 11000 });
    app.env.tick();
    await app.wait(200);
  };

  const rising = Array.from({ length: 20 }, (_, i) => i / 19);
  await push(rising);
  let h = heights();
  assert.equal(h.length, 20);
  assert.ok(h[19] > h[10] && h[10] > h[0], `rising levels, got ${h.join(' ')}`);
  await push([...rising].reverse());
  h = heights();
  assert.ok(h[0] > h[10] && h[10] > h[19], `falling levels, got ${h.join(' ')}`);

  const text = clean(textOf(tune()));
  assert.match(text, /(^|[^\d.,])40 ?Hz/, 'the axis starts where the capture does');
  assert.match(text, /11([.,]0)? ?kHz|11[ .,]?000 ?Hz/, 'and ends where it does');
  assert.doesNotMatch(pageText(app), /20 ?kHz/);
  for (let n = tune().querySelector('[data-bar]'); n; n = n.parentNode) {
    assert.ok(!['polite', 'assertive'].includes(n.getAttribute('aria-live')), 'live numbers are not announced');
  }

  await app.click(modeTile(app, 'static'));
  await apply(app);
  assert.equal(app.calls.music[app.calls.music.length - 1].enabled, false);
  assert.equal(new Set(heights()).size, 1, 'no frozen levels after the music stops');
});

test('band and sensitivity chosen before start travel with it, and moving them changes the running engine', async () => {
  const app = await boot();
  const tune = () => clean(textOf(card(app, TITLES[3])));
  await slide(app, TITLES[3], 0, 'max');
  await slide(app, TITLES[3], 1, 'min');
  assert.equal(app.calls.music.length, 0, 'moving a slider does not start the music');
  const highText = tune();
  assert.match(highText, /Hz/, 'the chosen band is written');
  assert.match(highText, /\d ?%/, 'and the sensitivity');

  const before = changes(app).length;
  await app.click(modeTile(app, 'music'));
  assert.equal(app.calls.music.length, 1);
  const high = Object.assign({}, app.calls.music[0].options, ...changes(app).slice(before));
  assert.ok(high.low_hz < high.high_hz, `the start carries the band, got ${high.low_hz}-${high.high_hz}`);
  assert.ok(high.high_hz <= 11025, 'inside what is captured');

  await slide(app, TITLES[3], 0, 'min');
  const low = lastChange(app);
  assert.ok(low.low_hz >= 0 && low.low_hz < low.high_hz, `a band, got ${low.low_hz}-${low.high_hz}`);
  assert.ok(low.low_hz < high.low_hz, 'the slider moves the band');
  assert.notEqual(tune(), highText, 'and the text follows');
  await slide(app, TITLES[3], 1, 'max');
  const loud = Z.normalizeSensitivity(lastChange(app).sensitivity);
  await slide(app, TITLES[3], 1, 'min');
  const quiet = Z.normalizeSensitivity(lastChange(app).sensitivity);
  assert.ok(quiet < loud, `the sensitivity slider moves it, got ${quiet} and ${loud}`);
  assert.equal(Z.normalizeSensitivity(high.sensitivity), quiet, 'the start carried the value chosen before it');

  await app.click(app.el('aura-music-rainbow'));
  assert.equal(lastChange(app).rainbow, app.el('aura-music-rainbow').checked);
  await app.click(app.el('aura-music-zones'));
  assert.equal(lastChange(app).zones, app.el('aura-music-zones').checked);
  assert.equal(app.calls.music.length, 1, 'the audio was not restarted');
});
