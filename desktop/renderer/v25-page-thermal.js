/*
 * v25 Thermal page: throttling, hottest reading and cores above 90 °C on top, then one bar per
 * sensor and a 15 minute graph.
 * Read only. Temperatures come from the snapshot, ceilings from the thermal guardian.
 * Classic IIFE exposing window.RogV25PageThermal and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const HIST_CAPACITY = 900; // one sample per update: 15 minutes at the default 1 s interval
  const DASH = '—';
  const RES = { gpu: 'gpu', disk: 'disk', wifi: 'net' }; // bar colour of a sensor, else temperature

  const TEXT = {
    'v25.thermal.now': {
      en: 'Throttling', es: 'Estrangulamiento', fr: 'Limitation thermique', it: 'Throttling',
      pt: 'Estrangulamento', zh: '降频', ja: 'スロットリング', ko: '스로틀링',
    },
    'v25.thermal.yes': {
      en: 'Yes', es: 'Sí', fr: 'Oui', it: 'Sì', pt: 'Sim', zh: '是', ja: 'はい', ko: '예',
    },
    'v25.thermal.no': {
      en: 'No', es: 'No', fr: 'Non', it: 'No', pt: 'Não', zh: '否', ja: 'いいえ', ko: '아니요',
    },
    'v25.thermal.since': {
      en: 'events since startup', es: 'eventos desde que encendiste', fr: 'événements depuis le démarrage',
      it: 'eventi dall’avvio', pt: 'eventos desde o arranque', zh: '次事件（开机以来）',
      ja: '回（起動後）', ko: '회 (시작 이후)',
    },
    'v25.thermal.hottest': {
      en: 'Hottest', es: 'Más caliente', fr: 'Le plus chaud', it: 'Più caldo',
      pt: 'Mais quente', zh: '最高温度', ja: '最高温度', ko: '가장 뜨거운 곳',
    },
    'v25.thermal.above': {
      en: 'Above 90 °C', es: 'Sobre 90 °C', fr: 'Au-dessus de 90 °C', it: 'Oltre 90 °C',
      pt: 'Acima de 90 °C', zh: '超过 90 °C', ja: '90 °C 超', ko: '90 °C 초과',
    },
    'v25.thermal.core': {
      en: '{n} core', es: '{n} núcleo', fr: '{n} cœur', it: '{n} core',
      pt: '{n} núcleo', zh: '{n} 个核心', ja: '{n} コア', ko: '{n}개 코어',
    },
    'v25.thermal.cores': {
      en: '{n} cores', es: '{n} núcleos', fr: '{n} cœurs', it: '{n} core',
      pt: '{n} núcleos', zh: '{n} 个核心', ja: '{n} コア', ko: '{n}개 코어',
    },
    'v25.thermal.package': {
      en: 'package', es: 'paquete', fr: 'boîtier', it: 'package',
      pt: 'pacote', zh: '封装', ja: 'パッケージ', ko: '패키지',
    },
    'v25.thermal.hot_core': {
      en: 'hottest core', es: 'núcleo más caliente', fr: 'cœur le plus chaud', it: 'core più caldo',
      pt: 'núcleo mais quente', zh: '最热核心', ja: '最も高温のコア', ko: '가장 뜨거운 코어',
    },
    'v25.thermal.avg_core': {
      en: 'core average', es: 'promedio de núcleos', fr: 'moyenne des cœurs', it: 'media dei core',
      pt: 'média dos núcleos', zh: '核心平均', ja: 'コア平均', ko: '코어 평균',
    },
    'v25.thermal.gpu_core': {
      en: 'core', es: 'núcleo', fr: 'cœur', it: 'core', pt: 'núcleo', zh: '核心', ja: 'コア', ko: '코어',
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
    'v25.thermal.window': {
      en: 'Last 15 minutes', es: 'Últimos 15 minutos', fr: '15 dernières minutes', it: 'Ultimi 15 minuti',
      pt: 'Últimos 15 minutos', zh: '最近 15 分钟', ja: '直近 15 分', ko: '최근 15분',
    },
    'v25.thermal.graph': {
      en: 'CPU {cpu} (solid) · GPU {gpu} (dashed)',
      es: 'CPU {cpu} (continua) · GPU {gpu} (discontinua)',
      fr: 'CPU {cpu} (trait plein) · GPU {gpu} (pointillés)',
      it: 'CPU {cpu} (continua) · GPU {gpu} (tratteggiata)',
      pt: 'CPU {cpu} (contínua) · GPU {gpu} (tracejada)',
      zh: 'CPU {cpu}（实线）· GPU {gpu}（虚线）',
      ja: 'CPU {cpu}（実線）· GPU {gpu}（破線）',
      ko: 'CPU {cpu}(실선) · GPU {gpu}(점선)',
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
      cpuPackageC: numOrNull(cpu.package),
      cpuMaxC: numOrNull(cpu.max),
      cpuAvgC: numOrNull(cpu.avg),
      hot90: numOrNull(cpu.hot90), // cores at 90 °C or more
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
      return ['sensor', repeated ? `${name} ${n}` : name, s.tempC, RES[s.kind] || 'tmp'];
    });
  }

  // [kind, name, °C, bar colour]; the core rows only exist next to the reading they refine
  function temperatureRows(m, t) {
    const cpu = (key) => `CPU · ${t(key)}`;
    const rows = [['cpu', m.cpuPackageC === null ? 'CPU' : cpu('v25.thermal.package'), m.cpuC, 'tmp']];
    if (m.cpuMaxC !== null && m.cpuPackageC !== null) {
      rows.push(['cpu-max', cpu('v25.thermal.hot_core'), m.cpuMaxC, 'tmp']);
    }
    if (m.cpuAvgC !== null && (m.cpuPackageC !== null || m.cpuMaxC !== null)) {
      rows.push(['cpu-avg', cpu('v25.thermal.avg_core'), m.cpuAvgC, 'tmp']);
    }
    rows.push(['gpu', `GPU · ${t('v25.thermal.gpu_core')}`, m.gpuC, 'gpu']);
    for (const d of m.disks) rows.push(['disk', d.name, d.tempC, 'disk']);
    if (m.sensors) rows.push(...sensorRows(m, t));
    return rows;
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

    const stat = (slot, below) => '<section class="v25-card">'
      + '<dl class="v25-pw-stat">'
      + `<dt class="v25-lb" data-v25-thermal="lbl-${slot}"></dt>`
      + `<dd class="v25-pw-big" data-v25-thermal="${slot}">${DASH}</dd>`
      + `</dl><div class="v25-lb" data-v25-thermal="sub-${slot}">${below}</div></section>`;
    const span = (slot, text = '') => `<span data-v25-thermal="${slot}">${text}</span>`;

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-thermal="title"></h1>'
      + '</header>'
      + '<div class="v25-pw-stack">'
      + '<div class="v25-lb" data-v25-thermal="notice" role="status" hidden></div>'
      + '<div class="v25-pw-cards">'
      + stat('throttle', `${span('throttle-count', DASH)} ${span('lbl-throttle-count')}`)
      + stat('hottest', span('hottest-name'))
      + stat('hot90', `${span('lbl-guard')} CPU ${span('guard-cpu', DASH)} · GPU ${span('guard-gpu', DASH)}`)
      + '</div>'
      + '<section class="v25-card">'
      + '<h2 class="v25-ch" data-v25-thermal="list-title"></h2>'
      + '<dl class="v25-pw-sensors" data-v25-thermal="list"></dl>'
      + '</section>'
      + '<section class="v25-card">'
      + '<h2 class="v25-ch" data-v25-thermal="graph-title"></h2>'
      + '<div data-v25-thermal="graph"></div>'
      + '</section>'
      + '</div>';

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
      const make = (tag, cls) => {
        const el = doc.createElement(tag);
        el.className = cls;
        return el;
      };
      const row = make('div', 'v25-pw-sensor');
      const cell = make('dd', 'v25-pw-cell');
      const track = make('span', 'v25-pw-track');
      const fill = make('span', 'v25-pw-fill');
      fill.setAttribute('data-v25-thermal-bar', '');
      track.append(fill);
      cell.append(track);
      row.append(make('dt', 'v25-pw-cell'), ' ', cell, make('dd', 'v25-pw-temp'));
      return row;
    }

    // rows are reused by position, so a tick never rebuilds the list
    function renderList(rows) {
      const list = refs.list;
      while (list.children.length > rows.length) list.children[list.children.length - 1].remove();
      while (list.children.length < rows.length) list.appendChild(newRow());
      rows.forEach(([kind, name, tempC, res], i) => {
        const row = list.children[i];
        row.setAttribute('data-v25-thermal-row', kind);
        row.setAttribute('data-res', res);
        const [label, cell, temp] = row.children;
        setText(label, name);
        setText(temp, fmtTemp(tempC));
        // out of 100 °C, the scale of the graph below
        cell.children[0].children[0].style.width = `${tempC === null ? 0 : Math.max(0, Math.min(100, tempC))}%`;
      });
    }

    function render() {
      const m = extractThermalModel(lastSnapshot);
      setText(refs.title, t('v25.page.thermal'));
      setText(refs['lbl-throttle'], t('v25.thermal.now'));
      setText(refs['lbl-hottest'], t('v25.thermal.hottest'));
      setText(refs['lbl-hot90'], t('v25.thermal.above'));
      setText(refs['lbl-throttle-count'], t('v25.thermal.since'));
      setText(refs['lbl-guard'], `${t('v25.thermal.guardian')}:`);
      setText(refs['list-title'], t('v25.page.thermal_sub'));
      setText(refs['graph-title'], t('v25.thermal.window'));

      setText(refs.throttle, m.throttling === null ? DASH : t(m.throttling ? 'v25.thermal.yes' : 'v25.thermal.no'));
      setText(refs['throttle-count'], m.throttleCount === null ? DASH : String(m.throttleCount));
      refs['sub-throttle'].hidden = m.throttleCount === null;
      setText(refs.hot90, m.hot90 === null ? DASH
        : t(m.hot90 === 1 ? 'v25.thermal.core' : 'v25.thermal.cores').replace('{n}', String(m.hot90)));
      setText(refs['guard-cpu'], fmtTemp(ceilings.cpu));
      setText(refs['guard-gpu'], fmtTemp(ceilings.gpu));

      const rows = temperatureRows(m, t);
      let hottest = null;
      for (const row of rows) if (row[2] !== null && (!hottest || row[2] > hottest[2])) hottest = row;
      setText(refs.hottest, fmtTemp(hottest ? hottest[2] : null));
      setText(refs['hottest-name'], hottest ? hottest[1] : '');
      if (!m.sensors && lastSnapshot) rows.push(['sensor', t('v25.thermal.other'), null, 'tmp']);
      renderList(rows);

      let notice = '';
      if (lost) notice = t('v25.thermal.no_data');
      else if (lastSnapshot && !hasTemperature(m)) notice = t('v25.thermal.no_sensors');
      refs.notice.hidden = !notice;
      setText(refs.notice, notice);

      graph.setLabels({
        tl: t('v25.thermal.graph').replace('{cpu}', fmtTemp(m.cpuC)).replace('{gpu}', fmtTemp(m.gpuC)),
        tr: '100 °C',
      });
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
