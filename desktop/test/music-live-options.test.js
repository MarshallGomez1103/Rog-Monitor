'use strict';
// Live music mode, from window.rog (preload.js) to the fake keyboard (main.js): levels for the page
// and options that change the running engine.
//
// Smallest interface these tests rely on:
//  - rog.onMusicLevels(cb): { levels: [20 x 0..1, low to high], lo_hz, hi_hz }, while the music mode
//    runs, at most 10 per second, the first one within 2 s of audio.
//  - rog.setMusicOptions({ low_hz, high_hz, sensitivity, rainbow, zones }): any subset; it never opens
//    or closes the audio capture; bad values are bounded in the main process.
//  - low_hz..high_hz is what moves the brightness of the keyboard. Zone ids come from the backend.
// Capture, keyboard and backend are fakes: nothing touches the machine. Time is real, and every
// check on it holds on a slow computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// The fake Electron process is the one of main-ipc.test.js: its part before the first test.
const file = path.join(__dirname, 'main-ipc.test.js');
const [harness, rest] = fs.readFileSync(file, 'utf8').split('\nlet ctx;');
assert.ok(rest, 'the harness ends where the shared context starts');
const mod = new Module(file);
mod.filename = file;
mod.paths = Module._nodeModulePaths(__dirname);
mod._compile(`${harness}
module.exports = { setupMain };`, file);
const { setupMain } = mod.exports;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  const deadline = Date.now() + 2000;
  while (!check()) {
    assert.ok(Date.now() < deadline, what);
    await sleep(10);
  }
}

// One block of audio: a tone that swells and fades (no clicks), or silence.
const SAMPLES = 2048;
function tone(hz) {
  const buf = Buffer.alloc(SAMPLES * 2);
  for (let i = 0; i < SAMPLES; i += 1) {
    const swell = Math.sin(Math.PI * i / (SAMPLES - 1)) ** 2;
    buf.writeInt16LE(Math.round(0.8 * swell * Math.sin(2 * Math.PI * hz * i / 22050) * 32767), i * 2);
  }
  return buf;
}
const SILENCE = Buffer.alloc(SAMPLES * 2);

function loadPreload(ipcRenderer) {
  const preload = path.resolve(__dirname, '..', 'preload.js');
  let api = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer,
    webFrame: { getZoomLevel: () => 0, setZoomLevel() {} },
  };
  const prevLoad = Module._load;
  const prevStorage = global.localStorage;
  global.localStorage = { getItem: () => null, setItem() {} };
  Module._load = function (request, ...args) {
    return request === 'electron' ? electron : prevLoad.call(this, request, ...args);
  };
  try {
    delete require.cache[preload];
    require(preload);
  } finally {
    Module._load = prevLoad;
    global.localStorage = prevStorage;
    delete require.cache[preload];
  }
  return api;
}

// The real preload and main, with the music mode running on a fake capture.
async function music(t) {
  const ctx = setupMain();
  t.after(() => ctx.cleanup());
  const keyboard = []; // brightness writes: '1' low, '2' medium, '3' high
  const colours = []; // colour writes
  ctx.state.spawnSyncResponder = (cmd, args) => {
    if (cmd === 'pactl') return { status: 0, stdout: 'demo-sink\n' };
    if (cmd === 'which' && args[0] === 'pw-record') return { status: 0, stdout: '/usr/bin/pw-record\n' };
    if (cmd === 'busctl' && args.includes('tree')) return { status: 0, stdout: '/xyz/ljones/aura/0001\n' };
    return { status: 1, stdout: '' };
  };
  ctx.state.execResponder = (cmd, args) => {
    if (args.includes('Brightness')) keyboard.push(args[args.length - 1]);
    if (args.includes('zones')) return { stdout: JSON.stringify({ supported: true, ids: ['1', '2', '3', '4'] }) };
    if (args.includes('--json') && args.includes('apply')) {
      colours.push(JSON.parse(args[args.indexOf('--json') + 1]));
    }
    return { stdout: '{"ok":true}' };
  };
  ctx.fireReady();
  await sleep(20);
  const listeners = new Map();
  ctx.windows[0].webContents.send = (channel, payload) => {
    for (const fn of listeners.get(channel) || []) fn({}, payload);
  };
  const rog = loadPreload({
    invoke: async (channel, ...args) => ctx.handlers[channel]({}, ...args),
    send() {},
    on: (channel, fn) => listeners.set(channel, [...(listeners.get(channel) || []), fn]),
    removeListener() {},
  });
  assert.equal(typeof rog.setMusicOptions, 'function', 'window.rog.setMusicOptions');
  assert.equal(typeof rog.onMusicLevels, 'function', 'window.rog.onMusicLevels');

  const levels = [];
  rog.onMusicLevels((message) => levels.push(message));
  const res = await rog.setMusicMode({
    enabled: true,
    state: { effect: 'static', colour: 'ff0000', brightness: 'med' },
    options: { zones: false, rainbow: false, sensitivity: 100, band: 'auto', external: false },
  });
  assert.equal(res.ok, true);
  const spawned = ctx.spawned.length;
  const capture = ctx.spawned[spawned - 1].child;

  // Plays blocks in turn for a while, as the capture would.
  async function play(blocks, ms = 600) {
    const stop = Date.now() + ms;
    for (let i = 0; i < 2 || Date.now() < stop; i += 1) {
      capture.stdout.emit('data', blocks[i % blocks.length]);
      await sleep(45);
    }
  }
  const sameCapture = () => {
    assert.equal(ctx.spawned.length, spawned, 'no second capture');
    assert.deepEqual(capture.killed, [], 'the capture was not stopped');
  };
  return { ctx, rog, levels, keyboard, colours, capture, play, sameCapture };
}

function assertLevels(message) {
  assert.equal(message.levels.length, 20);
  assert.ok(message.levels.every((v) => Number.isFinite(v) && v >= 0 && v <= 1), 'levels from 0 to 1');
  assert.ok(message.lo_hz >= 0 && message.lo_hz < message.hi_hz, `a range, got ${message.lo_hz}-${message.hi_hz}`);
  assert.ok(message.hi_hz <= 11025, `nothing above half the capture rate, got ${message.hi_hz}`);
}

test('live levels: twenty bars that follow the pitch, at most ten a second, only while the music runs', async (t) => {
  const m = await music(t);
  const loudest = async (hz) => {
    const from = m.levels.length;
    await m.play([tone(hz)]);
    await until(() => m.levels.length > from, `levels arrive with a ${hz} Hz tone`);
    const { levels } = m.levels[m.levels.length - 1];
    return levels.indexOf(Math.max(...levels));
  };
  const started = Date.now();
  const bars = [await loudest(100), await loudest(1000), await loudest(5000)];
  const elapsed = Date.now() - started;
  assert.ok(bars[0] < bars[1] && bars[1] < bars[2], `higher tones light bars further right, got ${bars}`);
  m.levels.forEach(assertLevels);
  assert.ok(m.levels.length <= Math.floor(elapsed / 100) + 2, `${m.levels.length} messages in ${elapsed} ms`);

  await m.rog.setMusicMode({ enabled: false, state: {} });
  const count = m.levels.length;
  m.capture.stdout.emit('data', tone(1000));
  await sleep(150);
  m.capture.stdout.emit('data', tone(1000));
  assert.equal(m.levels.length, count, 'nothing after the music stops');
});

test('the chosen band is what moves the lights, changed while the same capture runs', async (t) => {
  const m = await music(t);
  const reaches = async (hz) => {
    await m.play([SILENCE], 700);
    m.keyboard.length = 0;
    await m.play([tone(hz), SILENCE], 900);
    return m.keyboard.includes('3');
  };
  await m.rog.setMusicOptions({ low_hz: 4000, high_hz: 8000 });
  assert.equal(await reaches(100), false, 'a bass tone does not move a 4-8 kHz band');
  assert.equal(await reaches(5000), true, 'a 5 kHz tone does');
  await m.rog.setMusicOptions({ low_hz: 60, high_hz: 160 });
  assert.equal(await reaches(5000), false, 'now the band is the bass');
  assert.equal(await reaches(100), true);
  m.sameCapture();
});

test('rainbow and zones switch on in the running engine', async (t) => {
  const m = await music(t);
  const beats = [tone(100), SILENCE, SILENCE, SILENCE];
  await m.play(beats, 500);
  assert.deepEqual([...new Set(m.colours.map((c) => c.colour))], ['ff0000'], 'the chosen colour only');

  await m.rog.setMusicOptions({ rainbow: true });
  await m.play(beats, 1500);
  assert.ok(m.colours.some((c) => c.colour.slice(2) !== '0000'), 'other hues than the chosen red');

  await m.rog.setMusicOptions({ zones: true });
  m.colours.length = 0;
  await m.play(beats, 900);
  assert.ok(m.colours.some((c) => ['1', '2', '3', '4'].includes(String(c.zone))), 'a zone of the keyboard is written');
  m.sameCapture();
});

test('bad options are bounded and the music keeps going; with the music off nothing starts', async (t) => {
  const m = await music(t);
  for (const options of [
    { low_hz: -500, high_hz: 1e9, sensitivity: 1e9 },
    { low_hz: 'x', high_hz: null, sensitivity: NaN, rainbow: 'yes', zones: 7 },
    { low_hz: 8000, high_hz: 100 },
    null,
  ]) {
    await m.rog.setMusicOptions(options);
    const from = m.levels.length;
    await m.play([tone(1000)], 200);
    await until(() => m.levels.length > from, `still running after ${JSON.stringify(options)}`);
    assertLevels(m.levels[m.levels.length - 1]);
  }
  await m.rog.setMusicOptions({ low_hz: 60, high_hz: 160 });
  await m.play([SILENCE], 700);
  m.keyboard.length = 0;
  await m.play([tone(100), SILENCE], 900);
  assert.ok(m.keyboard.includes('3'), 'a good band works again');
  m.sameCapture();

  await m.rog.setMusicMode({ enabled: false, state: {} });
  const spawned = m.ctx.spawned.length;
  await m.rog.setMusicOptions({ low_hz: 60, high_hz: 160, rainbow: true });
  assert.equal(m.ctx.spawned.length, spawned, 'options alone do not open the audio');
});
