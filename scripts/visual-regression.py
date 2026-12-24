#!/usr/bin/env python3
"""Headless visual regression harness for the v25 renderer UI.

Serves ``desktop/renderer/`` over an ephemeral read-only ``127.0.0.1:0`` HTTP
server, renders the 76 theme/viewport/page scenarios using Chromium CDP or
WebKitGTK, enforces DOM/layout/zero-scroll assertions, and compares PNGs using
a pure-Python stdlib PNG decoder and pixel differ.
"""

from __future__ import annotations

import argparse
import base64
from dataclasses import dataclass
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zlib

REPO_ROOT = Path(__file__).resolve().parent.parent
RENDERER_DIR = REPO_ROOT / "desktop" / "renderer"
DEFAULT_BASELINE_ROOT = REPO_ROOT / "tests" / "visual-baselines"
PNG_SIG = b"\x89PNG\r\n\x1a\n"
THEMES = ("neon", "dark", "light")
IMPLEMENTED_PAGES = ("sum", "cpu", "mem", "g0", "g1", "d0", "d1", "wifi", "eth", "ts", "wg", "cred",
                     "fan1", "thermal", "bat", "energy", "procs", "svc", "info",
                     "ev", "light", "bench", "srv", "map")
ZERO_SCROLL_PAGES = ("sum", "cred")
MAX_BLANK_TAIL = 120  # px a page may scroll after the last thing drawn

PRELOAD_STUB_JS = """
(() => {
  try { localStorage.setItem('wizardDone', '1'); } catch (_) {}
  // demo history of the Benchmarks page, with fixed dates so the captures do not change
  const benchSamples = (peak) => Array.from({ length: 46 }, (_, t) => {
    const rise = 1 - Math.exp(-t / 9);
    return { t, rep: 1, warmup: false, cpu_temp: 55 + (peak - 55) * rise,
      cpu_package: 58 + (peak - 56) * rise, cpu_watts: 20 + 45 * rise,
      gpu_temp: 48 + (peak - 62) * rise, gpu_watts: 15 + 70 * rise, gpu_util: 99 };
  });
  const benchRun = (kind, peak, when) => ({
    ok: true, kind, seconds: 45, when, id: `demo-${kind}-${peak}`,
    started_at: '2026-01-10T18:00:00+00:00', samples: benchSamples(peak),
    summary: { cpu_temp_max: peak, cpu_package_max: peak + 2, cpu_watts_max: 64.8,
      gpu_temp_max: peak - 14, gpu_watts_max: 85, gpu_util_max: 99,
      throttle_events: 0, throttle_ms: 0,
      fan_rpm_max: { cpu_fan: 5200, gpu_fan: 4900 } } });
  try {
    localStorage.setItem('benchmarkHistoryV2', JSON.stringify([
      benchRun('cpu', 89.4, '1/10/2026, 18:00:00'), benchRun('gpu', 86.1, '1/8/2026, 21:30:00')]));
  } catch (_) {}
  window.__v25Errors = [];
  window.addEventListener('error', (ev) => {
    const msg = ev && (ev.message || (ev.error && ev.error.message) || 'uncaught error');
    window.__v25Errors.push(String(msg));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev && ev.reason;
    const msg = (reason && reason.message) ? reason.message : String(reason || 'unhandled rejection');
    window.__v25Errors.push(String(msg));
  });
  const origErr = console.error ? console.error.bind(console) : null;
  if (origErr) {
    console.error = (...args) => {
      window.__v25Errors.push(args.map((a) => String(a)).join(' '));
      return origErr(...args);
    };
  }
  if (window.rog) return;
  const noop = () => {};
  const handlers = {
    getFanConfig: (profile) => {
      const curve = { temps: [50, 58, 65, 72, 79, 86, 93, 100], pwms: [0, 40, 77, 110, 150, 190, 230, 255] };
      return Promise.resolve({
        ok: true, profile, curves: { cpu: curve, gpu: curve, mid: curve }, cap: {}, profile_caps: {},
        max_rpm: {}, calibration: {},
      });
    },
    getThermalGuardian: () =>
      Promise.resolve({ ok: true, active: true, scriptExists: true, mode: 'protection',
        cpuCeiling: 95, gpuCeiling: 83 }),
    listAllProcs: () => Promise.resolve({
      ok: true,
      procs: [
        { pid: 1, ppid: 0, uid: 0, user: 'root', name: 'systemd', cpu: 0.1, mem_mb: 14,
          starttime: 1 },
        { pid: 500, ppid: 1, uid: 1000, user: 'demo', name: 'bash', cpu: 0.3, mem_mb: 8,
          starttime: 10 },
        { pid: 812, ppid: 500, uid: 1000, user: 'demo', name: 'node', cpu: 4.2, mem_mb: 210,
          starttime: 20 },
        { pid: 930, ppid: 1, uid: 1000, user: 'demo', name: 'firefox', cpu: 11.5, mem_mb: 1480,
          starttime: 30 },
      ],
    }),
    listServices: () => Promise.resolve({
      ok: true,
      partial: [],
      services: [
        { id: 'NetworkManager.service', scope: 'system', description: 'Network Manager',
          active: 'active', sub: 'running', enabled: 'enabled' },
        { id: 'sshd.service', scope: 'system', description: 'OpenSSH server', active: 'inactive',
          sub: 'dead', enabled: 'disabled' },
        { id: 'pipewire.service', scope: 'user', description: 'PipeWire', active: 'active',
          sub: 'running', enabled: 'enabled' },
      ],
      autostart: [{ id: 'example.desktop', name: 'Example', enabled: true, scope: 'user' }],
    }),
    getDrivers: () => Promise.resolve({
      ok: true,
      drivers: [
        { category: 'gpu', device: 'Intel Corporation Example Lake-S UHD Graphics',
          driver: 'i915', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'gpu', device: 'NVIDIA Corporation EX107M [GeForce RTX 9060 Laptop GPU]',
          driver: 'nvidia', version: '620.85.02', version_source: 'module' },
        { category: 'wifi', device: 'Intel Corporation Example Series CNVi Wi-Fi',
          driver: 'iwlwifi', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'ethernet',
          device: 'Realtek Semiconductor Co., Ltd. RTL9999 PCI Express Gigabit Ethernet',
          driver: 'r8169', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'bluetooth', device: 'USB 9999:0001',
          driver: 'btusb', version: '0.8', version_source: 'module' },
        { category: 'audio', device: 'Intel Corporation Example Series HD Audio',
          driver: 'snd_hda_intel', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'storage', device: 'Micron Technology Inc 9999 NVMe SSD (DRAM-less)',
          driver: 'nvme', version: '1.0', version_source: 'module' },
        { category: 'bridge', device: 'Intel Corporation Example Series PCIe Root Port #9',
          driver: 'pcieport', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'usb', device: 'Intel Corporation Example Series xHCI Host Controller',
          driver: 'xhci_hcd', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'smbus', device: 'Intel Corporation Example Series SMBus',
          driver: 'i801_smbus', version: '6.12.0', version_source: 'in-kernel' },
        { category: 'other', device: 'Intel Corporation Example Series Shared SRAM',
          driver: null, version: null, version_source: 'in-kernel' },
      ],
      distro: { name: 'Linux' },
      kernel: { release: '6.12.0' },
    }),
    // demo replies: events
    // the list is drawn from live readings, so only the captured Events page gets one
    onStats: (cb) => {
      const q = window.location.search;
      if (!q.includes('page=ev') || !q.includes('fixture=v25-demo')) return noop;
      const at = (h, m, s, level, msg, cat, source) => [
        [h, m, s].map((n) => String(n).padStart(2, '0')).join(':'), level, msg, cat,
        { source, type: 'alert', ts_epoch: new Date().setHours(h, m, s, 0) / 1000 }];
      // oldest first, as the backend sends them
      const events = [
        at(8, 3, 11, 'info', 'Plugged in', 'battery', 'power'),
        at(8, 41, 2, 'info', 'Profile changed to Performance', 'power', 'system'),
        at(9, 42, 36, 'warn', 'CPU hot: 92°C', 'thermal', 'cpu'),
        at(10, 1, 14, 'crit', 'Fan gpu stopped while CPU at 63°C', 'fan', 'fan'),
      ];
      window.addEventListener('load', () => {
        const fixture = window.RogV25Summary.buildDemoFixture();
        cb({ ...fixture.snapshots[fixture.snapshots.length - 1], events });
      });
      return noop;
    },
    getIncidents: () => {
      const today = (h, m, s) => new Date().setHours(h, m, s, 0) / 1000;
      const wave = (base, amp, i) => base + amp * (Math.sin(i / 3) + Math.sin(i / 7)) / 2;
      const minutes = Array.from({ length: 60 }, (_, i) => ({
        t: -300 + i * 5, cpu_temp: wave(72, 8, i), gpu_temp: wave(66, 6, i + 4),
        gpu_power: wave(86, 14, i + 9), ram_gib: wave(21, 2, i + 2), vram_gib: wave(6, 0.6, i),
      }));
      const close = (id, kind, ts, program, reason_text, saved) => ({
        id, kind, ts, program, reason: kind === 'shutdown' ? 'unrecorded' : 'signal', reason_text,
        confidence: kind === 'shutdown' ? 'unknown' : 'certain', saved, samples: minutes });
      return Promise.resolve({ ok: true, partial: [], incidents: [
        close('demo-1', 'app_crash', today(10, 1, 14), 'Voidrunner.exe', 'SIGSEGV', true),
        close('demo-2', 'shutdown', today(3, 12, 0), null, '', true),
        close('demo-3', 'app_crash', today(22, 5, 0) - 86400, 'mapeditor', 'SIGABRT', false),
      ] });
    },
    getIncidentLog: () => Promise.resolve({ ok: true, lines: [
      'voidrunner[812]: segfault at 0 ip 0000000000000000 error 4',
      'kernel: NVRM: Xid 79, GPU has fallen off the bus' ] }),
    collectIncident: () => Promise.resolve({ ok: true }),
    previewIncidentExport: () => Promise.resolve({ ok: true, files: [
      { name: 'readings.csv', bytes: 4096, what: 'Readings of the last 5 minutes' },
      { name: 'log.txt', bytes: 1536, what: 'System log around the close' },
      { name: 'summary.txt', bytes: 512, what: 'What happened, in words' } ] }),
    exportIncident: () => Promise.resolve({ ok: false, code: 'cancelled' }),
    // demo replies: lights
    onMusicLevels: (cb) => { handlers.musicLevels = cb; return noop; },
    setMusicMode: (p) => {
      if (p.enabled) setTimeout(() => handlers.musicLevels && handlers.musicLevels({
        levels: [8, 14, 22, 38, 64, 88, 92, 70, 52, 40, 31, 26, 20, 15, 11, 8, 6, 5, 4, 3]
          .map((v) => v / 100),
        lo_hz: 40, hi_hz: 11025,
      }), 50);
      return Promise.resolve({ ok: true, zones: 1 });
    },
    setMusicOptions: () => Promise.resolve({ ok: true }),
    getAuraState: () => {
      const effect = (id, label, extra) => Object.assign({ id, label, colours: 1 }, extra);
      const tile = (id, label, icon, kind, supported, reason_code) =>
        ({ id, label, icon, kind, supported, reason: null, reason_code });
      return Promise.resolve({ ok: true, aura: {
        available: true,
        asus: {
          available: true,
          effects: [
            effect('static', 'Static'), effect('breathe', 'Breathe', { speed: true }),
            effect('pulse', 'Pulse'), effect('rainbow-cycle', 'Color Cycle', { speed: true }),
            effect('rainbow-wave', 'Rainbow', { speed: true, direction: true }),
          ],
          brightness_levels: ['off', 'low', 'med', 'high'], current_brightness: 'med', hint: null,
        },
        openrgb: { available: true, sdk_reachable: true, hint: null },
        music: { available: true, zones: { supported: true, ids: ['1', '2', '3', '4'],
          reason_code: null } },
        peripherals: [{ name: 'Demo keyboard', kind: 'keyboard', link: 'usb', vid_pid: '1234:5678',
          status: 'openrgb_active', openrgb_name: 'Demo keyboard', supported: true,
            family: 'Demo' }],
        profiles: [{ name: 'Night', state: { effect: 'static', colour: '2040ff',
          brightness: 'low' } }],
        apply_on_startup: true, startup_profile: 'Night',
        current: { effect: 'static', colour: 'ff5500', colour2: '000000', speed: 'med',
          direction: 'right',
          brightness: 'med' },
        mode_grid: [
          tile('static', 'Static', '■', 'hardware', true), tile('breathe', 'Breathing', '◎',
            'hardware', true),
          tile('pulse', 'Strobing', '⚡', 'hardware', true),
          tile('rainbow-cycle', 'Color Cycle', '◑', 'hardware', true),
          tile('rainbow-wave', 'Rainbow', '≋', 'hardware', true), tile('music', 'Music', '♪',
            'software', true),
          tile('stars', 'Starry Night', '★', 'hardware', false, 'internal_keyboard_unsupported'),
          tile('smart', 'Smart', '⊛', 'future', false, 'external_keyboard_required'),
          tile('adaptive', 'Adaptive', '◈', 'future', false, 'external_keyboard_required'),
        ],
      } });
    },
    // demo replies: bench
    cpuBenchmark: () => Promise.resolve(benchRun('cpu', 90.2, '')),
    gpuBenchmark: () => Promise.resolve(benchRun('gpu', 84.7, '')),
    gameSessionList: () => Promise.resolve({ ok: true, sessions: [
      { id: 'demo-s1', baseline: true, started_at: '2026-01-09T20:00:00+00:00',
        game: { name: 'Demo game' } },
      { id: 'demo-s2', baseline: false, started_at: '2026-01-10T20:00:00+00:00',
        game: { name: 'Demo game' } },
    ] }),
    gameSessionStart: () => Promise.resolve({ ok: true, session_id: 'demo-s3', baseline: false }),
    gameSessionSample: () => Promise.resolve({ ok: true, count: 1 }),
    // demo replies: servers
    onFleetUpdate: (cb) => { handlers.fleetFrame = cb; return () => { handlers.fleetFrame = null;
      }; },
    onFleetState: () => noop,
    fleetStart: () => {
      setTimeout(() => handlers.fleetFrame && handlers.fleetFrame({ schema: 1, servers: [
        { alias: 'nas-home', host: '192.0.2.10', state: 'online', mode: 'full',
          card: { cpu: 12.3, ram: 40, disk: 61, temp: 49, load: 0.52, uptime_h: 312.4,
            model: 'Xeon E-2224' },
          disks: [{ mount: '/srv/data', percent: 61, used_gb: 2440, total_gb: 4000, temp: 36 }],
          procs: [{ pid: 812, name: 'nginx', cpu: 2.5, mem_mb: 100 }, { pid: 977,
            name: 'postgres', cpu: 1.1, mem_mb: 420 }],
          alarms: [], limits: { cpu: 95, ram: 90, disk: 90, temp: 85 } },
        { alias: 'web-01', host: '192.0.2.24', state: 'online', mode: 'basic',
          card: { cpu: 71.8, ram: 83, disk: 93, temp: null, load: 3.4, uptime_h: 41.2 },
          alarms: ['disk 93%'], limits: { cpu: 95, ram: 90, disk: 90 } },
        { alias: 'lab-box', host: '192.0.2.11', state: 'unreachable' },
        { alias: 'pi-garage', host: '192.0.2.40', state: 'host_key_unknown' },
        { alias: 'ci-runner', host: '192.0.2.51', state: 'online', mode: 'full',
          card: { cpu: 54, ram: 58 }, alarms: [], limits: { cpu: 95, ram: 90 } },
        { alias: 'media', host: '192.0.2.52', state: 'online', mode: 'full',
          card: { cpu: 22, ram: 52 }, alarms: [], limits: { cpu: 95, ram: 90 } },
      ] }), 30);
      return Promise.resolve({ ok: true });
    },
    fleetStop: () => Promise.resolve({ ok: true }),
    fleetCommand: () => Promise.resolve({ ok: true }),
    fleetAdd: () => Promise.resolve({ ok: true }),
    // demo replies: disk usage
    onDiskUsageProgress: (cb) => { handlers.duProgress = cb; return noop; },
    onDiskUsageDone: (cb) => {
      handlers.duDone = cb;
      // the captured page gets the disks of the demo readings, as the live readings would
      if (((window.location || {}).search || '').includes('page=map')) {
        window.addEventListener('load', () => {
          const fixture = window.RogV25Summary.buildDemoFixture();
          window.RogDiskUsage.setDisks(fixture.snapshots[fixture.snapshots.length - 1].sys.disks);
        });
      }
      return noop;
    },
    diskUsagePickFolder: () => Promise.resolve({ ok: true, path: '/home/demo' }),
    diskUsageCancel: () => Promise.resolve({ ok: true }),
    diskUsageReveal: () => Promise.resolve({ ok: true }),
    diskUsageTrash: () => Promise.resolve({ ok: true }),
    diskUsageCheck: () => Promise.resolve({ ok: true, missing: [] }),
    diskUsageStart: (path) => {
      // the two mounted disks of the demo readings have their own folders
      const G0 = 1073741824;
      const folder = (name, gb, files) => ({ name, kind: 'dir', files, dirs: 0,
        size: gb * G0, mine: gb * G0,
        children: [{ name: 'data.bin', size: gb * G0, mine: gb * G0, kind: 'file' }] });
      const disks = {
        '/home': [1.6, [folder('demo', 288, 140655), folder('flatpak', 96, 210033),
          folder('sysroot', 61, 188410), folder('cache', 44, 88102), folder('Videos', 38, 412),
          folder('Downloads', 37, 1208)]],
        '/mnt/games': [2.2, [folder('SteamLibrary', 512, 61204), folder('Projects', 72, 402118),
          folder('VMs', 58, 96), folder('Music', 38, 5312)]],
      };
      if (disks[path]) {
        const [elapsed, children] = disks[path];
        const sum = (k) => children.reduce((n, c) => n + c[k], 0);
        setTimeout(() => handlers.duDone && handlers.duDone({ id: 1, ok: true, result: {
          root: path, total_bytes: sum('size'), mine_bytes: sum('mine'), files: sum('files'),
          dirs: children.length, elapsed_s: elapsed, partial: false, errors: {}, skipped: {},
          tree: { name: path, kind: 'dir', size: sum('size'), mine: sum('mine'), children,
            files: sum('files'), dirs: children.length },
          top_files: children.slice(0, 4).map((c) => ({ path: path + '/' + c.name + '/data.bin',
            size: c.size, mine: true })),
          extensions: [{ ext: 'bin', bytes: sum('size'), count: children.length }],
        } }), 60);
        return Promise.resolve({ ok: true, id: 1, path });
      }
      const G = 1073741824;
      const file = (name, gb, mine = gb) => ({ name, size: gb * G, mine: mine * G, kind: 'file' });
      const dir = (name, children) => ({
        name, kind: 'dir', children, files: children.length, dirs: 0,
        size: children.reduce((n, c) => n + c.size, 0), mine: children.reduce((n,
          c) => n + c.mine, 0),
      });
      const tree = dir(path, [
        dir('Gaming', [file('world.pak', 58), file('textures.pak', 31), file('voices.pak', 9)]),
        dir('Videos', [file('trip.mkv', 22), file('match.mp4', 14), file('clip.webm', 3)]),
        dir('VirtualMachines', [file('test.qcow2', 40)]),
        dir('Downloads', [file('system.iso', 6), file('photos.zip', 4), file('setup.appimage', 1)]),
        dir('shared', [file('backup.tar', 12, 0)]),
        file('notes.pdf', 1),
      ]);
      const top = (p, gb, mine = true) => ({ path: path + '/' + p, size: gb * G, mine });
      setTimeout(() => handlers.duDone && handlers.duDone({ id: 1, ok: true, result: {
        root: path, total_bytes: tree.size, mine_bytes: tree.mine, files: 48213, dirs: 3911,
          elapsed_s: 8.4,
        partial: false, errors: { permission: 3 }, skipped: {}, tree,
        top_files: [top('Gaming/world.pak', 58), top('VirtualMachines/test.qcow2', 40),
          top('Gaming/textures.pak', 31),
          top('Videos/trip.mkv', 22), top('Videos/match.mp4', 14), top('shared/backup.tar', 12,
            false),
          top('Gaming/voices.pak', 9), top('Downloads/system.iso', 6)],
        extensions: [{ ext: 'pak', bytes: 98 * G, count: 3 }, { ext: 'qcow2', bytes: 40 * G,
          count: 1 },
          { ext: 'mkv', bytes: 22 * G, count: 1 }, { ext: 'mp4', bytes: 14 * G, count: 1 },
          { ext: 'tar', bytes: 12 * G, count: 1 }, { ext: 'iso', bytes: 6 * G, count: 1 }],
      } }), 60);
      return Promise.resolve({ ok: true, id: 1, path });
    },
    // demo replies: dialogs
    // demo replies: memory users
    memoryUsers: (target) => Promise.resolve({
      ok: true, target, state: 'ok', own_only: target === 'integrated', shared: target === 'integrated',
      total_mb: target === 'dedicated' ? 8188 : 32000,
      programs: (target === 'ram'
        ? [['firefox', 14, 3480], ['code', 9, 1720], ['Voidrunner.exe', 1, 1510], ['discord', 6, 820],
          ['plasmashell', 1, 640], ['steam', 4, 520], ['kwin_wayland', 1, 410], ['node', 3, 260],
          ['dolphin', 1, 150], ['pipewire', 2, 96], ['konsole', 1, 62], ['baloo_file', 1, 48]]
        : target === 'dedicated' ? [['Voidrunner.exe', 1, 5240], ['kwin_wayland', 1, 310], ['firefox', 2, 188]]
        : [['kwin_wayland', 1, 420], ['firefox', 3, 260], ['plasmashell', 1, 180], ['discord', 1, 74]])
        .map(([name, count, mb]) => ({ name, count, mb })),
    }),
    getSettings: () => Promise.resolve({
      ok: true, ui_prefs_migrated: true, notifications: true, close_action: 'quit',
      // The theme of the captured URL: without it the saved settings would turn every theme neon.
      appearance: ((theme) => ({ theme, mode: theme === 'light' ? 'light' : 'dark', zoom_level: 0 }))(
        new URLSearchParams(location.search).get('theme') || 'neon'),
      alerts: { cpu_temp_warn: 92, gpu_temp_warn: 83, cpu_power_warn: 120,
        fan_stopped_cpu_temp: 70, cooldown_seconds: 60, throttle_min_ms: 100 },
      temp_colors: { cpu: [60, 75, 88], gpu: [55, 70, 80] },
    }),
    getAutostart: () => Promise.resolve({ ok: true, mode: 'off' }),
    appInfo: () => Promise.resolve({ appVersion: '0.0.0', coreVersion: '0.0.0', repo: '/opt/rog-monitor' }),
    listDisplays: () => Promise.resolve({
      ok: true,
      displays: [{ index: 0, name: 'eDP-1', width: 2560, height: 1600, primary: true }],
      active: 0,
      mode: { session: 'x11', xwayland: false, x11Active: true, compat: false },
      offsetRange: { x: [-2244, 16], y: [-16, 1368] },
      placement: { width: 2560, height: 1600, size: { width: 300, height: 216 },
        base: { x: 2244, y: 16 } },
    }),
    getFpsLogging: () => Promise.resolve({ ok: true, enabled: true, mangohud: true }),
    getGameMode: () =>
      Promise.resolve({ ok: true, enabled: false, mangohud: true, missing: [] }),
    getPowerControl: () => {
      const c = (label, value, min, max, unit, extra) => ({
        value, min, max, default: value, unit, writable: true, label_en: label, ...extra });
      return Promise.resolve({ ok: true, available: true, controls: {
        pl1: c('Sustained limit (PL1)', 80, 45, 140, 'W'),
        pl2: c('Burst limit (PL2)', 120, 60, 175, 'W'),
        dynamic_boost: c('Dynamic Boost', 25, 5, 25, 'W', { writable: false }),
        thermal_target: c('Temperature target', 87, 75, 87, '°C'),
        base_clock_offset: c('GPU base clock offset', 0, -200, 200, 'MHz',
          { abs_min: -500, abs_max: 500 }),
        mem_clock_offset: c('GPU memory clock offset', 0, -500, 1000, 'MHz'),
      } });
    },
    getGamingCap: () => Promise.resolve({ ok: true, rpm: 6000, maxRpm: 6300 }),
    getDeviceDocs: () => {
      const d = (vendor, component_class, models, text, title) => ({
        vendor, component_class, models, safe_range_rules: { text },
        official_docs: [{ title, url: 'https://example.com' }] });
      return Promise.resolve({ ok: true, docs: [
        d('Intel', 'CPU-laptop', ['Core i7-13650HX'],
          'Never set the limits above the maximum turbo power of your processor.',
          'Processor specifications'),
        d('NVIDIA', 'GPU-laptop', ['RTX 4060'],
          'The laptop maker sets the power range of the graphics card.',
          'Graphics specifications'),
        d('ASUS', 'GPU-laptop', ['ROG Strix G16'],
          'Stay within the range that the laptop reports.', 'Laptop manual'),
      ] });
    },
    historyQuery: () => {
      const wave = (base, amp, step) => Array.from({ length: 96 },
        (_, i) => Math.round((base + amp * Math.sin(i / step) + (i % 7)) * 10) / 10);
      const rows = [['cpu_temp', 58, 14, 9], ['gpu_temp', 50, 11, 11], ['cpu_usage', 28, 20, 6],
        ['gpu_util', 24, 18, 13], ['ram_used', 34, 6, 17], ['cpu_power', 34, 18, 8],
        ['gpu_power', 30, 20, 12], ['fan_rpm', 3200, 900, 10]];
      const series = {}, stats = {};
      rows.forEach(([metric, base, amp, step]) => {
        const values = wave(base, amp, step);
        series[metric + '_avg'] = values;
        const sum = values.reduce((a, b) => a + b, 0);
        stats[metric] = { min: Math.min(...values), avg: sum / values.length,
          max: Math.max(...values) };
      });
      // 24 h with fixed times
      const t = Array.from({ length: 96 }, (_, i) => 1760000000 + i * 900);
      const battery = { pct: wave(76, 1.2, 9), watts: wave(8, 2.4, 9) };
      return Promise.resolve({ ok: true, bucket_s: 900, rows: 1440, enabled: true,
        retention_days: 30, t, series, stats, battery });
    },
    setOverlay: () => Promise.resolve({ ok: true }),
    zoom: noop,
    zoomTo: noop,
    overlayFit: noop,
    recordError: noop,
    openExternal: () => Promise.resolve({ ok: false }),
  };
  window.rog = new Proxy(handlers, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && prop.startsWith('on')) return () => noop;
      return () => Promise.resolve({ ok: false, entries: [], items: [], devices: [], rows: [], sessions: [] });
    },
  });
})();
""".strip()


@dataclass(frozen=True)
class Scenario:
    name: str
    page: str
    theme: str
    width: int
    height: int
    fixture: str = "v25-demo"


@dataclass(frozen=True)
class DiffResult:
    passed: bool
    diff_pct: float
    changed_pixels: int
    total_pixels: int
    size_mismatch: bool
    reason: str
    diff_png: bytes | None = None


@dataclass
class RenderOutcome:
    scenario: Scenario
    png_bytes: bytes
    metrics: dict
    extra_errors: list[str]


class EngineUnavailableError(RuntimeError):
    """Raised when the requested rendering engine is unavailable."""


def build_scenarios() -> list[Scenario]:
    """Return the 76 v25 scenarios (24 pages x 3 themes + sum 1920x1080 + extreme)."""
    cases: list[Scenario] = []
    for page in IMPLEMENTED_PAGES:
        for theme in THEMES:
            cases.append(Scenario(f"{page}-{theme}-1366x768", page, theme, 1366, 768))
    for theme in THEMES:
        cases.append(Scenario(f"sum-{theme}-1920x1080", "sum", theme, 1920, 1080))
    cases.append(
        Scenario("sum-neon-extreme-1366x768", "sum", "neon", 1366, 768, fixture="v25-extreme")
    )
    return cases


class _ReadOnlyRendererHandler(SimpleHTTPRequestHandler):
    verbose_logs = False

    def log_message(self, format: str, *args: object) -> None:
        if self.verbose_logs:
            super().log_message(format, *args)

    def _reject(self) -> None:
        self.send_error(405, "Method Not Allowed")

    do_POST = _reject
    do_PUT = _reject
    do_DELETE = _reject
    do_PATCH = _reject


def start_static_server(directory: Path, verbose: bool = False) -> tuple[ThreadingHTTPServer, int, threading.Thread]:
    """Start an ephemeral read-only HTTP server on 127.0.0.1:0."""
    if not directory.is_dir():
        raise FileNotFoundError(f"renderer directory not found: {directory}")

    class _BoundHandler(_ReadOnlyRendererHandler):
        verbose_logs = verbose

    handler = partial(_BoundHandler, directory=str(directory))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = int(server.server_address[1])
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port, thread


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _unfilter_scanlines(raw: bytes, width: int, height: int, bpp: int) -> bytes:
    stride = width * bpp
    expected = height * (stride + 1)
    if len(raw) < expected:
        raise ValueError(f"truncated PNG image data: got {len(raw)} bytes, expected {expected}")
    out = bytearray(height * stride)
    prev = bytearray(stride)
    pos = 0
    for row_idx in range(height):
        flt = raw[pos]
        pos += 1
        row = raw[pos : pos + stride]
        pos += stride
        recon = bytearray(stride)
        if flt == 0:
            recon[:] = row
        elif flt == 1:
            for i in range(stride):
                left = recon[i - bpp] if i >= bpp else 0
                recon[i] = (row[i] + left) & 0xFF
        elif flt == 2:
            for i in range(stride):
                recon[i] = (row[i] + prev[i]) & 0xFF
        elif flt == 3:
            for i in range(stride):
                left = recon[i - bpp] if i >= bpp else 0
                recon[i] = (row[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif flt == 4:
            for i in range(stride):
                left = recon[i - bpp] if i >= bpp else 0
                up = prev[i]
                up_left = prev[i - bpp] if i >= bpp else 0
                recon[i] = (row[i] + _paeth(left, up, up_left)) & 0xFF
        else:
            raise ValueError(f"unsupported PNG filter type: {flt}")
        start = row_idx * stride
        out[start : start + stride] = recon
        prev = recon
    return bytes(out)


def _to_rgba(pixels: bytes, width: int, height: int, color_type: int, plte: bytes, trns: bytes) -> bytes:
    count = width * height
    if color_type == 6:
        return pixels
    out = bytearray(count * 4)
    if color_type == 2:
        for i in range(count):
            si, di = i * 3, i * 4
            out[di] = pixels[si]
            out[di + 1] = pixels[si + 1]
            out[di + 2] = pixels[si + 2]
            out[di + 3] = 255
        return bytes(out)
    if color_type == 0:
        for i in range(count):
            g, di = pixels[i], i * 4
            out[di] = out[di + 1] = out[di + 2] = g
            out[di + 3] = 255
        return bytes(out)
    if color_type == 4:
        for i in range(count):
            si, di = i * 2, i * 4
            g = pixels[si]
            out[di] = out[di + 1] = out[di + 2] = g
            out[di + 3] = pixels[si + 1]
        return bytes(out)
    if color_type == 3:
        if not plte:
            raise ValueError("indexed PNG missing PLTE chunk")
        n_pal = len(plte) // 3
        for i in range(count):
            idx = pixels[i]
            if idx >= n_pal:
                raise ValueError(f"palette index out of range: {idx}")
            pi, di = idx * 3, i * 4
            out[di] = plte[pi]
            out[di + 1] = plte[pi + 1]
            out[di + 2] = plte[pi + 2]
            out[di + 3] = trns[idx] if idx < len(trns) else 255
        return bytes(out)
    raise ValueError(f"unsupported PNG color type: {color_type}")


def decode_png(data: bytes) -> tuple[int, int, bytes]:
    """Decode an 8-bit PNG into ``(width, height, rgba_bytes)``."""
    if not data.startswith(PNG_SIG):
        raise ValueError("invalid PNG signature")
    pos = len(PNG_SIG)
    width = height = bit_depth = color_type = 0
    saw_ihdr = False
    plte = b""
    trns = b""
    idat_parts: list[bytes] = []

    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        chunk_start = pos + 8
        chunk_end = chunk_start + length
        if chunk_end + 4 > len(data):
            raise ValueError("truncated PNG chunk")
        chunk = data[chunk_start:chunk_end]
        pos = chunk_end + 4

        if ctype == b"IHDR":
            if length != 13:
                raise ValueError("invalid IHDR length")
            width, height, bit_depth, color_type, comp, flt, interlace = struct.unpack(">IIBBBBB", chunk)
            if width <= 0 or height <= 0:
                raise ValueError("invalid PNG dimensions")
            if bit_depth != 8:
                raise ValueError(f"unsupported PNG bit depth: {bit_depth}")
            if comp != 0 or flt != 0 or interlace != 0:
                raise ValueError("unsupported PNG compression/filter/interlace mode")
            saw_ihdr = True
        elif ctype == b"PLTE":
            plte = chunk
        elif ctype == b"tRNS":
            trns = chunk
        elif ctype == b"IDAT":
            idat_parts.append(chunk)
        elif ctype == b"IEND":
            break

    if not saw_ihdr or not idat_parts:
        raise ValueError("incomplete PNG (missing IHDR or IDAT)")

    bpp_map = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    if color_type not in bpp_map:
        raise ValueError(f"unsupported PNG color type: {color_type}")
    raw = zlib.decompress(b"".join(idat_parts))
    unfiltered = _unfilter_scanlines(raw, width, height, bpp_map[color_type])
    rgba = _to_rgba(unfiltered, width, height, color_type, plte, trns)
    return width, height, rgba


def _png_chunk(ctype: bytes, payload: bytes) -> bytes:
    crc = zlib.crc32(ctype)
    crc = zlib.crc32(payload, crc) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + ctype + payload + struct.pack(">I", crc)


def encode_rgba_png(width: int, height: int, rgba: bytes) -> bytes:
    """Encode flat RGBA bytes into a valid 8-bit PNG."""
    stride = width * 4
    if len(rgba) != height * stride:
        raise ValueError("RGBA buffer length mismatch")
    rows = bytearray(height * (stride + 1))
    for y in range(height):
        src = y * stride
        dst = y * (stride + 1)
        rows[dst] = 0
        rows[dst + 1 : dst + 1 + stride] = rgba[src : src + stride]
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=6)
    return PNG_SIG + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def diff_png_bytes(
    candidate_png: bytes,
    baseline_png: bytes,
    threshold_pct: float = 1.0,
    channel_tolerance: int = 3,
    write_diff: bool = False,
) -> DiffResult:
    """Compare two PNGs pixel-by-pixel with per-channel tolerance."""
    cw, ch, crgba = decode_png(candidate_png)
    bw, bh, brgba = decode_png(baseline_png)
    if (cw, ch) != (bw, bh):
        return DiffResult(
            passed=False,
            diff_pct=100.0,
            changed_pixels=cw * ch,
            total_pixels=max(cw * ch, bw * bh),
            size_mismatch=True,
            reason=f"size mismatch: candidate {cw}x{ch} != baseline {bw}x{bh}",
        )

    total_pixels = cw * ch
    if crgba == brgba:
        return DiffResult(True, 0.0, 0, total_pixels, False, "exact match")

    changed = 0
    tol = channel_tolerance
    diff_buf = bytearray(len(crgba)) if write_diff else None

    for i in range(0, len(crgba), 4):
        dr = abs(crgba[i] - brgba[i])
        dg = abs(crgba[i + 1] - brgba[i + 1])
        db = abs(crgba[i + 2] - brgba[i + 2])
        da = abs(crgba[i + 3] - brgba[i + 3])
        is_diff = dr > tol or dg > tol or db > tol or da > tol
        if is_diff:
            changed += 1
        if diff_buf is not None:
            if is_diff:
                diff_buf[i] = 255
                diff_buf[i + 1] = 0
                diff_buf[i + 2] = 128
                diff_buf[i + 3] = 255
            else:
                diff_buf[i] = crgba[i] // 3
                diff_buf[i + 1] = crgba[i + 1] // 3
                diff_buf[i + 2] = crgba[i + 2] // 3
                diff_buf[i + 3] = 255

    diff_pct = (changed / total_pixels) * 100.0 if total_pixels else 0.0
    passed = diff_pct <= threshold_pct
    reason = "ok" if passed else f"diff {diff_pct:.3f}% > threshold {threshold_pct:.3f}%"
    diff_png = encode_rgba_png(cw, ch, bytes(diff_buf)) if (diff_buf is not None and changed > 0) else None
    return DiffResult(passed, diff_pct, changed, total_pixels, False, reason, diff_png)


_LAYOUT_PROBE_BODY_JS = """
const main = document.getElementById('v25-main');
const pageEl = document.getElementById('page-' + pageId) || document.querySelector('.v25-page');
const isVisible = (el) => {
  if (!el || el.hidden || el.classList.contains('hidden')) return false;
  const st = getComputedStyle(el);
  return (
    st.display !== 'none'
    && st.visibility !== 'hidden'
    && el.getBoundingClientRect().height > 0
  );
};
const metricSelectors = [
  '.v25-sum-fan-pct',
  '.v25-sum-fan-rpm',
  '.v25-sum-sval',
  '.v25-sum-tempwrap',
  '.v25-sum-batpct',
  '.v25-sum-hval',
];
const wrappedMetrics = [];
const range = document.createRange();
for (const sel of metricSelectors) {
  for (const el of document.querySelectorAll(sel)) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    let wrapped = false;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      if (rects.length > 1) {
        const firstTop = rects[0].top;
        if (rects.some((r) => Math.abs(r.top - firstTop) > 4)) {
          wrapped = true;
          break;
        }
      }
    }
    if (!wrapped && sel === '.v25-sum-tempwrap') {
      const tempEl = el.querySelector('.v25-sum-temp');
      const unitEl = el.querySelector('.v25-sum-unit');
      if (tempEl && unitEl && (unitEl.textContent || '').trim()) {
        const tRect = tempEl.getBoundingClientRect();
        const uRect = unitEl.getBoundingClientRect();
        if (uRect.top >= tRect.bottom - 2) wrapped = true;
      }
    } else if (!wrapped) {
      const st = getComputedStyle(el);
      const lh = parseFloat(st.lineHeight) || (parseFloat(st.fontSize) * 1.3);
      if (lh > 0 && rect.height > lh * 1.45) wrapped = true;
    }
    if (wrapped) wrappedMetrics.push(`${sel}: ${(el.textContent || '').trim()}`);
  }
}
const horizontalOverflows = [];
for (const card of document.querySelectorAll('.v25-sum-card, .v25-card')) {
  if (!isVisible(card)) continue;
  if (card.scrollWidth > card.clientWidth + 1) {
    const h = card.querySelector('h2, h3, .v25-ch');
    const title = ((h && h.textContent) || 'card').trim();
    horizontalOverflows.push(`${title} (${card.scrollWidth} > ${card.clientWidth})`);
  }
}
// empty space left under the last thing drawn, when the page scrolls
let blankTail = 0;
if (main && main.scrollHeight > main.clientHeight) {
  const top = main.getBoundingClientRect().top - main.scrollTop;
  let bottom = 0;
  for (const el of main.querySelectorAll('svg, canvas, img, input, button, select, p, span, td, li, b, h2, h3, dt, dd, label')) {
    if (isVisible(el)) bottom = Math.max(bottom, el.getBoundingClientRect().bottom - top);
  }
  blankTail = Math.round(main.scrollHeight - bottom);
}
const svgs = document.querySelectorAll('#page-sum .v25-svg, #page-sum .v25-graph-box svg');
const credCards = Array.from(document.querySelectorAll('#page-cred .v25-card'))
  .filter((card) => Boolean(card.querySelector('a[href^="https://"]')));
return JSON.stringify({
  has_v25_main: Boolean(main),
  main_scroll_height: main ? main.scrollHeight : 0,
  main_client_height: main ? main.clientHeight : 0,
  doc_scroll_height: document.documentElement ? document.documentElement.scrollHeight : 0,
  inner_height: window.innerHeight || 0,
  blank_tail: blankTail,
  page_active: isVisible(pageEl),
  page_text_len: pageEl ? (pageEl.textContent || '').trim().length : 0,
  svg_chart_count: svgs.length,
  cred_link_cards: credCards.length,
  wrapped_metrics: wrappedMetrics,
  horizontal_overflows: horizontalOverflows,
  errors: Array.isArray(window.__v25Errors) ? window.__v25Errors : [],
});
""".strip()


def build_dom_probe_js(page: str, settle_ms: int = 250) -> str:
    """Return async JS snippet that waits for fonts + settle and inspects DOM metrics."""
    page_json = json.dumps(page)
    return (
        "(async () => {\n"
        "  if (document.fonts && document.fonts.ready) { await document.fonts.ready; }\n"
        f"  await new Promise((r) => setTimeout(r, {int(settle_ms)}));\n"
        f"  const pageId = {page_json};\n"
        f"{_LAYOUT_PROBE_BODY_JS}\n"
        "})()"
    )


def evaluate_dom_assertions(
    scenario: Scenario,
    metrics: dict,
    extra_errors: list[str] | None = None,
) -> tuple[bool, list[str]]:
    """Validate zero-scroll, console/page errors, and page-specific DOM invariants."""
    reasons: list[str] = []
    all_errors = list(metrics.get("errors") or []) + list(extra_errors or [])
    if all_errors:
        reasons.append(f"console/page errors ({len(all_errors)}): {all_errors[0]}")

    if not metrics.get("has_v25_main"):
        reasons.append("missing #v25-main")
    elif scenario.page in ZERO_SCROLL_PAGES:
        m_scroll = int(metrics.get("main_scroll_height") or 0)
        m_client = int(metrics.get("main_client_height") or 0)
        if m_client <= 0 or m_scroll > m_client:
            reasons.append(f"#v25-main vertical overflow ({m_scroll} > {m_client})")

    d_scroll = int(metrics.get("doc_scroll_height") or 0)
    inner_h = int(metrics.get("inner_height") or 0)
    if inner_h <= 0 or d_scroll > inner_h:
        reasons.append(f"document vertical overflow ({d_scroll} > {inner_h})")

    tail = int(metrics.get("blank_tail") or 0)
    if tail > MAX_BLANK_TAIL:
        reasons.append(f"#v25-main scrolls {tail} px past its content")

    if not metrics.get("page_active") or int(metrics.get("page_text_len") or 0) <= 0:
        reasons.append(f"inactive or empty #page-{scenario.page}")

    if scenario.page == "sum" and int(metrics.get("svg_chart_count") or 0) < 1:
        reasons.append("missing SVG charts on sum page")
    if scenario.page == "cred" and int(metrics.get("cred_link_cards") or 0) != 4:
        reasons.append(f"expected 4 link cards on cred page, got {metrics.get('cred_link_cards', 0)}")

    wrapped = list(metrics.get("wrapped_metrics") or [])
    if wrapped:
        reasons.append(f"wrapped metrics ({len(wrapped)}): {wrapped[0]}")

    h_overflows = list(metrics.get("horizontal_overflows") or [])
    if h_overflows:
        reasons.append(f"horizontal overflow ({len(h_overflows)}): {h_overflows[0]}")

    return len(reasons) == 0, reasons


def find_chromium_binary(explicit_bin: str | None = None) -> Path | None:
    """Locate a headless Chromium binary from CLI, env, Playwright cache, or PATH."""
    raw = explicit_bin or os.environ.get("ROG_CHROME_BIN")
    if raw:
        candidate = Path(raw).expanduser()
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
        resolved = shutil.which(raw)
        return Path(resolved) if resolved else None

    pw_root = Path.home() / ".cache" / "ms-playwright"
    if pw_root.is_dir():
        patterns = (
            "chromium_headless_shell*/chrome-headless-shell*/chrome-headless-shell",
            "chromium_headless_shell*/chrome-headless-shell",
            "chromium*/chrome-linux*/chrome",
        )
        for pat in patterns:
            matches = sorted(pw_root.glob(pat), reverse=True)
            for m in matches:
                if m.is_file() and os.access(m, os.X_OK):
                    return m

    for name in ("google-chrome", "chromium", "chromium-browser", "chrome"):
        found = shutil.which(name)
        if found:
            return Path(found)
    return None


class _CdpClient:
    """Minimal stdlib RFC-6455 WebSocket client for Chrome DevTools Protocol."""

    def __init__(self, ws_url: str, timeout: float = 20.0) -> None:
        m = re.match(r"^ws://([^/:]+):(\d+)(/.*)$", ws_url)
        if not m:
            raise ValueError(f"unsupported CDP WebSocket URL: {ws_url}")
        host, port_s, path = m.group(1), m.group(2), m.group(3)
        self._sock = socket.create_connection((host, int(port_s)), timeout=timeout)
        self._sock.settimeout(timeout)
        self._buf = bytearray()
        self._next_id = 1
        self.events: list[dict] = []
        self._handshake(host, port_s, path)

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buf) < n:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise ConnectionError("CDP WebSocket closed unexpectedly")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _handshake(self, host: str, port: str, path: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode("ascii")
        self._sock.sendall(req)
        while b"\r\n\r\n" not in self._buf:
            chunk = self._sock.recv(4096)
            if not chunk:
                raise ConnectionError("WebSocket handshake failed")
            self._buf.extend(chunk)
        idx = self._buf.index(b"\r\n\r\n") + 4
        header = bytes(self._buf[:idx]).decode("latin-1")
        del self._buf[:idx]
        if "101" not in header.splitlines()[0]:
            raise ConnectionError(f"unexpected WebSocket upgrade response: {header.splitlines()[0]}")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        if expected not in header:
            raise ConnectionError("invalid Sec-WebSocket-Accept header")

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        header = bytearray([0x80 | opcode])
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack(">H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack(">Q", length))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self._sock.sendall(bytes(header) + masked)

    def _recv_message(self) -> str:
        fragments: list[bytes] = []
        while True:
            b1, b2 = self._recv_exact(2)
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack(">H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", self._recv_exact(8))[0]
            mask = self._recv_exact(4) if masked else b""
            payload = self._recv_exact(length)
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if opcode == 0x8:
                raise ConnectionError("CDP WebSocket closed by browser")
            if opcode == 0x9:
                self._send_frame(0xA, payload)
                continue
            if opcode in (0x1, 0x0):
                fragments.append(payload)
                if fin:
                    return b"".join(fragments).decode("utf-8")

    def call(self, method: str, params: dict | None = None, deadline_s: float = 20.0) -> dict:
        msg_id = self._next_id
        self._next_id += 1
        self._send_frame(0x1, json.dumps({"id": msg_id, "method": method, "params": params or {}}).encode("utf-8"))
        end = time.monotonic() + deadline_s
        while time.monotonic() < end:
            msg = json.loads(self._recv_message())
            if msg.get("id") == msg_id:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method} failed: {msg['error']}")
                return msg.get("result", {})
            self.events.append(msg)
        raise TimeoutError(f"CDP {method} timed out")

    def wait_event(self, method: str, deadline_s: float = 15.0) -> dict:
        for i, ev in enumerate(self.events):
            if ev.get("method") == method:
                return self.events.pop(i)
        end = time.monotonic() + deadline_s
        while time.monotonic() < end:
            msg = json.loads(self._recv_message())
            if msg.get("method") == method:
                return msg
            self.events.append(msg)
        raise TimeoutError(f"timed out waiting for CDP event {method}")

    def drain_errors(self) -> list[str]:
        errs: list[str] = []
        for ev in self.events:
            m = ev.get("method")
            p = ev.get("params") or {}
            if m == "Runtime.exceptionThrown":
                det = p.get("exceptionDetails") or {}
                ex = det.get("exception") or {}
                errs.append(str(ex.get("description") or det.get("text") or "Runtime.exceptionThrown"))
            elif m == "Runtime.consoleAPICalled" and p.get("type") == "error":
                txt = " ".join(str(a.get("value") or a.get("description") or "") for a in p.get("args") or [])
                errs.append(txt or "console.error")
            elif m == "Log.entryAdded" and (p.get("entry") or {}).get("level") == "error":
                errs.append(str((p.get("entry") or {}).get("text") or "Log.entryAdded error"))
        self.events.clear()
        return errs

    def close(self) -> None:
        try:
            self._send_frame(0x8, b"")
        except OSError:
            pass
        try:
            self._sock.close()
        except OSError:
            pass


def _wait_for_cdp_port(user_data_dir: Path, stderr_lines: list[str], proc: subprocess.Popen, timeout: float = 15.0) -> int:
    active_port = user_data_dir / "DevToolsActivePort"
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if proc.poll() is not None:
            raise RuntimeError(f"Chromium exited early (rc={proc.returncode}): {''.join(stderr_lines[-10:])}")
        if active_port.is_file():
            lines = active_port.read_text(encoding="utf-8", errors="ignore").splitlines()
            if lines and lines[0].strip().isdigit():
                return int(lines[0].strip())
        for line in list(stderr_lines):
            m = re.search(r"DevTools listening on ws://127\.0\.0\.1:(\d+)/", line)
            if m:
                return int(m.group(1))
        time.sleep(0.05)
    raise TimeoutError("timed out waiting for Chromium DevTools port")


def _wait_for_page_ws(port: int, timeout: float = 10.0) -> str:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2.0) as resp:
                targets = json.loads(resp.read().decode("utf-8"))
            for t in targets:
                if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                    return str(t["webSocketDebuggerUrl"])
        except Exception:
            pass
        time.sleep(0.05)
    raise TimeoutError("timed out waiting for Chromium page target")


def run_chromium(
    scenarios: list[Scenario],
    base_url: str,
    chrome_bin: Path,
    verbose: bool = False,
) -> list[RenderOutcome]:
    """Render all scenarios in a single headless Chromium session via CDP."""
    outcomes: list[RenderOutcome] = []
    with tempfile.TemporaryDirectory(prefix="rog-vr-chrome-") as tmp_dir:
        tmp_path = Path(tmp_dir)
        user_data = tmp_path / "profile"
        home_dir = tmp_path / "home"
        user_data.mkdir()
        home_dir.mkdir()
        cmd = [
            str(chrome_bin),
            "--headless",
            "--remote-debugging-port=0",
            f"--user-data-dir={user_data}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
            "--window-size=1920,1080",
        ]
        if os.environ.get("CI"):
            cmd.append("--no-sandbox")
        cmd.append("about:blank")

        env = os.environ.copy()
        env["HOME"] = str(home_dir)
        env["XDG_CONFIG_HOME"] = str(home_dir / ".config")
        env["XDG_DATA_HOME"] = str(home_dir / ".local" / "share")

        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        stderr_lines: list[str] = []

        def _read_stderr() -> None:
            assert proc.stderr is not None
            for line in proc.stderr:
                stderr_lines.append(line)
                if verbose:
                    sys.stderr.write(f"[chrome] {line}")

        threading.Thread(target=_read_stderr, daemon=True).start()
        client: _CdpClient | None = None
        try:
            port = _wait_for_cdp_port(user_data, stderr_lines, proc)
            ws_url = _wait_for_page_ws(port)
            client = _CdpClient(ws_url)
            client.call("Page.enable")
            client.call("Runtime.enable")
            client.call("Log.enable")
            client.call("Page.addScriptToEvaluateOnNewDocument", {"source": PRELOAD_STUB_JS})

            for sc in scenarios:
                client.events.clear()
                client.call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": sc.width, "height": sc.height, "deviceScaleFactor": 1, "mobile": False},
                )
                url = f"{base_url}/?fixture={sc.fixture}&theme={sc.theme}&page={sc.page}"
                client.call("Page.navigate", {"url": url})
                client.wait_event("Page.loadEventFired", deadline_s=15.0)
                eval_res = client.call(
                    "Runtime.evaluate",
                    {
                        "expression": build_dom_probe_js(sc.page),
                        "awaitPromise": True,
                        "returnByValue": True,
                    },
                )
                if eval_res.get("exceptionDetails"):
                    raise RuntimeError(f"DOM probe threw: {eval_res['exceptionDetails']}")
                metrics = json.loads(eval_res["result"]["value"])
                shot = client.call("Page.captureScreenshot", {"format": "png", "fromSurface": True})
                png_bytes = base64.b64decode(shot["data"])
                extra_errs = client.drain_errors()
                outcomes.append(RenderOutcome(sc, png_bytes, metrics, extra_errs))
        finally:
            if client is not None:
                client.close()
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3)
    return outcomes


def _import_webkitgtk():
    if os.environ.get("DISPLAY"):
        os.environ.setdefault("GDK_BACKEND", "x11")
    os.environ.setdefault("GDK_SCALE", "1")
    os.environ.setdefault("GDK_DPI_SCALE", "1")
    os.environ.setdefault("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
    os.environ.setdefault("WEBKIT_DISABLE_DMABUF_RENDERER", "1")
    try:
        try:
            import gi
        except ImportError:
            dist_pkgs = "/usr/lib/python3/dist-packages"
            if os.path.isdir(dist_pkgs) and dist_pkgs not in sys.path:
                sys.path.append(dist_pkgs)
            import gi
        try:
            gi.require_version("WebKit2", "4.1")
        except ValueError:
            gi.require_version("WebKit2", "4.0")
        gi.require_version("Gtk", "3.0")
        from gi.repository import GLib, Gtk, WebKit2
        import cairo
    except Exception as exc:
        raise EngineUnavailableError(f"WebKitGTK unavailable: {exc}") from exc

    if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        raise EngineUnavailableError("WebKitGTK requires DISPLAY or WAYLAND_DISPLAY (run under xvfb-run)")
    ok, _ = Gtk.init_check([])
    if not ok:
        raise EngineUnavailableError("Gtk.init_check failed: no usable display")
    gtk_settings = Gtk.Settings.get_default()
    if gtk_settings is not None:
        gtk_settings.set_property("gtk-xft-dpi", 96 * 1024)
    return GLib, Gtk, WebKit2, cairo


def run_webkitgtk(scenarios: list[Scenario], base_url: str, verbose: bool = False) -> list[RenderOutcome]:
    """Render all scenarios using offscreen WebKitGTK."""
    GLib, Gtk, WebKit2, cairo = _import_webkitgtk()
    ucm = WebKit2.UserContentManager()
    ucm.add_script(
        WebKit2.UserScript(
            PRELOAD_STUB_JS,
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START,
            None,
            None,
        )
    )
    settings = WebKit2.Settings()
    settings.set_enable_javascript(True)
    if hasattr(WebKit2, "HardwareAccelerationPolicy") and hasattr(settings, "set_hardware_acceleration_policy"):
        settings.set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
    webview = WebKit2.WebView.new_with_user_content_manager(ucm)
    webview.set_settings(settings)
    webview.set_zoom_level(1.0)
    win = Gtk.OffscreenWindow()
    win.add(webview)
    win.show_all()

    outcomes: list[RenderOutcome] = []
    try:
        for sc in scenarios:
            win.resize(sc.width, sc.height)
            webview.set_size_request(sc.width, sc.height)
            while Gtk.events_pending():
                Gtk.main_iteration()

            loop = GLib.MainLoop()
            state: dict[str, object] = {}

            def _on_snapshot(view, res, _data=None):
                try:
                    surface = view.get_snapshot_finish(res)
                    buf = io.BytesIO()
                    surface.write_to_png(buf)
                    state["png"] = buf.getvalue()
                except Exception as exc:
                    state["error"] = exc
                loop.quit()

            def _on_eval(view, res, _data=None):
                try:
                    if hasattr(view, "evaluate_javascript_finish"):
                        val = view.evaluate_javascript_finish(res)
                        raw_json = val.to_string()
                    else:
                        js_res = view.run_javascript_finish(res)
                        raw_json = js_res.get_js_value().to_string()
                    state["metrics"] = json.loads(raw_json)
                    view.get_snapshot(
                        WebKit2.SnapshotRegion.VISIBLE,
                        WebKit2.SnapshotOptions.NONE,
                        None,
                        _on_snapshot,
                    )
                except Exception as exc:
                    state["error"] = exc
                    loop.quit()

            def _after_settle():
                probe_sync = (
                    f"(() => {{ const pageId = {json.dumps(sc.page)};\n"
                    f"{_LAYOUT_PROBE_BODY_JS}\n"
                    "})()"
                )
                if hasattr(webview, "evaluate_javascript"):
                    webview.evaluate_javascript(probe_sync, -1, None, None, None, _on_eval)
                else:
                    webview.run_javascript(probe_sync, None, _on_eval)
                return False

            def _on_load_changed(_view, load_event):
                if load_event == WebKit2.LoadEvent.FINISHED:
                    GLib.timeout_add(300, _after_settle)

            def _on_timeout():
                state["error"] = TimeoutError(f"WebKitGTK timed out on {sc.name}")
                loop.quit()
                return False

            hid = webview.connect("load-changed", _on_load_changed)
            tid = GLib.timeout_add_seconds(20, _on_timeout)
            try:
                url = f"{base_url}/?fixture={sc.fixture}&theme={sc.theme}&page={sc.page}"
                if verbose:
                    sys.stderr.write(f"[webkitgtk] loading {url} ({sc.width}x{sc.height})\n")
                webview.load_uri(url)
                loop.run()
            finally:
                webview.disconnect(hid)
                GLib.source_remove(tid)

            if "error" in state:
                raise RuntimeError(str(state["error"]))
            outcomes.append(
                RenderOutcome(
                    sc,
                    bytes(state["png"]),  # type: ignore[arg-type]
                    dict(state["metrics"]),  # type: ignore[arg-type]
                    [],
                )
            )
    finally:
        win.destroy()
    return outcomes


def process_outcomes(
    outcomes: list[RenderOutcome],
    engine_name: str,
    baseline_dir: Path,
    out_dir: Path | None,
    update_baselines: bool,
    allow_missing_baselines: bool,
    threshold_pct: float,
    write_diffs: bool,
) -> tuple[bool, list[dict]]:
    """Persist outputs, run DOM + pixel comparisons, and build summary rows."""
    if update_baselines:
        baseline_dir.mkdir(parents=True, exist_ok=True)
    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)

    all_ok = True
    rows: list[dict] = []

    for item in outcomes:
        sc = item.scenario
        dom_ok, dom_reasons = evaluate_dom_assertions(sc, item.metrics, item.extra_errors)
        if out_dir is not None:
            (out_dir / f"{sc.name}.png").write_bytes(item.png_bytes)
        if update_baselines:
            (baseline_dir / f"{sc.name}.png").write_bytes(item.png_bytes)

        diff_str = "-"
        status = "PASS"
        detail = ""

        if not dom_ok:
            all_ok = False
            status = "DOM_FAIL"
            detail = "; ".join(dom_reasons)
        elif update_baselines:
            status = "UPDATED"
        else:
            bpath = baseline_dir / f"{sc.name}.png"
            if not bpath.is_file():
                if allow_missing_baselines:
                    status = "BASELINE_MISSING"
                else:
                    all_ok = False
                    status = "BASELINE_MISSING"
                    detail = f"missing {bpath}"
            else:
                res = diff_png_bytes(
                    item.png_bytes,
                    bpath.read_bytes(),
                    threshold_pct=threshold_pct,
                    write_diff=write_diffs and out_dir is not None,
                )
                diff_str = f"{res.diff_pct:.3f}%"
                if not res.passed:
                    all_ok = False
                    status = "DIFF_FAIL"
                    detail = res.reason
                    if write_diffs and out_dir is not None and res.diff_png is not None:
                        (out_dir / f"{sc.name}.diff.png").write_bytes(res.diff_png)

        rows.append(
            {
                "name": sc.name,
                "engine": engine_name,
                "scroll_ok": "OK" if dom_ok else "FAIL",
                "diff_pct": diff_str,
                "status": status,
                "detail": detail,
            }
        )
    return all_ok, rows


def print_summary_table(rows: list[dict]) -> None:
    print(f"{'name':<28} {'engine':<10} {'scroll_ok':<10} {'diff_pct':<10} {'status'}")
    print("-" * 78)
    for r in rows:
        extra = f" ({r['detail']})" if r["detail"] else ""
        print(
            f"{r['name']:<28} {r['engine']:<10} {r['scroll_ok']:<10}"
            f" {r['diff_pct']:<10} {r['status']}{extra}"
        )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Headless visual regression harness for v25 UI.")
    parser.add_argument("--engine", choices=("auto", "chromium", "webkitgtk"), default="auto")
    parser.add_argument("--chrome-bin", default=None, help="Explicit path to Chromium/headless-shell binary")
    parser.add_argument("--out", type=Path, default=None, help="Output directory for rendered PNGs")
    parser.add_argument("--baseline-dir", type=Path, default=None, help="Directory holding baseline PNGs")
    parser.add_argument("--update-baselines", action="store_true", help="Write rendered PNGs to baseline-dir")
    parser.add_argument("--compare", action="store_true", help="Compare against baselines (default)")
    parser.add_argument("--allow-missing-baselines", action="store_true", help="Warn instead of failing on missing baselines")
    parser.add_argument("--threshold", type=float, default=1.0, help="Max allowed pixel diff percentage (default: 1.0)")
    parser.add_argument("--write-diffs", action="store_true", help="Write *.diff.png into --out on mismatch")
    parser.add_argument("--verbose", action="store_true", help="Enable HTTP and browser verbose logging")
    return parser.parse_args(argv)


def _select_engine(args: argparse.Namespace) -> tuple[str, Path | None]:
    if args.engine == "chromium":
        chrome = find_chromium_binary(args.chrome_bin)
        if chrome is None:
            raise EngineUnavailableError("Chromium binary not found (set --chrome-bin or ROG_CHROME_BIN)")
        return "chromium", chrome
    if args.engine == "webkitgtk":
        _import_webkitgtk()
        return "webkitgtk", None
    chrome = find_chromium_binary(args.chrome_bin)
    if chrome is not None:
        return "chromium", chrome
    try:
        _import_webkitgtk()
        return "webkitgtk", None
    except EngineUnavailableError as exc:
        raise EngineUnavailableError(f"no headless engine available (Chromium not found; {exc})") from exc


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        engine_name, chrome_bin = _select_engine(args)
    except EngineUnavailableError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    baseline_dir = args.baseline_dir or (DEFAULT_BASELINE_ROOT / engine_name)
    scenarios = build_scenarios()
    server, port, _thread = start_static_server(RENDERER_DIR, verbose=args.verbose)
    base_url = f"http://127.0.0.1:{port}"
    try:
        if engine_name == "chromium":
            assert chrome_bin is not None
            outcomes = run_chromium(scenarios, base_url, chrome_bin, verbose=args.verbose)
        else:
            outcomes = run_webkitgtk(scenarios, base_url, verbose=args.verbose)
    finally:
        server.shutdown()
        server.server_close()

    all_ok, rows = process_outcomes(
        outcomes=outcomes,
        engine_name=engine_name,
        baseline_dir=baseline_dir,
        out_dir=args.out,
        update_baselines=args.update_baselines,
        allow_missing_baselines=args.allow_missing_baselines,
        threshold_pct=args.threshold,
        write_diffs=args.write_diffs,
    )
    print_summary_table(rows)
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
