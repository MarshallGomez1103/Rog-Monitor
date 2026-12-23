/*
 * v25 Shell: topbar, collapsible sidebar with live thumbnail slots,
 * hash/query router, overflow popover, and keyboard/screen-reader a11y.
 * Classic IIFE exposing window.RogV25Shell and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const STORAGE_SIDEBAR_KEY = 'v25SidebarOpen';
  const THEME_CYCLE = ['neon', 'dark', 'light'];

  const V25_GROUPS = [
    { id: 'overview', labelKey: 'v25.group.overview', label: { en: 'Overview', es: 'Vista general' } },
    { id: 'performance', labelKey: 'v25.group.performance', label: { en: 'Performance', es: 'Rendimiento' } },
    { id: 'network', labelKey: 'v25.group.network', label: { en: 'Network', es: 'Red' } },
    { id: 'cooling', labelKey: 'v25.group.cooling', label: { en: 'Cooling & Power', es: 'Refrigeración y energía' } },
    { id: 'system', labelKey: 'v25.group.system', label: { en: 'System', es: 'Sistema' } },
    { id: 'tools', labelKey: 'v25.group.tools', label: { en: 'Tools', es: 'Herramientas' } },
    { id: 'about', labelKey: 'v25.group.about', label: { en: 'About', es: 'Acerca de' } },
  ];

  const V25_PAGES = [
    { id: 'sum', group: 'overview', icon: 'sum', resource: null, optional: false, titleKey: 'v25.page.sum', title: { en: 'Summary', es: 'Resumen' }, sub: { en: 'Overview', es: 'Vista general' } },
    { id: 'cpu', group: 'performance', icon: 'cpu', resource: 'cpu', optional: false, titleKey: 'v25.page.cpu', title: { en: 'CPU', es: 'CPU' }, sub: { en: 'Processor', es: 'Procesador' } },
    { id: 'mem', group: 'performance', icon: 'mem', resource: 'mem', optional: false, titleKey: 'v25.page.mem', title: { en: 'Memory', es: 'Memoria' }, sub: { en: 'RAM & Swap', es: 'RAM y swap' } },
    { id: 'g0', group: 'performance', icon: 'gpu', resource: 'gpu', optional: false, titleKey: 'v25.page.g0', title: { en: 'GPU 0', es: 'GPU 0' }, sub: { en: 'Integrated', es: 'Integrada' } },
    { id: 'g1', group: 'performance', icon: 'gpu', resource: 'gpu', optional: true, titleKey: 'v25.page.g1', title: { en: 'GPU 1', es: 'GPU 1' }, sub: { en: 'Dedicated', es: 'Dedicada' } },
    { id: 'd0', group: 'performance', icon: 'disk', resource: 'disk', optional: false, titleKey: 'v25.page.d0', title: { en: 'Disk 0', es: 'Disco 0' }, sub: { en: 'Primary storage', es: 'Almacenamiento' } },
    { id: 'd1', group: 'performance', icon: 'disk', resource: 'disk', optional: true, titleKey: 'v25.page.d1', title: { en: 'Disk 1', es: 'Disco 1' }, sub: { en: 'Secondary storage', es: 'Segundo disco' } },
    { id: 'wifi', group: 'network', icon: 'wifi', resource: 'net', optional: false, titleKey: 'v25.page.wifi', title: { en: 'Wi-Fi', es: 'Wi-Fi' }, sub: { en: 'wlan0', es: 'wlan0' } },
    { id: 'eth', group: 'network', icon: 'eth', resource: 'net', optional: false, titleKey: 'v25.page.eth', title: { en: 'Ethernet', es: 'Ethernet' }, sub: { en: 'enp4s0', es: 'enp4s0' } },
    { id: 'ts', group: 'network', icon: 'vpn', resource: 'net', optional: false, titleKey: 'v25.page.ts', title: { en: 'Tailscale', es: 'Tailscale' }, sub: { en: 'tailscale0', es: 'tailscale0' } },
    { id: 'wg', group: 'network', icon: 'vpn', resource: 'net', optional: false, titleKey: 'v25.page.wg', title: { en: 'WireGuard', es: 'WireGuard' }, sub: { en: 'wg0', es: 'wg0' } },
    { id: 'fan1', group: 'cooling', icon: 'fan', resource: 'fan', optional: false, titleKey: 'v25.page.fan1', title: { en: 'CPU Fan', es: 'Ventilador CPU' }, sub: { en: '', es: '' } },
    { id: 'fan2', group: 'cooling', icon: 'fan', resource: 'fan', optional: false, titleKey: 'v25.page.fan2', title: { en: 'GPU Fan', es: 'Ventilador GPU' }, sub: { en: '', es: '' } },
    { id: 'fan3', group: 'cooling', icon: 'fan', resource: 'fan', optional: true, titleKey: 'v25.page.fan3', title: { en: 'Mid Fan', es: 'Ventilador medio' }, sub: { en: '', es: '' } },
    { id: 'thermal', group: 'cooling', icon: 'tmp', resource: 'tmp', optional: false, titleKey: 'v25.page.thermal', title: { en: 'Thermal', es: 'Térmico' }, sub: { en: 'Sensors', es: 'Sensores' } },
    { id: 'bat', group: 'cooling', icon: 'bat', resource: 'bat', optional: true, titleKey: 'v25.page.bat', title: { en: 'Battery', es: 'Batería' }, sub: { en: '', es: '' } },
    { id: 'energy', group: 'cooling', icon: 'pow', resource: null, optional: false, titleKey: 'v25.page.energy', title: { en: 'Power', es: 'Energía' }, sub: { en: '', es: '' } },
    { id: 'procs', group: 'system', icon: 'proc', resource: null, optional: false, titleKey: 'v25.page.procs', title: { en: 'Processes', es: 'Procesos' }, sub: { en: '', es: '' } },
    { id: 'svc', group: 'system', icon: 'svc', resource: null, optional: false, titleKey: 'v25.page.svc', title: { en: 'Startup & Services', es: 'Inicio y servicios' }, sub: { en: 'systemd', es: 'systemd' } },
    { id: 'info', group: 'system', icon: 'info', resource: null, optional: false, titleKey: 'v25.page.info', title: { en: 'System Info', es: 'Información' }, sub: { en: 'Hardware & OS', es: 'Equipo y sistema' } },
    { id: 'map', group: 'tools', icon: 'map', resource: null, optional: false, titleKey: 'v25.page.map', title: { en: 'Disk Usage', es: 'Uso del disco' }, sub: { en: 'Folder map', es: 'Mapa de carpetas' } },
    { id: 'light', group: 'tools', icon: 'light', resource: null, optional: false, titleKey: 'v25.page.light', title: { en: 'Lighting', es: 'Luces' }, sub: { en: 'Aura & RGB', es: 'Aura y RGB' } },
    { id: 'bench', group: 'tools', icon: 'bench', resource: null, optional: false, titleKey: 'v25.page.bench', title: { en: 'Benchmarks', es: 'Benchmarks' }, sub: { en: '', es: '' } },
    { id: 'ev', group: 'tools', icon: 'ev', resource: null, optional: false, titleKey: 'v25.page.ev', title: { en: 'Events', es: 'Eventos' }, sub: { en: '', es: '' } },
    { id: 'srv', group: 'tools', icon: 'srv', resource: null, optional: false, titleKey: 'v25.page.srv', title: { en: 'Servers', es: 'Servidores' }, sub: { en: '', es: '' } },
    { id: 'cred', group: 'about', icon: 'light', resource: null, optional: false, titleKey: 'v25.page.cred', title: { en: 'Credits', es: 'Créditos' }, sub: { en: 'Inspiration', es: 'Inspiración' } },
  ];

  const ICONS = {
    menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
    sum: 'M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5h-4.5zM2.5 9h4.5v4.5h-4.5zM9 9h4.5v4.5h-4.5z',
    cpu: 'M4 4h8v8h-8zM6.5 6.5h3v3h-3zM6 1.5v2.5M10 1.5v2.5M6 12v2.5M10 12v2.5M1.5 6h2.5M1.5 10h2.5M12 6h2.5M12 10h2.5',
    mem: 'M1.5 5h13v6h-13zM4 7.5v1.5M6.5 7.5v1.5M9 7.5v1.5M11.5 7.5v1.5M3 11v2M13 11v2',
    gpu: 'M1.5 4.5h13v7h-13zM5.5 8a2 2 0 1 0 0.01 0M10 6.5h3M10 9.5h3M3.5 11.5v2',
    disk: 'M2 3.5h12v9h-12zM2 9.5h12M11.5 11h.01',
    wifi: 'M1.5 6a9.5 9.5 0 0 1 13 0M3.8 8.5a6 6 0 0 1 8.4 0M6 11a2.8 2.8 0 0 1 4 0M8 13.2h.01',
    eth: 'M3 2.5h10v8h-10zM5.5 10.5v3h5v-3M6 5v2.5M8 5v2.5M10 5v2.5',
    vpn: 'M8 1.5l5.5 2v4c0 3.5-2.5 6-5.5 7-3-1-5.5-3.5-5.5-7v-4zM6 8l1.5 1.5 3-3',
    fan: 'M8 8m-1.3 0a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M8 6.7c0-3 1-5 3.2-5 1.4 0 1.6 2.2-.4 3.6M9.3 8c3 0 5 1 5 3.2 0 1.4-2.2 1.6-3.6-.4M8 9.3c0 3-1 5-3.2 5-1.4 0-1.6-2.2.4-3.6M6.7 8c-3 0-5-1-5-3.2 0-1.4 2.2-1.6 3.6.4',
    tmp: 'M6.5 2.5a1.5 1.5 0 0 1 3 0v6.6a3 3 0 1 1-3 0zM8 6v5',
    bat: 'M2 5h10.5v6h-10.5zM12.5 7h1.5v2h-1.5zM3.5 6.5h4v3h-4z',
    pow: 'M8 1.5v6M4.5 3.8a5.5 5.5 0 1 0 7 0',
    proc: 'M2 3h12M2 6.3h12M2 9.7h12M2 13h8',
    svc: 'M8 5.5a2.5 2.5 0 1 0 .01 0M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
    info: 'M8 8m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M8 7v4.5M8 4.6h.01',
    light: 'M8 1.5l1.6 4.2 4.4.3-3.4 2.8 1.1 4.3L8 10.7l-3.7 2.4 1.1-4.3L2 6l4.4-.3z',
    bench: 'M2.5 11a5.5 5.5 0 1 1 11 0M8 11l2.8-3.6M5 13.5h6',
    ev: 'M3 2.5h10v11h-10zM5.5 5.5h5M5.5 8h5M5.5 10.5h3',
    srv: 'M2 2.5h12v4.5h-12zM2 9h12v4.5h-12zM4.5 4.7h.01M4.5 11.2h.01',
    map: 'M2 2.5h12v11h-12zM2 8h7M9 2.5v11M9 10.5h5',
    theme: 'M8 8m-6 0a6 6 0 1 0 12 0a6 6 0 1 0-12 0M8 2v12',
    more: 'M8 3.5h.01M8 8h.01M8 12.5h.01',
    play: 'M5 3l8 5-8 5z',
    chev: 'M6 4l4 4-4 4',
  };

  function esc(value) {
    if (root && root.RogUiUtils && typeof root.RogUiUtils.escapeHtml === 'function') {
      return root.RogUiUtils.escapeHtml(value);
    }
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function iconSvg(name, size = 16) {
    const pathData = ICONS[name] || ICONS.info;
    const n = Number(size);
    const px = Number.isFinite(n) && n > 0 ? n : 16;
    return `<svg width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${pathData}"></path></svg>`;
  }

  function currentLang(doc) {
    try {
      if (root && root.i18n && typeof root.i18n.get === 'function') {
        const l = root.i18n.get();
        if (l) return String(l).slice(0, 2).toLowerCase();
      }
      if (root && root.RogI18n && typeof root.RogI18n.getLang === 'function') {
        const l = root.RogI18n.getLang();
        if (l) return String(l).slice(0, 2).toLowerCase();
      }
      const d = doc || (typeof document !== 'undefined' ? document : null);
      const lang = d && d.documentElement && d.documentElement.lang;
      if (lang) return String(lang).slice(0, 2).toLowerCase();
    } catch (_) { /* ignore */ }
    return 'en';
  }

  function tr(translateFn, key, fallbacks, doc) {
    const lang = currentLang(doc);
    const fallback = typeof fallbacks === 'string'
      ? fallbacks
      : ((fallbacks && (fallbacks[lang] || fallbacks.en)) || '');
    if (typeof translateFn === 'function') {
      const out = translateFn(key, fallback);
      if (typeof out === 'string' && out && out !== key) return out;
    }
    return fallback || key;
  }

  function unwrapSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (snapshot.data && typeof snapshot.data === 'object') return snapshot.data;
    return snapshot;
  }

  function extractGpus(snap) {
    if (!snap) return null;
    if (Array.isArray(snap.gpus)) return snap.gpus;
    if (snap.gpu && Array.isArray(snap.gpu.gpus)) return snap.gpu.gpus;
    if (snap.gpu && Array.isArray(snap.gpu.devices)) return snap.gpu.devices;
    if (snap.gpu && typeof snap.gpu === 'object') {
      if (typeof snap.gpu.count === 'number') return new Array(Math.max(0, snap.gpu.count)).fill(snap.gpu.active || {});
      if (snap.gpu.active && Array.isArray(snap.gpu.supported) && snap.gpu.supported.length <= 1 && !snap.gpu.dgpu) {
        return [snap.gpu.active];
      }
      if (snap.gpu.active) return null;
    }
    return null;
  }

  // [GPU 0, GPU 1]: the integrated and the dedicated one, null for a GPU the machine lacks and
  // {} for one without readings (asleep). Returns null when the snapshot does not tell them apart.
  // `gpu.dgpu` is a sleeping AMD or Intel card; `info.reason_code` speaks for the NVIDIA one only.
  function gpuSlots(snap) {
    const gpu = (snap && snap.gpu) || {};
    const info = gpu.info || {};
    const active = gpu.active || null;
    const card = active || gpu.dgpu || null;
    if (gpu.igpu) return [gpu.igpu, card || (info.reason_code === 'no_nvidia' ? null : {})];
    if (active && active.vendor === 'nvidia' && !active.kind) return [null, active];
    // AMD or Arc with no other chip: one card, on GPU 0
    if (active ? active.vendor && active.vendor !== 'nvidia' : gpu.dgpu) return [card, null];
    if (!card && 'reason_code' in info) {
      const none = info.reason_code === 'no_nvidia' || info.reason_code === 'gpu_disabled';
      return [null, none ? null : {}];
    }
    const list = extractGpus(snap);
    return list && [list[0] || {}, list[1] || null];
  }

  function extractDisks(snap) {
    if (!snap) return null;
    const sys = snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    const disksList = Array.isArray(sys.disks) && sys.disks.length > 0 ? sys.disks
      : (Array.isArray(snap.disks) && snap.disks.length > 0 ? snap.disks : null);
    const ioList = Array.isArray(sys.disk_io) && sys.disk_io.length > 0 ? sys.disk_io
      : (Array.isArray(snap.disk_io) && snap.disk_io.length > 0 ? snap.disk_io : null);

    if (disksList) {
      if (!ioList) return disksList;
      return disksList.map((disk, i) => {
        if (!disk || typeof disk !== 'object') return disk;
        const devName = disk.block_dev || disk.dev;
        const matchedIo = devName
          ? ioList.find((e) => e && (e.dev === devName || e.block_dev === devName))
          : ioList[i];
        return matchedIo && typeof matchedIo === 'object' ? Object.assign({}, matchedIo, disk) : disk;
      });
    }
    if (ioList) return ioList;
    if (Array.isArray(sys.disks)) return sys.disks;
    if (Array.isArray(snap.disks)) return snap.disks;
    if (Array.isArray(sys.disk_io)) return sys.disk_io;
    if (Array.isArray(snap.disk_io)) return snap.disk_io;
    return null;
  }

  function extractNetIfaces(snap) {
    if (!snap || typeof snap !== 'object') return null;
    const sys = snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    if (Array.isArray(sys.net_ifaces)) return sys.net_ifaces;
    if (Array.isArray(snap.net_ifaces)) return snap.net_ifaces;
    return null;
  }

  function resolveNetMatches(netIfaces) {
    if (!Array.isArray(netIfaces)) {
      return { wifi: null, eth: null, ts: null, wg: null, extraVpns: [] };
    }
    const up = netIfaces.filter((e) => e && e.link_up === true);
    const wifi = up.find((e) => e.kind === 'wifi') || null;
    const eth = up.find((e) => e.kind === 'ethernet') || null;
    const ts = up.find((e) => e.kind === 'vpn' && e.vpn_kind === 'tailscale')
      || up.find((e) => typeof e.iface === 'string' && e.iface.startsWith('tailscale')) || null;
    const wg = up.find((e) => e.kind === 'vpn' && e.vpn_kind === 'wireguard') || null;
    const extraVpns = [];
    const seenIds = new Set();
    for (const e of up) {
      if (typeof e.iface !== 'string' || !e.iface || e.kind !== 'vpn') continue;
      if (e === ts || e === wg) continue;
      const pid = `vpn-${e.iface}`;
      if (seenIds.has(pid)) continue;
      seenIds.add(pid);
      extraVpns.push(e);
    }
    return { wifi, eth, ts, wg, extraVpns };
  }

  function ifaceThumbPct(entry) {
    if (!entry) return null;
    const rx = typeof entry.rx_kbs === 'number' && Number.isFinite(entry.rx_kbs) ? entry.rx_kbs : null;
    const tx = typeof entry.tx_kbs === 'number' && Number.isFinite(entry.tx_kbs) ? entry.tx_kbs : null;
    if (rx === null && tx === null) return null;
    const mbps = ((rx || 0) + (tx || 0)) * 8 / 1000;
    return Math.min(100, mbps * 10);
  }

  function fmtSidebarNetRx(entry) {
    if (!entry) return '';
    const rx = entry.rx_kbs;
    if (typeof rx !== 'number' || !Number.isFinite(rx)) return '';
    const mbps = (rx * 8) / 1000;
    if (mbps > 0 && mbps < 1) return `↓ ${Math.round(mbps * 1000)} kb/s`;
    return `↓ ${mbps.toFixed(1)} Mb/s`;
  }

  // The same bar value as Summary and the fan page. Looked up late: Node has no script tags.
  function fanPct(fan) {
    const model = (root && root.RogFanCurveModel)
      || (typeof require === 'function' ? require('./fan-curve-model.js') : null);
    return model ? model.fanScale(fan, fan.max_rpm).percent : (fan.percent ?? fan.pct);
  }

  function extractThumbValues(snapshot) {
    const snap = unwrapSnapshot(snapshot);
    if (!snap) return {};
    const gpus = Array.isArray(snap.gpus) ? snap.gpus
      : (snap.gpu && Array.isArray(snap.gpu.gpus) ? snap.gpu.gpus
        : (snap.gpu && Array.isArray(snap.gpu.devices) ? snap.gpu.devices
          : (snap.gpu && snap.gpu.active ? [snap.gpu.active] : [])));
    const [g0, g1] = gpuSlots(snap) || gpus;
    const disks = extractDisks(snap) || [];
    const fans = Array.isArray(snap.fans) ? snap.fans : [];
    const sys = snap.sys || {};
    const netIfaces = extractNetIfaces(snap);
    const netTotalMbps = (Number(sys.rx_mbps) || 0) + (Number(sys.tx_mbps) || 0);
    const hasNet = typeof sys.rx_mbps === 'number' || typeof sys.tx_mbps === 'number';
    const netPct = hasNet ? Math.min(100, netTotalMbps * 10) : null;
    const cpuT = snap.cpu && (snap.cpu.package ?? snap.cpu.max ?? snap.cpu.avg);
    const gpuT = gpus[0] && gpus[0].temp;
    const temps = [cpuT, gpuT].filter((v) => typeof v === 'number' && Number.isFinite(v));
    const maxT = temps.length ? Math.max(...temps) : null;
    const cpuVal = snap.cpu ? (snap.cpu.usage ?? snap.cpu.util) : snap.cpu_util;
    const memVal = sys.ram_percent ?? (snap.mem && snap.mem.percent);

    const out = {
      cpu: typeof cpuVal === 'number' ? cpuVal : null,
      mem: typeof memVal === 'number' ? memVal : null,
      g0: g0 && typeof g0.util === 'number' ? g0.util : null,
      g1: g1 && typeof g1.util === 'number' ? g1.util : null,
      d0: disks[0] && typeof (disks[0].busy_pct ?? disks[0].percent) === 'number' ? (disks[0].busy_pct ?? disks[0].percent) : null,
      d1: disks[1] && typeof (disks[1].busy_pct ?? disks[1].percent) === 'number' ? (disks[1].busy_pct ?? disks[1].percent) : null,
      wifi: netPct,
      eth: netPct,
      ts: netPct,
      wg: netPct,
      fan1: fans[0] ? fanPct(fans[0]) ?? null : null,
      fan2: fans[1] ? fanPct(fans[1]) ?? null : null,
      fan3: fans[2] ? fanPct(fans[2]) ?? null : null,
      thermal: maxT,
      bat: snap.battery && typeof snap.battery.capacity === 'number' ? snap.battery.capacity : null,
    };

    for (let i = 2; i < disks.length; i += 1) {
      const d = disks[i];
      out[`d${i}`] = d && typeof (d.busy_pct ?? d.percent) === 'number' ? (d.busy_pct ?? d.percent) : null;
    }

    for (let i = 3; i < fans.length; i += 1) {
      const f = fans[i];
      out[`fan${i + 1}`] = f ? fanPct(f) ?? null : null;
    }

    if (netIfaces !== null) {
      const m = resolveNetMatches(netIfaces);
      out.wifi = ifaceThumbPct(m.wifi);
      out.eth = ifaceThumbPct(m.eth);
      out.ts = ifaceThumbPct(m.ts);
      out.wg = ifaceThumbPct(m.wg);
      for (const e of m.extraVpns) {
        out[`vpn-${e.iface}`] = ifaceThumbPct(e);
      }
    }

    return out;
  }

  function makeDynamicDiskPage(index) {
    return {
      id: `d${index}`,
      group: 'performance',
      icon: 'disk',
      resource: 'disk',
      optional: true,
      diskIndex: index,
      titleKey: 'v25.page.disk_n',
      title: { en: `Disk ${index}`, es: `Disco ${index}` },
      sub: { en: 'Storage', es: 'Almacenamiento' },
    };
  }

  function makeDynamicFanPage(index) {
    const n = index + 1;
    return {
      id: `fan${n}`,
      group: 'cooling',
      icon: 'fan',
      resource: 'fan',
      optional: true,
      fanIndex: index,
      titleKey: 'v25.page.fan_n',
      title: { en: `Fan ${n}`, es: `Ventilador ${n}` },
      sub: { en: '', es: '' },
    };
  }

  function makeDynamicVpnPage(entry) {
    const vpnKind = entry.vpn_kind || null;
    const vpnKindLabels = { openvpn: 'OpenVPN', wireguard: 'WireGuard', tailscale: 'Tailscale' };
    const prettyKind = vpnKind ? (vpnKindLabels[String(vpnKind).toLowerCase()] || vpnKind) : null;
    const subEn = prettyKind || 'VPN tunnel';
    const subEs = prettyKind || 'Túnel VPN';
    return {
      id: `vpn-${entry.iface}`,
      group: 'network',
      icon: 'vpn',
      resource: 'net',
      optional: true,
      iface: entry.iface,
      vpnKind,
      titleKey: 'v25.page.vpn_custom',
      title: { en: entry.iface, es: entry.iface },
      sub: { en: subEn, es: subEs },
    };
  }

  function visiblePages(snapshot) {
    const snap = unwrapSnapshot(snapshot);
    if (!snap) return V25_PAGES.slice();

    const slots = gpuSlots(snap);
    const disks = extractDisks(snap);
    const netIfaces = extractNetIfaces(snap);
    const netMatches = resolveNetMatches(netIfaces);
    const fans = Array.isArray(snap.fans) ? snap.fans : null;
    const hideBat = snap.battery === null || (snap.battery && snap.battery.present === false);

    const out = [];
    for (const page of V25_PAGES) {
      if (page.id === 'g0' && slots && !slots[0]) continue;
      if (page.id === 'g1' && slots && !slots[1]) continue;
      if (page.id === 'd0' && disks && disks.length < 1) continue;
      if (page.id === 'd1' && disks && disks.length < 2) continue;
      if (page.id === 'fan1' && fans && fans.length < 1) continue;
      if (page.id === 'fan2' && fans && fans.length < 2) continue;
      if (page.id === 'fan3' && fans && fans.length < 3) continue;
      if (page.id === 'bat' && hideBat) continue;
      // Without network data every page stays. Not `continue`: extra VPNs are added after 'wg' below.
      if (netIfaces === null || !(page.id in netMatches) || netMatches[page.id]) out.push(page);
      if (page.id === 'fan3' && fans && fans.length >= 4) {
        for (let i = 3; i < fans.length; i += 1) {
          out.push(makeDynamicFanPage(i));
        }
      }
      if (page.id === 'd1' && disks && disks.length >= 3) {
        for (let i = 2; i < disks.length; i += 1) {
          out.push(makeDynamicDiskPage(i));
        }
      }
      if (page.id === 'wg' && netMatches.extraVpns.length > 0) {
        for (const e of netMatches.extraVpns) {
          out.push(makeDynamicVpnPage(e));
        }
      }
    }
    return out;
  }

  function fmtPct(v) {
    return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)} %` : '';
  }

  function fmtTemp(v) {
    return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)} °C` : '';
  }

  function joinDots(parts) {
    return parts.filter(Boolean).join(' · ');
  }

  function pageMetrics(page, snap, translateFn, doc) {
    let defaultTitle = tr(translateFn, page.titleKey, page.title, doc);
    if (typeof page.diskIndex === 'number') {
      defaultTitle = defaultTitle.replace(/\{n\}/g, String(page.diskIndex));
    } else if (typeof page.fanIndex === 'number') {
      defaultTitle = defaultTitle.replace(/\{n\}/g, String(page.fanIndex + 1));
    }
    const hasSub = page.sub && (page.sub.en || page.sub.es);
    const defaultSub = hasSub ? tr(translateFn, `${page.titleKey}_sub`, page.sub, doc) : '';
    if (!snap) return { title: defaultTitle, subtitle: defaultSub, value: '' };

    const gpus = Array.isArray(snap.gpus) ? snap.gpus
      : (snap.gpu && Array.isArray(snap.gpu.gpus) ? snap.gpu.gpus
        : (snap.gpu && snap.gpu.active ? [snap.gpu.active] : []));
    const disks = extractDisks(snap) || [];
    const fans = Array.isArray(snap.fans) ? snap.fans : [];
    const netIfaces = extractNetIfaces(snap);
    const netMatches = resolveNetMatches(netIfaces);

    const diskMatch = /^d(\d+)$/.exec(page.id);
    if (diskMatch) {
      const idx = Number(diskMatch[1]);
      const d = disks[idx];
      const dev = d && (d.dev || d.block_dev);
      return {
        title: dev || defaultTitle,
        subtitle: (d && (d.model || d.label || d.mount)) || defaultSub,
        value: d ? joinDots([fmtPct(d.busy_pct ?? d.percent), fmtTemp(d.temp)]) : '',
      };
    }

    if (page.id.startsWith('vpn-') && page.iface) {
      const entry = Array.isArray(netIfaces)
        ? netIfaces.find((e) => e && e.iface === page.iface) || null
        : null;
      const vpnKindLabels = { openvpn: 'OpenVPN', wireguard: 'WireGuard', tailscale: 'Tailscale' };
      const kindKey = entry && entry.vpn_kind ? String(entry.vpn_kind).toLowerCase() : '';
      const sub = vpnKindLabels[kindKey] || (entry && entry.vpn_kind) || defaultSub;
      return {
        title: page.iface,
        subtitle: sub,
        value: fmtSidebarNetRx(entry),
      };
    }

    const fanMatch = /^fan([1-9]\d*)$/.exec(page.id);
    if (fanMatch) {
      const idx = Number(fanMatch[1]) - 1;
      const f = fans[idx];
      return {
        title: defaultTitle,
        subtitle: f && typeof f.rpm === 'number' ? `${Math.round(f.rpm)} rpm` : defaultSub,
        value: f ? fmtPct(fanPct(f)) : '',
      };
    }

    switch (page.id) {
      case 'sum': {
        const cpuName = snap.cpu && snap.cpu.model ? String(snap.cpu.model) : '';
        const gpuName = gpus[0] && gpus[0].name ? String(gpus[0].name) : '';
        return { title: defaultTitle, subtitle: joinDots([cpuName, gpuName]) || defaultSub, value: '' };
      }
      case 'cpu': {
        const cpu = snap.cpu || {};
        return {
          title: defaultTitle,
          subtitle: cpu.model || defaultSub,
          value: joinDots([fmtPct(cpu.usage), fmtTemp(cpu.package ?? cpu.avg)]),
        };
      }
      case 'mem': {
        const sys = snap.sys || {};
        const sub = typeof sys.ram_used_gb === 'number' && typeof sys.ram_total_gb === 'number'
          ? `${sys.ram_used_gb.toFixed(1)} / ${Math.round(sys.ram_total_gb)} GiB`
          : defaultSub;
        return { title: defaultTitle, subtitle: sub, value: fmtPct(sys.ram_percent) };
      }
      case 'g0':
      case 'g1': {
        const idx = page.id === 'g0' ? 0 : 1;
        const g = (gpuSlots(snap) || gpus)[idx];
        // a sleeping dedicated card on GPU 0 must not read "Integrated"
        const dedicated = V25_PAGES.find((p) => p.id === 'g1');
        const sub = g && g === (snap.gpu && snap.gpu.dgpu)
          ? tr(translateFn, `${dedicated.titleKey}_sub`, dedicated.sub, doc) : defaultSub;
        return {
          title: defaultTitle,
          subtitle: (g && g.name) || sub,
          value: g ? joinDots([fmtPct(g.util), fmtTemp(g.temp)]) : '',
        };
      }
      case 'wifi': {
        if (netIfaces !== null) {
          const entry = netMatches.wifi;
          return {
            title: defaultTitle,
            subtitle: (entry && entry.iface) || defaultSub,
            value: fmtSidebarNetRx(entry),
          };
        }
        const sys = snap.sys || {};
        const rx = typeof sys.rx_mbps === 'number' ? `↓ ${sys.rx_mbps.toFixed(1)} Mb/s` : '';
        return { title: defaultTitle, subtitle: defaultSub, value: rx };
      }
      case 'eth':
      case 'ts':
      case 'wg': {
        if (netIfaces !== null) {
          const entry = netMatches[page.id];
          return {
            title: defaultTitle,
            subtitle: (entry && entry.iface) || defaultSub,
            value: fmtSidebarNetRx(entry),
          };
        }
        return { title: defaultTitle, subtitle: defaultSub, value: '' };
      }
      case 'thermal': {
        const cpuT = snap.cpu && (snap.cpu.max ?? snap.cpu.package ?? snap.cpu.avg);
        const gpuT = gpus[0] && gpus[0].temp;
        const temps = [cpuT, gpuT].filter((n) => typeof n === 'number' && Number.isFinite(n));
        const maxT = temps.length ? Math.max(...temps) : null;
        return {
          title: defaultTitle,
          subtitle: defaultSub,
          value: maxT != null ? `${Math.round(maxT)} °C` : '',
        };
      }
      case 'bat': {
        const bat = snap.battery || {};
        const sub = bat.on_ac === true
          ? tr(translateFn, 'v25.bat.on_ac', { en: 'On AC', es: 'Con cargador' }, doc)
          : (bat.on_ac === false
            ? tr(translateFn, 'v25.bat.on_battery', { en: 'On battery', es: 'En batería' }, doc)
            : defaultSub);
        return { title: defaultTitle, subtitle: sub, value: fmtPct(bat.capacity) };
      }
      case 'energy': {
        // the system's power profile wins over the firmware one, as on the profile buttons
        const prof = String(snap.ppd_profile || snap.asus_profile || '');
        const known = {
          'power-saver': ['profile.power_saver', { en: 'Saver', es: 'Ahorro' }],
          quiet: ['profile.power_saver', { en: 'Saver', es: 'Ahorro' }],
          balanced: ['profile.balanced', { en: 'Balanced', es: 'Balanceado' }],
          performance: ['profile.performance', { en: 'Performance', es: 'Rendimiento' }],
        }[prof.toLowerCase()];
        // without CPU watts there is no total: the GPU alone would pass for one
        const cpuW = snap.rapl_available === false ? null : snap.cpu_watts;
        const gpuW = Number((snap.gpu && snap.gpu.active ? snap.gpu.active : gpus[0] || {}).power) || 0;
        return {
          title: defaultTitle,
          subtitle: known ? tr(translateFn, known[0], known[1], doc) : prof || defaultSub,
          value: typeof cpuW === 'number' ? `${Math.round(cpuW + gpuW)} W` : '',
        };
      }
      case 'procs': {
        const n = Array.isArray(snap.procs) ? snap.procs.length : null;
        return {
          title: defaultTitle,
          subtitle: n != null ? `${n} ${tr(translateFn, 'v25.procs.unit', { en: 'processes', es: 'procesos' }, doc)}` : defaultSub,
          value: '',
        };
      }
      case 'ev': {
        const n = Array.isArray(snap.events) ? snap.events.length : null;
        return {
          title: defaultTitle,
          subtitle: n != null ? `${n} ${tr(translateFn, 'v25.ev.unit', { en: 'events', es: 'eventos' }, doc)}` : defaultSub,
          value: '',
        };
      }
      default:
        return { title: defaultTitle, subtitle: defaultSub, value: '' };
    }
  }

  function buildSidebarModel(snapshot, activePage, translateFn, doc) {
    const snap = unwrapSnapshot(snapshot);
    const pages = visiblePages(snap);
    const byGroup = new Map();
    for (const p of pages) {
      if (!byGroup.has(p.group)) byGroup.set(p.group, []);
      const meta = pageMetrics(p, snap, translateFn, doc);
      byGroup.get(p.group).push({
        id: p.id,
        group: p.group,
        title: meta.title,
        subtitle: meta.subtitle,
        value: meta.value,
        resource: p.resource,
        icon: p.icon,
        active: p.id === activePage,
      });
    }
    const groups = [];
    for (const g of V25_GROUPS) {
      const items = byGroup.get(g.id) || [];
      // The Network group stays when nothing is connected, and says so.
      if (!items.length && g.id !== 'network') continue;
      groups.push({
        id: g.id,
        label: tr(translateFn, g.labelKey, g.label, doc),
        items,
        emptyText: items.length ? '' : tr(translateFn, 'v25.net.none', { en: 'No connection', es: 'Sin conexión' }, doc),
      });
    }
    return groups;
  }

  function nextThemeInCycle(currentTheme) {
    const idx = THEME_CYCLE.indexOf(currentTheme);
    return THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
  }

  function readStorage(storage, key) {
    try { return storage && typeof storage.getItem === 'function' ? storage.getItem(key) : null; }
    catch (_) { return null; }
  }

  function writeStorage(storage, key, val) {
    try { if (storage && typeof storage.setItem === 'function') storage.setItem(key, String(val)); }
    catch (_) { /* ignore */ }
  }

  function getAttr(el, name) {
    return el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
  }

  function setAttr(el, name, val) {
    if (!el || typeof el.setAttribute !== 'function') return;
    if (val === null || val === undefined) {
      if (typeof el.removeAttribute === 'function') el.removeAttribute(name);
      else if (el.attrs) delete el.attrs[name];
      return;
    }
    el.setAttribute(name, String(val));
  }

  function toggleClass(el, cls, on) {
    if (!el || !el.classList) return;
    if (on) el.classList.add(cls);
    else el.classList.remove(cls);
  }

  function isElementHidden(el) {
    if (!el) return true;
    if (el.hidden) return true;
    if (el.classList && el.classList.contains('hidden')) return true;
    return false;
  }

  function themeDisplayLabel(theme, translateFn, doc) {
    const labels = {
      neon: { key: 'v25.theme.neon', en: 'Neon', es: 'Neón' },
      dark: { key: 'v25.theme.dark', en: 'Dark', es: 'Oscuro' },
      light: { key: 'v25.theme.light', en: 'Light', es: 'Claro' },
    };
    const entry = labels[theme] || labels.neon;
    return tr(translateFn, entry.key, entry, doc);
  }

  function renderSidebarItemsHtml(groups) {
    return groups.map((g) => {
      const header = `<div class="v25-sg">${esc(g.label)}</div>`
        + (g.emptyText ? `<div class="v25-sg-empty">${esc(g.emptyText)}</div>` : '');
      const items = g.items.map((item) => {
        const lead = item.resource
          ? `<span class="v25-thumb-slot" data-v25-thumb="${esc(item.id)}" data-v25-resource="${esc(item.resource)}" aria-hidden="true"></span>`
          : `<span class="v25-si" aria-hidden="true">${iconSvg(item.icon, 18)}</span>`;
        const currentAttr = item.active ? ' aria-current="page"' : '';
        return `<a href="#page-${esc(item.id)}" class="v25-it${item.active ? ' on' : ''}" data-v25-page="${esc(item.id)}" tabindex="${item.active ? '0' : '-1'}"${currentAttr}>`
          + lead
          + '<span class="v25-it-meta">'
          + `<span class="v25-it-title">${esc(item.title)}</span>`
          + `<span class="v25-lb v25-it-sub"${item.subtitle ? '' : ' hidden'}>${esc(item.subtitle)}</span>`
          + `<span class="v25-lb v25-it-val"${item.value ? '' : ' hidden'}>${esc(item.value)}</span>`
          + '</span></a>';
      }).join('');
      return header + items;
    }).join('');
  }

  function renderMenuItemsHtml(menuItems, translateFn, doc) {
    const defaults = [
      { id: 'settings', labelKey: 'topbar.config', fallback: { en: 'Settings', es: 'Configuración' } },
      { id: 'overlay', labelKey: 'topbar.overlay', fallback: { en: 'Overlay', es: 'Overlay' } },
      { id: 'diag', labelKey: 'topbar.diag', fallback: { en: 'Diagnostics', es: 'Diagnóstico' } },
      { id: 'commands', labelKey: 'topbar.commands', fallback: { en: 'System Commands', es: 'Comandos del sistema' } },
      { id: 'cred', labelKey: 'v25.page.cred', fallback: { en: 'Credits', es: 'Créditos' } },
    ];
    const list = Array.isArray(menuItems) && menuItems.length ? menuItems : defaults;
    return list.map((item) => {
      const text = item.labelKey
        ? tr(translateFn, item.labelKey, item.fallback || item.label || item.labelKey, doc)
        : (item.label || item.id);
      return `<button class="v25-menu-item" type="button" role="menuitem" data-v25-action="${esc(item.id)}">${esc(text)}</button>`;
    }).join('');
  }

  function renderShellMarkup(opts, groups) {
    const tFn = opts.t;
    const doc = opts.document;
    const theme = opts.theme || 'neon';
    const openLabel = tr(tFn, 'v25.nav.open_sidebar', { en: 'Open sidebar', es: 'Abrir panel' }, doc);
    const closeLabel = tr(tFn, 'v25.nav.close_sidebar', { en: 'Close sidebar', es: 'Cerrar panel' }, doc);
    const cycleLabel = tr(tFn, 'v25.nav.cycle_theme', { en: 'Change theme', es: 'Cambiar tema' }, doc);
    const moreLabel = tr(tFn, 'v25.nav.more', { en: 'Menu', es: 'Menú' }, doc);
    const sectionsLabel = tr(tFn, 'v25.nav.sections', { en: 'Sections', es: 'Secciones' }, doc);
    const devicesLabel = tr(tFn, 'v25.nav.devices', { en: 'Devices', es: 'Dispositivos' }, doc);
    const profLabel = tr(tFn, 'topbar.profiles', { en: 'Power profile', es: 'Perfil de energía' }, doc);
    const skipLabel = tr(tFn, 'v25.nav.skip', { en: 'Skip to content', es: 'Saltar al contenido' }, doc);
    const settingsLabel = tr(tFn, 'topbar.config', { en: 'Settings', es: 'Configuración' }, doc);

    return '<div class="v25-app" id="v25-app">'
      + `<a class="v25-skip-link" href="#v25-main">${esc(skipLabel)}</a>`
      + '<header id="v25-topbar" class="v25-topbar">'
      + `<button id="v25-sidebar-open-btn" class="v25-hb" type="button" data-v25-sidebar-toggle="open" aria-label="${esc(openLabel)}" aria-expanded="true" aria-controls="v25-sidebar">${iconSvg('menu', 16)}</button>`
      + '<span class="v25-brand">Rog-Monitor</span>'
      + `<div class="v25-topbar-center"><div class="v25-segs" role="group" aria-label="${esc(profLabel)}">`
      + `<button class="v25-seg" type="button" data-v25-profile="power-saver" aria-pressed="false">${esc(tr(tFn, 'profile.power_saver', { en: 'Silent', es: 'Silencioso' }, doc))}</button>`
      + `<button class="v25-seg on" type="button" data-v25-profile="balanced" aria-pressed="true">${esc(tr(tFn, 'profile.balanced', { en: 'Balanced', es: 'Balanceado' }, doc))}</button>`
      + `<button class="v25-seg" type="button" data-v25-profile="performance" aria-pressed="false">${esc(tr(tFn, 'profile.performance', { en: 'Performance', es: 'Rendimiento' }, doc))}</button>`
      + '</div></div>'
      + `<button id="v25-settings-btn" class="v25-hb" type="button" aria-label="${esc(settingsLabel)}" data-i18n-attr="aria-label:topbar.config">`
      + '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M6.54 3.22L6.74 1.52L9.26 1.52L9.46 3.22L10.35 3.59L11.69 2.53L13.47 4.31L12.41 5.65L12.78 6.54L14.48 6.74L14.48 9.26L12.78 9.46L12.41 10.35L13.47 11.69L11.69 13.47L10.35 12.41L9.46 12.78L9.26 14.48L6.74 14.48L6.54 12.78L5.65 12.41L4.31 13.47L2.53 11.69L3.59 10.35L3.22 9.46L1.52 9.26L1.52 6.74L3.22 6.54L3.59 5.65L2.53 4.31L4.31 2.53L5.65 3.59zM8 5.8a2.2 2.2 0 1 0 .01 0"></path></svg></button>'
      + `<button id="v25-theme-btn" class="v25-hb" type="button" aria-label="${esc(cycleLabel)}">${iconSvg('theme', 16)}<span class="v25-theme-label">${esc(themeDisplayLabel(theme, tFn, doc))}</span></button>`
      + '<div class="v25-more-wrap">'
      + `<button id="v25-more-btn" class="v25-hb" type="button" aria-label="${esc(moreLabel)}" aria-expanded="false" aria-haspopup="menu" aria-controls="v25-more-menu">${iconSvg('more', 16)}</button>`
      + `<div id="v25-more-menu" class="v25-menu" role="menu" hidden>${renderMenuItemsHtml(opts.menuItems, tFn, doc)}</div>`
      + '</div></header>'
      + '<div class="v25-body">'
      + `<nav id="v25-sidebar" class="v25-sidebar" aria-label="${esc(sectionsLabel)}">`
      + `<div class="v25-sidebar-head"><span class="v25-sidebar-title">${esc(devicesLabel)}</span>`
      + `<button id="v25-sidebar-close-btn" class="v25-hb" type="button" data-v25-sidebar-toggle="close" aria-label="${esc(closeLabel)}" aria-expanded="true" aria-controls="v25-sidebar">${iconSvg('menu', 16)}</button>`
      + '</div>'
      + `<div id="v25-sidebar-list" class="v25-sidebar-scroll">${renderSidebarItemsHtml(groups)}</div>`
      + '</nav>'
      + '<main id="v25-main" class="v25-main" tabindex="-1">'
      + '<div id="v25-route-live" class="sr-only" aria-live="polite" aria-atomic="true"></div>'
      + '<div id="v25-view-wrap" class="v25-view-wrap">'
      + '<section id="page-sum" data-v25-page-view="sum"></section>'
      + '<section id="page-cpu" data-v25-page-view="cpu" hidden></section>'
      + '<section id="page-mem" data-v25-page-view="mem" hidden></section>'
      + '<section id="page-g0" data-v25-page-view="g0" hidden></section>'
      + '<section id="page-g1" data-v25-page-view="g1" hidden></section>'
      + '<section id="page-d0" data-v25-page-view="d0" hidden></section>'
      + '<section id="page-d1" data-v25-page-view="d1" hidden></section>'
      + '<section id="page-wifi" data-v25-page-view="wifi" hidden></section>'
      + '<section id="page-eth" data-v25-page-view="eth" hidden></section>'
      + '<section id="page-ts" data-v25-page-view="ts" hidden></section>'
      + '<section id="page-wg" data-v25-page-view="wg" hidden></section>'
      + '<section id="page-cred" data-v25-page-view="cred" hidden></section>'
      + '<div id="legacy-workspace" hidden></div>'
      + '</div></main></div></div>';
  }

  let activeShellRef = null;

  function createShell(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const storage = opts.storage !== undefined ? opts.storage : (win && win.localStorage) || null;
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;
    const defaultV25Pages = ['sum', 'cpu', 'mem', 'g0', 'g1', 'd0', 'd1', 'wifi', 'eth', 'ts', 'wg', 'cred',
      'thermal', 'bat', 'energy', 'procs', 'svc', 'info', 'ev', 'light', 'bench', 'srv', 'map'];
    const v25PageSet = new Set(Array.isArray(opts.v25Pages) && opts.v25Pages.length ? opts.v25Pages : defaultV25Pages);
    const isDynamicV25Id = (id) => /^d\d+$/.test(id)
      || /^fan[1-9]\d*$/.test(id)
      || (typeof id === 'string' && id.startsWith('vpn-') && id.length > 4);
    const isV25PageId = (id) => v25PageSet.has(id) || isDynamicV25Id(id);

    let snapshot = opts.snapshot || null;
    let currentTheme = opts.theme || (doc && doc.documentElement && getAttr(doc.documentElement, 'data-theme')) || 'neon';
    let sidebarOpen = readStorage(storage, STORAGE_SIDEBAR_KEY) !== 'false';
    let moreOpen = false;

    function initialPageFromUrl() {
      try {
        const search = win && win.location && win.location.search;
        if (!search) return null;
        return new URLSearchParams(search).get('page');
      } catch (_) { return null; }
    }

    function resolvePageId(pageId) {
      const visible = visiblePages(snapshot);
      if (pageId && visible.some((p) => p.id === pageId)) return pageId;
      return visible.some((p) => p.id === 'sum') ? 'sum' : (visible[0] ? visible[0].id : 'sum');
    }

    let activePage = resolvePageId(opts.initialPage || initialPageFromUrl() || 'sum');
    let lastVisibleSignature = '';
    const thumbSlotCache = new Map();

    const groups = buildSidebarModel(snapshot, activePage, translateFn, doc);
    lastVisibleSignature = groups.flatMap((g) => g.items.map((i) => i.id)).join(',');

    if (doc && !doc.getElementById('v25-sidebar') && opts.container) {
      opts.container.innerHTML = renderShellMarkup({ ...opts, document: doc, t: translateFn, theme: currentTheme }, groups);
    }

    const q = (id) => (doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null);
    const sidebarEl = q('v25-sidebar');
    const sidebarListEl = q('v25-sidebar-list') || sidebarEl;
    const openBtn = q('v25-sidebar-open-btn');
    const closeBtn = q('v25-sidebar-close-btn');
    const settingsBtn = q('v25-settings-btn');
    const themeBtn = q('v25-theme-btn');
    const moreBtn = q('v25-more-btn');
    const moreMenu = q('v25-more-menu');
    const routeLive = q('v25-route-live');
    const legacyHost = q('legacy-workspace');

    if (sidebarListEl && sidebarListEl.children && sidebarListEl.children.length === 0) {
      sidebarListEl.innerHTML = renderSidebarItemsHtml(groups);
    }
    if (moreMenu && moreMenu.children && moreMenu.children.length === 0) {
      moreMenu.innerHTML = renderMenuItemsHtml(opts.menuItems, translateFn, doc);
    }

    function sidebarItems() {
      if (!sidebarEl || typeof sidebarEl.querySelectorAll !== 'function') return [];
      return Array.from(sidebarEl.querySelectorAll('.v25-it')).filter((el) => !isElementHidden(el));
    }

    function rebuildThumbCache() {
      thumbSlotCache.clear();
      if (!sidebarEl || typeof sidebarEl.querySelectorAll !== 'function') return;
      for (const slot of sidebarEl.querySelectorAll('.v25-thumb-slot')) {
        const pid = getAttr(slot, 'data-v25-thumb');
        if (pid) thumbSlotCache.set(pid, slot);
      }
    }

    function getThumbSlot(pageId) {
      if (!pageId) return null;
      const cached = thumbSlotCache.get(pageId);
      if (cached && (!('isConnected' in cached) || cached.isConnected)) return cached;
      if (!sidebarEl || typeof sidebarEl.querySelectorAll !== 'function') return null;
      for (const slot of sidebarEl.querySelectorAll('.v25-thumb-slot')) {
        if (getAttr(slot, 'data-v25-thumb') === pageId) {
          thumbSlotCache.set(pageId, slot);
          return slot;
        }
      }
      return null;
    }

    function syncSidebarState(moveFocus) {
      if (sidebarEl) {
        sidebarEl.hidden = !sidebarOpen;
        toggleClass(sidebarEl, 'hidden', !sidebarOpen);
        setAttr(sidebarEl, 'aria-hidden', String(!sidebarOpen));
      }
      for (const btn of [openBtn, closeBtn]) {
        if (btn) setAttr(btn, 'aria-expanded', String(sidebarOpen));
      }
      if (openBtn) {
        openBtn.hidden = sidebarOpen;
        toggleClass(openBtn, 'hidden', sidebarOpen);
      }
      if (moveFocus) {
        if (sidebarOpen && closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
        else if (!sidebarOpen && openBtn && typeof openBtn.focus === 'function') openBtn.focus();
      }
    }

    function toggleSidebar(forceOpen, moveFocus = false) {
      sidebarOpen = typeof forceOpen === 'boolean' ? forceOpen : !sidebarOpen;
      writeStorage(storage, STORAGE_SIDEBAR_KEY, sidebarOpen);
      syncSidebarState(moveFocus);
      return sidebarOpen;
    }

    function setRovingFocus(targetEl) {
      const items = sidebarItems();
      for (const el of items) {
        setAttr(el, 'tabindex', el === targetEl ? '0' : '-1');
      }
      if (targetEl && typeof targetEl.focus === 'function') targetEl.focus();
    }

    function syncActiveItemDom(targetId) {
      for (const el of sidebarItems()) {
        const isCurrent = getAttr(el, 'data-v25-page') === targetId;
        toggleClass(el, 'on', isCurrent);
        setAttr(el, 'aria-current', isCurrent ? 'page' : null);
        setAttr(el, 'tabindex', isCurrent ? '0' : '-1');
      }
    }

    function ensurePageHost(pageId) {
      if (!pageId || !isV25PageId(pageId)) return null;
      v25PageSet.add(pageId);
      const existing = q(`page-${pageId}`);
      if (existing) return existing;
      const viewWrap = q('v25-view-wrap');
      if (!viewWrap || !doc || typeof doc.createElement !== 'function') return null;
      const sec = doc.createElement('section');
      setAttr(sec, 'id', `page-${pageId}`);
      setAttr(sec, 'data-v25-page-view', pageId);
      sec.hidden = true;
      toggleClass(sec, 'hidden', true);
      if (legacyHost && legacyHost.parentNode === viewWrap && typeof viewWrap.insertBefore === 'function') {
        viewWrap.insertBefore(sec, legacyHost);
      } else if (typeof viewWrap.appendChild === 'function') {
        viewWrap.appendChild(sec);
      }
      return sec;
    }

    function syncViewContainers(targetId) {
      const isV25Page = isV25PageId(targetId);
      if (isV25Page) ensurePageHost(targetId);
      let activePageEl = null;
      for (const id of v25PageSet) {
        const pageEl = q(`page-${id}`);
        if (!pageEl) continue;
        const show = isV25Page && id === targetId;
        pageEl.hidden = !show;
        toggleClass(pageEl, 'hidden', !show);
        if (show) activePageEl = pageEl;
      }
      if (legacyHost) {
        legacyHost.hidden = isV25Page;
        toggleClass(legacyHost, 'hidden', isV25Page);
        setAttr(legacyHost, 'data-v25-page', isV25Page ? null : targetId);
      }
      return { isV25Page, pageEl: activePageEl, legacyHost };
    }

    function syncUrlQuery(targetId) {
      if (opts.syncUrl === false || !win || !win.history || typeof win.history.replaceState !== 'function' || !win.location) return;
      try {
        const url = new URL(win.location.href || 'http://localhost/');
        url.searchParams.set('page', targetId);
        win.history.replaceState(null, '', url.pathname + url.search + url.hash);
      } catch (_) { /* ignore non-URL environments */ }
    }

    function navigate(pageId, navOpts = {}) {
      const resolvedId = resolvePageId(pageId);
      activePage = resolvedId;
      syncActiveItemDom(resolvedId);
      const viewMeta = syncViewContainers(resolvedId);

      const visible = visiblePages(snapshot);
      const pageDef = visible.find((p) => p.id === resolvedId)
        || V25_PAGES.find((p) => p.id === resolvedId)
        || V25_PAGES[0];
      const title = pageMetrics(pageDef, unwrapSnapshot(snapshot), translateFn, doc).title;
      if (routeLive && navOpts.announce !== false) {
        routeLive.textContent = title;
      }
      if (!navOpts.skipUrl) syncUrlQuery(resolvedId);

      const meta = {
        page: pageDef,
        title,
        isV25Page: viewMeta.isV25Page,
        pageEl: viewMeta.pageEl,
        legacyHost: viewMeta.legacyHost,
      };
      if (typeof opts.onNavigate === 'function') opts.onNavigate(resolvedId, meta);
      return resolvedId;
    }

    function updateSnapshot(nextSnapshot) {
      snapshot = nextSnapshot || null;
      const nextGroups = buildSidebarModel(snapshot, activePage, translateFn, doc);
      const nextSig = nextGroups.flatMap((g) => g.items.map((i) => i.id)).join(',');
      if (sidebarListEl && nextSig !== lastVisibleSignature) {
        lastVisibleSignature = nextSig;
        const focused = sidebarItems().find((el) => el === doc.activeElement);
        const focusedId = focused && getAttr(focused, 'data-v25-page');
        sidebarListEl.innerHTML = renderSidebarItemsHtml(nextGroups);
        rebuildThumbCache();
        if (typeof opts.onSidebarRebuild === 'function') opts.onSidebarRebuild(nextGroups);
        if (!nextGroups.some((g) => g.items.some((i) => i.id === activePage))) {
          navigate('sum');
        }
        if (focusedId) {
          const items = sidebarItems();
          setRovingFocus(items.find((el) => getAttr(el, 'data-v25-page') === focusedId)
            || items.find((el) => getAttr(el, 'aria-current') === 'page'));
        }
        return true;
      }
      if (!sidebarEl || typeof sidebarEl.querySelectorAll !== 'function') return false;
      const emptyText = nextGroups.map((g) => g.emptyText).join('');
      for (const el of sidebarEl.querySelectorAll('.v25-sg-empty')) {
        if (el.textContent !== emptyText) el.textContent = emptyText;
      }
      const itemMap = new Map();
      for (const g of nextGroups) for (const item of g.items) itemMap.set(item.id, item);

      for (const link of sidebarEl.querySelectorAll('.v25-it')) {
        const pid = getAttr(link, 'data-v25-page');
        const item = itemMap.get(pid);
        if (!item) continue;
        const titleEl = link.querySelector('.v25-it-title');
        const subEl = link.querySelector('.v25-it-sub');
        const valEl = link.querySelector('.v25-it-val');
        if (titleEl && titleEl.textContent !== item.title) titleEl.textContent = item.title;
        if (subEl) {
          if (subEl.textContent !== item.subtitle) subEl.textContent = item.subtitle;
          subEl.hidden = !item.subtitle;
        }
        if (valEl) {
          if (valEl.textContent !== item.value) valEl.textContent = item.value;
          valEl.hidden = !item.value;
        }
      }
      return false;
    }

    function toggleMoreMenu(forceOpen, returnFocus = false) {
      moreOpen = typeof forceOpen === 'boolean' ? forceOpen : !moreOpen;
      if (moreBtn) setAttr(moreBtn, 'aria-expanded', String(moreOpen));
      if (moreMenu) {
        moreMenu.hidden = !moreOpen;
        toggleClass(moreMenu, 'hidden', !moreOpen);
      }
      if (!moreOpen && returnFocus && moreBtn && typeof moreBtn.focus === 'function') {
        moreBtn.focus();
      }
      return moreOpen;
    }

    function onThemeChanged(theme) {
      currentTheme = theme || 'neon';
      if (!themeBtn) return;
      const labelEl = typeof themeBtn.querySelector === 'function' ? themeBtn.querySelector('.v25-theme-label') : null;
      const text = themeDisplayLabel(currentTheme, translateFn, doc);
      if (labelEl) labelEl.textContent = text;
      setAttr(themeBtn, 'data-v25-theme', currentTheme);
    }

    function cycleTheme() {
      const next = nextThemeInCycle(currentTheme);
      if (typeof opts.onThemeCycle === 'function') opts.onThemeCycle(next);
      else if (doc && doc.documentElement) setAttr(doc.documentElement, 'data-theme', next);
      onThemeChanged(next);
      return next;
    }

    function setProfile(profileId, silent = false) {
      const topbar = q('v25-topbar') || doc;
      if (topbar && typeof topbar.querySelectorAll === 'function') {
        for (const btn of topbar.querySelectorAll('[data-v25-profile]')) {
          const active = getAttr(btn, 'data-v25-profile') === profileId;
          const nextPressed = String(active);
          if (getAttr(btn, 'aria-pressed') !== nextPressed) {
            toggleClass(btn, 'on', active);
            setAttr(btn, 'aria-pressed', nextPressed);
          }
        }
      }
      if (!silent && typeof opts.onProfileChange === 'function') opts.onProfileChange(profileId);
    }

    function refreshLabels() {
      if (moreMenu) moreMenu.innerHTML = renderMenuItemsHtml(opts.menuItems, translateFn, doc);
      const topbar = q('v25-topbar') || doc;
      if (topbar && typeof topbar.querySelectorAll === 'function') {
        const profMap = {
          'power-saver': ['profile.power_saver', { en: 'Silent', es: 'Silencioso' }],
          balanced: ['profile.balanced', { en: 'Balanced', es: 'Balanceado' }],
          performance: ['profile.performance', { en: 'Performance', es: 'Rendimiento' }],
        };
        for (const btn of topbar.querySelectorAll('[data-v25-profile]')) {
          const p = getAttr(btn, 'data-v25-profile');
          if (profMap[p]) btn.textContent = tr(translateFn, profMap[p][0], profMap[p][1], doc);
        }
      }
      onThemeChanged(currentTheme);
      const devices = sidebarEl && sidebarEl.querySelector('.v25-sidebar-title');
      if (devices) devices.textContent = tr(translateFn, 'v25.nav.devices', { en: 'Devices', es: 'Dispositivos' }, doc);
      lastVisibleSignature = null; // draw the list again: its headings have no other update
      updateSnapshot(snapshot);
    }

    const cleanups = [];
    const listen = (target, type, fn) => {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, fn);
      cleanups.push(() => {
        if (typeof target.removeEventListener === 'function') target.removeEventListener(type, fn);
      });
    };

    listen(openBtn, 'click', () => toggleSidebar(true, true));
    listen(closeBtn, 'click', () => toggleSidebar(false, true));
    listen(settingsBtn, 'click', () => {
      if (typeof opts.onMenuAction === 'function') opts.onMenuAction('settings');
    });
    listen(themeBtn, 'click', () => cycleTheme());
    listen(moreBtn, 'click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      toggleMoreMenu();
    });

    listen(moreMenu, 'click', (e) => {
      const item = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-v25-action]') : null;
      if (!item) return;
      const actionId = getAttr(item, 'data-v25-action');
      toggleMoreMenu(false);
      if (V25_PAGES.some((p) => p.id === actionId)) navigate(actionId);
      if (typeof opts.onMenuAction === 'function') opts.onMenuAction(actionId);
    });

    listen(moreMenu, 'keydown', (e) => {
      if (!moreMenu || !moreOpen) return;
      const items = typeof moreMenu.querySelectorAll === 'function' ? Array.from(moreMenu.querySelectorAll('[role="menuitem"]')) : [];
      if (!items.length) return;
      const idx = items.indexOf(e.target);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const nextIdx = e.key === 'Home' ? 0
          : e.key === 'End' ? items.length - 1
            : e.key === 'ArrowDown' ? (idx + 1) % items.length
              : (idx - 1 + items.length) % items.length;
        if (typeof items[nextIdx].focus === 'function') items[nextIdx].focus();
      }
    });

    const topbarEl = q('v25-topbar');
    listen(topbarEl, 'click', (e) => {
      const btn = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-v25-profile]') : null;
      if (btn) setProfile(getAttr(btn, 'data-v25-profile'));
    });

    listen(sidebarEl, 'click', (e) => {
      const link = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('.v25-it') : null;
      if (!link) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      navigate(getAttr(link, 'data-v25-page'));
    });

    listen(sidebarEl, 'keydown', (e) => {
      const target = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('.v25-it') : null;
      if (!target) return;
      const items = sidebarItems();
      const idx = items.indexOf(target);
      if (idx < 0) return;

      if (e.key === 'ArrowDown') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        setRovingFocus(items[(idx + 1) % items.length]);
      } else if (e.key === 'ArrowUp') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        setRovingFocus(items[(idx - 1 + items.length) % items.length]);
      } else if (e.key === 'Home') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        setRovingFocus(items[0]);
      } else if (e.key === 'End') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        setRovingFocus(items[items.length - 1]);
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        navigate(getAttr(target, 'data-v25-page'));
      }
    });

    listen(doc, 'keydown', (e) => {
      if (e && e.key === 'Escape' && moreOpen) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        toggleMoreMenu(false, true);
      }
    });

    listen(doc, 'click', (e) => {
      if (!moreOpen) return;
      const target = e && e.target;
      const inMenu = moreMenu && typeof moreMenu.contains === 'function' && moreMenu.contains(target);
      const inBtn = moreBtn && typeof moreBtn.contains === 'function' && moreBtn.contains(target);
      if (!inMenu && !inBtn) toggleMoreMenu(false, false);
    });

    rebuildThumbCache();
    syncSidebarState(false);
    onThemeChanged(currentTheme);
    navigate(activePage, { announce: opts.announceInitial === true, skipUrl: true });

    const controller = {
      get activePage() { return activePage; },
      get sidebarOpen() { return sidebarOpen; },
      get moreOpen() { return moreOpen; },
      get theme() { return currentTheme; },
      navigate,
      toggleSidebar,
      toggleMoreMenu,
      updateSnapshot,
      getThumbSlot,
      ensurePageHost,
      onThemeChanged,
      cycleTheme,
      setProfile,
      refreshLabels,
      destroy() {
        while (cleanups.length) cleanups.pop()();
        if (activeShellRef === controller) activeShellRef = null;
      },
    };

    activeShellRef = controller;
    return controller;
  }

  function onThemeChanged(theme) {
    if (activeShellRef) activeShellRef.onThemeChanged(theme);
  }

  const api = {
    V25_GROUPS,
    V25_PAGES,
    ICONS,
    THEME_CYCLE,
    iconSvg,
    visiblePages,
    gpuSlots,
    extractThumbValues,
    buildSidebarModel,
    nextThemeInCycle,
    renderSidebarItemsHtml,
    renderShellMarkup,
    createShell,
    onThemeChanged,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Shell = api;
})(typeof window !== 'undefined' ? window : null);
