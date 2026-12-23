/*
 * v25 Events page: the event list, its filters and the export.
 * event-detail.js draws the list; this file places it in the page and says when there is nothing
 * to draw yet or the readings stopped.
 * Classic IIFE exposing window.RogV25PageEvents and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const WAIT_MS = 10000;

  const TEXT = {
    'evpage.export': {
      en: 'Export', es: 'Exportar', fr: 'Exporter', it: 'Esporta', pt: 'Exportar', zh: '导出', ja: 'エクスポート', ko: '내보내기',
    },
    'evpage.source': {
      en: 'Source', es: 'Origen', fr: 'Origine', it: 'Origine', pt: 'Origem', zh: '来源', ja: '発生元', ko: '출처',
    },
    'evpage.severity': {
      en: 'Severity', es: 'Gravedad', fr: 'Gravité', it: 'Gravità', pt: 'Gravidade', zh: '级别', ja: '重要度', ko: '심각도',
    },
    'evpage.loading': {
      en: 'Waiting for the first reading…', es: 'Esperando la primera lectura…', fr: 'En attente de la première mesure…',
      it: 'In attesa della prima lettura…', pt: 'A aguardar a primeira leitura…', zh: '正在等待第一次读数…',
      ja: '最初の読み取りを待っています…', ko: '첫 번째 측정값을 기다리는 중…',
    },
    'evpage.nothing': {
      en: 'Nothing has been read from the computer yet, so this list is still blank. Try again.',
      es: 'Todavía no se ha leído nada del equipo, así que la lista sigue en blanco. Vuelve a intentarlo.',
      fr: 'Rien n’a encore été lu sur l’ordinateur, la liste reste donc vide. Réessayez.',
      it: 'Non è stato ancora letto nulla dal computer, quindi l’elenco è ancora vuoto. Riprova.',
      pt: 'Ainda não foi lido nada do computador, por isso a lista continua em branco. Tente novamente.',
      zh: '尚未从电脑读取到任何数据，因此列表仍为空白。请重试。',
      ja: 'パソコンからまだ何も読み取れていないため、一覧は空白のままです。もう一度お試しください。',
      ko: '아직 컴퓨터에서 읽은 값이 없어 목록이 비어 있습니다. 다시 시도하세요.',
    },
    'evpage.retry': {
      en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova', pt: 'Tentar novamente', zh: '重试', ja: '再試行', ko: '다시 시도',
    },
    'evpage.none_title': {
      en: 'No events yet', es: 'Aún no hay eventos', fr: 'Aucun événement pour le moment', it: 'Ancora nessun evento',
      pt: 'Ainda não há eventos', zh: '暂无事件', ja: 'イベントはまだありません', ko: '아직 이벤트가 없습니다',
    },
    'evpage.none_hint': {
      en: 'Warnings about temperature, fans, power, memory and disks will appear here.',
      es: 'Aquí aparecerán los avisos de temperatura, ventiladores, potencia, memoria y discos.',
      fr: 'Les alertes de température, de ventilateurs, de puissance, de mémoire et de disques s’afficheront ici.',
      it: 'Qui compariranno gli avvisi su temperatura, ventole, potenza, memoria e dischi.',
      pt: 'Os avisos de temperatura, ventoinhas, potência, memória e discos aparecem aqui.',
      zh: '温度、风扇、功耗、内存和磁盘的警告会显示在这里。',
      ja: '温度、ファン、電力、メモリ、ディスクの警告がここに表示されます。',
      ko: '온도, 팬, 전력, 메모리, 디스크 경고가 여기에 표시됩니다.',
    },
    'evpage.no_match': {
      en: 'No events match these filters. Choose All to see them again.',
      es: 'Ningún evento coincide con estos filtros. Elige Todos para volver a verlos.',
      fr: 'Aucun événement ne correspond à ces filtres. Choisissez Tous pour les revoir.',
      it: 'Nessun evento corrisponde a questi filtri. Scegli Tutti per rivederli.',
      pt: 'Nenhum evento corresponde a estes filtros. Escolha Todos para os voltar a ver.',
      zh: '没有符合这些筛选条件的事件。选择“全部”即可再次查看。',
      ja: 'この条件に一致するイベントはありません。「すべて」を選ぶと再表示されます。',
      ko: '이 필터에 맞는 이벤트가 없습니다. 전체를 선택하면 다시 볼 수 있습니다.',
    },
    'evpage.stale': {
      en: 'Readings stopped. This list is not being updated.',
      es: 'Las lecturas se detuvieron. Esta lista no se está actualizando.',
      fr: 'Les mesures se sont arrêtées. Cette liste n’est plus actualisée.',
      it: 'Le letture si sono interrotte. Questo elenco non si sta aggiornando.',
      pt: 'As leituras pararam. Esta lista não está a ser atualizada.',
      zh: '读数已停止。此列表未在更新。',
      ja: '読み取りが停止しました。この一覧は更新されていません。',
      ko: '측정이 중단되었습니다. 이 목록은 업데이트되지 않고 있습니다.',
    },
    'evpage.help': {
      en: '<b>Thermal throttling:</b> the processor slows down for a moment to stay under about 100 °C. If it happens often, cooling is not keeping up: raise the fan limit or choose a lower profile.',
      es: '<b>Thermal throttling:</b> el procesador baja su velocidad un momento para no pasar de unos 100 °C. Si ocurre a menudo, la refrigeración no basta: sube el límite de los ventiladores o elige un perfil más bajo.',
      fr: '<b>Throttling thermique :</b> le processeur ralentit un instant pour rester sous 100 °C environ. Si cela arrive souvent, le refroidissement ne suit pas : relevez la limite des ventilateurs ou baissez le profil.',
      it: '<b>Throttling termico:</b> il processore rallenta un istante per restare sotto circa 100 °C. Se succede spesso, il raffreddamento non basta: alza il limite delle ventole o scegli un profilo più basso.',
      pt: '<b>Thermal throttling:</b> o processador abranda um instante para ficar abaixo de cerca de 100 °C. Se acontecer muitas vezes, a refrigeração não chega: suba o limite das ventoinhas ou escolha um perfil mais baixo.',
      zh: '<b>热降频：</b>处理器会短暂降速，使温度保持在约 100 °C 以下。如果经常发生，说明散热不足：请提高风扇上限或选择更低的性能模式。',
      ja: '<b>サーマルスロットリング：</b>プロセッサは約 100 °C を超えないよう一時的に速度を下げます。頻繁に起きる場合は冷却が足りません。ファンの上限を上げるか、低いプロファイルを選んでください。',
      ko: '<b>열 스로틀링:</b> 프로세서는 약 100 °C 를 넘지 않도록 잠시 속도를 낮춥니다. 자주 발생하면 냉각이 부족한 것입니다. 팬 상한을 높이거나 더 낮은 프로필을 선택하세요.',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  function createEventsPage({ container, t }) {
    const doc = container.ownerDocument;
    const page = root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.ev', blocks: ['events-block'] });
    const block = doc.getElementById('events-block');
    if (!block) return page;

    // data-i18n keeps these translated; setting the text covers the time before the next apply().
    const label = (el, key) => {
      el.setAttribute('data-i18n', key);
      el.innerHTML = t(key);
    };
    const make = (tag, className) => {
      const el = doc.createElement(tag);
      el.className = className;
      return el;
    };

    // one title: the block's own heading goes and Export, already wired, moves next to the page title
    const exportButton = doc.getElementById('export-events');
    exportButton.className = 'v25-btn';
    label(exportButton, 'evpage.export');
    container.querySelector('.v25-page-head').appendChild(exportButton);
    block.querySelector('h2')?.remove();

    const list = doc.getElementById('events');
    doc.getElementById('events-more').className = 'v25-btn';
    label(doc.getElementById('events-help'), 'evpage.help');

    const stale = make('p', 'evp-stale');
    stale.setAttribute('role', 'status');
    block.prepend(stale);
    let lost = false;
    const paintStale = () => {
      const text = lost ? t('evpage.stale') : '';
      if (stale.textContent !== text) stale.textContent = text;
    };

    // Until the first reading draws the list. A reload keeps the page and asks for readings again.
    const waiting = make('li', 'evp-state');
    label(waiting, 'evpage.loading');
    list.replaceChildren(waiting);
    const retry = make('button', 'v25-btn evp-retry');
    retry.type = 'button';
    label(retry, 'evpage.retry');
    retry.hidden = true;
    retry.addEventListener('click', () => root.location.reload());
    list.after(retry);
    const timer = root.setTimeout(() => {
      if (!waiting.isConnected) return;
      label(waiting, 'evpage.nothing');
      retry.hidden = false;
    }, WAIT_MS);

    return {
      // null = the readings are lost; the list keeps what it had
      update(snapshot) {
        lost = snapshot === null;
        if (snapshot) retry.hidden = true;
        paintStale();
      },
      refreshLabels() {
        page.refreshLabels();
        paintStale();
      },
      destroy() {
        root.clearTimeout(timer);
      },
    };
  }

  const api = { createEventsPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageEvents = api;
})(typeof window !== 'undefined' ? window : null);
