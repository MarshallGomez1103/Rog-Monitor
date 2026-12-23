/*
 * v25 Battery page: the charge and power of the last 24 hours, the charge limit (the only thing
 * the page changes) and the battery figures. Without stored history both graphs show this visit.
 * Classic IIFE exposing window.RogV25PageBattery and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  // one sample per second: the graph holds the last 15 minutes
  const HIST_CAPACITY = 900;
  const HISTORY_REFRESH_MS = 300000;
  const LIMIT_MIN = 20;
  const LIMIT_MAX = 100;
  const DASH = '—';

  const TEXT = {
    'batpage.charge': {
      en: 'Charge', es: 'Carga', fr: 'Charge', it: 'Carica',
      pt: 'Carga', zh: '电量', ja: '充電残量', ko: '충전량',
    },
    'batpage.health': {
      en: 'Health', es: 'Salud', fr: 'Santé', it: 'Salute',
      pt: 'Saúde', zh: '健康度', ja: '健康度', ko: '건강도',
    },
    'batpage.cycles': {
      en: 'Cycles', es: 'Ciclos', fr: 'Cycles', it: 'Cicli',
      pt: 'Ciclos', zh: '循环次数', ja: 'サイクル数', ko: '사이클',
    },
    'batpage.energy_now': {
      en: 'Energy now', es: 'Energía actual', fr: 'Énergie actuelle', it: 'Energia attuale',
      pt: 'Energia atual', zh: '当前能量', ja: '現在の電力量', ko: '현재 에너지',
    },
    'batpage.energy_full': {
      en: 'Current capacity', es: 'Capacidad actual', fr: 'Capacité actuelle', it: 'Capacità attuale',
      pt: 'Capacidade atual', zh: '当前容量', ja: '現在の容量', ko: '현재 용량',
    },
    'batpage.energy_design': {
      en: 'Design capacity', es: 'Capacidad de diseño', fr: 'Capacité d’origine', it: 'Capacità di progetto',
      pt: 'Capacidade de projeto', zh: '设计容量', ja: '設計容量', ko: '설계 용량',
    },
    'batpage.voltage': {
      en: 'Voltage', es: 'Voltaje', fr: 'Tension', it: 'Tensione',
      pt: 'Tensão', zh: '电压', ja: '電圧', ko: '전압',
    },
    'batpage.state': {
      en: 'State', es: 'Estado', fr: 'État', it: 'Stato',
      pt: 'Estado', zh: '状态', ja: '状態', ko: '상태',
    },
    'batpage.state_charging': {
      en: 'Charging', es: 'Cargando', fr: 'En charge', it: 'In carica',
      pt: 'Carregando', zh: '充电中', ja: '充電中', ko: '충전 중',
    },
    'batpage.state_plugged': {
      en: 'Plugged in', es: 'Con cargador', fr: 'Sur secteur', it: 'Collegata',
      pt: 'Na tomada', zh: '已插电', ja: '接続中', ko: '전원 연결',
    },
    'batpage.state_battery': {
      en: 'On battery', es: 'Con batería', fr: 'Sur batterie', it: 'A batteria',
      pt: 'Na bateria', zh: '使用电池', ja: 'バッテリー駆動', ko: '배터리 사용',
    },
    'batpage.power': {
      en: 'Power', es: 'Potencia', fr: 'Puissance', it: 'Potenza',
      pt: 'Potência', zh: '功率', ja: '電力', ko: '전력',
    },
    'batpage.limit_short': {
      en: 'Limit', es: 'Límite', fr: 'Limite', it: 'Limite',
      pt: 'Limite', zh: '上限', ja: '上限', ko: '제한',
    },
    'batpage.cycles_unreported': {
      en: 'Not reported by this battery', es: 'Esta batería no los informa',
      fr: 'Non indiqué par cette batterie', it: 'Non indicati da questa batteria',
      pt: 'Esta bateria não informa', zh: '此电池未提供', ja: 'このバッテリーは非対応',
      ko: '이 배터리는 알려주지 않음',
    },
    'batpage.not_charging': {
      en: '0 W · not charging', es: '0 W · sin cargar', fr: '0 W · pas en charge', it: '0 W · non in carica',
      pt: '0 W · sem carregar', zh: '0 W · 未在充电', ja: '0 W · 充電停止中', ko: '0 W · 충전 안 함',
    },
    'batpage.graph_hours': {
      en: 'Charge in the last {n} h', es: 'Carga en las últimas {n} h', fr: 'Charge sur les {n} dernières h',
      it: 'Carica nelle ultime {n} h', pt: 'Carga nas últimas {n} h', zh: '最近 {n} 小时的电量',
      ja: '直近 {n} 時間の充電残量', ko: '최근 {n}시간의 충전량',
    },
    'batpage.graph_minutes': {
      en: 'Charge in the last {n} min', es: 'Carga en los últimos {n} min',
      fr: 'Charge sur les {n} dernières min', it: 'Carica negli ultimi {n} min',
      pt: 'Carga nos últimos {n} min', zh: '最近 {n} 分钟的电量', ja: '直近 {n} 分の充電残量',
      ko: '최근 {n}분의 충전량',
    },
    'batpage.power_graph': {
      en: 'Charging and discharging power', es: 'Potencia de carga y descarga',
      fr: 'Puissance de charge et de décharge', it: 'Potenza di carica e scarica',
      pt: 'Potência de carga e descarga', zh: '充电和放电功率', ja: '充電と放電の電力',
      ko: '충전 및 방전 전력',
    },
    'batpage.history_failed': {
      en: 'Could not read the stored history. The graphs show only this session.',
      es: 'No se pudo leer el historial guardado. Las gráficas muestran solo esta sesión.',
      fr: 'Impossible de lire l’historique enregistré. Les graphiques ne montrent que cette session.',
      it: 'Impossibile leggere la cronologia salvata. I grafici mostrano solo questa sessione.',
      pt: 'Não foi possível ler o histórico guardado. Os gráficos mostram apenas esta sessão.',
      zh: '无法读取已保存的历史记录。图表仅显示本次会话。',
      ja: '保存された履歴を読み込めませんでした。グラフはこのセッションのみを表示します。',
      ko: '저장된 기록을 읽을 수 없습니다. 그래프는 이번 세션만 표시합니다.',
    },
    'batpage.retry': {
      en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova',
      pt: 'Tentar de novo', zh: '重试', ja: '再試行', ko: '다시 시도',
    },
    'batpage.limit_switch': {
      en: 'Charge only up to {n} % to look after the battery',
      es: 'Cargar solo hasta {n} % para cuidar la batería',
      fr: 'Charger seulement jusqu’à {n} % pour ménager la batterie',
      it: 'Carica solo fino a {n} % per preservare la batteria',
      pt: 'Carregar só até {n} % para preservar a bateria',
      zh: '仅充到 {n}% 以保护电池',
      ja: 'バッテリーを長持ちさせるため {n} % まで充電する',
      ko: '배터리 보호를 위해 {n}%까지만 충전',
    },
    'batpage.limit_none': {
      en: 'This computer offers no charge limit.',
      es: 'Este equipo no permite limitar la carga.',
      fr: 'Cet ordinateur ne propose pas de limite de charge.',
      it: 'Questo computer non offre un limite di carica.',
      pt: 'Este computador não oferece limite de carga.',
      zh: '此电脑不支持充电上限。',
      ja: 'このコンピューターには充電の上限を設定する機能がありません。',
      ko: '이 컴퓨터는 충전 제한을 지원하지 않습니다.',
    },
    'batpage.graph': {
      en: 'Charge this session (last 15 minutes)',
      es: 'Carga en esta sesión (últimos 15 minutos)',
      fr: 'Charge pendant cette session (15 dernières minutes)',
      it: 'Carica in questa sessione (ultimi 15 minuti)',
      pt: 'Carga nesta sessão (últimos 15 minutos)',
      zh: '本次会话电量（最近 15 分钟）',
      ja: 'このセッションの充電残量（直近 15 分）',
      ko: '이번 세션의 충전량(최근 15분)',
    },
    'batpage.limit': {
      en: 'Charge limit', es: 'Límite de carga', fr: 'Limite de charge', it: 'Limite di carica',
      pt: 'Limite de carga', zh: '充电上限', ja: '充電の上限', ko: '충전 제한',
    },
    'batpage.limit_new': {
      en: 'New limit (%)', es: 'Nuevo límite (%)', fr: 'Nouvelle limite (%)', it: 'Nuovo limite (%)',
      pt: 'Novo limite (%)', zh: '新上限（%）', ja: '新しい上限（%）', ko: '새 제한(%)',
    },
    'batpage.apply': {
      en: 'Apply', es: 'Aplicar', fr: 'Appliquer', it: 'Applica',
      pt: 'Aplicar', zh: '应用', ja: '適用', ko: '적용',
    },
    'batpage.applying': {
      en: 'Applying…', es: 'Aplicando…', fr: 'Application…', it: 'Applicazione…',
      pt: 'Aplicando…', zh: '正在应用…', ja: '適用中…', ko: '적용 중…',
    },
    'batpage.hint': {
      en: 'From 20 to 100 %. Stopping at 80 % is easier on the battery.',
      es: 'De 20 a 100 %. Parar en 80 % cuida más la batería.',
      fr: 'De 20 à 100 %. S’arrêter à 80 % ménage la batterie.',
      it: 'Da 20 a 100 %. Fermarsi all’80 % preserva la batteria.',
      pt: 'De 20 a 100 %. Parar em 80 % preserva a bateria.',
      zh: '可设 20% 至 100%。充到 80% 为止更有利于电池。',
      ja: '20～100 % を指定できます。80 % で止めるとバッテリーが長持ちします。',
      ko: '20~100% 사이로 정합니다. 80%에서 멈추면 배터리에 무리가 덜 갑니다.',
    },
    'batpage.invalid': {
      en: 'Type a whole number from 20 to 100. Nothing was changed.',
      es: 'Escribe un número entero de 20 a 100. No se cambió nada.',
      fr: 'Saisissez un nombre entier de 20 à 100. Rien n’a été modifié.',
      it: 'Inserisci un numero intero da 20 a 100. Non è stato modificato nulla.',
      pt: 'Digite um número inteiro de 20 a 100. Nada foi alterado.',
      zh: '请输入 20 到 100 之间的整数。未做任何更改。',
      ja: '20～100 の整数を入力してください。何も変更されていません。',
      ko: '20에서 100 사이의 정수를 입력하세요. 변경된 것은 없습니다.',
    },
    'batpage.failed': {
      en: 'Could not change the charge limit. Check the current limit and try again.',
      es: 'No se pudo cambiar el límite de carga. Revisa el límite actual e inténtalo de nuevo.',
      fr: 'Impossible de modifier la limite de charge. Vérifiez la limite actuelle et réessayez.',
      it: 'Impossibile modificare il limite di carica. Controlla il limite attuale e riprova.',
      pt: 'Não foi possível alterar o limite de carga. Verifique o limite atual e tente novamente.',
      zh: '无法更改充电上限。请查看当前上限后重试。',
      ja: '充電の上限を変更できませんでした。現在の上限を確認して、もう一度お試しください。',
      ko: '충전 제한을 변경할 수 없습니다. 현재 제한을 확인한 뒤 다시 시도하세요.',
    },
    'batpage.no_battery': {
      en: 'No battery: this computer reports none.',
      es: 'Sin batería: este equipo no informa ninguna.',
      fr: 'Aucune batterie : cet ordinateur n’en signale pas.',
      it: 'Nessuna batteria: questo computer non ne segnala.',
      pt: 'Sem bateria: este computador não indica nenhuma.',
      zh: '没有电池：此电脑未报告任何电池。',
      ja: 'バッテリーなし：このコンピューターにはバッテリーがありません。',
      ko: '배터리 없음: 이 컴퓨터에서 배터리가 보고되지 않습니다.',
    },
    'batpage.no_data': {
      en: 'No data', es: 'Sin datos', fr: 'Aucune donnée', it: 'Nessun dato',
      pt: 'Sem dados', zh: '无数据', ja: 'データなし', ko: '데이터 없음',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  // [slot, model key, unit] of the detail rows
  const ROWS = [
    ['energy-design', 'energyDesignWh', ' Wh'],
    ['energy-full', 'energyFullWh', ' Wh'],
    ['energy-now', 'energyNowWh', ' Wh'],
    ['voltage', 'voltageV', ' V'],
  ];
  // [slot, label key] of the big figures
  const FIGURES = [
    ['charge', 'batpage.charge'],
    ['state', 'batpage.state'],
    ['health', 'batpage.health'],
    ['cycles', 'batpage.cycles'],
    ['power', 'batpage.power'],
    ['limit', 'batpage.limit_short'],
  ];
  const LIMIT_DEFAULT = 80; // what the switch asks for when it is turned on

  function numOrNull(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  function extractBatteryModel(snapshot) {
    const raw = snapshot && snapshot.battery;
    const bat = raw && typeof raw === 'object' ? raw : null;
    const read = (key) => numOrNull(bat && bat[key]);
    return {
      present: Boolean(bat),
      charge: read('capacity'),
      health: read('health_percent'),
      // firmware that does not count cycles reports 0
      cycles: read('cycle_count') || null,
      zeroCycles: read('cycle_count') === 0,
      status: bat && typeof bat.status === 'string' ? bat.status : null,
      onAc: bat && typeof bat.on_ac === 'boolean' ? bat.on_ac : null,
      watts: read('watts'),
      energyNowWh: read('energy_now_wh'),
      energyFullWh: read('energy_full_wh'),
      energyDesignWh: read('energy_full_design_wh'),
      voltageV: read('voltage_v'),
      chargeLimit: read('charge_limit'),
    };
  }

  function stateKey(m) {
    if (m.status === 'Charging') return 'batpage.state_charging';
    if (m.onAc === true) return 'batpage.state_plugged';
    if (m.onAc === false || m.status === 'Discharging') return 'batpage.state_battery';
    return null;
  }

  // The stored history from its first reading on. Null when the read failed; empty series when
  // nothing is stored yet.
  function storedHistory(reply) {
    const bat = reply && reply.ok === true ? reply.battery : null;
    if (!bat || !Array.isArray(bat.pct) || !Array.isArray(bat.watts)) return null;
    const read = (v) => numOrNull(v) !== null;
    const first = bat.pct.findIndex((v, i) => read(v) || read(bat.watts[i]));
    if (first < 0 || bat.pct.filter(read).length < 2) return { pct: [], watts: [], seconds: 0 };
    const pct = bat.pct.slice(first);
    return { pct, watts: bat.watts.slice(first), seconds: pct.length * (numOrNull(reply.bucket_s) || 0) };
  }

  function createBatteryPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || root;
    const container = opts.container || (doc && doc.getElementById('page-bat'));
    if (!container) throw new TypeError('createBatteryPage requires a container element');
    const graphApi = opts.graph || (root && root.RogV25Graph);
    if (!graphApi) throw new Error('RogV25Graph is required for createBatteryPage');
    const t = opts.t || (win && win.t) || ((key) => key);
    const rog = opts.rog || (win && win.rog) || null;

    let lastSnapshot = opts.snapshot || null;
    let received = Boolean(lastSnapshot); // false while the first snapshot is still on its way
    let edited = false;
    let busy = false;
    let destroyed = false;
    let errorKey = null;
    const session = graphApi.createRingBuffer(HIST_CAPACITY);
    const sessionWatts = graphApi.createRingBuffer(HIST_CAPACITY);
    let samples = 0;
    let stored = null;
    let historyFailed = false;
    let reading = false;
    let onScreen = false;
    let asked = 0;
    let askedAt = 0;

    const figure = ([slot]) => '<div class="v25-pw-stat">'
      + `<dt class="v25-lb" data-v25-battery="lbl-${slot}"></dt>`
      + `<dd class="v25-pw-big" data-v25-battery="${slot}">${DASH}</dd>`
      + '</div>';
    const fact = (slot) => '<div class="v25-pw-fact">'
      + `<dt class="v25-lb" data-v25-battery="lbl-${slot}"></dt>`
      + `<dd data-v25-battery="${slot}">${DASH}</dd>`
      + '</div>';

    // render() writes every text; the button also starts named
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-battery="title"></h1>'
      + '</header>'
      + '<div class="v25-lb" role="status" data-v25-battery="notice"></div>'
      + '<div class="v25-pw-split" data-v25-battery="split"><div class="v25-pw-main">'
      + '<div data-v25-battery="graph" tabindex="-1"></div>'
      + '<div data-v25-battery="power-graph"></div>'
      + '<div class="v25-pw-history" data-v25-battery="history-error" hidden>'
      + '<span class="v25-lb" role="alert" data-v25-battery="history-text"></span>'
      + `<button type="button" class="v25-btn" data-v25-battery="history-retry">${t('batpage.retry')}</button>`
      + '</div>'
      + '<section class="v25-card" data-v25-battery="limit-card">'
      + '<h2 class="v25-ch" data-v25-battery="lbl-limit-title"></h2>'
      + '<button type="button" role="switch" aria-checked="false" class="v25-pw-switch"'
      + ' data-v25-battery="limit-switch" hidden>'
      + '<span data-v25-battery="limit-switch-text"></span>'
      + '<span class="v25-pw-knob" aria-hidden="true"></span>'
      + '</button>'
      + '<span class="v25-pw-track v25-pw-limit-track" data-v25-battery="limit-track" hidden>'
      + '<span class="v25-pw-fill" data-v25-battery="limit-bar"></span></span>'
      + '<div class="v25-lb" data-v25-battery="limit-none" hidden></div>'
      + '<div class="v25-fan-actions" data-v25-battery="limit-form" hidden>'
      + '<label class="v25-lb" for="v25-battery-limit" data-v25-battery="lbl-limit-input"></label>'
      + '<input id="v25-battery-limit" type="number" class="v25-fan-in" data-v25-battery="limit-input"'
      + ` min="${LIMIT_MIN}" max="${LIMIT_MAX}" step="1" aria-describedby="v25-battery-limit-hint">`
      + `<button type="button" class="v25-btn" data-v25-battery="limit-apply">${t('batpage.apply')}</button>`
      + '</div>'
      + '<div class="v25-lb" id="v25-battery-limit-hint" data-v25-battery="limit-hint" hidden></div>'
      + '<div role="alert" data-v25-battery="limit-error"></div>'
      + '</section>'
      + '</div>'
      + '<div class="v25-pw-side">'
      + `<dl class="v25-pw-figures">${FIGURES.map(figure).join('')}</dl>`
      + `<dl class="v25-pw-facts">${ROWS.map(([slot]) => fact(slot)).join('')}</dl>`
      + '</div>'
      + '</div>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-battery]')) {
      refs[el.getAttribute('data-v25-battery')] = el;
    }
    const input = refs['limit-input'];
    const button = refs['limit-apply'];

    const toggle = refs['limit-switch'];
    const retry = refs['history-retry'];

    // placeholders: a label exists only if it is not empty at creation
    const makeGraph = (el, resource, height) => graphApi.createGraphController(el, {
      document: doc, resource, height, tl: DASH, tr: DASH,
    });
    const graph = makeGraph(refs.graph, 'bat', 160);
    const powerGraph = makeGraph(refs['power-graph'], 'gpu', 90);

    const canSet = () => Boolean(rog) && typeof rog.setBatteryLimit === 'function';

    function setText(el, text) {
      // an unchanged live region must not be written again, or it is read out every second
      if (el.textContent !== text) el.textContent = text;
    }

    function setHidden(el, hidden) {
      if (el.hidden !== hidden) el.hidden = hidden;
    }

    // the stored history is drawn when it reaches further back than what this session has seen
    function renderGraphs() {
      const longer = stored && stored.seconds > Math.min(samples, HIST_CAPACITY);
      const pct = longer ? stored.pct : session.slice();
      const watts = longer ? stored.watts : sessionWatts.slice();
      let label = t('batpage.graph');
      if (longer && stored.seconds >= 5400) {
        label = t('batpage.graph_hours').replace('{n}', String(Math.round(stored.seconds / 3600)));
      } else if (longer) {
        label = t('batpage.graph_minutes').replace('{n}', String(Math.round(stored.seconds / 60)));
      }
      for (const el of [refs.graph, refs['power-graph']]) {
        if (longer) el.setAttribute('data-stored', '');
        else el.removeAttribute('data-stored');
      }
      const peak = watts.reduce((top, v) => (v > top ? v : top), 100);
      const max = Math.ceil(peak / 25) * 25;
      graph.setLabels({ tl: label, tr: '100 %' });
      graph.update(pct, null);
      powerGraph.setLabels({ tl: t('batpage.power_graph'), tr: `${max} W` });
      powerGraph.update(watts, null, { max });
    }

    function render() {
      const m = extractBatteryModel(lastSnapshot);
      setText(refs.title, t('v25.page.bat'));
      let notice = '';
      if (received && !lastSnapshot) notice = t('batpage.no_data');
      else if (received && !m.present) notice = t('batpage.no_battery');
      setText(refs.notice, notice);
      // a computer without a battery has no graphs, figures or limit to show
      setHidden(refs.split, Boolean(lastSnapshot) && !m.present);

      for (const [slot, key] of FIGURES) setText(refs[`lbl-${slot}`], t(key));
      setText(refs.charge, m.charge === null ? DASH : `${m.charge} %`);
      const state = stateKey(m);
      setText(refs.state, state ? t(state) : DASH);
      setText(refs.health, m.health === null ? DASH : `${m.health} %`);
      let cycles = m.cycles === null ? DASH : String(m.cycles);
      if (m.zeroCycles) cycles = t('batpage.cycles_unreported');
      setText(refs.cycles, cycles);
      // a sentence is not a figure: it is written small, like the other notes
      const size = m.zeroCycles ? 'v25-lb' : 'v25-pw-big';
      if (refs.cycles.className !== size) refs.cycles.className = size;
      let power = DASH;
      if (m.watts !== null) {
        const watts = Math.round(m.watts * 10) / 10;
        power = watts === 0 && m.status === 'Not charging' ? t('batpage.not_charging') : `${watts} W`;
      }
      setText(refs.power, power);
      setText(refs.limit, m.chargeLimit === null ? DASH : `${m.chargeLimit} %`);

      for (const [slot, key, unit] of ROWS) {
        setText(refs[`lbl-${slot}`], t(`batpage.${slot.replace('-', '_')}`));
        setText(refs[slot], m[key] === null ? DASH : `${m[key]}${unit}`);
      }
      setText(refs['lbl-limit-title'], t('batpage.limit'));
      const offered = m.chargeLimit !== null && canSet();
      const limited = m.chargeLimit !== null && m.chargeLimit < LIMIT_MAX;
      setHidden(toggle, !offered);
      setHidden(refs['limit-track'], m.chargeLimit === null);
      refs['limit-bar'].style.width = `${m.chargeLimit === null ? 0 : Math.max(0, Math.min(100, m.chargeLimit))}%`;
      toggle.setAttribute('aria-checked', String(limited));
      setText(refs['limit-switch-text'],
        t('batpage.limit_switch').replace('{n}', String(limited ? m.chargeLimit : LIMIT_DEFAULT)));
      // without a limit the card says why, or only a dash while there is no reading
      setHidden(refs['limit-none'], m.chargeLimit !== null);
      setText(refs['limit-none'], m.present ? t('batpage.limit_none') : DASH);
      setHidden(refs['limit-form'], !offered);
      setHidden(refs['limit-hint'], !offered);
      setText(refs['lbl-limit-input'], t('batpage.limit_new'));
      setText(refs['limit-hint'], t('batpage.hint'));
      setText(button, t(busy ? 'batpage.applying' : 'batpage.apply'));
      // aria-disabled, not disabled: a disabled button drops the keyboard focus
      for (const el of [button, toggle]) {
        if (busy) el.setAttribute('aria-disabled', 'true');
        else el.removeAttribute('aria-disabled');
      }
      input.readOnly = busy;
      setText(refs['limit-error'], errorKey ? t(errorKey) : '');

      setHidden(refs['history-error'], !historyFailed);
      setText(refs['history-text'], historyFailed ? t('batpage.history_failed') : '');
      setText(retry, t('batpage.retry'));
      if (reading) retry.setAttribute('aria-disabled', 'true');
      else retry.removeAttribute('aria-disabled');

      renderGraphs();
    }

    async function askHistory() {
      if (!rog || typeof rog.historyQuery !== 'function') return;
      const token = ++asked;
      askedAt = Date.now();
      reading = true;
      let reply = null;
      try {
        reply = await rog.historyQuery('24h');
      } catch (_) { /* told below, in the page's own words */ }
      if (destroyed || token !== asked) return;
      reading = false;
      const read = storedHistory(reply);
      stored = read; // after a failed read an older one is not drawn under "only this session"
      const hadFocus = doc.activeElement === retry;
      historyFailed = !read;
      render();
      // the retry button leaves with the message: the focus goes to what it brought back
      if (hadFocus && !historyFailed) refs.graph.focus();
    }

    // the history is read when the page comes on screen and every 5 minutes (one stored point) while
    // it stays there, never per tick
    function watchScreen() {
      const visible = !container.hidden;
      if (visible && (!onScreen || Date.now() - askedAt >= HISTORY_REFRESH_MS)) askHistory();
      onScreen = visible;
    }

    // the field follows the snapshot until the user types in it
    function syncInput() {
      const limit = extractBatteryModel(lastSnapshot).chargeLimit;
      if (limit === null) {
        edited = false;
        // the refused entry is gone with the field; a failed change stays told
        if (errorKey === 'batpage.invalid') errorKey = null;
      }
      if (edited) return;
      const next = limit === null ? '' : String(limit);
      if (input.value !== next) input.value = next;
    }

    async function apply(value) {
      if (busy || !canSet() || extractBatteryModel(lastSnapshot).chargeLimit === null) return;
      if (!Number.isInteger(value) || value < LIMIT_MIN || value > LIMIT_MAX) {
        errorKey = 'batpage.invalid';
        render();
        return;
      }
      busy = true;
      errorKey = null;
      render();
      let ok = false;
      try {
        const reply = await rog.setBatteryLimit(value);
        ok = Boolean(reply && reply.ok);
      } catch (_) {
        // the reply may carry command lines and paths: the page tells it in its own words
      }
      if (destroyed) return;
      busy = false;
      edited = false;
      // after a success the next snapshot fills the field; the old one would flash the old limit
      if (!ok) {
        errorKey = 'batpage.failed';
        syncInput();
      }
      render();
    }

    input.addEventListener('input', () => {
      edited = true;
      errorKey = null;
      setText(refs['limit-error'], '');
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') apply(Number(input.value));
    });
    button.addEventListener('click', () => apply(Number(input.value)));
    toggle.addEventListener('click', () => {
      const limit = extractBatteryModel(lastSnapshot).chargeLimit;
      // the switch drops what was being typed: the field then follows what is read back
      edited = false;
      apply(limit < LIMIT_MAX ? LIMIT_MAX : LIMIT_DEFAULT);
    });
    retry.addEventListener('click', () => {
      if (reading) return;
      askHistory();
      render();
    });

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      received = true;
      if (!updateOpts || updateOpts.push !== false) {
        const m = extractBatteryModel(lastSnapshot);
        session.push(m.charge);
        sessionWatts.push(m.watts);
        samples += 1;
      }
      syncInput();
      render();
      watchScreen();
    }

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
        destroyed = true;
        graph.destroy();
        powerGraph.destroy();
        container.replaceChildren();
      },
    };
  }

  const api = { extractBatteryModel, createBatteryPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageBattery = api;
})(typeof window !== 'undefined' ? window : null);
