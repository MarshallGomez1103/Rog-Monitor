/*
 * v25 Thermal page: throttling, guardian ceilings, temperatures and a 15 minute graph.
 * Read only. Temperatures come from the snapshot, ceilings from the thermal guardian.
 * Classic IIFE exposing window.RogV25PageThermal and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const HIST_CAPACITY = 900; // one sample per update: 15 minutes at the default 1 s interval
  const DASH = '—';

  const TEXT = {
    'v25.thermal.now': {
      en: 'Right now', es: 'Ahora mismo', fr: 'En ce moment', it: 'In questo momento',
      pt: 'Neste momento', zh: '当前', ja: '現在', ko: '현재',
    },
    'v25.thermal.yes': {
      en: 'Yes', es: 'Sí', fr: 'Oui', it: 'Sì', pt: 'Sim', zh: '是', ja: 'はい', ko: '예',
    },
    'v25.thermal.no': {
      en: 'No', es: 'No', fr: 'Non', it: 'No', pt: 'Não', zh: '否', ja: 'いいえ', ko: '아니요',
    },
    'v25.thermal.count': {
      en: 'Times since startup',
      es: 'Veces desde el arranque',
      fr: 'Fois depuis le démarrage',
      it: 'Volte dall’avvio',
      pt: 'Vezes desde o arranque',
      zh: '开机以来次数',
      ja: '起動後の回数',
      ko: '시작 이후 횟수',
    },
    'v25.thermal.guardian': {
      en: 'Guardian ceiling',
      es: 'Techo del guardián',
      fr: 'Plafond du gardien',
      it: 'Soglia del guardiano',
      pt: 'Teto do guardião',
      zh: '守护温度上限',
      ja: 'ガーディアンの上限',
      ko: '가디언 상한',
    },
    'v25.thermal.graph': {
      en: 'Last 15 minutes: CPU (solid), GPU (dashed)',
      es: 'Últimos 15 minutos: CPU (continua), GPU (discontinua)',
      fr: '15 dernières minutes : CPU (trait plein), GPU (pointillés)',
      it: 'Ultimi 15 minuti: CPU (continua), GPU (tratteggiata)',
      pt: 'Últimos 15 minutos: CPU (contínua), GPU (tracejada)',
      zh: '最近 15 分钟：CPU（实线）、GPU（虚线）',
      ja: '直近 15 分：CPU（実線）、GPU（破線）',
      ko: '최근 15분: CPU(실선), GPU(점선)',
    },
    'v25.thermal.board': {
      en: 'Motherboard', es: 'Placa base', fr: 'Carte mère', it: 'Scheda madre',
      pt: 'Placa-mãe', zh: '主板', ja: 'マザーボード', ko: '메인보드',
    },
    'v25.thermal.disk': {
      en: 'Disk', es: 'Disco', fr: 'Disque', it: 'Disco', pt: 'Disco', zh: '磁盘', ja: 'ディスク', ko: '디스크',
    },
    'v25.thermal.other': {
      en: 'Other sensors', es: 'Otros sensores', fr: 'Autres capteurs', it: 'Altri sensori',
      pt: 'Outros sensores', zh: '其他传感器', ja: 'その他のセンサー', ko: '기타 센서',
    },
    'v25.thermal.no_data': {
      en: 'No data', es: 'Sin datos', fr: 'Aucune donnée', it: 'Nessun dato',
      pt: 'Sem dados', zh: '无数据', ja: 'データなし', ko: '데이터 없음',
    },
    'v25.thermal.no_sensors': {
      en: 'No sensors found',
      es: 'No se encontraron sensores',
      fr: 'Aucun capteur trouvé',
      it: 'Nessun sensore trovato',
      pt: 'Nenhum sensor encontrado',
      zh: '未找到传感器',
      ja: 'センサーが見つかりません',
      ko: '센서를 찾을 수 없습니다',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  function numOrNull(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  function fmtTemp(v) {
    return v === null ? DASH : `${Math.round(v)} °C`;
  }

  function extractThermalModel(snapshot) {
    const snap = snapshot || {};
    const cpu = snap.cpu || {};
    const gpu = (snap.gpu && snap.gpu.active) || {};

    // several mounts of one disk carry the same reading
    const disks = new Map();
    for (const d of (snap.sys && snap.sys.disks) || []) {
      if (d.block_dev) disks.set(d.block_dev, { name: d.block_dev, tempC: numOrNull(d.temp) });
    }

    const sensors = Array.isArray(snap.sensors)
      ? snap.sensors.map((s) => ({ chip: s.chip, label: s.label, kind: s.kind, tempC: numOrNull(s.temp_c) }))
      : null;

    // without a counter the backend still sends throttled_now false: that is not a reading
    const throttleCount = numOrNull(cpu.throttle_count);
    const throttling = throttleCount !== null && typeof cpu.throttled_now === 'boolean' ? cpu.throttled_now : null;

    return {
      cpuC: numOrNull(cpu.package) ?? numOrNull(cpu.max) ?? numOrNull(cpu.avg),
      gpuC: numOrNull(gpu.temp),
      disks: [...disks.values()],
      sensors,
      throttling,
      throttleCount,
    };
  }

  function hasTemperature(m) {
    return [m.cpuC, m.gpuC, ...[...m.disks, ...(m.sensors || [])].map((x) => x.tempC)].some((v) => v !== null);
  }

  // Sensors whose reading the CPU or disk rows already give are left out. Graphics sensors stay:
  // the active graphics chip is not necessarily the one a sensor belongs to.
  function sensorRows(m, t) {
    // a drive that is not mounted has a sensor but no disk row, so its reading must stay
    const drives = m.sensors.filter((s) => s.kind === 'disk' && (s.label === 'Composite' || s.chip === 'drivetemp'));
    const disksRead = m.disks.length > 0 && m.disks.length >= drives.length && m.disks.every((d) => d.tempC !== null);
    const shown = m.sensors.filter((s) => !(s.kind === 'cpu' && m.cpuC !== null) && !(s.kind === 'disk' && disksRead));
    const names = shown.map((s) => {
      const kinds = { cpu: 'CPU', gpu: 'GPU', wifi: 'Wi-Fi', disk: t('v25.thermal.disk'), board: t('v25.thermal.board') };
      const base = kinds[s.kind] || s.chip || DASH;
      // "temp1" says nothing to a reader
      return s.label && !/^temp\d+$/.test(s.label) ? `${base} · ${s.label}` : base;
    });
    const seen = new Map();
    return shown.map((s, i) => {
      const name = names[i];
      const n = (seen.get(name) || 0) + 1;
      seen.set(name, n);
      const repeated = names.indexOf(name) !== names.lastIndexOf(name);
      return ['sensor', repeated ? `${name} ${n}` : name, s.tempC];
    });
  }

  function setText(el, text) {
    // rewriting an unchanged text would drop a selection once a second
    if (el.textContent !== text) el.textContent = text;
  }

  function createThermalPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || root;
    const container = opts.container || (doc && doc.getElementById('page-thermal'));
    if (!container) throw new TypeError('createThermalPage requires a container element');
    const graphApi = opts.graph || (root && root.RogV25Graph);
    if (!graphApi) throw new Error('RogV25Graph is required for createThermalPage');
    const t = opts.t || (win && win.t) || ((key) => key);
    const rog = opts.rog || (win && win.rog);

    let lastSnapshot = opts.snapshot || null;
    let lost = false;
    let onScreen = false;
    let asked = 0;
    let ceilings = { cpu: null, gpu: null };
    const cpuBuf = graphApi.createRingBuffer(HIST_CAPACITY);
    const gpuBuf = graphApi.createRingBuffer(HIST_CAPACITY);

    const kvRow = (slot) => '<div class="v25-kv-row">'
      + `<dt class="v25-kv-key" data-v25-thermal="lbl-${slot}"></dt>`
      + `<dd class="v25-kv-val" data-v25-thermal="${slot}">${DASH}</dd>`
      + '</div>';
    const card = (slot, body) => '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-thermal="${slot}"></h2>${body}</section>`;

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-thermal="title"></h1>'
      + '</header>'
      + '<div class="v25-split"><div class="v25-split-main">'
      + '<div class="v25-lb" data-v25-thermal="notice" role="status" hidden></div>'
      + '<div class="v25-split">'
      + card('throttle-title', `<dl class="v25-kv-list">${kvRow('throttle')}${kvRow('throttle-count')}</dl>`)
      + card('guard-title', `<dl class="v25-kv-list">${kvRow('guard-cpu')}${kvRow('guard-gpu')}</dl>`)
      + '</div>'
      + card('list-title', '<dl class="v25-kv-list" data-v25-thermal="list"></dl>')
      + '<section class="v25-card"><div data-v25-thermal="graph"></div></section>'
      + '</div></div>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-thermal]')) {
      refs[el.getAttribute('data-v25-thermal')] = el;
    }

    const graph = graphApi.createGraphController(refs.graph, {
      document: doc,
      resource: 'tmp',
      secondaryResource: 'gpu',
      height: 150,
      // placeholders: a label exists only if it is not empty at creation
      tl: DASH,
      tr: DASH,
    });

    function newRow() {
      const row = doc.createElement('div');
      row.className = 'v25-kv-row';
      const name = doc.createElement('dt');
      name.className = 'v25-kv-key';
      const value = doc.createElement('dd');
      value.className = 'v25-kv-val';
      row.append(name, ' ', value);
      return row;
    }

    // rows are reused by position, so a tick never rebuilds the list
    function renderList(rows) {
      const list = refs.list;
      while (list.children.length > rows.length) list.children[list.children.length - 1].remove();
      while (list.children.length < rows.length) list.appendChild(newRow());
      rows.forEach(([kind, name, tempC], i) => {
        const row = list.children[i];
        row.setAttribute('data-v25-thermal-row', kind);
        setText(row.children[0], name);
        setText(row.children[1], fmtTemp(tempC));
      });
    }

    function render() {
      const m = extractThermalModel(lastSnapshot);
      setText(refs.title, t('v25.page.thermal'));
      setText(refs['throttle-title'], t('cpu.spec_throttling'));
      setText(refs['guard-title'], t('v25.thermal.guardian'));
      setText(refs['list-title'], t('v25.page.thermal_sub'));
      setText(refs['lbl-throttle'], t('v25.thermal.now'));
      setText(refs['lbl-throttle-count'], t('v25.thermal.count'));
      setText(refs['lbl-guard-cpu'], 'CPU');
      setText(refs['lbl-guard-gpu'], 'GPU');

      setText(refs.throttle, m.throttling === null ? DASH : t(m.throttling ? 'v25.thermal.yes' : 'v25.thermal.no'));
      setText(refs['throttle-count'], m.throttleCount === null ? DASH : String(m.throttleCount));
      setText(refs['guard-cpu'], fmtTemp(ceilings.cpu));
      setText(refs['guard-gpu'], fmtTemp(ceilings.gpu));

      const rows = [['cpu', 'CPU', m.cpuC], ['gpu', 'GPU', m.gpuC]];
      for (const d of m.disks) rows.push(['disk', d.name, d.tempC]);
      if (m.sensors) rows.push(...sensorRows(m, t));
      else if (lastSnapshot) rows.push(['sensor', t('v25.thermal.other'), null]);
      renderList(rows);

      let notice = '';
      if (lost) notice = t('v25.thermal.no_data');
      else if (lastSnapshot && !hasTemperature(m)) notice = t('v25.thermal.no_sensors');
      refs.notice.hidden = !notice;
      setText(refs.notice, notice);

      graph.setLabels({ tl: t('v25.thermal.graph'), tr: '100 °C' });
      graph.update(cpuBuf.slice(), gpuBuf.slice(), { max: 100 });
    }

    async function askGuardian() {
      const token = ++asked;
      let reply = null;
      try {
        reply = await rog.getThermalGuardian();
      } catch (_) { /* no answer, no ceiling */ }
      if (token !== asked) return;
      // a stopped guardian still reports its default ceilings: they limit nothing
      const running = Boolean(reply) && reply.ok === true && reply.active === true;
      ceilings = {
        cpu: running ? numOrNull(reply.cpuCeiling) : null,
        gpu: running ? numOrNull(reply.gpuCeiling) : null,
      };
      render();
    }

    // the guardian is asked when the page comes on screen, never per tick
    function watchScreen() {
      const visible = !container.hidden;
      if (visible && !onScreen) askGuardian();
      onScreen = visible;
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      lost = !lastSnapshot;
      if (!updateOpts || updateOpts.push !== false) {
        const m = extractThermalModel(lastSnapshot);
        cpuBuf.push(m.cpuC);
        gpuBuf.push(m.gpuC);
      }
      render();
      watchScreen();
    }

    // before the first snapshot the page is loading, which is not the same as having lost the data
    if (lastSnapshot) {
      update(lastSnapshot);
    } else {
      render();
      watchScreen();
    }

    return {
      update,
      refreshLabels: render,
      destroy() {
        asked += 1;
        graph.destroy();
        container.replaceChildren();
      },
    };
  }

  const api = { extractThermalModel, createThermalPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageThermal = api;
})(typeof window !== 'undefined' ? window : null);
