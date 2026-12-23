/*
 * v25 Energy page: CPU and GPU watts, battery flow, power profile and a watts graph.
 * Read only: everything comes from the snapshot.
 * Classic IIFE exposing window.RogV25PageEnergy and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const HIST_CAPACITY = 180;
  const SCALE_MIN_W = 50;
  const SCALE_STEP_W = 25;
  const DASH = '—';
  const PROFILES = ['power-saver', 'balanced', 'performance'];

  const TEXT = {
    'energy.total': {
      en: 'Whole computer',
      es: 'Equipo completo',
      fr: 'Ordinateur entier',
      it: 'Intero computer',
      pt: 'Computador inteiro',
      zh: '整机',
      ja: '本体全体',
      ko: '전체 컴퓨터',
    },
    'energy.plugged': {
      en: 'Plugged in', es: 'Conectado', fr: 'Branché', it: 'Collegato',
      pt: 'Ligado', zh: '已插电', ja: '接続中', ko: '연결됨',
    },
    'energy.charging': {
      en: 'Charging', es: 'Cargando', fr: 'En charge', it: 'In carica',
      pt: 'Carregando', zh: '充电中', ja: '充電中', ko: '충전 중',
    },
    'energy.discharging': {
      en: 'Discharging', es: 'Descargando', fr: 'En décharge', it: 'In scarica',
      pt: 'Descarregando', zh: '放电中', ja: '放電中', ko: '방전 중',
    },
    'energy.cpu_reason': {
      en: 'CPU power cannot be read on this computer: the system gives no access to the processor’s energy counter.',
      es: 'No se puede leer la potencia de la CPU en este equipo: el sistema no da acceso al contador de energía del procesador.',
      fr: 'La puissance du CPU ne peut pas être lue sur cet ordinateur : le système ne donne pas accès au compteur d’énergie du processeur.',
      it: 'La potenza della CPU non si può leggere su questo computer: il sistema non dà accesso al contatore di energia del processore.',
      pt: 'Não é possível ler a potência da CPU neste computador: o sistema não dá acesso ao contador de energia do processador.',
      zh: '此电脑无法读取 CPU 功耗：系统未开放处理器的能耗计数器。',
      ja: 'このコンピューターでは CPU の電力を読み取れません。システムがプロセッサーの電力量カウンターへのアクセスを許可していません。',
      ko: '이 컴퓨터에서는 CPU 전력을 읽을 수 없습니다. 시스템이 프로세서의 에너지 카운터 접근을 허용하지 않습니다.',
    },
    'energy.graph': {
      en: 'GPU (red) and CPU (blue, dashed)',
      es: 'GPU (rojo) y CPU (azul, discontinua)',
      fr: 'GPU (rouge) et CPU (bleu, pointillés)',
      it: 'GPU (rosso) e CPU (blu, tratteggiata)',
      pt: 'GPU (vermelho) e CPU (azul, tracejada)',
      zh: 'GPU（红色）和 CPU（蓝色虚线）',
      ja: 'GPU（赤）と CPU（青の破線）',
      ko: 'GPU(빨강)와 CPU(파랑 점선)',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  // [slot, label key]; a null key means the label is the same in every language
  const ROWS = [
    ['profile', 'topbar.profiles'],
    ['battery', 'common.battery'],
    ['cpu-watts', null, 'CPU'],
    ['gpu-watts', null, 'GPU'],
    ['total', 'energy.total'],
  ];

  function numOrNull(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  function fmtWatts(v) {
    return v === null ? DASH : `${v.toFixed(1)} W`;
  }

  function extractEnergyModel(snapshot) {
    const snap = snapshot || {};
    const battery = snap.battery || {};
    const gpu = (snap.gpu && snap.gpu.active) || {};
    // same order as the profile buttons; some firmware calls power-saver "quiet"
    const raw = snap.ppd_profile || snap.asus_profile;
    const profile = raw === 'quiet' ? 'power-saver' : raw;
    const batteryWatts = numOrNull(battery.watts);
    return {
      cpuWatts: snap.rapl_available === false ? null : numOrNull(snap.cpu_watts),
      gpuWatts: numOrNull(gpu.power),
      batteryWatts,
      // the battery drain is the whole machine only when nothing else is feeding it
      plugged: battery.on_ac === true,
      totalWatts: battery.on_ac === false && battery.status === 'Discharging' ? batteryWatts : null,
      profile: PROFILES.includes(profile) ? profile : null,
    };
  }

  function createEnergyPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || root;
    const container = opts.container || (doc && doc.getElementById('page-energy'));
    if (!container) throw new TypeError('createEnergyPage requires a container element');
    const graphApi = opts.graph || (root && root.RogV25Graph);
    if (!graphApi) throw new Error('RogV25Graph is required for createEnergyPage');
    const t = opts.t || (win && win.t) || ((key) => key);

    let lastSnapshot = opts.snapshot || null;
    const cpuBuf = graphApi.createRingBuffer(HIST_CAPACITY);
    const gpuBuf = graphApi.createRingBuffer(HIST_CAPACITY);

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-energy="title"></h1>'
      + '</header>'
      + '<div class="v25-split"><div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<dl class="v25-kv-list">'
      + ROWS.map(([slot]) => (
        '<div class="v25-kv-row">'
        + `<dt class="v25-kv-key" data-v25-energy="lbl-${slot}"></dt>`
        + `<dd class="v25-kv-val" data-v25-energy="${slot}">${DASH}</dd>`
        + '</div>'
      )).join('')
      + '</dl>'
      + '<div class="v25-lb" data-v25-energy="cpu-reason" hidden></div>'
      + '</section>'
      + '<section class="v25-card"><div data-v25-energy="graph"></div></section>'
      + '</div></div>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-energy]')) {
      refs[el.getAttribute('data-v25-energy')] = el;
    }

    const graph = graphApi.createGraphController(refs.graph, {
      document: doc,
      resource: 'gpu',
      secondaryResource: 'cpu',
      height: 150,
      // placeholders: a label exists only if it is not empty at creation
      tl: DASH,
      tr: DASH,
    });

    function render() {
      const m = extractEnergyModel(lastSnapshot);
      refs.title.textContent = t('v25.page.energy');
      for (const [slot, key, literal] of ROWS) refs[`lbl-${slot}`].textContent = key ? t(key) : literal;
      refs.profile.textContent = m.profile ? t(`profile.${m.profile.replace('-', '_')}`) : DASH;
      refs['cpu-watts'].textContent = fmtWatts(m.cpuWatts);
      refs['gpu-watts'].textContent = fmtWatts(m.gpuWatts);
      refs.total.textContent = m.plugged ? t('energy.plugged') : fmtWatts(m.totalWatts);

      const status = lastSnapshot && lastSnapshot.battery && lastSnapshot.battery.status;
      const flow = { Charging: 'energy.charging', Discharging: 'energy.discharging' }[status];
      refs.battery.textContent = m.batteryWatts !== null && flow
        ? `${fmtWatts(m.batteryWatts)} · ${t(flow)}`
        : fmtWatts(m.batteryWatts);

      // a missing sample is not a failure: only the backend saying so is
      const unreadable = Boolean(lastSnapshot) && lastSnapshot.rapl_available === false;
      refs['cpu-reason'].hidden = !unreadable;
      refs['cpu-reason'].textContent = unreadable ? t('energy.cpu_reason') : '';

      const gpu = gpuBuf.slice();
      const cpu = cpuBuf.slice();
      const peak = [...gpu, ...cpu].reduce((top, v) => (v > top ? v : top), SCALE_MIN_W);
      const max = Math.ceil(peak / SCALE_STEP_W) * SCALE_STEP_W;
      graph.setLabels({ tl: t('energy.graph'), tr: `${max} W` });
      graph.update(gpu, cpu, { max });
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      if (!updateOpts || updateOpts.push !== false) {
        const m = extractEnergyModel(lastSnapshot);
        cpuBuf.push(m.cpuWatts);
        gpuBuf.push(m.gpuWatts);
      }
      render();
    }

    update(lastSnapshot, { push: Boolean(lastSnapshot) });

    return {
      update,
      refreshLabels: render,
      destroy() {
        graph.destroy();
        container.replaceChildren();
      },
    };
  }

  const api = { extractEnergyModel, createEnergyPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageEnergy = api;
})(typeof window !== 'undefined' ? window : null);
