/*
 * v25 "The computer was turned off by force": when, probably why, the last minutes and what to do.
 * Draws snapshot.last_shutdown (found by the backend) and makes no call of its own. The Events page
 * uses it for "checking" and "cannot tell", and describeShutdown() for the entry in its list.
 * Classic IIFE exposing window.RogV25LastShutdown and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const DASH = '—';
  const SLOW_MS = 10000;
  const STORE = 'rog-lastoff-dismissed';
  const BEFORE_S = [300, 180, 120, 60, 30, 0]; // the rows of the table: seconds before the cut
  const CAUSES = ['memory', 'heat', 'battery', 'graphics', 'kernel', 'unrecorded'];

  const TEXT = {
    'lastoff.title': {
      en: 'The computer was turned off by force', es: 'El equipo se apagó a la fuerza', fr: 'L’ordinateur a été éteint de force',
      it: 'Il computer è stato spento forzatamente', pt: 'O computador foi desligado à força', zh: '电脑曾被强制关机',
      ja: 'パソコンが強制的に電源を切られました', ko: '컴퓨터가 강제로 꺼졌습니다',
    },
    'lastoff.dismiss': {
      en: 'Dismiss', es: 'Descartar', fr: 'Fermer l’avis', it: 'Ignora', pt: 'Dispensar', zh: '知道了', ja: '閉じる', ko: '닫기',
    },
    'lastoff.checking': {
      en: 'Checking how the last session ended…', es: 'Revisando cómo terminó la última sesión…',
      fr: 'Vérification de la fin de la dernière session…', it: 'Controllo di come è finita l’ultima sessione…',
      pt: 'A verificar como terminou a última sessão…', zh: '正在检查上次会话如何结束…',
      ja: '前回のセッションの終了状況を確認しています…', ko: '지난 세션이 어떻게 끝났는지 확인하는 중…',
    },
    'lastoff.slow': {
      en: 'Checking the last session is taking a while. You can keep using the app; the answer will show here.',
      es: 'Revisar la última sesión está tardando. Puedes seguir usando la app; la respuesta aparecerá aquí.',
      fr: 'La vérification de la dernière session prend du temps. Continuez à utiliser l’application ; la réponse s’affichera ici.',
      it: 'Il controllo dell’ultima sessione richiede tempo. Puoi continuare a usare l’app; la risposta apparirà qui.',
      pt: 'A verificação da última sessão está a demorar. Pode continuar a usar a app; a resposta aparece aqui.',
      zh: '检查上次会话需要一些时间。您可以继续使用应用，结果会显示在这里。',
      ja: '前回のセッションの確認に時間がかかっています。アプリはそのまま使えます。結果はここに表示されます。',
      ko: '지난 세션 확인이 오래 걸리고 있습니다. 앱은 계속 사용할 수 있으며 결과는 여기에 표시됩니다.',
    },
    'lastoff.unknown': {
      en: 'The system’s record of the last session could not be read, so there is no telling how it ended.',
      es: 'No se pudo leer el registro del sistema de la última sesión, así que no se sabe cómo terminó.',
      fr: 'Le journal système de la dernière session n’a pas pu être lu : impossible de savoir comment elle s’est terminée.',
      it: 'Non è stato possibile leggere il registro di sistema dell’ultima sessione, quindi non si sa come è finita.',
      pt: 'Não foi possível ler o registo do sistema da última sessão, por isso não se sabe como terminou.',
      zh: '无法读取上次会话的系统记录，因此无法判断它是如何结束的。',
      ja: '前回のセッションのシステム記録を読み取れなかったため、どのように終了したかは分かりません。',
      ko: '지난 세션의 시스템 기록을 읽지 못해 어떻게 끝났는지 알 수 없습니다.',
    },
    'lastoff.cause_line': {
      en: 'Cause: {what}.', es: 'Causa: {what}.', fr: 'Cause : {what}.', it: 'Causa: {what}.', pt: 'Causa: {what}.',
      zh: '原因：{what}。', ja: '原因：{what}。', ko: '원인: {what}.',
    },
    'lastoff.probably': {
      en: 'Probably: {what}.', es: 'Probablemente: {what}.', fr: 'Probablement : {what}.', it: 'Probabilmente: {what}.',
      pt: 'Provavelmente: {what}.', zh: '可能原因：{what}。', ja: '考えられる原因：{what}。', ko: '추정 원인: {what}.',
    },
    'lastoff.cause.memory': {
      en: 'the memory was filling up', es: 'la memoria se estaba llenando', fr: 'la mémoire se remplissait', it: 'la memoria si stava riempiendo',
      pt: 'a memória estava a encher', zh: '内存正在被占满', ja: 'メモリがいっぱいになりつつあった', ko: '메모리가 차오르고 있었음',
    },
    'lastoff.cause.heat': {
      en: 'it got too hot', es: 'se calentó demasiado', fr: 'il a trop chauffé', it: 'si è surriscaldato',
      pt: 'aqueceu demasiado', zh: '温度过高', ja: '温度が上がりすぎた', ko: '과열',
    },
    'lastoff.cause.battery': {
      en: 'the battery ran out', es: 'se agotó la batería', fr: 'la batterie s’est vidée', it: 'la batteria si è scaricata',
      pt: 'a bateria esgotou-se', zh: '电池电量耗尽', ja: 'バッテリーが切れた', ko: '배터리 방전',
    },
    'lastoff.cause.graphics': {
      en: 'the graphics driver failed', es: 'falló el controlador de gráficos', fr: 'le pilote graphique a échoué',
      it: 'il driver grafico ha avuto un errore', pt: 'o controlador gráfico falhou', zh: '显卡驱动故障',
      ja: 'グラフィックドライバーの障害', ko: '그래픽 드라이버 오류',
    },
    'lastoff.cause.kernel': {
      en: 'the system kernel crashed', es: 'falló el núcleo del sistema', fr: 'le noyau du système a planté',
      it: 'il kernel di sistema si è bloccato', pt: 'o núcleo do sistema falhou', zh: '系统内核崩溃',
      ja: 'システムカーネルのクラッシュ', ko: '시스템 커널 충돌',
    },
    'lastoff.cause.unrecorded': {
      en: 'The cause was not recorded.', es: 'No quedó registrada la causa.', fr: 'La cause n’a pas été enregistrée.',
      it: 'La causa non è stata registrata.', pt: 'A causa não ficou registada.', zh: '未记录到原因。',
      ja: '原因は記録されていません。', ko: '원인이 기록되지 않았습니다.',
    },
    'lastoff.figures': {
      en: 'Memory went from {a} % to {b} %.', es: 'La memoria pasó de {a} % a {b} %.', fr: 'La mémoire est passée de {a} % à {b} %.',
      it: 'La memoria è passata dal {a} % al {b} %.', pt: 'A memória passou de {a} % para {b} %.',
      zh: '内存从 {a} % 升到 {b} %。', ja: 'メモリは {a} % から {b} % に増えました。', ko: '메모리가 {a} %에서 {b} %로 늘었습니다.',
    },
    'lastoff.program': {
      en: 'The program that grew: {name}.', es: 'El programa que creció: {name}.', fr: 'Le programme qui a grossi : {name}.',
      it: 'Il programma che è cresciuto: {name}.', pt: 'O programa que cresceu: {name}.', zh: '占用增长的程序：{name}。',
      ja: '使用量が増えたプログラム：{name}。', ko: '사용량이 늘어난 프로그램: {name}.',
    },
    'lastoff.advice.memory': {
      en: 'Close heavy programs you do not need. If it happens again, look in Processes for the one that keeps growing.',
      es: 'Cierra los programas pesados que no necesites. Si vuelve a pasar, busca en Procesos el que no deja de crecer.',
      fr: 'Fermez les programmes lourds inutiles. Si cela recommence, cherchez dans Processus celui qui ne cesse de grossir.',
      it: 'Chiudi i programmi pesanti che non ti servono. Se succede ancora, cerca in Processi quello che continua a crescere.',
      pt: 'Feche os programas pesados de que não precisa. Se voltar a acontecer, procure em Processos o que não para de crescer.',
      zh: '关闭不需要的大型程序。如果再次发生，请在“进程”中找出占用持续增长的程序。',
      ja: '不要な重いプログラムを閉じてください。再発する場合は「プロセス」で増え続けているものを探してください。',
      ko: '필요 없는 무거운 프로그램을 닫으세요. 다시 발생하면 프로세스에서 계속 늘어나는 항목을 찾으세요.',
    },
    'lastoff.advice.heat': {
      en: 'Keep the air vents clear, use a hard surface and raise the fan limit.',
      es: 'Deja libres las rejillas de ventilación, usa una superficie dura y sube el límite de los ventiladores.',
      fr: 'Dégagez les aérations, posez l’ordinateur sur une surface dure et relevez la limite des ventilateurs.',
      it: 'Lascia libere le prese d’aria, usa un piano rigido e alza il limite delle ventole.',
      pt: 'Deixe as saídas de ar livres, use uma superfície rígida e suba o limite das ventoinhas.',
      zh: '保持通风口畅通，放在硬质表面上，并提高风扇上限。',
      ja: '通気口をふさがず、硬い面に置き、ファンの上限を上げてください。',
      ko: '통풍구를 막지 말고 단단한 바닥에 두며 팬 상한을 높이세요.',
    },
    'lastoff.advice.battery': {
      en: 'Plug in the charger when the battery gets low.', es: 'Conecta el cargador cuando quede poca batería.',
      fr: 'Branchez le chargeur quand la batterie est faible.', it: 'Collega il caricabatterie quando la batteria è quasi scarica.',
      pt: 'Ligue o carregador quando a bateria estiver fraca.', zh: '电量低时请连接充电器。',
      ja: 'バッテリーが少なくなったら充電器をつないでください。', ko: '배터리가 부족하면 충전기를 연결하세요.',
    },
    'lastoff.advice.graphics': {
      en: 'Update the system and the graphics driver, and note what was running when it froze.',
      es: 'Actualiza el sistema y el controlador de gráficos, y anota qué estaba abierto cuando se congeló.',
      fr: 'Mettez à jour le système et le pilote graphique, et notez ce qui tournait au moment du blocage.',
      it: 'Aggiorna il sistema e il driver grafico, e annota cosa era aperto quando si è bloccato.',
      pt: 'Atualize o sistema e o controlador gráfico e anote o que estava aberto quando bloqueou.',
      zh: '请更新系统和显卡驱动，并记下卡死时正在运行的内容。',
      ja: 'システムとグラフィックドライバーを更新し、固まったときに動いていたものを控えてください。',
      ko: '시스템과 그래픽 드라이버를 업데이트하고 멈췄을 때 실행 중이던 것을 기록해 두세요.',
    },
    'lastoff.advice.kernel': {
      en: 'Update the system and restart. If it happens again, undo the last system change.',
      es: 'Actualiza el sistema y reinicia. Si vuelve a pasar, deshaz el último cambio del sistema.',
      fr: 'Mettez à jour le système et redémarrez. Si cela recommence, annulez le dernier changement du système.',
      it: 'Aggiorna il sistema e riavvia. Se succede ancora, annulla l’ultima modifica al sistema.',
      pt: 'Atualize o sistema e reinicie. Se voltar a acontecer, anule a última alteração do sistema.',
      zh: '请更新系统并重启。如果再次发生，请撤销最近一次系统更改。',
      ja: 'システムを更新して再起動してください。再発する場合は直前のシステム変更を元に戻してください。',
      ko: '시스템을 업데이트하고 다시 시작하세요. 다시 발생하면 마지막 시스템 변경을 되돌리세요.',
    },
    'lastoff.advice.unrecorded': {
      en: 'To find the cause if it happens again, leave the app open: it keeps the last minutes.',
      es: 'Para saber la causa si vuelve a pasar, deja la app abierta: guarda los últimos minutos.',
      fr: 'Pour connaître la cause la prochaine fois, laissez l’application ouverte : elle garde les dernières minutes.',
      it: 'Per conoscere la causa la prossima volta, lascia l’app aperta: conserva gli ultimi minuti.',
      pt: 'Para saber a causa da próxima vez, deixe a app aberta: ela guarda os últimos minutos.',
      zh: '若想在下次发生时查明原因，请保持应用打开：它会保留最后几分钟的记录。',
      ja: '次回原因を確認できるよう、アプリを開いたままにしてください。直近の数分間が保存されます。',
      ko: '다음에 원인을 알 수 있도록 앱을 열어 두세요. 마지막 몇 분이 저장됩니다.',
    },
    'lastoff.advice.unrecorded_normal': {
      en: 'The readings that were kept do not point to a cause. Update the system, and note what was running if it happens again.',
      es: 'Las lecturas guardadas no señalan una causa. Actualiza el sistema y, si vuelve a pasar, anota qué estaba abierto.',
      fr: 'Les mesures conservées n’indiquent aucune cause. Mettez le système à jour et, si cela recommence, notez ce qui tournait.',
      it: 'Le letture salvate non indicano una causa. Aggiorna il sistema e, se succede ancora, annota cosa era aperto.',
      pt: 'As leituras guardadas não apontam uma causa. Atualize o sistema e, se voltar a acontecer, anote o que estava aberto.',
      zh: '保留的读数未显示原因。请更新系统；如果再次发生，请记下当时正在运行的内容。',
      ja: '保存された測定値からは原因が分かりません。システムを更新し、再発した場合は実行していたものを控えてください。',
      ko: '저장된 측정값으로는 원인을 알 수 없습니다. 시스템을 업데이트하고, 다시 발생하면 실행 중이던 것을 기록해 두세요.',
    },
    'lastoff.minutes': {
      en: 'The last minutes before it stopped', es: 'Los últimos minutos antes de apagarse', fr: 'Les dernières minutes avant l’arrêt',
      it: 'Gli ultimi minuti prima dell’arresto', pt: 'Os últimos minutos antes de parar', zh: '停止前的最后几分钟',
      ja: '停止する直前の数分間', ko: '멈추기 직전 몇 분',
    },
    'lastoff.no_readings': {
      en: 'No readings were kept from those minutes.', es: 'No se guardaron lecturas de esos minutos.',
      fr: 'Aucune mesure n’a été conservée pour ces minutes.', it: 'Non sono state salvate letture di quei minuti.',
      pt: 'Não ficaram guardadas leituras desses minutos.', zh: '这几分钟没有保留任何读数。',
      ja: 'その時間帯の測定値は保存されていません。', ko: '해당 시간의 측정값이 저장되지 않았습니다.',
    },
    'lastoff.time': {
      en: 'Time', es: 'Hora', fr: 'Heure', it: 'Ora', pt: 'Hora', zh: '时间', ja: '時刻', ko: '시간',
    },
    'lastoff.ram': {
      en: 'Memory', es: 'Memoria', fr: 'Mémoire', it: 'Memoria', pt: 'Memória', zh: '内存', ja: 'メモリ', ko: '메모리',
    },
    'lastoff.cpu_temp': {
      en: 'Processor', es: 'Procesador', fr: 'Processeur', it: 'Processore', pt: 'Processador', zh: '处理器', ja: 'プロセッサ', ko: '프로세서',
    },
    'lastoff.gpu_temp': {
      en: 'Graphics', es: 'Gráficos', fr: 'Graphismes', it: 'Grafica', pt: 'Gráficos', zh: '显卡', ja: 'グラフィック', ko: '그래픽',
    },
    'lastoff.battery': {
      en: 'Battery', es: 'Batería', fr: 'Batterie', it: 'Batteria', pt: 'Bateria', zh: '电池', ja: 'バッテリー', ko: '배터리',
    },
  };

  // [reading, unit, always shown]
  const COLUMNS = [['ram', '%', true], ['cpu_temp', '°C', true], ['gpu_temp', '°C', false], ['battery', '%', false]];

  const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
  const hasReading = (s) => Boolean(s) && COLUMNS.some(([key]) => isNumber(s[key]));

  function pickRows(samples, at) {
    const rows = [];
    for (const before of BEFORE_S) {
      // the last reading at or before that moment; the oldest one when there is none
      const row = samples.filter((s) => s.ts <= at - before).pop() || samples[0];
      if (row && !rows.includes(row)) rows.push(row);
    }
    return rows;
  }

  // The words for one forced power-off: the probable cause with its figures, and what to do.
  // Needs the texts that createLastShutdownCard registers.
  function describeShutdown(report, t) {
    const cause = CAUSES.includes(report.cause) ? report.cause : 'unrecorded';
    const what = t(`lastoff.cause.${cause}`);
    const first = cause === 'unrecorded' ? what : t(report.probably ? 'lastoff.probably' : 'lastoff.cause_line', { what });
    const sentences = [first];
    if (cause === 'memory' && isNumber(report.ram_from) && isNumber(report.ram_to)) {
      sentences.push(t('lastoff.figures', { a: report.ram_from, b: report.ram_to }));
    }
    if (report.program) sentences.push(t('lastoff.program', { name: report.program }));
    const samples = Array.isArray(report.samples) ? report.samples : [];
    const advice = cause === 'unrecorded' && samples.some(hasReading) ? 'unrecorded_normal' : cause;
    return { short: first, cause: sentences.join(' '), advice: t(`lastoff.advice.${advice}`) };
  }

  function createLastShutdownCard({ document: doc, window: win, container, t, storage }) {
    if (win && win.i18n && typeof win.i18n.register === 'function') win.i18n.register(TEXT);
    let report = null;
    let drawn = '';
    let dismissed = null;
    let slow = false;
    let timer = null;

    const make = (tag, className, text) => {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const part = (name, tag, className, text) => {
      const el = make(tag, className, text);
      el.setAttribute('data-v25-shutdown', name);
      return el;
    };
    const lang = () => (win.i18n && win.i18n.get ? win.i18n.get() : 'en');

    const isDismissed = (id) => {
      if (dismissed === id) return true;
      try { return storage.getItem(STORE) === id; } catch (_) { return false; }
    };

    function dismiss() {
      dismissed = report.id;
      try { storage.setItem(STORE, report.id); } catch (_) { /* closed for this run all the same */ }
      render();
      // the button is gone: keep the keyboard on the page
      const page = container.parentElement;
      const next = page && [...page.querySelectorAll('button, [tabindex="0"]')].find((el) => !el.hidden && !container.contains(el));
      if (next) next.focus();
    }

    function table(samples, at) {
      const known = samples.filter(hasReading);
      if (!known.length) return make('p', 'v25-ls-dim', t('lastoff.no_readings'));
      const columns = COLUMNS.filter(([key, , always]) => always || known.some((s) => isNumber(s[key])));
      const el = make('table', 'v25-ls-table');
      const head = make('tr');
      for (const name of ['time', ...columns.map(([key]) => key)]) {
        const th = make('th', '', t(`lastoff.${name}`));
        th.setAttribute('scope', 'col');
        head.append(th);
      }
      const clock = new Intl.DateTimeFormat(lang(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
      const body = make('tbody');
      for (const sample of pickRows(samples, at)) {
        const row = make('tr');
        row.append(make('td', '', clock.format(sample.ts * 1000)));
        for (const [key, unit] of columns) {
          row.append(make('td', '', isNumber(sample[key]) ? `${Math.round(sample[key])} ${unit}` : DASH));
        }
        body.append(row);
      }
      const thead = make('thead');
      thead.append(head);
      el.append(thead, body);
      return el;
    }

    function card() {
      const said = describeShutdown(report, t);
      const samples = Array.isArray(report.samples) ? report.samples : [];

      const section = make('section', 'v25-card');
      const head = make('div', 'v25-ls-head');
      const title = make('h2', 'v25-ch', t('lastoff.title'));
      const button = part('dismiss', 'button', 'v25-btn', t('lastoff.dismiss'));
      button.type = 'button';
      button.addEventListener('click', dismiss);
      head.append(title, button);

      const when = isNumber(report.at) ? new Intl.DateTimeFormat(lang(), {
        day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(report.at * 1000) : DASH;

      const minutes = part('minutes', 'div', 'v25-ls-minutes');
      minutes.append(make('h3', 'v25-ls-sub', t('lastoff.minutes')), table(samples, report.at));

      section.append(head, make('p', 'v25-ls-dim', when),
        part('cause', 'p', 'v25-ls-cause', said.cause),
        part('advice', 'p', 'v25-ls-advice', said.advice),
        minutes);
      return section;
    }

    function render() {
      const state = report ? report.state : 'none';
      const show = state === 'checking' || state === 'unknown' || (state === 'forced' && !isDismissed(report.id));
      const sig = show ? [state, report.id, lang(), slow].join('|') : '';
      container.hidden = !show;
      if (sig === drawn) return; // an identical reading keeps the card, and the focus in it
      drawn = sig;
      if (!show) {
        container.replaceChildren();
        return;
      }
      if (state === 'forced') {
        container.replaceChildren(card());
        return;
      }
      const key = state === 'unknown' ? 'lastoff.unknown' : slow ? 'lastoff.slow' : 'lastoff.checking';
      const note = make('p', 'v25-ls-note', t(key));
      note.setAttribute('role', 'status');
      container.replaceChildren(note);
    }

    function stopWaiting() {
      if (timer !== null) win.clearTimeout(timer);
      timer = null;
    }

    container.hidden = true;
    return {
      // null = the readings are lost; what was found about the last session still stands
      update(snapshot) {
        if (!snapshot) return;
        report = snapshot.last_shutdown || null;
        if (report && report.state === 'checking') {
          if (timer === null && !slow) {
            timer = win.setTimeout(() => { slow = true; render(); }, SLOW_MS);
          }
        } else {
          stopWaiting();
          slow = false;
        }
        render();
      },
      refreshLabels() { render(); },
      destroy() { stopWaiting(); },
    };
  }

  const api = { createLastShutdownCard, describeShutdown };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25LastShutdown = api;
})(typeof window !== 'undefined' ? window : null);
