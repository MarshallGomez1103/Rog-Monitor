/*
 * v25 Energy page: profile, power source, whole computer and CPU + GPU watts on top, ten minutes of
 * power and the processes with the highest estimated demand.
 * Read only: everything comes from the snapshot.
 * Classic IIFE exposing window.RogV25PageEnergy and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const HIST_CAPACITY = 600; // one sample per second: the ten minutes the graph names
  const SCALE_MIN_W = 100;
  const PROC_ROWS = 6;
  const SCALE_STEP_W = 25;
  const DASH = '—';
  const PROFILES = ['power-saver', 'balanced', 'performance'];

  const TEXT = {
    'energy.profile': {
      en: 'Profile', es: 'Perfil', fr: 'Profil', it: 'Profilo',
      pt: 'Perfil', zh: '配置', ja: 'プロファイル', ko: '프로파일',
    },
    'energy.profile_power_saver': {
      en: 'Silent', es: 'Silencioso', fr: 'Silencieux', it: 'Silenzioso',
      pt: 'Silencioso', zh: '静音', ja: '静音', ko: '저소음',
    },
    'energy.profile_balanced': {
      en: 'Balanced', es: 'Balanceado', fr: 'Équilibré', it: 'Bilanciato',
      pt: 'Equilibrado', zh: '均衡', ja: 'バランス', ko: '균형',
    },
    'energy.profile_performance': {
      en: 'Performance', es: 'Rendimiento', fr: 'Performance', it: 'Prestazioni',
      pt: 'Desempenho', zh: '性能', ja: 'パフォーマンス', ko: '고성능',
    },
    'energy.source': {
      en: 'Power source', es: 'Fuente', fr: 'Alimentation', it: 'Alimentazione',
      pt: 'Fonte', zh: '电源来源', ja: '電源', ko: '전원 공급',
    },
    'energy.ac': {
      en: 'Charger (AC)', es: 'Corriente (AC)', fr: 'Secteur (CA)', it: 'Rete (CA)',
      pt: 'Tomada (CA)', zh: '交流电', ja: 'AC アダプター', ko: '어댑터(AC)',
    },
    'energy.on_battery': {
      en: 'Battery', es: 'Batería', fr: 'Batterie', it: 'Batteria',
      pt: 'Bateria', zh: '电池', ja: 'バッテリー', ko: '배터리',
    },
    'energy.no_data': {
      en: 'No data', es: 'Sin datos', fr: 'Aucune donnée', it: 'Nessun dato',
      pt: 'Sem dados', zh: '无数据', ja: 'データなし', ko: '데이터 없음',
    },
    'energy.total': {
      en: 'Computer power draw', es: 'Consumo del equipo', fr: 'Consommation de l’ordinateur',
      it: 'Consumo del computer', pt: 'Consumo do computador', zh: '整机功耗',
      ja: '本体の消費電力', ko: '컴퓨터 소비 전력',
    },
    'energy.total_why': {
      en: 'Measured only on battery', es: 'Solo se mide con batería', fr: 'Mesurée sur batterie uniquement',
      it: 'Si misura solo a batteria', pt: 'Medido apenas na bateria', zh: '仅在使用电池时测量',
      ja: 'バッテリー駆動中のみ測定', ko: '배터리 사용 시에만 측정',
    },
    'energy.graph_title': {
      en: 'Power in the last 10 minutes', es: 'Consumo en los últimos 10 minutos',
      fr: 'Consommation des 10 dernières minutes', it: 'Consumo degli ultimi 10 minuti',
      pt: 'Consumo nos últimos 10 minutos', zh: '最近 10 分钟的功耗', ja: '直近 10 分の消費電力',
      ko: '최근 10분의 전력 사용',
    },
    'energy.procs': {
      en: 'Processes with the highest estimated energy demand',
      es: 'Procesos con mayor demanda estimada de energía',
      fr: 'Processus à la plus forte demande d’énergie estimée',
      it: 'Processi con la maggiore richiesta di energia stimata',
      pt: 'Processos com maior consumo estimado de energia',
      zh: '估计能耗需求最高的进程',
      ja: '推定電力需要が大きいプロセス',
      ko: '예상 전력 수요가 가장 큰 프로세스',
    },
    'energy.col_process': {
      en: 'Process', es: 'Proceso', fr: 'Processus', it: 'Processo',
      pt: 'Processo', zh: '进程', ja: 'プロセス', ko: '프로세스',
    },
    'energy.col_impact': {
      en: 'Impact', es: 'Impacto', fr: 'Impact', it: 'Impatto',
      pt: 'Impacto', zh: '影响', ja: '影響', ko: '영향',
    },
    'energy.col_estimate': {
      en: 'Estimate (CPU)', es: 'Estimado (CPU)', fr: 'Estimation (CPU)', it: 'Stima (CPU)',
      pt: 'Estimativa (CPU)', zh: '估计（CPU）', ja: '推定（CPU）', ko: '추정(CPU)',
    },
    'energy.level_4': {
      en: 'Very high', es: 'Muy alto', fr: 'Très élevé', it: 'Molto alto',
      pt: 'Muito alto', zh: '很高', ja: '非常に高い', ko: '매우 높음',
    },
    'energy.level_3': {
      en: 'High', es: 'Alto', fr: 'Élevé', it: 'Alto', pt: 'Alto', zh: '高', ja: '高い', ko: '높음',
    },
    'energy.level_2': {
      en: 'Medium', es: 'Medio', fr: 'Moyen', it: 'Medio', pt: 'Médio', zh: '中', ja: '中程度', ko: '보통',
    },
    'energy.level_1': {
      en: 'Low', es: 'Bajo', fr: 'Faible', it: 'Basso', pt: 'Baixo', zh: '低', ja: '低い', ko: '낮음',
    },
    'energy.level_0': {
      en: 'Very low', es: 'Muy bajo', fr: 'Très faible', it: 'Molto basso',
      pt: 'Muito baixo', zh: '很低', ja: '非常に低い', ko: '매우 낮음',
    },
    'energy.no_procs': {
      en: 'No processes to show', es: 'No hay procesos que mostrar', fr: 'Aucun processus à afficher',
      it: 'Nessun processo da mostrare', pt: 'Nenhum processo para mostrar', zh: '没有可显示的进程',
      ja: '表示できるプロセスはありません', ko: '표시할 프로세스가 없습니다',
    },
    'energy.plugged': {
      en: 'Plugged in', es: 'Con cargador', fr: 'Sur secteur', it: 'Collegato',
      pt: 'Na tomada', zh: '已插电', ja: '接続中', ko: '전원 연결',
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

  // CPU share of the whole machine from which each level starts, highest first
  const LEVELS = [30, 15, 5, 1];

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
      onAc: typeof battery.on_ac === 'boolean' ? battery.on_ac : null,
      usage: numOrNull(snap.cpu && snap.cpu.usage),
      totalWatts: battery.on_ac === false && battery.status === 'Discharging' ? batteryWatts : null,
      profile: PROFILES.includes(profile) ? profile : null,
    };
  }

  // The listed processes, highest CPU use first. The watts are a share of what the CPU draws: the
  // list is only the busiest ones, so the share is taken of the whole CPU use when that is larger.
  // shortcut: GPU watts are not split by process; the system does not say which one drew them.
  function estimateProcs(snapshot, m) {
    const listed = (snapshot && Array.isArray(snapshot.procs) ? snapshot.procs : [])
      .map((p) => ({ name: String((p && p.name) || DASH), cpu: numOrNull(p && p.cpu) || 0 }))
      .sort((a, b) => b.cpu - a.cpu);
    const total = Math.max(listed.reduce((sum, p) => sum + p.cpu, 0), m.usage || 0);
    return listed.map((p) => {
      const at = LEVELS.findIndex((from) => p.cpu >= from);
      return {
        name: p.name,
        level: at < 0 ? 0 : LEVELS.length - at,
        share: listed[0].cpu > 0 ? (p.cpu / listed[0].cpu) * 100 : 0,
        watts: m.cpuWatts === null ? null : (total > 0 ? (m.cpuWatts * p.cpu) / total : 0),
      };
    });
  }

  function setText(el, text) {
    // rewriting an unchanged text would drop a selection once a second
    if (el.textContent !== text) el.textContent = text;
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
    let lost = false; // had readings, or was waiting for them, and was told there are none
    const cpuBuf = graphApi.createRingBuffer(HIST_CAPACITY);
    const gpuBuf = graphApi.createRingBuffer(HIST_CAPACITY);

    const value = (slot) => `<span data-v25-energy="${slot}">${DASH}</span>`;
    const stat = (label, body, below = '') => '<section class="v25-card"><dl class="v25-pw-stat">'
      + `<dt class="v25-lb" data-v25-energy="${label}"></dt>`
      + `<dd class="v25-pw-big">${body}</dd>`
      + `</dl>${below}</section>`;
    const head = (slot, cls = '') => `<th scope="col" class="${cls}" data-v25-energy="col-${slot}"></th>`;

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-energy="title"></h1>'
      + '</header>'
      + '<div class="v25-pw-stack">'
      + '<div class="v25-lb" data-v25-energy="notice" role="status" hidden></div>'
      + '<div class="v25-pw-cards">'
      + stat('lbl-profile', value('profile'))
      + stat('lbl-source', value('source'),
        `<div class="v25-lb"><span data-v25-energy="lbl-battery"></span> ${value('battery')}</div>`)
      + stat('lbl-total', value('total'), '<div class="v25-lb" data-v25-energy="total-why" hidden></div>')
      + stat('lbl-cpu-gpu', `${value('cpu-watts')} + ${value('gpu-watts')}`,
        '<div class="v25-lb" data-v25-energy="cpu-reason" hidden></div>')
      + '</div>'
      + '<section class="v25-card">'
      + '<h2 class="v25-ch" data-v25-energy="graph-title"></h2>'
      + '<div data-v25-energy="graph"></div>'
      + '</section>'
      + '<section class="v25-card">'
      + '<h2 class="v25-ch" data-v25-energy="procs-title"></h2>'
      + '<table class="v25-pw-procs" data-v25-energy="procs">'
      + '<colgroup><col class="v25-pw-col-name"><col class="v25-pw-col-level">'
      + '<col class="v25-pw-col-bar"><col class="v25-pw-col-watts"></colgroup>'
      + '<thead><tr>'
      // the bar repeats the impact and the estimate: its column has no heading
      + head('process') + head('impact') + '<td></td>' + head('estimate', 'v25-pw-num')
      + '</tr></thead><tbody data-v25-energy="proc-rows"></tbody></table>'
      + '<div class="v25-lb" data-v25-energy="procs-empty" hidden></div>'
      + '</section>'
      + '</div>';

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

    function newRow() {
      const make = (tag, cls) => {
        const el = doc.createElement(tag);
        if (cls) el.className = cls;
        return el;
      };
      const row = make('tr');
      row.setAttribute('data-v25-energy-proc', '');
      const cell = make('td');
      const track = make('span', 'v25-pw-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = make('span', 'v25-pw-fill');
      fill.setAttribute('data-v25-energy-bar', '');
      track.append(fill);
      cell.append(track);
      // the spaces keep the columns apart when a row is copied or read as one text
      row.append(make('td'), ' ', make('td'), ' ', cell, ' ', make('td', 'v25-pw-num'));
      return row;
    }

    // rows are reused by position, so a tick never rebuilds the table
    function renderProcs(rows) {
      const body = refs['proc-rows'];
      while (body.children.length > rows.length) body.children[body.children.length - 1].remove();
      while (body.children.length < rows.length) body.appendChild(newRow());
      rows.forEach((proc, i) => {
        const [name, level, bar, watts] = body.children[i].children;
        setText(name, proc.name);
        setText(level, t(`energy.level_${proc.level}`));
        bar.children[0].children[0].style.width = `${Math.round(proc.share * 10) / 10}%`;
        setText(watts, fmtWatts(proc.watts));
      });
    }

    function render() {
      const m = extractEnergyModel(lastSnapshot);
      setText(refs.title, t('v25.page.energy'));
      refs.notice.hidden = !lost;
      setText(refs.notice, lost ? t('energy.no_data') : '');
      setText(refs['lbl-profile'], t('energy.profile'));
      setText(refs['lbl-source'], t('energy.source'));
      setText(refs['lbl-battery'], `${t('common.battery')}:`);
      setText(refs['lbl-total'], t('energy.total'));
      setText(refs['lbl-cpu-gpu'], 'CPU + GPU');
      setText(refs['graph-title'], t('energy.graph_title'));
      setText(refs['procs-title'], t('energy.procs'));
      setText(refs['col-process'], t('energy.col_process'));
      setText(refs['col-impact'], t('energy.col_impact'));
      setText(refs['col-estimate'], t('energy.col_estimate'));

      setText(refs.profile, m.profile ? t(`energy.profile_${m.profile.replace('-', '_')}`) : DASH);
      setText(refs.source, m.onAc === null ? DASH : t(m.onAc ? 'energy.ac' : 'energy.on_battery'));
      setText(refs.total, m.plugged ? t('energy.plugged') : fmtWatts(m.totalWatts));
      refs['total-why'].hidden = !m.plugged;
      setText(refs['total-why'], m.plugged ? t('energy.total_why') : '');
      setText(refs['cpu-watts'], fmtWatts(m.cpuWatts));
      setText(refs['gpu-watts'], fmtWatts(m.gpuWatts));

      const status = lastSnapshot && lastSnapshot.battery && lastSnapshot.battery.status;
      const flow = { Charging: 'energy.charging', Discharging: 'energy.discharging' }[status];
      setText(refs.battery, m.batteryWatts !== null && flow
        ? `${fmtWatts(m.batteryWatts)} · ${t(flow)}`
        : fmtWatts(m.batteryWatts));

      // a missing sample is not a failure: only the backend saying so is
      const unreadable = Boolean(lastSnapshot) && lastSnapshot.rapl_available === false;
      refs['cpu-reason'].hidden = !unreadable;
      setText(refs['cpu-reason'], unreadable ? t('energy.cpu_reason') : '');

      const procs = estimateProcs(lastSnapshot, m).slice(0, PROC_ROWS);
      renderProcs(procs);
      refs.procs.hidden = !procs.length;
      // an empty list and a list that was not read are not the same
      const listed = Boolean(lastSnapshot && Array.isArray(lastSnapshot.procs));
      refs['procs-empty'].hidden = procs.length > 0;
      let none = '';
      if (!procs.length) none = listed ? t('energy.no_procs') : DASH;
      setText(refs['procs-empty'], none);

      const gpu = gpuBuf.slice();
      const cpu = cpuBuf.slice();
      const peak = [...gpu, ...cpu].reduce((top, v) => (v > top ? v : top), SCALE_MIN_W);
      const max = Math.ceil(peak / SCALE_STEP_W) * SCALE_STEP_W;
      graph.setLabels({ tl: t('energy.graph'), tr: `${max} W` });
      graph.update(gpu, cpu, { max });
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      lost = !lastSnapshot;
      if (!updateOpts || updateOpts.push !== false) {
        const m = extractEnergyModel(lastSnapshot);
        cpuBuf.push(m.cpuWatts);
        gpuBuf.push(m.gpuWatts);
      }
      render();
    }

    if (lastSnapshot) update(lastSnapshot);
    else render();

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
