/*
 * v25 Network & VPN page: supports Wi-Fi, Ethernet, Tailscale, WireGuard,
 * and dynamic vpn-<iface> pages with dual-series Recv/Send throughput chart
 * in adaptive Mb/s / kb/s, interface metadata, and optional Tailscale card.
 * Classic IIFE exposing window.RogV25PageNet and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const FALLBACK_GRAPH = typeof require === 'function' ? (() => {
    try { return require('./v25-graph.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_I18N = typeof require === 'function' ? (() => {
    try { return require('./v25-i18n.js'); } catch (_) { return null; }
  })() : null;

  const HIST_CAPACITY = 180;
  const RATE_STEPS_MBPS = [0.1, 0.25, 0.5, 1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

  const I18N_FALLBACKS = {
    'net.title_wifi': { en: 'Wi-Fi', es: 'Wi-Fi' },
    'net.title_eth': { en: 'Ethernet', es: 'Ethernet' },
    'net.title_ts': { en: 'Tailscale', es: 'Tailscale' },
    'net.title_wg': { en: 'WireGuard', es: 'WireGuard' },
    'net.title_vpn': { en: 'VPN', es: 'VPN' },
    'net.kind_wifi': { en: 'Wireless', es: 'Inalámbrica' },
    'net.kind_ethernet': { en: 'Wired', es: 'Cableada' },
    'net.kind_tailscale': { en: 'Tailscale', es: 'Tailscale' },
    'net.kind_wireguard': { en: 'WireGuard', es: 'WireGuard' },
    'net.kind_openvpn': { en: 'OpenVPN', es: 'OpenVPN' },
    'net.kind_vpn': { en: 'VPN tunnel', es: 'Túnel VPN' },
    'net.kind_other': { en: 'Network', es: 'Red' },
    'net.graph_throughput': { en: 'Throughput', es: 'Tráfico de red' },
    'net.throughput_legend': { en: 'Receive (solid) · Send (dashed)', es: 'Recibe (sólida) · Envía (discontinua)' },
    'net.stats_title': { en: 'Live stats', es: 'Métricas actuales' },
    'net.specs_title': { en: 'Specifications', es: 'Especificaciones' },
    'net.ts_title': { en: 'Tailscale', es: 'Tailscale' },
    'net.stat_recv': { en: 'Receive', es: 'Recibe' },
    'net.stat_send': { en: 'Send', es: 'Envía' },
    'net.stat_state': { en: 'Link state', es: 'Estado del enlace' },
    'net.stat_speed': { en: 'Link speed', es: 'Velocidad' },
    'net.stat_signal': { en: 'Signal', es: 'Señal' },
    'net.stat_rx_total': { en: 'Received', es: 'Recibido' },
    'net.stat_tx_total': { en: 'Sent', es: 'Enviado' },
    'net.spec_iface': { en: 'Interface', es: 'Interfaz' },
    'net.spec_kind': { en: 'Type', es: 'Tipo' },
    'net.spec_driver': { en: 'Driver', es: 'Driver' },
    'net.spec_mac': { en: 'MAC address', es: 'Dirección MAC' },
    'net.spec_mtu': { en: 'MTU', es: 'MTU' },
    'net.spec_operstate': { en: 'Kernel state', es: 'Estado del kernel' },
    'net.ts_state': { en: 'Service state', es: 'Estado del servicio' },
    'net.ts_tailnet': { en: 'Tailnet', es: 'Tailnet' },
    'net.ts_dns': { en: 'Node DNS', es: 'DNS del nodo' },
    'net.ts_ips': { en: 'Tailscale IPs', es: 'IPs de Tailscale' },
    'net.ts_exit_node': { en: 'Exit node', es: 'Nodo de salida' },
    'net.ts_peers': { en: 'Peers', es: 'Pares' },
    'net.state_up': { en: 'Up', es: 'Activa' },
    'net.state_down': { en: 'Down', es: 'Inactiva' },
    'net.state_active': { en: 'Active', es: 'Activo' },
    'net.state_inactive': { en: 'Inactive', es: 'Inactivo' },
    'net.no_data': { en: '—', es: '—' },
  };

  const TEXT = {
    'net.not_read': {
      en: 'Could not be read', es: 'No se pudo leer', fr: 'Lecture impossible', it: 'Non leggibile',
      pt: 'Não foi possível ler', zh: '无法读取', ja: '読み取れません', ko: '읽을 수 없음',
    },
  };
  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function numOrNull(v) {
    return isNum(v) ? (v === 0 ? 0 : v) : null;
  }

  function strOrNull(v) {
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  }

  function esc(value) {
    if (root && root.RogUiUtils && typeof root.RogUiUtils.escapeHtml === 'function') {
      return root.RogUiUtils.escapeHtml(value);
    }
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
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
      const lang = d && d.documentElement && (
        d.documentElement.lang
        || (typeof d.documentElement.getAttribute === 'function' && d.documentElement.getAttribute('lang'))
      );
      if (lang) return String(lang).slice(0, 2).toLowerCase();
    } catch (_) { /* ignore */ }
    return 'en';
  }

  function formatVars(template, vars) {
    if (!vars || typeof vars !== 'object') return String(template);
    return String(template).replace(/\{(\w+)\}/g, (m, k) => (
      vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m
    ));
  }

  function tr(translateFn, key, vars, doc) {
    if (typeof translateFn === 'function') {
      const out = translateFn(key, vars && typeof vars === 'object' ? vars : undefined);
      if (typeof out === 'string' && out && out !== key) return formatVars(out, vars);
    }
    const lang = currentLang(doc);
    const i18nStrings = (root && root.RogV25I18n && root.RogV25I18n.V25_STRINGS)
      || (FALLBACK_I18N && FALLBACK_I18N.V25_STRINGS);
    if (i18nStrings && i18nStrings[lang] && i18nStrings[lang][key]) {
      return formatVars(i18nStrings[lang][key], vars);
    }
    const entry = I18N_FALLBACKS[key] || TEXT[key];
    const fb = typeof entry === 'string' ? entry : ((entry && (entry[lang] || entry.en)) || '');
    return fb ? formatVars(fb, vars) : key;
  }

  function group3(n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function unwrapSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (snapshot.data && typeof snapshot.data === 'object') return snapshot.data;
    return snapshot;
  }

  function sanitizeStatusText(raw, translateFn, doc) {
    const s = strOrNull(raw);
    if (!s) return null;
    const low = s.toLowerCase();
    if (low === 'connected' || low === 'conectado' || low === 'conectada') {
      return tr(translateFn, 'net.state_active', null, doc);
    }
    if (low === 'disconnected' || low === 'desconectado') {
      return tr(translateFn, 'net.state_inactive', null, doc);
    }
    return s;
  }

  function matchLegacyIface(ifaceName, pageId) {
    if (!ifaceName) return pageId === 'wifi' || pageId === 'eth';
    const low = ifaceName.toLowerCase();
    if (pageId === 'wifi') return low.includes('wi-fi') || low.includes('wifi') || low.startsWith('wl');
    if (pageId === 'eth') return low.startsWith('en') || low.startsWith('eth') || low.includes('ethernet');
    if (pageId === 'ts') return low.startsWith('tailscale');
    if (pageId === 'wg') return low.startsWith('wg') || low.includes('wireguard');
    if (pageId.startsWith('vpn-')) return ifaceName === pageId.slice(4);
    return false;
  }

  function resolveNetEntry(snapshot, pageId = 'wifi', opts = {}) {
    const pid = strOrNull(pageId) || 'wifi';
    const snap = unwrapSnapshot(snapshot);
    if (!snap) return { entry: null, legacy: null, tailscale: null };

    const sys = snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    const allIfaces = Array.isArray(sys.net_ifaces)
      ? sys.net_ifaces
      : (Array.isArray(snap.net_ifaces) ? snap.net_ifaces : null);
    // Same rule as the sidebar (v25-shell.js): only a link that is up counts.
    const ifaces = allIfaces && allIfaces.filter((e) => e && e.link_up === true);
    const tailscale = snap.tailscale && typeof snap.tailscale === 'object' ? snap.tailscale : null;

    if (ifaces !== null) {
      let entry = null;
      const explicitIface = strOrNull(opts.iface);
      if (explicitIface) {
        entry = ifaces.find((e) => e.iface === explicitIface) || null;
      } else if (pid.startsWith('vpn-')) {
        const targetIface = pid.slice(4);
        entry = ifaces.find((e) => e.iface === targetIface) || null;
      } else if (pid === 'wifi') {
        entry = ifaces.find((e) => e.kind === 'wifi') || null;
      } else if (pid === 'eth') {
        entry = ifaces.find((e) => e.kind === 'ethernet') || null;
      } else if (pid === 'ts') {
        entry = ifaces.find((e) => e.kind === 'vpn' && e.vpn_kind === 'tailscale')
          || ifaces.find((e) => typeof e.iface === 'string' && e.iface.startsWith('tailscale'))
          || null;
      } else if (pid === 'wg') {
        entry = ifaces.find((e) => e.kind === 'vpn' && e.vpn_kind === 'wireguard') || null;
      }
      return { entry, legacy: null, tailscale };
    }

    const legacyIface = strOrNull(sys.net_iface) || strOrNull(sys.iface) || strOrNull(snap.net && snap.net.iface);
    const rxMbps = numOrNull(sys.rx_mbps) ?? (isNum(sys.net_rx_kbs) ? (sys.net_rx_kbs * 8) / 1000 : null);
    const txMbps = numOrNull(sys.tx_mbps) ?? (isNum(sys.net_tx_kbs) ? (sys.net_tx_kbs * 8) / 1000 : null);
    if ((rxMbps !== null || txMbps !== null) && matchLegacyIface(legacyIface, pid)) {
      return {
        entry: null,
        legacy: {
          iface: legacyIface,
          rxMbps,
          txMbps,
        },
        tailscale,
      };
    }

    return { entry: null, legacy: null, tailscale };
  }

  function extractTailscaleMeta(tsObj) {
    if (!tsObj || typeof tsObj !== 'object') return null;
    const selfNode = tsObj.self && typeof tsObj.self === 'object' ? tsObj.self : {};
    const state = strOrNull(tsObj.backend_state) || strOrNull(tsObj.state)
      || (typeof tsObj.online === 'boolean' ? (tsObj.online ? 'Active' : 'Inactive') : null);
    const tailnet = strOrNull(tsObj.tailnet) || strOrNull(tsObj.magic_dns_suffix) || strOrNull(tsObj.domain);
    const dnsName = strOrNull(selfNode.dns_name) || strOrNull(tsObj.dns_name) || strOrNull(tsObj.hostname);
    const rawIps = Array.isArray(selfNode.tailscale_ips) ? selfNode.tailscale_ips
      : (Array.isArray(tsObj.tailscale_ips) ? tsObj.tailscale_ips
        : (Array.isArray(tsObj.ips) ? tsObj.ips : (strOrNull(tsObj.ip) ? [tsObj.ip] : null)));
    const ips = rawIps ? rawIps.filter((ip) => typeof ip === 'string' && ip.trim()).join(', ') : null;
    const exitNode = strOrNull(tsObj.exit_node)
      || (tsObj.exit_node_status && strOrNull(tsObj.exit_node_status.hostname))
      || (typeof tsObj.exit_node_active === 'boolean' ? (tsObj.exit_node_active ? 'Active' : 'Inactive') : null);
    const peers = numOrNull(tsObj.peers_online)
      ?? (Array.isArray(tsObj.peers) ? tsObj.peers.length : numOrNull(tsObj.peers));
    if (!state && !tailnet && !dnsName && !ips && !exitNode && peers === null) return null;
    return { state, tailnet, dnsName, ips, exitNode, peers };
  }

  function extractNetModel(snapshot, pageId = 'wifi', opts = {}) {
    const pid = strOrNull(pageId) || 'wifi';
    const { entry, legacy, tailscale } = resolveNetEntry(snapshot, pid, opts);

    const customIface = pid.startsWith('vpn-') ? pid.slice(4) : strOrNull(opts.iface);
    const tsMeta = (pid === 'ts' || (entry && entry.vpn_kind === 'tailscale'))
      ? extractTailscaleMeta(tailscale)
      : null;

    if (!entry && !legacy) {
      return {
        pageId: pid,
        present: false,
        iface: customIface,
        kind: pid === 'wifi' ? 'wifi' : (pid === 'eth' ? 'ethernet' : 'vpn'),
        vpnKind: pid === 'ts' ? 'tailscale' : (pid === 'wg' ? 'wireguard' : (strOrNull(opts.vpnKind) || null)),
        linkUp: null,
        operstate: null,
        rxMbps: null,
        txMbps: null,
        rxBytes: null,
        txBytes: null,
        speedMbps: null,
        mtu: null,
        mac: null,
        driver: null,
        signalDbm: null,
        tailscale: tsMeta,
      };
    }

    if (legacy && !entry) {
      return {
        pageId: pid,
        present: true,
        iface: legacy.iface || customIface,
        kind: pid === 'wifi' ? 'wifi' : (pid === 'eth' ? 'ethernet' : 'vpn'),
        vpnKind: pid === 'ts' ? 'tailscale' : (pid === 'wg' ? 'wireguard' : null),
        linkUp: null,
        operstate: null,
        rxMbps: legacy.rxMbps,
        txMbps: legacy.txMbps,
        rxBytes: null,
        txBytes: null,
        speedMbps: null,
        mtu: null,
        mac: null,
        driver: null,
        signalDbm: null,
        tailscale: tsMeta,
      };
    }

    const rxKbs = numOrNull(entry.rx_kbs);
    const txKbs = numOrNull(entry.tx_kbs);
    const operstate = strOrNull(entry.operstate);

    return {
      pageId: pid,
      present: true,
      iface: strOrNull(entry.iface) || customIface,
      kind: strOrNull(entry.kind) || (pid === 'wifi' ? 'wifi' : (pid === 'eth' ? 'ethernet' : 'vpn')),
      vpnKind: strOrNull(entry.vpn_kind),
      linkUp: true,
      operstate,
      rxMbps: rxKbs !== null ? (rxKbs * 8) / 1000 : null,
      txMbps: txKbs !== null ? (txKbs * 8) / 1000 : null,
      rxBytes: numOrNull(entry.rx_bytes),
      txBytes: numOrNull(entry.tx_bytes),
      speedMbps: numOrNull(entry.speed_mbps),
      mtu: numOrNull(entry.mtu),
      mac: strOrNull(entry.mac),
      driver: strOrNull(entry.driver),
      signalDbm: numOrNull(entry.signal_dbm),
      linkUnread: entry.link_read === false,
      tailscale: tsMeta,
    };
  }

  const fmtRate = ((root && root.RogUiUtils) || require('./ui-utils.js')).fmtRate;

  function fmtScaleMax(mbps) {
    if (mbps < 1) return `${Math.round(mbps * 1000)} kb/s`;
    if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps % 1000 === 0 ? 0 : 1)} Gb/s`;
    return `${mbps} Mb/s`;
  }

  function fmtLinkSpeed(speedMbps, noData) {
    if (!isNum(speedMbps) || speedMbps <= 0) return noData;
    if (speedMbps >= 1000 && speedMbps % 1000 === 0) {
      return `${speedMbps / 1000} Gb/s`;
    }
    if (speedMbps >= 2500) {
      return `${(speedMbps / 1000).toFixed(1).replace(/\.0$/, '')} Gb/s`;
    }
    return `${group3(speedMbps)} Mb/s`;
  }

  function fmtBytes(bytes, noData) {
    if (!isNum(bytes) || bytes < 0) return noData;
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let val = bytes / 1024;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx += 1;
    }
    const dec = val >= 100 ? 0 : (val >= 10 ? 1 : 2);
    return `${val.toFixed(dec)} ${units[idx]}`;
  }

  function dynamicRateMax(rxSamples, txSamples) {
    let peak = 0;
    for (const arr of [rxSamples, txSamples]) {
      if (!arr) continue;
      for (const v of arr) {
        if (isNum(v) && v > peak) peak = v;
      }
    }
    for (const step of RATE_STEPS_MBPS) {
      if (peak <= step) return step;
    }
    return Math.ceil(peak / 1000) * 1000;
  }

  function resolveTitleAndKind(model, translateFn, doc) {
    const pid = model.pageId;
    let title;
    if (pid === 'wifi') title = tr(translateFn, 'net.title_wifi', null, doc);
    else if (pid === 'eth') title = tr(translateFn, 'net.title_eth', null, doc);
    else if (pid === 'ts') title = tr(translateFn, 'net.title_ts', null, doc);
    else if (pid === 'wg') title = tr(translateFn, 'net.title_wg', null, doc);
    else title = model.iface || tr(translateFn, 'net.title_vpn', null, doc);

    let kindKey = 'net.kind_other';
    if (model.kind === 'wifi') kindKey = 'net.kind_wifi';
    else if (model.kind === 'ethernet') kindKey = 'net.kind_ethernet';
    else if (model.vpnKind === 'tailscale') kindKey = 'net.kind_tailscale';
    else if (model.vpnKind === 'wireguard') kindKey = 'net.kind_wireguard';
    else if (model.vpnKind === 'openvpn') kindKey = 'net.kind_openvpn';
    else if (model.kind === 'vpn') kindKey = 'net.kind_vpn';

    return { title, kindLabel: tr(translateFn, kindKey, null, doc) };
  }

  const STAT_KEYS = [
    ['recv', 'net.stat_recv', false],
    ['send', 'net.stat_send', false],
    ['state', 'net.stat_state', false],
    ['speed', 'net.stat_speed', false],
    ['signal', 'net.stat_signal', true],
    ['rx_total', 'net.stat_rx_total', false],
    ['tx_total', 'net.stat_tx_total', false],
  ];

  const SPEC_KEYS = [
    ['iface', 'net.spec_iface'],
    ['kind', 'net.spec_kind'],
    ['driver', 'net.spec_driver'],
    ['mac', 'net.spec_mac'],
    ['mtu', 'net.spec_mtu'],
    ['operstate', 'net.spec_operstate'],
  ];

  const TS_KEYS = [
    ['state', 'net.ts_state'],
    ['tailnet', 'net.ts_tailnet'],
    ['dns', 'net.ts_dns'],
    ['ips', 'net.ts_ips'],
    ['exit_node', 'net.ts_exit_node'],
    ['peers', 'net.ts_peers'],
  ];

  function renderPageSkeleton(pageId, tFn, doc) {
    const statCells = STAT_KEYS.map(([id, key, optional]) => (
      `<div class="v25-stat-cell" data-v25-net-stat-cell="${id}"${optional ? ' hidden' : ''}>`
      + `<span class="v25-lb" data-v25-net-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>`
      + `<span class="v25-stat-val" data-v25-net="stat-${id}">—</span>`
      + '</div>'
    )).join('');

    const specRows = SPEC_KEYS.map(([id, key]) => (
      `<div class="v25-kv-row" data-v25-net-row="${id}">`
      + `<dt class="v25-kv-key"><span data-v25-net-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span></dt>`
      + `<dd class="v25-kv-val" data-v25-net="spec-${id}">—</dd>`
      + '</div>'
    )).join('');

    const tsRows = TS_KEYS.map(([id, key]) => (
      '<div class="v25-kv-row">'
      + `<dt class="v25-kv-key"><span data-v25-net-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span></dt>`
      + `<dd class="v25-kv-val" data-v25-net="ts-${id}">—</dd>`
      + '</div>'
    )).join('');

    const initMeta = resolveTitleAndKind(extractNetModel(null, pageId), tFn, doc);

    return '<header class="v25-page-head">'
      + `<h1 class="v25-page-title" data-v25-net="title">${esc(initMeta.title)}</h1>`
      + '<span class="v25-page-sub" data-v25-net="subtitle">—</span>'
      + '</header>'
      + '<div class="v25-split">'
      + '<div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<div data-v25-net-graph="throughput"></div>'
      + `<div class="v25-gpu-legend" data-v25-net-lbl="net.throughput_legend">${esc(tr(tFn, 'net.throughput_legend', null, doc))}</div>`
      + '</section>'
      + '<section class="v25-card" data-v25-net="ts-card" hidden>'
      + `<h2 class="v25-ch" data-v25-net-lbl="net.ts_title">${esc(tr(tFn, 'net.ts_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${tsRows}</dl>`
      + '</section>'
      + '</div>'
      + '<aside class="v25-split-side">'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-net-lbl="net.stats_title">${esc(tr(tFn, 'net.stats_title', null, doc))}</h2>`
      + `<div class="v25-stat-grid">${statCells}</div>`
      + '</section>'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-net-lbl="net.specs_title">${esc(tr(tFn, 'net.specs_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${specRows}</dl>`
      + '</section>'
      + '</aside>'
      + '</div>';
  }

  function createNetPage(opts = {}) {
    const pageId = strOrNull(opts.pageId) || 'wifi';
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const container = opts.container || (doc && doc.getElementById(`page-${pageId}`)) || null;
    if (!container) throw new TypeError('createNetPage requires a container element');

    const graphApi = opts.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createNetPage');
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;

    let lastSnapshot = opts.snapshot || null;

    const buffers = {
      rx: graphApi.createRingBuffer(HIST_CAPACITY),
      tx: graphApi.createRingBuffer(HIST_CAPACITY),
    };

    container.innerHTML = renderPageSkeleton(pageId, translateFn, doc);

    const refs = {};
    const statCells = {};
    const specRowEls = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-net-row]')) {
        specRowEls[el.getAttribute('data-v25-net-row')] = el;
      }
      for (const el of container.querySelectorAll('[data-v25-net]')) {
        refs[el.getAttribute('data-v25-net')] = el;
      }
      for (const el of container.querySelectorAll('[data-v25-net-stat-cell]')) {
        statCells[el.getAttribute('data-v25-net-stat-cell')] = el;
      }
    }

    const graphHost = container.querySelector('[data-v25-net-graph="throughput"]');
    const throughputCtrl = graphApi.createGraphController(graphHost, {
      document: doc,
      resource: 'net',
      secondaryResource: 'mem',
      height: 190,
      min: 0,
      max: 10,
      tl: tr(translateFn, 'net.graph_throughput', null, doc),
      tr: '10 Mb/s',
      format: (v) => fmtRate(v, ''),
    });

    function renderModel(model) {
      const noData = tr(translateFn, 'net.no_data', null, doc);
      const meta = resolveTitleAndKind(model, translateFn, doc);
      if (refs.title) refs.title.textContent = meta.title;
      if (refs.subtitle) {
        const subParts = [model.iface, meta.kindLabel].filter(Boolean);
        refs.subtitle.textContent = subParts.length ? subParts.join(' · ') : noData;
      }

      if (refs['stat-recv']) refs['stat-recv'].textContent = fmtRate(model.rxMbps, noData);
      if (refs['stat-send']) refs['stat-send'].textContent = fmtRate(model.txMbps, noData);
      if (refs['stat-state']) {
        if (model.linkUp === true) refs['stat-state'].textContent = tr(translateFn, 'net.state_up', null, doc);
        else if (model.linkUp === false) refs['stat-state'].textContent = tr(translateFn, 'net.state_down', null, doc);
        else refs['stat-state'].textContent = noData;
      }
      const unread = model.linkUnread ? tr(translateFn, 'net.not_read', null, doc) : noData;
      if (refs['stat-speed']) refs['stat-speed'].textContent = fmtLinkSpeed(model.speedMbps, unread);

      const showSignal = model.kind === 'wifi' || isNum(model.signalDbm);
      if (statCells.signal) statCells.signal.hidden = !showSignal;
      if (refs['stat-signal']) {
        refs['stat-signal'].textContent = isNum(model.signalDbm) ? `${model.signalDbm} dBm` : unread;
      }

      if (refs['stat-rx_total']) refs['stat-rx_total'].textContent = fmtBytes(model.rxBytes, noData);
      if (refs['stat-tx_total']) refs['stat-tx_total'].textContent = fmtBytes(model.txBytes, noData);

      if (refs['spec-iface']) refs['spec-iface'].textContent = model.iface || noData;
      if (refs['spec-kind']) refs['spec-kind'].textContent = meta.kindLabel || noData;
      if (refs['spec-driver']) refs['spec-driver'].textContent = model.driver || noData;
      if (refs['spec-mac']) refs['spec-mac'].textContent = model.mac || noData;
      if (refs['spec-mtu']) refs['spec-mtu'].textContent = isNum(model.mtu) ? String(Math.round(model.mtu)) : noData;
      if (refs['spec-operstate']) {
        refs['spec-operstate'].textContent = sanitizeStatusText(model.operstate, translateFn, doc) || noData;
      }

      // a tunnel has no hardware: no MAC address, driver or link speed to show
      const tunnel = model.vpnKind === 'tailscale' || model.vpnKind === 'wireguard';
      const absent = (value) => tunnel || (model.kind === 'vpn' && value === null);
      if (statCells.speed) statCells.speed.hidden = absent(model.speedMbps);
      if (specRowEls.driver) specRowEls.driver.hidden = absent(model.driver);
      if (specRowEls.mac) specRowEls.mac.hidden = absent(model.mac);

      if (refs['ts-card']) refs['ts-card'].hidden = !model.tailscale;
      if (model.tailscale) {
        const ts = model.tailscale;
        if (refs['ts-state']) refs['ts-state'].textContent = sanitizeStatusText(ts.state, translateFn, doc) || noData;
        if (refs['ts-tailnet']) refs['ts-tailnet'].textContent = ts.tailnet || noData;
        if (refs['ts-dns']) refs['ts-dns'].textContent = ts.dnsName || noData;
        if (refs['ts-ips']) refs['ts-ips'].textContent = ts.ips || noData;
        if (refs['ts-exit_node']) refs['ts-exit_node'].textContent = sanitizeStatusText(ts.exitNode, translateFn, doc) || noData;
        if (refs['ts-peers']) refs['ts-peers'].textContent = isNum(ts.peers) ? group3(ts.peers) : noData;
      }
    }

    function renderGraphs() {
      const rxSamples = buffers.rx.slice(HIST_CAPACITY);
      const txSamples = buffers.tx.slice(HIST_CAPACITY);
      const ceil = dynamicRateMax(rxSamples, txSamples);
      throughputCtrl.setLabels({ tr: fmtScaleMax(ceil) });
      throughputCtrl.update(rxSamples, txSamples, { max: ceil });
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      const model = extractNetModel(lastSnapshot, pageId, opts);
      const shouldPush = !updateOpts || updateOpts.push !== false;
      if (shouldPush) {
        buffers.rx.push(model.rxMbps);
        buffers.tx.push(model.txMbps);
      }
      renderModel(model);
      renderGraphs();
      return model;
    }

    function refreshLabels() {
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-net-lbl]')) {
          const k = el.getAttribute('data-v25-net-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
      }
      throughputCtrl.setLabels({ tl: tr(translateFn, 'net.graph_throughput', null, doc) });
      const model = extractNetModel(lastSnapshot, pageId, opts);
      renderModel(model);
      renderGraphs();
    }

    if (opts.snapshot) {
      update(opts.snapshot, { push: true });
    } else {
      const emptyModel = extractNetModel(null, pageId, opts);
      renderModel(emptyModel);
      renderGraphs();
    }

    return {
      pageId,
      buffers,
      update,
      refreshLabels,
      destroy() {
        throughputCtrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  function renderNetPage(opts) {
    return createNetPage(opts);
  }

  const api = {
    I18N_FALLBACKS,
    resolveNetEntry,
    extractNetModel,
    createNetPage,
    renderNetPage,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageNet = api;
})(typeof window !== 'undefined' ? window : null);
