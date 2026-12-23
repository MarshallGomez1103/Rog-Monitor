/*
 * v25 Benchmarks page: load tests, their history and the game session.
 * The controls keep the ids and handlers app.js gave them; this page lays them out.
 * Classic IIFE exposing window.RogV25PageBench and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  // One row per key, one column per language of LANGS.
  const TEXT = {
    'benchpage.tests': ['Prueba de carga', 'Load test', 'Test de charge', 'Test di carico', 'Teste de carga', '负载测试', '負荷テスト', '부하 테스트'],
    'benchpage.note': [
      'Conecta el cargador y deja libres las rejillas. Cada prueba dura 45 s y el equipo se calienta y hace ruido.',
      'Plug in the charger and keep the vents clear. Each test runs for 45 s, and the computer gets hot and loud.',
      'Branchez le chargeur et dégagez les aérations. Chaque test dure 45 s ; l’ordinateur chauffe et devient bruyant.',
      'Collega il caricatore e lascia libere le prese d’aria. Ogni test dura 45 s; il computer si scalda e fa rumore.',
      'Ligue o carregador e deixe as saídas de ar livres. Cada teste dura 45 s e o computador aquece e faz ruído.',
      '请连接充电器并保持散热口畅通。每项测试持续 45 秒，电脑会发热并且噪音较大。',
      '充電器を接続し、通気口をふさがないでください。各テストは 45 秒で、本体は熱くなり、ファンの音が大きくなります。',
      '충전기를 연결하고 통풍구를 막지 마세요. 각 테스트는 45초이며 컴퓨터가 뜨거워지고 소음이 커집니다.',
    ],
    'benchpage.run_cpu': ['Probar CPU', 'Run CPU test', 'Tester le CPU', 'Testa la CPU', 'Testar CPU', '测试 CPU', 'CPU をテスト', 'CPU 테스트'],
    'benchpage.run_gpu': ['Probar GPU', 'Run GPU test', 'Tester le GPU', 'Testa la GPU', 'Testar GPU', '测试 GPU', 'GPU をテスト', 'GPU 테스트'],
    'benchpage.running': [
      'Prueba de {kind} en marcha', '{kind} test running', 'Test {kind} en cours', 'Test {kind} in corso',
      'Teste de {kind} a decorrer', '{kind} 测试进行中', '{kind} テストを実行中', '{kind} 테스트 진행 중',
    ],
    'benchpage.elapsed': [
      '{elapsed} s de unos {total} s estimados', '{elapsed} s of an estimated {total} s',
      '{elapsed} s sur {total} s estimées', '{elapsed} s su {total} s stimati', '{elapsed} s de {total} s estimados',
      '已用 {elapsed} 秒，预计共 {total} 秒', '{elapsed} 秒経過（推定 {total} 秒）', '{elapsed}초 경과(예상 {total}초)',
    ],
    'benchpage.finishing': [
      '{elapsed} s. Terminando las mediciones…', '{elapsed} s so far. Finishing the measurements…',
      '{elapsed} s. Fin des mesures en cours…', '{elapsed} s. Completamento delle misure…',
      '{elapsed} s. A terminar as medições…', '已用 {elapsed} 秒。正在完成测量…',
      '{elapsed} 秒経過。測定を仕上げています…', '{elapsed}초 경과. 측정을 마무리하는 중…',
    ],
    'benchpage.measuring': [
      'Se miden la temperatura, la potencia en vatios y la velocidad de los ventiladores.',
      'Measuring temperature, power in watts and fan speed.',
      'Mesure de la température, de la puissance en watts et de la vitesse des ventilateurs.',
      'Si misurano temperatura, potenza in watt e velocità delle ventole.',
      'A medir a temperatura, a potência em watts e a velocidade das ventoinhas.',
      '正在测量温度、功率（瓦）和风扇转速。',
      '温度、消費電力（W）、ファン回転数を測定しています。',
      '온도, 전력(W), 팬 속도를 측정합니다.',
    ],
    'benchpage.progress': [
      'Progreso de la prueba', 'Test progress', 'Progression du test', 'Avanzamento del test',
      'Progresso do teste', '测试进度', 'テストの進行状況', '테스트 진행률',
    ],
    'benchpage.last': ['Último resultado', 'Last result', 'Dernier résultat', 'Ultimo risultato', 'Último resultado', '最近一次结果', '直近の結果', '최근 결과'],
    'benchpage.export': ['Exportar', 'Export', 'Exporter', 'Esporta', 'Exportar', '导出', 'エクスポート', '내보내기'],
    'benchpage.failed': [
      'La prueba de {kind} no terminó y no se guardó nada. Espera unos segundos y vuelve a intentarlo.',
      'The {kind} test did not finish, so nothing was saved. Wait a few seconds and try again.',
      'Le test {kind} ne s’est pas terminé et rien n’a été enregistré. Attendez quelques secondes et réessayez.',
      'Il test {kind} non è terminato e non è stato salvato nulla. Attendi qualche secondo e riprova.',
      'O teste de {kind} não terminou e nada foi guardado. Aguarde alguns segundos e tente novamente.',
      '{kind} 测试未完成，因此没有保存任何内容。请等待几秒后重试。',
      '{kind} テストは完了しなかったため、何も保存されていません。数秒待ってからもう一度お試しください。',
      '{kind} 테스트가 끝나지 않아 저장된 내용이 없습니다. 몇 초 기다린 뒤 다시 시도하세요.',
    ],
    'benchpage.failed_gpu': [
      'La prueba de GPU no terminó y no se guardó nada. Necesita un controlador Vulkan con un compilador de C, o una prueba gráfica como glmark2 o vkmark. Revísalo y vuelve a intentarlo.',
      'The GPU test did not finish, so nothing was saved. It needs a Vulkan driver with a C compiler, or a graphics test such as glmark2 or vkmark. Check that and try again.',
      'Le test GPU ne s’est pas terminé et rien n’a été enregistré. Il faut un pilote Vulkan avec un compilateur C, ou un test graphique comme glmark2 ou vkmark. Vérifiez puis réessayez.',
      'Il test GPU non è terminato e non è stato salvato nulla. Servono un driver Vulkan con un compilatore C, oppure un test grafico come glmark2 o vkmark. Controlla e riprova.',
      'O teste de GPU não terminou e nada foi guardado. Precisa de um controlador Vulkan com um compilador de C, ou de um teste gráfico como glmark2 ou vkmark. Verifique e tente novamente.',
      'GPU 测试未完成，因此没有保存任何内容。需要带 C 编译器的 Vulkan 驱动，或 glmark2、vkmark 等图形测试程序。请检查后重试。',
      'GPU テストは完了しなかったため、何も保存されていません。C コンパイラーと Vulkan ドライバー、または glmark2 や vkmark などのグラフィックテストが必要です。確認してからもう一度お試しください。',
      'GPU 테스트가 끝나지 않아 저장된 내용이 없습니다. C 컴파일러와 Vulkan 드라이버, 또는 glmark2나 vkmark 같은 그래픽 테스트가 필요합니다. 확인한 뒤 다시 시도하세요.',
    ],
    'benchpage.package': ['paquete', 'package', 'package', 'package', 'pacote', '封装', 'パッケージ', '패키지'],
    'benchpage.throttle': ['throttling', 'throttle', 'throttling', 'throttling', 'throttling', '降频', 'スロットル', '스로틀'],
    'benchpage.history': ['Historial', 'History', 'Historique', 'Cronologia', 'Histórico', '历史记录', '履歴', '기록'],
    'benchpage.clear_all': [
      'Borrar historial', 'Clear history', 'Effacer l’historique', 'Cancella cronologia', 'Limpar histórico',
      '清除历史记录', '履歴を消去', '기록 지우기',
    ],
    'benchpage.empty': [
      'Todavía no hay resultados. Haz una prueba de CPU o de GPU para guardar el primero.',
      'No results yet. Run a CPU or GPU test to record the first one.',
      'Aucun résultat pour l’instant. Lancez un test CPU ou GPU pour enregistrer le premier.',
      'Ancora nessun risultato. Esegui un test della CPU o della GPU per registrare il primo.',
      'Ainda não há resultados. Execute um teste de CPU ou GPU para guardar o primeiro.',
      '还没有结果。运行一次 CPU 或 GPU 测试即可记录第一条。',
      'まだ結果がありません。CPU または GPU のテストを実行すると、最初の結果が記録されます。',
      '아직 결과가 없습니다. CPU 또는 GPU 테스트를 실행하면 첫 결과가 기록됩니다.',
    ],
    'benchpage.details': ['Detalles', 'Details', 'Détails', 'Dettagli', 'Detalhes', '详情', '詳細', '세부 정보'],
    'benchpage.open_aria': [
      'Abrir el resultado de {kind} del {when}', 'Open the {kind} result of {when}', 'Ouvrir le résultat {kind} du {when}',
      'Apri il risultato {kind} del {when}', 'Abrir o resultado de {kind} de {when}', '打开 {when} 的 {kind} 结果',
      '{when} の {kind} の結果を開く', '{when}의 {kind} 결과 열기',
    ],
    'benchpage.session': ['Sesión de juego', 'Game session', 'Session de jeu', 'Sessione di gioco', 'Sessão de jogo', '游戏会话', 'ゲームセッション', '게임 세션'],
    'benchpage.session_note': [
      'Graba temperaturas, ventiladores y potencia mientras juegas, y compara dos sesiones.',
      'Record temperatures, fan speed and power while you play, then compare two sessions.',
      'Enregistrez températures, ventilateurs et puissance pendant le jeu, puis comparez deux sessions.',
      'Registra temperature, ventole e potenza mentre giochi, poi confronta due sessioni.',
      'Grave temperaturas, ventoinhas e potência enquanto joga e compare duas sessões.',
      '游戏时记录温度、风扇转速和功率，然后对比两次会话。',
      'プレイ中の温度、ファン回転数、消費電力を記録して、2 つのセッションを比較します。',
      '게임하는 동안 온도, 팬 속도, 전력을 기록하고 두 세션을 비교하세요.',
    ],
    'benchpage.session_open': [
      'Abrir sesión de juego', 'Open game session', 'Ouvrir la session de jeu', 'Apri sessione di gioco',
      'Abrir sessão de jogo', '打开游戏会话', 'ゲームセッションを開く', '게임 세션 열기',
    ],
    'benchpage.export_hint': [
      'prueba a guardarlo en otra carpeta', 'try saving it in another folder', 'essayez un autre dossier',
      'prova a salvarlo in un’altra cartella', 'tente guardar noutra pasta', '请尝试保存到其他文件夹',
      '別のフォルダーに保存してください', '다른 폴더에 저장해 보세요',
    ],
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') {
    root.i18n.register(Object.fromEntries(Object.entries(TEXT).map(([key, row]) => [
      key, Object.fromEntries(LANGS.map((lang, i) => [lang, row[i]])),
    ])));
  }

  function createBenchPage({ container, t }) {
    const doc = container.ownerDocument;
    const $ = (id) => doc.getElementById(id);
    const make = (tag, className, key, parent) => {
      const node = doc.createElement(tag);
      node.className = className;
      if (key) {
        node.setAttribute('data-i18n', key);
        node.textContent = t(key);
      }
      if (parent) parent.appendChild(node);
      return node;
    };
    // An existing control, moved here: its data-i18n is replaced, or i18n.apply would bring the old text back.
    const take = (id, className, key, parent) => {
      const node = $(id);
      if (!node) return null;
      node.className = className;
      node.removeAttribute('data-i18n');
      node.removeAttribute('data-i18n-attr');
      if (key) {
        node.setAttribute('data-i18n', key);
        node.textContent = t(key);
      }
      parent.appendChild(node);
      return node;
    };
    const card = (parent, titleKey, className = '') => {
      const section = make('section', `v25-card ${className}`.trim(), null, parent);
      const head = make('div', 'bp-head', null, section);
      make('h2', 'v25-ch', titleKey, head);
      return { section, head };
    };

    const header = make('header', 'v25-page-head', null, container);
    const title = make('h1', 'v25-page-title', null, header);
    const grid = make('div', 'bp-grid', null, container);
    const main = make('div', 'bp-col', null, grid);
    const side = make('div', 'bp-col', null, grid);

    const tests = card(main, 'benchpage.tests').section;
    make('p', 'bp-note', 'benchpage.note', tests);
    const opts = doc.querySelector('#benchmark-modal .bench-opts');
    if (opts) {
      opts.className = 'bench-opts bp-opts';
      tests.appendChild(opts);
    }
    const actions = make('div', 'bp-actions', null, tests);
    take('bench-cpu', 'v25-btn', 'benchpage.run_cpu', actions);
    take('bench-gpu', 'v25-btn', 'benchpage.run_gpu', actions);
    const status = take('bench-status', 'bp-status hidden', null, tests);
    if (status) status.setAttribute('role', 'status');

    const progress = make('div', 'bp-progress hidden', null, tests);
    progress.id = 'bench-progress';
    const bar = make('div', 'v25-bar', null, progress);
    bar.id = 'bench-bar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('data-i18n-attr', 'aria-label:benchpage.progress');
    bar.setAttribute('aria-label', t('benchpage.progress'));
    make('div', 'v25-bar-fill', null, bar).id = 'bench-bar-fill';
    make('p', 'bp-elapsed v25-num', null, progress).id = 'bench-elapsed';
    make('p', 'bp-note', 'benchpage.measuring', progress);

    const result = card(main, 'benchpage.last', 'bp-result hidden');
    result.section.id = 'bench-result';
    take('bench-export', 'v25-btn', 'benchpage.export', result.head);
    take('bench-output', 'bp-output', null, result.section);

    const session = card(main, 'benchpage.session').section;
    make('p', 'bp-note', 'benchpage.session_note', session);
    take('bench-game-session-btn', 'v25-btn bp-start', 'benchpage.session_open', session);

    const history = card(side, 'benchpage.history');
    history.head.id = 'bench-history-head';
    const clear = $('bench-clear-all-btn');
    if (clear) history.head.appendChild(clear);
    take('bench-history', 'bench-history', null, history.section);

    // The mini charts need the width they have on screen, and the colours of the theme in use.
    const repaint = () => {
      if (root && typeof root.renderBenchmarkHistory === 'function') root.renderBenchmarkHistory();
      if (root && typeof root.renderBenchRun === 'function') root.renderBenchRun();
    };
    let themeWatch = null;
    if (root && root.MutationObserver && doc.documentElement) {
      themeWatch = new root.MutationObserver(() => { if (!container.hidden) repaint(); });
      themeWatch.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }

    const refreshLabels = () => { title.textContent = t('v25.page.bench'); };
    refreshLabels();
    return {
      enter: repaint,
      update() {},
      refreshLabels,
      destroy() { if (themeWatch) themeWatch.disconnect(); },
    };
  }

  const api = { createBenchPage, TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageBench = api;
})(typeof window !== 'undefined' ? window : null);
