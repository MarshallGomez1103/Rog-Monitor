/*
 * v25 Battery page: charge, health, cycles, energy, voltage, a charge graph of this session
 * and the charge limit, the only thing the page changes.
 * Classic IIFE exposing window.RogV25PageBattery and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  // one sample per second: the graph holds the last 15 minutes
  const HIST_CAPACITY = 900;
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
      en: 'Charge cycles', es: 'Ciclos de carga', fr: 'Cycles de charge', it: 'Cicli di carica',
      pt: 'Ciclos de carga', zh: '循环次数', ja: '充電サイクル数', ko: '충전 사이클',
    },
    'batpage.energy_now': {
      en: 'Energy now', es: 'Energía actual', fr: 'Énergie actuelle', it: 'Energia attuale',
      pt: 'Energia atual', zh: '当前能量', ja: '現在の電力量', ko: '현재 에너지',
    },
    'batpage.energy_full': {
      en: 'Full charge capacity', es: 'Capacidad con carga completa', fr: 'Capacité à pleine charge',
      it: 'Capacità a piena carica', pt: 'Capacidade com carga total', zh: '满充容量',
      ja: '満充電容量', ko: '완충 용량',
    },
    'batpage.energy_design': {
      en: 'Design capacity', es: 'Capacidad de diseño', fr: 'Capacité d’origine', it: 'Capacità di progetto',
      pt: 'Capacidade de projeto', zh: '设计容量', ja: '設計容量', ko: '설계 용량',
    },
    'batpage.voltage': {
      en: 'Voltage', es: 'Voltaje', fr: 'Tension', it: 'Tensione',
      pt: 'Tensão', zh: '电压', ja: '電圧', ko: '전압',
    },
    'batpage.details': {
      en: 'Details', es: 'Detalles', fr: 'Détails', it: 'Dettagli',
      pt: 'Detalhes', zh: '详细信息', ja: '詳細', ko: '세부 정보',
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
    'batpage.limit_now': {
      en: 'Current limit', es: 'Límite actual', fr: 'Limite actuelle', it: 'Limite attuale',
      pt: 'Limite atual', zh: '当前上限', ja: '現在の上限', ko: '현재 제한',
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
      en: 'No battery', es: 'Sin batería', fr: 'Aucune batterie', it: 'Nessuna batteria',
      pt: 'Sem bateria', zh: '没有电池', ja: 'バッテリーなし', ko: '배터리 없음',
    },
    'batpage.no_data': {
      en: 'No data', es: 'Sin datos', fr: 'Aucune donnée', it: 'Nessun dato',
      pt: 'Sem dados', zh: '无数据', ja: 'データなし', ko: '데이터 없음',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  // [slot, model key, unit]
  const ROWS = [
    ['charge', 'charge', ' %'],
    ['health', 'health', ' %'],
    ['cycles', 'cycles', ''],
    ['energy-now', 'energyNowWh', ' Wh'],
    ['energy-full', 'energyFullWh', ' Wh'],
    ['energy-design', 'energyDesignWh', ' Wh'],
    ['voltage', 'voltageV', ' V'],
  ];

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
      energyNowWh: read('energy_now_wh'),
      energyFullWh: read('energy_full_wh'),
      energyDesignWh: read('energy_full_design_wh'),
      voltageV: read('voltage_v'),
      chargeLimit: read('charge_limit'),
    };
  }

  function kvRow(slot) {
    return '<div class="v25-kv-row">'
      + `<dt class="v25-kv-key" data-v25-battery="lbl-${slot}"></dt>`
      + `<dd class="v25-kv-val" data-v25-battery="${slot}">${DASH}</dd>`
      + '</div>';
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
    const history = graphApi.createRingBuffer(HIST_CAPACITY);

    // render() writes every text; the button also starts named
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-battery="title"></h1>'
      + '<span class="v25-page-sub" role="status" data-v25-battery="notice"></span>'
      + '</header>'
      + '<div class="v25-split"><div class="v25-split-main">'
      + '<section class="v25-card"><div data-v25-battery="graph"></div></section>'
      + '<section class="v25-card">'
      + '<h2 class="v25-ch" data-v25-battery="lbl-limit-title"></h2>'
      + `<dl class="v25-kv-list">${kvRow('limit')}</dl>`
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
      + '<aside class="v25-split-side"><section class="v25-card">'
      + '<h2 class="v25-ch" data-v25-battery="lbl-details"></h2>'
      + `<dl class="v25-kv-list">${ROWS.map(([slot]) => kvRow(slot)).join('')}</dl>`
      + '</section></aside>'
      + '</div>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-battery]')) {
      refs[el.getAttribute('data-v25-battery')] = el;
    }
    const input = refs['limit-input'];
    const button = refs['limit-apply'];

    const graph = graphApi.createGraphController(refs.graph, {
      document: doc,
      resource: 'bat',
      height: 150,
      // placeholders: a label exists only if it is not empty at creation
      tl: DASH,
      tr: DASH,
    });

    const canSet = () => Boolean(rog) && typeof rog.setBatteryLimit === 'function';

    function setText(el, text) {
      // an unchanged live region must not be written again, or it is read out every second
      if (el.textContent !== text) el.textContent = text;
    }

    function render() {
      const m = extractBatteryModel(lastSnapshot);
      setText(refs.title, t('v25.page.bat'));
      let notice = '';
      if (received && !lastSnapshot) notice = t('batpage.no_data');
      else if (received && !m.present) notice = t('batpage.no_battery');
      setText(refs.notice, notice);

      for (const [slot, key, unit] of ROWS) {
        setText(refs[`lbl-${slot}`], t(`batpage.${slot.replace('-', '_')}`));
        setText(refs[slot], m[key] === null ? DASH : `${m[key]}${unit}`);
      }
      setText(refs['lbl-details'], t('batpage.details'));
      setText(refs['lbl-limit-title'], t('batpage.limit'));
      setText(refs['lbl-limit'], t('batpage.limit_now'));
      setText(refs.limit, m.chargeLimit === null ? DASH : `${m.chargeLimit} %`);

      const offered = m.chargeLimit !== null && canSet();
      refs['limit-form'].hidden = !offered;
      refs['limit-hint'].hidden = !offered;
      setText(refs['lbl-limit-input'], t('batpage.limit_new'));
      setText(refs['limit-hint'], t('batpage.hint'));
      setText(button, t(busy ? 'batpage.applying' : 'batpage.apply'));
      // aria-disabled, not disabled: a disabled button drops the keyboard focus
      if (busy) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
      input.readOnly = busy;
      setText(refs['limit-error'], errorKey ? t(errorKey) : '');

      graph.setLabels({ tl: t('batpage.graph'), tr: '100 %' });
      graph.update(history.slice(), null);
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

    async function apply() {
      if (busy || !canSet() || extractBatteryModel(lastSnapshot).chargeLimit === null) return;
      const value = Number(input.value);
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
      if (event.key === 'Enter') apply();
    });
    button.addEventListener('click', apply);

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      received = true;
      if (!updateOpts || updateOpts.push !== false) history.push(extractBatteryModel(lastSnapshot).charge);
      syncInput();
      render();
    }

    if (lastSnapshot) {
      update(lastSnapshot);
    } else {
      render();
    }

    return {
      update,
      refreshLabels: render,
      destroy() {
        destroyed = true;
        graph.destroy();
        container.replaceChildren();
      },
    };
  }

  const api = { extractBatteryModel, createBatteryPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageBattery = api;
})(typeof window !== 'undefined' ? window : null);
