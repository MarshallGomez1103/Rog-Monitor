'use strict';
// The Lighting page on the real reader's answers, with the real music engine behind the bridge.
//
// The keyboard is a fake asusctl that, like the installed one, refuses Breathing without --colour2
// (tests/test_v5_lights_real.py answers for the backend). Interface relied on:
//  - While the music plays, a colour chosen on the page reaches the running engine through
//    rog.setMusicOptions({ colour }) within 500 ms; the audio is not restarted.
//  - A refused apply carries the tool's line in `detail`; the page shows it inside a closed
//    <details> on the page, under a sentence that names the mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const { createMusicEngine } = require('../aura-music');

// The page harness is the one of v25-page-lights.test.js: its part before the first test.
const file = require.resolve('./v25-page-lights.test.js');
const [harness, rest] = fs.readFileSync(file, 'utf8').split('/* ---------- cards and look ---------- */');
assert.ok(rest, 'the harness ends where the first group of tests starts');
const mod = new Module(file);
mod.filename = file;
mod.paths = Module._nodeModulePaths(__dirname);
mod._compile(`${harness}
module.exports = { bootApp, shown, textOf, clean, pageText, modeTile, settle };`, file);
const { bootApp, shown, textOf, clean, pageText, modeTile, settle } = mod.exports;

const ROOT = path.join(__dirname, '..', '..');
const plain = (x) => JSON.parse(JSON.stringify(x));

function backend(request) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lights-real-'));
  const code = 'import sys; sys.path[:0] = sys.argv[1:3]; sys.argv = [sys.argv[0], sys.argv[3]]; '
    + 'import test_v5_lights_real as t; t.main()';
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-c', code, path.join(ROOT, 'src'), path.join(ROOT, 'tests'), JSON.stringify(request)],
    { cwd: home, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home, APPDATA: home } });
  fs.rmSync(home, { recursive: true, force: true });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

// What `get-aura-state` hands to the window.
const read = () => ({ ...backend({}).reply, setup: { needsSetup: false } });

// The bridge of the shells around the real engine: `keyboard` is the last colour and brightness written.
async function bootMusic() {
  const app = await bootApp({ aura: read() });
  const keyboard = { colour: null, brightness: null, restored: null, starts: 0 };
  let engine = null;
  let base = null;
  let clock = 0;
  app.win.rog.setMusicMode = (p) => {
    if (!p.enabled) {
      keyboard.restored = plain(base);
      engine = null;
      return Promise.resolve({ ok: true });
    }
    keyboard.starts += 1;
    base = plain(p.state);
    engine = createMusicEngine({
      baseState: base,
      options: plain(p.options),
      now: () => clock,
      writeBrightness: (level) => { keyboard.brightness = level; return Promise.resolve(true); },
      writeColour: ({ colour, brightness }) => {
        Object.assign(keyboard, { colour, brightness });
        return Promise.resolve({ ok: true });
      },
    });
    return Promise.resolve({ ok: true, zones: 1 });
  };
  app.win.rog.setMusicOptions = (o) => { engine?.setOptions(plain(o)); return Promise.resolve({ ok: true }); };
  // two seconds of a steady song with the given loudness
  const play = async (loudness = 0.3) => {
    const pcm = Buffer.alloc(4096);
    for (let i = 0; i < 2048; i += 1) pcm.writeInt16LE(Math.round(Math.sin(i / 3) * loudness * 32767), i * 2);
    for (let i = 0; i < 20; i += 1) { clock += 100; await engine.feed(pcm); }
  };
  return { app, keyboard, play };
}

const swatch = (app, hex) => {
  const found = app.page.querySelectorAll('.light-swatch').find((b) => b.getAttribute('data-colour') === hex);
  assert.ok(found, `there is a ${hex} swatch`);
  return found;
};
const WHITE = '#ffffff';
const YELLOW = '#ffe600';

test('while the music plays with Rainbow turned off, a swatch changes the keyboard at once', async () => {
  const { app, keyboard, play } = await bootMusic();
  await app.click(swatch(app, WHITE));
  await app.click(modeTile(app, 'music'));
  await app.click(app.el('aura-music-rainbow'));
  await app.click(app.el('aura-music-rainbow'));
  assert.equal(app.el('aura-music-rainbow').checked, false);
  await play();
  assert.equal(keyboard.colour, 'ffffff');

  await app.click(swatch(app, YELLOW));
  await app.wait(500);
  await play();
  assert.equal(keyboard.colour, 'ffe600', 'no Apply needed');
  assert.equal(keyboard.starts, 1, 'the audio was not restarted');
});

test('a colour from the picker ends the rainbow, and stopping the music leaves that colour', async () => {
  const { app, keyboard, play } = await bootMusic();
  await app.click(modeTile(app, 'music'));
  await app.click(app.el('aura-music-rainbow'));
  await play();
  assert.equal(app.el('aura-music-rainbow').checked, true);

  await app.choose('aura-colour', '#00ff00');
  await app.wait(500);
  await play();
  assert.equal(app.el('aura-music-rainbow').checked, false, 'the switch says what the keyboard shows');
  assert.equal(keyboard.colour, '00ff00');
  await app.click(app.el('aura-music'));
  assert.equal(keyboard.restored.colour, '00ff00');
});

test('a colour chosen while the music is still starting is not hidden by the rainbow of the last time', async () => {
  const { app, keyboard, play } = await bootMusic();
  await app.click(app.el('aura-music-rainbow'));
  assert.equal(app.el('aura-music-rainbow').checked, true);
  const start = app.win.rog.setMusicMode;
  let answer;
  app.win.rog.setMusicMode = (p) => new Promise((resolve) => { answer = () => resolve(start(p)); });
  const starting = app.click(modeTile(app, 'music'));
  await settle();
  app.win.rog.setMusicMode = start;
  await app.click(swatch(app, YELLOW));
  answer();
  await starting;
  await app.wait(500);
  await play();
  assert.equal(app.el('aura-music-rainbow').checked, false);
  assert.equal(keyboard.colour, 'ffe600');
});

test('Breathing offers one colour and the keyboard accepts it', async () => {
  const sent = [];
  const app = await bootApp({ aura: read(), apply: (state) => {
    const res = backend({ apply: state });
    sent.push(...res.commands);
    return Promise.resolve(res.reply);
  } });
  await app.click(modeTile(app, 'breathe'));
  assert.ok(!shown(app, app.el('aura-colour2')), 'no second colour');
  await app.click(swatch(app, '#39ff14'));
  await app.click(app.el('aura-apply'));
  await settle();
  assert.ok(sent.some((c) => c[2] === 'breathe' && c.includes('39ff14')), JSON.stringify(sent));
  assert.match(pageText(app), /Lighting applied and ready/);
});

test('a refused mode is named, with the line of the tool under Details, in the 8 languages', async () => {
  const app = await bootApp({ aura: read(), apply: (state) => Promise.resolve(backend({ apply: state, refuses: ['breathe'] }).reply) });
  await app.click(modeTile(app, 'breathe'));
  await app.click(app.el('aura-apply'));
  await settle();
  assert.match(pageText(app), /The keyboard did not accept Breathing/);
  assert.doesNotMatch(pageText(app), /check the keyboard/i);
  const details = () => app.page.querySelectorAll('details').find((d) => shown(app, d));
  assert.ok(details(), 'there is a Details');
  assert.equal(details().getAttribute('open'), null, 'closed until asked');
  assert.equal(clean(textOf(details().querySelector('summary'))), 'Details');
  assert.match(clean(textOf(details())), /Error: the keyboard refused this mode/);

  const seen = new Set();
  for (const lang of ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
    await app.lang(lang);
    const line = clean(textOf(app.el('aura-status')));
    assert.ok(line && !/[{}]|lights\./.test(line), `${lang}: ${line}`);
    seen.add(line);
  }
  assert.equal(seen.size, 8, 'translated in every language');

  await app.click(modeTile(app, 'static'));
  assert.ok(!details(), 'another choice takes the old error away');
});

test('the sensitivity goes down to 10 %, where a soft song leaves the keyboard almost off', async () => {
  const { app, keyboard, play } = await bootMusic();
  const steps = app.el('aura-music-sens').querySelectorAll('option').map((o) => Number(o.value));
  assert.deepEqual(steps, [10, 25, 50, 75, 100, 125, 150, 200]);
  await app.choose('aura-music-band', 'peak');
  await app.click(modeTile(app, 'music'));
  await play(0.3);
  assert.equal(keyboard.brightness, 'high');

  await app.choose('light-sens', '0');
  await app.wait(500);
  assert.match(pageText(app), /Sensitivity: 10 %/);
  await play(0.3);
  assert.equal(keyboard.brightness, 'low');
});
