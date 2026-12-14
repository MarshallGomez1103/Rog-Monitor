/* ROG Monitor — Roadmap (v22).
 * Botón #roadmap-btn -> #roadmap-modal con "Hecho" (por fechas) y "Por hacer".
 * Se carga DESPUÉS de app.js. Datos: ROADMAP_CURRENT/DONE/TODO abajo.
 *
 * MULTILINGÜE (8 idiomas: es,en,fr,it,pt,zh,ja,ko):
 *  - Los campos traducibles son MAPAS {es,en,…}; _loc() elige el idioma activo
 *    de window.i18n.get() con fallback a 'es' (y a 'en' si falta 'es').
 *  - Los strings sueltos (sin mapa) se asumen ya en es y se usan tal cual.
 *  - El roadmap se re-renderiza al vuelo cuando cambia el idioma
 *    (window.i18n.onChange, cableado abajo en initRoadmap). */

/* ============================================================
   DATOS DEL ROADMAP
   Fuente de verdad para el contenido de la timeline.
   Para actualizar: edita estos objetos; el render es automático.
   ============================================================ */

const ROADMAP_CURRENT = {
  label: {
    es: 'Armoury Crate para Linux — seguro, bonito, todo-en-uno, sin telemetría',
    en: 'Armoury Crate for Linux — safe, beautiful, all-in-one, no telemetry',
    fr: 'Armoury Crate pour Linux — sûr, beau, tout-en-un, sans télémétrie',
    it: 'Armoury Crate per Linux — sicuro, bello, tutto-in-uno, senza telemetria',
    pt: 'Armoury Crate para Linux — seguro, bonito, tudo-em-um, sem telemetria',
    zh: 'Linux 版 Armoury Crate — 安全、美观、一体化、无遥测',
    ja: 'Linux版 Armoury Crate — 安全・美しい・オールインワン・テレメトリなし',
    ko: 'Linux용 Armoury Crate — 안전하고 아름다운 올인원, 텔레메트리 없음',
  },
  // Lo que la app YA hace hoy:
  features: [
    {
      es: 'Ventiladores nivel CoolerControl: curva de 8 puntos por perfil y sensor propio por ventilador (CPU: paquete; GPU: dGPU y la CPU desde 88 °C; los demás: el más caliente), media suavizada e histéresis, tope de RPM y calibración medida',
      en: 'CoolerControl-level fans: an 8-point curve per profile and its own sensor per fan (CPU: package; GPU: dGPU and the CPU from 88 °C; the rest: the hotter one), smoothed mean and hysteresis, rpm cap and measured calibration',
      fr: 'Ventilateurs niveau CoolerControl : courbe de 8 points par profil et capteur propre par ventilateur (CPU : package ; GPU : dGPU et le CPU dès 88 °C ; les autres : le plus chaud), moyenne lissée et hystérésis, plafond de tr/min et calibrage mesuré',
      it: 'Ventole livello CoolerControl: curva a 8 punti per profilo e sensore proprio per ventola (CPU: package; GPU: dGPU e la CPU da 88 °C; le altre: la più calda), media smussata e isteresi, limite RPM e calibrazione misurata',
      pt: 'Ventoinhas nível CoolerControl: curva de 8 pontos por perfil e sensor próprio por ventoinha (CPU: pacote; GPU: dGPU e a CPU a partir de 88 °C; as restantes: a mais quente), média suavizada e histerese, limite de RPM e calibração medida',
      zh: 'CoolerControl 级风扇：每个配置 8 点曲线，每个风扇有自己的传感器（CPU：封装；GPU：dGPU，88 °C 起也看 CPU；其余：取较热者），平滑均值与迟滞，转速上限与实测校准',
      ja: 'CoolerControl 級のファン：プロファイルごとの 8 点カーブとファンごとのセンサー（CPU：パッケージ、GPU：dGPU と 88 °C からは CPU、その他：高い方）、平滑化平均とヒステリシス、RPM 上限と実測キャリブレーション',
      ko: 'CoolerControl 수준 팬: 프로필별 8점 곡선과 팬마다 자체 센서(CPU: 패키지, GPU: dGPU와 88 °C부터 CPU, 나머지: 더 뜨거운 쪽), 평활 평균과 히스테리시스, RPM 상한과 실측 보정',
    },
    {
      es: 'Gráficas del historial editables (orden y visibilidad), estados claros por panel (cargando, sin datos, parcial, error) y ventiladores reactivos en los tres perfiles',
      en: 'Editable history charts (order and visibility), clear per-panel states (loading, no data, partial, error) and reactive fans in all three profiles',
      fr: "Graphiques d'historique modifiables (ordre et visibilité), états clairs par panneau (chargement, sans données, partiel, erreur) et ventilateurs réactifs dans les trois profils",
      it: 'Grafici dello storico modificabili (ordine e visibilità), stati chiari per pannello (caricamento, nessun dato, parziale, errore) e ventole reattive nei tre profili',
      pt: 'Gráficos do histórico editáveis (ordem e visibilidade), estados claros por painel (a carregar, sem dados, parcial, erro) e ventoinhas reativas nos três perfis',
      zh: '可编辑的历史图表（顺序与显示）、每个面板清晰的状态（加载中、无数据、部分、错误），以及三种配置下都会响应的风扇',
      ja: '編集できる履歴グラフ（順序と表示）、パネルごとの明確な状態（読み込み中・データなし・一部・エラー）、3 つのプロファイルすべてで反応するファン',
      ko: '편집 가능한 기록 그래프(순서와 표시), 패널별 명확한 상태(로딩·데이터 없음·부분·오류), 세 프로파일 모두에서 반응하는 팬',
    },
    {
      es: 'Monitoreo en vivo (1 Hz): CPU/GPU temperatura, potencia, frecuencias, ventiladores (RPM), RAM, discos, red y batería',
      en: 'Live monitoring (1 Hz): CPU/GPU temperature, power, frequencies, fans (RPM), RAM, disks, network and battery',
      fr: 'Surveillance en direct (1 Hz) : température CPU/GPU, puissance, fréquences, ventilateurs (RPM), RAM, disques, réseau et batterie',
      it: 'Monitoraggio in tempo reale (1 Hz): temperatura CPU/GPU, potenza, frequenze, ventole (RPM), RAM, dischi, rete e batteria',
      pt: 'Monitoramento ao vivo (1 Hz): temperatura CPU/GPU, potência, frequências, ventoinhas (RPM), RAM, discos, rede e bateria',
      zh: '实时监控（1 Hz）：CPU/GPU 温度、功耗、频率、风扇（RPM）、内存、磁盘、网络和电池',
      ja: 'リアルタイム監視（1 Hz）: CPU/GPU 温度、電力、周波数、ファン（RPM）、RAM、ディスク、ネットワーク、バッテリー',
      ko: '실시간 모니터링(1 Hz): CPU/GPU 온도, 전력, 주파수, 팬(RPM), RAM, 디스크, 네트워크, 배터리',
    },
    {
      es: 'Centro de Poder seguro: PL1/PL2, Dynamic Boost, techo térmico y offsets de reloj GPU — con doble recorte al rango seguro, aviso de riesgos por cada cambio y modo avanzado por marca/componente con documentación oficial',
      en: 'Safe Power Center: PL1/PL2, Dynamic Boost, thermal ceiling and GPU clock offsets — with double clamp to the safe range, risk warning on every change and an advanced mode per brand/component with official documentation',
      fr: 'Centre de puissance sûr : PL1/PL2, Dynamic Boost, plafond thermique et offsets d\'horloge GPU — avec double bridage au plage sûre, avertissement de risques à chaque changement et mode avancé par marque/composant avec documentation officielle',
      it: 'Centro di potenza sicuro: PL1/PL2, Dynamic Boost, soffitto termico e offset di clock GPU — con doppio clamp al range sicuro, avviso di rischi a ogni modifica e modalità avanzata per marca/componente con documentazione ufficiale',
      pt: 'Central de Energia segura: PL1/PL2, Dynamic Boost, teto térmico e offsets de clock da GPU — com duplo clamp à faixa segura, aviso de riscos a cada mudança e modo avançado por marca/componente com documentação oficial',
      zh: '安全功耗中心：PL1/PL2、Dynamic Boost、温度上限和 GPU 时钟偏移 — 双重钳制到安全范围，每次更改都有风险提示，按品牌/部件提供带官方文档的高级模式',
      ja: '安全な電力センター: PL1/PL2、Dynamic Boost、温度上限、GPU クロックオフセット — 安全範囲への二重クランプ、変更ごとのリスク警告、メーカー/コンポーネント別の公式ドキュメント付き上級モード',
      ko: '안전한 전력 센터: PL1/PL2, Dynamic Boost, 온도 상한, GPU 클럭 오프셋 — 안전 범위로 이중 클램프, 변경마다 위험 경고, 브랜드/부품별 공식 문서 포함 고급 모드',
    },
    {
      es: 'Perfiles Ahorro/Balance/Performance que aplican curvas de ventilador Y límites de poder reales: en Ahorro el equipo no puede calentarse como en Performance',
      en: 'Saver/Balance/Performance profiles that apply fan curves AND real power limits: in Saver the machine cannot heat up like in Performance',
      fr: 'Profils Économie/Équilibre/Performance appliquant des courbes de ventilateur ET de vraies limites de puissance : en Économie, la machine ne peut pas chauffer comme en Performance',
      it: 'Profili Risparmio/Bilanciato/Performance che applicano curve delle ventole E limiti di potenza reali: in Risparmio la macchina non può scaldarsi come in Performance',
      pt: 'Perfis Economia/Equilíbrio/Performance que aplicam curvas de ventoinha E limites de potência reais: em Economia a máquina não pode esquentar como em Performance',
      zh: '节能/平衡/性能配置同时应用风扇曲线和真实功耗限制：节能模式下机器不会像性能模式那样发热',
      ja: '省電力/バランス/パフォーマンスのプロファイルがファンカーブと実際の電力制限の両方を適用: 省電力ではパフォーマンスのように熱くならない',
      ko: '절약/균형/성능 프로필이 팬 커브와 실제 전력 제한을 함께 적용: 절약 모드에서는 성능 모드처럼 뜨거워질 수 없음',
    },
    {
      es: 'Ventiladores: editor de curvas por perfil (8 puntos × ventilador) con cap de RPM verificado por calibración real',
      en: 'Fans: per-profile curve editor (8 points × fan) with an RPM cap verified by real calibration',
      fr: 'Ventilateurs : éditeur de courbes par profil (8 points × ventilateur) avec plafond de RPM vérifié par calibration réelle',
      it: 'Ventole: editor di curve per profilo (8 punti × ventola) con cap di RPM verificato da calibrazione reale',
      pt: 'Ventoinhas: editor de curvas por perfil (8 pontos × ventoinha) com cap de RPM verificado por calibração real',
      zh: '风扇：按配置的曲线编辑器（每风扇 8 点），RPM 上限经真实校准验证',
      ja: 'ファン: プロファイル別カーブエディタ（8 ポイント × ファン）と実キャリブレーションで検証された RPM 上限',
      ko: '팬: 프로필별 커브 편집기(팬당 8개 포인트)와 실제 보정으로 검증된 RPM 상한',
    },
    {
      es: 'Núcleos: rejilla por hilo con frecuencia/temperatura, P-cores vs E-cores diferenciados y detalle por núcleo',
      en: 'Cores: per-thread grid with frequency/temperature, P-cores vs E-cores differentiated and per-core detail',
      fr: 'Cœurs : grille par thread avec fréquence/température, P-cores vs E-cores différenciés et détail par cœur',
      it: 'Core: griglia per thread con frequenza/temperatura, P-core vs E-core differenziati e dettaglio per core',
      pt: 'Núcleos: grade por thread com frequência/temperatura, P-cores vs E-cores diferenciados e detalhe por núcleo',
      zh: '核心：按线程的网格显示频率/温度，区分 P 核与 E 核，并提供单核详情',
      ja: 'コア: スレッド別グリッドで周波数/温度を表示、P コアと E コアを区別、コア別の詳細',
      ko: '코어: 스레드별 그리드로 주파수/온도 표시, P코어와 E코어 구분, 코어별 상세',
    },
    {
      es: 'Sesión de juego: graba una sesión y la compara contra otra (original vs ajustada) en %, calcula el costo en energía y abre gráficas neón ampliables',
      en: 'Game session: records a session and compares it against another (original vs tuned) in %, computes the energy cost and opens zoomable neon graphs',
      fr: 'Session de jeu : enregistre une session et la compare à une autre (originale vs ajustée) en %, calcule le coût énergétique et ouvre des graphiques néon zoomables',
      it: 'Sessione di gioco: registra una sessione e la confronta con un\'altra (originale vs ottimizzata) in %, calcola il costo energetico e apre grafici neon ingrandibili',
      pt: 'Sessão de jogo: grava uma sessão e a compara com outra (original vs ajustada) em %, calcula o custo de energia e abre gráficos neon ampliáveis',
      zh: '游戏会话：录制一次会话并与另一次（原始 vs 调优）按 % 对比，计算能耗并打开可放大的霓虹图表',
      ja: 'ゲームセッション: セッションを記録し別のセッション（元 vs 調整後）と % で比較、消費エネルギーを計算し拡大可能なネオングラフを開く',
      ko: '게임 세션: 세션을 기록해 다른 세션(원본 vs 튜닝)과 % 로 비교, 에너지 비용을 계산하고 확대 가능한 네온 그래프를 엶',
    },
    {
      es: 'Benchmarks CPU/GPU con historial y modal de detalle (gráficas + eventos)',
      en: 'CPU/GPU benchmarks with history and a detail modal (graphs + events)',
      fr: 'Benchmarks CPU/GPU avec historique et fenêtre de détail (graphiques + événements)',
      it: 'Benchmark CPU/GPU con cronologia e modale di dettaglio (grafici + eventi)',
      pt: 'Benchmarks CPU/GPU com histórico e modal de detalhe (gráficos + eventos)',
      zh: 'CPU/GPU 基准测试，带历史记录和详情弹窗（图表 + 事件）',
      ja: 'CPU/GPU ベンチマーク（履歴と詳細モーダル：グラフ + イベント）',
      ko: 'CPU/GPU 벤치마크와 기록, 상세 모달(그래프 + 이벤트)',
    },
    {
      es: 'Iluminación Aura (efectos reales del hardware + modo música) y overlay para juegos siempre encima',
      en: 'Aura lighting (real hardware effects + music mode) and an always-on-top game overlay',
      fr: 'Éclairage Aura (effets matériels réels + mode musique) et overlay de jeu toujours au-dessus',
      it: 'Illuminazione Aura (effetti hardware reali + modalità musica) e overlay di gioco sempre in primo piano',
      pt: 'Iluminação Aura (efeitos reais do hardware + modo música) e overlay de jogo sempre por cima',
      zh: 'Aura 灯效（真实硬件效果 + 音乐模式）以及始终置顶的游戏叠加层',
      ja: 'Aura ライティング（実ハードウェアエフェクト + ミュージックモード）と常に最前面のゲームオーバーレイ',
      ko: 'Aura 조명(실제 하드웨어 효과 + 음악 모드)과 항상 위에 표시되는 게임 오버레이',
    },
    {
      es: 'Límite de carga de la batería (20-100 %) desde la interfaz, que se conserva tras reiniciar o reanudar, junto al panel de salud y desgaste',
      en: 'Battery charge limit (20-100 %) from the UI, kept across reboot and resume, next to the wear / health panel',
      fr: 'Limite de charge de la batterie (20-100 %) depuis l’interface, conservée après redémarrage ou reprise, à côté du panneau usure / santé',
      it: 'Limite di carica della batteria (20-100 %) dall’interfaccia, mantenuto dopo riavvio o ripresa, accanto al pannello usura / salute',
      pt: 'Limite de carga da bateria (20-100 %) pela interface, mantido após reiniciar ou retomar, junto ao painel de desgaste / saúde',
      zh: '界面中的电池充电上限（20-100 %），重启或唤醒后仍保留，与电池损耗/健康度面板并列',
      ja: 'UI からバッテリーの充電上限（20-100 %）を設定でき、再起動や復帰後も維持。劣化/健康度パネルの隣に表示',
      ko: 'UI에서 배터리 충전 제한(20-100 %) 설정, 재부팅·절전 복귀 후에도 유지, 마모/수명 패널 옆에 표시',
    },
    {
      es: '8 idiomas (es/en/fr/it/pt/zh/ja/ko) · 12 temas × claro/oscuro · tablero arrastrable',
      en: '8 languages (es/en/fr/it/pt/zh/ja/ko) · 12 themes × light/dark · draggable dashboard',
      fr: '8 langues (es/en/fr/it/pt/zh/ja/ko) · 12 thèmes × clair/sombre · tableau de bord déplaçable',
      it: '8 lingue (es/en/fr/it/pt/zh/ja/ko) · 12 temi × chiaro/scuro · dashboard trascinabile',
      pt: '8 idiomas (es/en/fr/it/pt/zh/ja/ko) · 12 temas × claro/escuro · painel arrastável',
      zh: '8 种语言（es/en/fr/it/pt/zh/ja/ko）· 12 套主题 × 明/暗 · 可拖动仪表盘',
      ja: '8 言語（es/en/fr/it/pt/zh/ja/ko）· 12 テーマ × ライト/ダーク · ドラッグ可能なダッシュボード',
      ko: '8개 언어(es/en/fr/it/pt/zh/ja/ko) · 12개 테마 × 라이트/다크 · 드래그 가능한 대시보드',
    },
  ],
};

// Hitos completados — orden cronológico ascendente (más viejo arriba, más reciente justo antes de POR HACER)
const ROADMAP_DONE = [
  {
    date: '2026-06-08',
    version: 'v1',
    title: {
      es: 'Primer monitor en tiempo real (TUI)',
      en: 'First real-time monitor (TUI)',
      fr: 'Premier moniteur en temps réel (TUI)',
      it: 'Primo monitor in tempo reale (TUI)',
      pt: 'Primeiro monitor em tempo real (TUI)',
      zh: '首个实时监控（TUI）',
      ja: '初のリアルタイムモニター（TUI）',
      ko: '첫 실시간 모니터(TUI)',
    },
    points: [
      {
        es: 'Lectura directa de sensores (sysfs/hwmon) de CPU, GPU, ventiladores y temperaturas',
        en: 'Direct sensor reads (sysfs/hwmon) of CPU, GPU, fans and temperatures',
        fr: 'Lecture directe des capteurs (sysfs/hwmon) du CPU, GPU, ventilateurs et températures',
        it: 'Lettura diretta dei sensori (sysfs/hwmon) di CPU, GPU, ventole e temperature',
        pt: 'Leitura direta de sensores (sysfs/hwmon) de CPU, GPU, ventoinhas e temperaturas',
        zh: '直接读取传感器（sysfs/hwmon）：CPU、GPU、风扇和温度',
        ja: 'CPU、GPU、ファン、温度のセンサーを直接読み取り（sysfs/hwmon）',
        ko: 'CPU, GPU, 팬, 온도 센서를 직접 읽기(sysfs/hwmon)',
      },
      {
        es: 'Salida de terminal con refresco continuo — la semilla de todo el proyecto',
        en: 'Terminal output with continuous refresh — the seed of the whole project',
        fr: 'Sortie terminal avec rafraîchissement continu — la graine de tout le projet',
        it: 'Output da terminale con aggiornamento continuo — il seme di tutto il progetto',
        pt: 'Saída de terminal com atualização contínua — a semente de todo o projeto',
        zh: '持续刷新的终端输出 — 整个项目的起点',
        ja: '連続更新のターミナル出力 — プロジェクト全体の出発点',
        ko: '연속 갱신되는 터미널 출력 — 프로젝트 전체의 씨앗',
      },
    ],
  },
  {
    date: '2026-06-08',
    version: 'v2',
    title: {
      es: 'Migración Bash → Python, TUI con Rich',
      en: 'Bash → Python migration, Rich TUI',
      fr: 'Migration Bash → Python, TUI avec Rich',
      it: 'Migrazione Bash → Python, TUI con Rich',
      pt: 'Migração Bash → Python, TUI com Rich',
      zh: 'Bash → Python 迁移，使用 Rich 的 TUI',
      ja: 'Bash → Python へ移行、Rich による TUI',
      ko: 'Bash → Python 마이그레이션, Rich TUI',
    },
    points: [
      {
        es: 'Interfaz Rich con historial térmico, colores dinámicos y barras de progreso',
        en: 'Rich interface with thermal history, dynamic colors and progress bars',
        fr: 'Interface Rich avec historique thermique, couleurs dynamiques et barres de progression',
        it: 'Interfaccia Rich con cronologia termica, colori dinamici e barre di avanzamento',
        pt: 'Interface Rich com histórico térmico, cores dinâmicas e barras de progresso',
        zh: 'Rich 界面，带热历史、动态颜色和进度条',
        ja: 'サーマル履歴、動的な色、プログレスバーを備えた Rich インターフェース',
        ko: '열 기록, 동적 색상, 진행 바를 갖춘 Rich 인터페이스',
      },
      {
        es: 'Detección de GPU (Hybrid / Integrated / Dedicated) y soporte AMD',
        en: 'GPU detection (Hybrid / Integrated / Dedicated) and AMD support',
        fr: 'Détection GPU (Hybrid / Integrated / Dedicated) et prise en charge AMD',
        it: 'Rilevamento GPU (Hybrid / Integrated / Dedicated) e supporto AMD',
        pt: 'Detecção de GPU (Hybrid / Integrated / Dedicated) e suporte AMD',
        zh: 'GPU 检测（Hybrid / Integrated / Dedicated）及 AMD 支持',
        ja: 'GPU 検出（Hybrid / Integrated / Dedicated）と AMD 対応',
        ko: 'GPU 감지(Hybrid / Integrated / Dedicated)와 AMD 지원',
      },
      {
        es: 'Configuración persistente en ~/.config/rog-monitor/config.json',
        en: 'Persistent configuration in ~/.config/rog-monitor/config.json',
        fr: 'Configuration persistante dans ~/.config/rog-monitor/config.json',
        it: 'Configurazione persistente in ~/.config/rog-monitor/config.json',
        pt: 'Configuração persistente em ~/.config/rog-monitor/config.json',
        zh: '持久化配置存于 ~/.config/rog-monitor/config.json',
        ja: '~/.config/rog-monitor/config.json に設定を永続化',
        ko: '~/.config/rog-monitor/config.json에 영구 설정',
      },
    ],
  },
  {
    date: '2026-06-10',
    version: 'v5',
    title: {
      es: 'Dashboard profesional (reescritura modular)',
      en: 'Professional dashboard (modular rewrite)',
      fr: 'Tableau de bord professionnel (réécriture modulaire)',
      it: 'Dashboard professionale (riscrittura modulare)',
      pt: 'Painel profissional (reescrita modular)',
      zh: '专业仪表盘（模块化重写）',
      ja: 'プロ仕様ダッシュボード（モジュール式に書き直し）',
      ko: '전문 대시보드(모듈식 재작성)',
    },
    points: [
      {
        es: 'Las versiones 3 y 4 fueron iteraciones internas sin release; v5 consolidó la reescritura modular',
        en: 'Versions 3 and 4 were internal iterations without a release; v5 consolidated the modular rewrite',
        fr: 'Les versions 3 et 4 étaient des itérations internes sans publication ; v5 a consolidé la réécriture modulaire',
        it: 'Le versioni 3 e 4 erano iterazioni interne senza release; v5 ha consolidato la riscrittura modulare',
        pt: 'As versões 3 e 4 foram iterações internas sem lançamento; v5 consolidou a reescrita modular',
        zh: '版本 3 和 4 是未发布的内部迭代；v5 整合了模块化重写',
        ja: 'バージョン 3 と 4 はリリースなしの内部イテレーション；v5 でモジュール式の書き直しを統合',
        ko: '버전 3과 4는 릴리스 없는 내부 반복이었고; v5에서 모듈식 재작성을 통합',
      },
      {
        es: 'Paquete Python modular en src/rog_monitor/ — sin script monolítico',
        en: 'Modular Python package in src/rog_monitor/ — no monolithic script',
        fr: 'Paquet Python modulaire dans src/rog_monitor/ — sans script monolithique',
        it: 'Pacchetto Python modulare in src/rog_monitor/ — senza script monolitico',
        pt: 'Pacote Python modular em src/rog_monitor/ — sem script monolítico',
        zh: 'src/rog_monitor/ 中的模块化 Python 包 — 不再是单体脚本',
        ja: 'src/rog_monitor/ のモジュール式 Python パッケージ — モノリシックなスクリプトなし',
        ko: 'src/rog_monitor/의 모듈식 Python 패키지 — 단일 스크립트 없음',
      },
      {
        es: 'Sistema de alertas con umbrales, notificaciones de escritorio y log de eventos',
        en: 'Alert system with thresholds, desktop notifications and event log',
        fr: 'Système d\'alertes avec seuils, notifications de bureau et journal d\'événements',
        it: 'Sistema di avvisi con soglie, notifiche desktop e log degli eventi',
        pt: 'Sistema de alertas com limiares, notificações de desktop e log de eventos',
        zh: '告警系统：阈值、桌面通知和事件日志',
        ja: 'しきい値、デスクトップ通知、イベントログを備えたアラートシステム',
        ko: '임계값, 데스크톱 알림, 이벤트 로그를 갖춘 경고 시스템',
      },
      {
        es: 'Detección de thermal throttling, promedios 1m/5m/15m, gráficas multihistorial',
        en: 'Thermal throttling detection, 1m/5m/15m averages, multi-history graphs',
        fr: 'Détection du throttling thermique, moyennes 1m/5m/15m, graphiques multi-historique',
        it: 'Rilevamento del thermal throttling, medie 1m/5m/15m, grafici multi-cronologia',
        pt: 'Detecção de thermal throttling, médias 1m/5m/15m, gráficos multi-histórico',
        zh: '热降频检测、1m/5m/15m 平均值、多历史图表',
        ja: 'サーマルスロットリング検出、1分/5分/15分平均、マルチ履歴グラフ',
        ko: '열 스로틀링 감지, 1분/5분/15분 평균, 다중 기록 그래프',
      },
      {
        es: 'Potencia CPU por Intel RAPL con acceso no-root (scripts/enable-cpu-power.sh)',
        en: 'CPU power via Intel RAPL with non-root access (scripts/enable-cpu-power.sh)',
        fr: 'Puissance CPU via Intel RAPL avec accès non-root (scripts/enable-cpu-power.sh)',
        it: 'Potenza CPU via Intel RAPL con accesso non-root (scripts/enable-cpu-power.sh)',
        pt: 'Potência da CPU via Intel RAPL com acesso não-root (scripts/enable-cpu-power.sh)',
        zh: '通过 Intel RAPL 获取 CPU 功耗，非 root 访问（scripts/enable-cpu-power.sh）',
        ja: 'Intel RAPL による CPU 電力を非 root アクセスで取得（scripts/enable-cpu-power.sh）',
        ko: 'Intel RAPL을 통한 CPU 전력, 비 root 접근(scripts/enable-cpu-power.sh)',
      },
      {
        es: 'Panel de sistema: RAM, disco, NVMe, red, batería, carga',
        en: 'System panel: RAM, disk, NVMe, network, battery, load',
        fr: 'Panneau système : RAM, disque, NVMe, réseau, batterie, charge',
        it: 'Pannello di sistema: RAM, disco, NVMe, rete, batteria, carico',
        pt: 'Painel de sistema: RAM, disco, NVMe, rede, bateria, carga',
        zh: '系统面板：内存、磁盘、NVMe、网络、电池、负载',
        ja: 'システムパネル: RAM、ディスク、NVMe、ネットワーク、バッテリー、負荷',
        ko: '시스템 패널: RAM, 디스크, NVMe, 네트워크, 배터리, 부하',
      },
    ],
  },
  {
    date: '2026-06-10',
    version: 'v6',
    title: {
      es: 'App Electron — primera interfaz gráfica',
      en: 'Electron app — first graphical interface',
      fr: 'App Electron — première interface graphique',
      it: 'App Electron — prima interfaccia grafica',
      pt: 'App Electron — primeira interface gráfica',
      zh: 'Electron 应用 — 首个图形界面',
      ja: 'Electron アプリ — 初のグラフィカルインターフェース',
      ko: 'Electron 앱 — 첫 그래픽 인터페이스',
    },
    points: [
      {
        es: 'Dashboard gráfico con gauges canvas, ventiladores animados y gráficas de historial',
        en: 'Graphical dashboard with canvas gauges, animated fans and history graphs',
        fr: 'Tableau de bord graphique avec jauges canvas, ventilateurs animés et graphiques d\'historique',
        it: 'Dashboard grafica con gauge canvas, ventole animate e grafici della cronologia',
        pt: 'Painel gráfico com gauges canvas, ventoinhas animadas e gráficos de histórico',
        zh: '图形仪表盘：canvas 仪表、动画风扇和历史图表',
        ja: 'canvas ゲージ、アニメーションファン、履歴グラフを備えたグラフィカルダッシュボード',
        ko: 'canvas 게이지, 애니메이션 팬, 기록 그래프를 갖춘 그래픽 대시보드',
      },
      {
        es: 'Botones de perfil de energía y modo GPU desde la app',
        en: 'Power profile and GPU mode buttons from the app',
        fr: 'Boutons de profil d\'énergie et de mode GPU depuis l\'app',
        it: 'Pulsanti di profilo energetico e modalità GPU dall\'app',
        pt: 'Botões de perfil de energia e modo GPU pela app',
        zh: '应用内的电源配置和 GPU 模式按钮',
        ja: 'アプリから電力プロファイルと GPU モードのボタン',
        ko: '앱에서 전원 프로필과 GPU 모드 버튼',
      },
      {
        es: 'Botón ACTUALIZAR (git pull + reinicio del backend)',
        en: 'UPDATE button (git pull + backend restart)',
        fr: 'Bouton METTRE À JOUR (git pull + redémarrage du backend)',
        it: 'Pulsante AGGIORNA (git pull + riavvio del backend)',
        pt: 'Botão ATUALIZAR (git pull + reinício do backend)',
        zh: '更新按钮（git pull + 重启后端）',
        ja: '更新ボタン（git pull + バックエンド再起動）',
        ko: '업데이트 버튼(git pull + 백엔드 재시작)',
      },
      {
        es: 'Sistema de 6 paletas × claro/oscuro (Magma, Nébula, Océano, Glaciar, Reactor, Grafito)',
        en: '6-palette system × light/dark (Magma, Nebula, Ocean, Glacier, Reactor, Graphite)',
        fr: 'Système de 6 palettes × clair/sombre (Magma, Nébuleuse, Océan, Glacier, Réacteur, Graphite)',
        it: 'Sistema di 6 palette × chiaro/scuro (Magma, Nebulosa, Oceano, Ghiacciaio, Reattore, Grafite)',
        pt: 'Sistema de 6 paletas × claro/escuro (Magma, Nébula, Oceano, Glaciar, Reator, Grafite)',
        zh: '6 套配色 × 明/暗（Magma、星云、海洋、冰川、反应堆、石墨）',
        ja: '6 パレット × ライト/ダーク（Magma、ネビュラ、オーシャン、グレイシア、リアクター、グラファイト）',
        ko: '6개 팔레트 × 라이트/다크(Magma, 네뷸라, 오션, 글레이셔, 리액터, 그래파이트)',
      },
      {
        es: 'Panel de procesos, todos los discos, log de eventos, exportación JSON/CSV',
        en: 'Process panel, all disks, event log, JSON/CSV export',
        fr: 'Panneau de processus, tous les disques, journal d\'événements, export JSON/CSV',
        it: 'Pannello dei processi, tutti i dischi, log degli eventi, esportazione JSON/CSV',
        pt: 'Painel de processos, todos os discos, log de eventos, exportação JSON/CSV',
        zh: '进程面板、所有磁盘、事件日志、JSON/CSV 导出',
        ja: 'プロセスパネル、全ディスク、イベントログ、JSON/CSV エクスポート',
        ko: '프로세스 패널, 모든 디스크, 이벤트 로그, JSON/CSV 내보내기',
      },
    ],
  },
  {
    date: '2026-06-10',
    version: 'v7',
    title: {
      es: 'Centro de Control (ventiladores, clocks, procesos)',
      en: 'Control Center (fans, clocks, processes)',
      fr: 'Centre de contrôle (ventilateurs, horloges, processus)',
      it: 'Centro di controllo (ventole, clock, processi)',
      pt: 'Central de Controle (ventoinhas, clocks, processos)',
      zh: '控制中心（风扇、时钟、进程）',
      ja: 'コントロールセンター（ファン、クロック、プロセス）',
      ko: '제어 센터(팬, 클럭, 프로세스)',
    },
    points: [
      {
        es: 'Editor de curvas de ventilación: 8 puntos × 3 ventiladores, por perfil, en % del máximo',
        en: 'Fan curve editor: 8 points × 3 fans, per profile, in % of maximum',
        fr: 'Éditeur de courbes de ventilation : 8 points × 3 ventilateurs, par profil, en % du maximum',
        it: 'Editor di curve delle ventole: 8 punti × 3 ventole, per profilo, in % del massimo',
        pt: 'Editor de curvas de ventilação: 8 pontos × 3 ventoinhas, por perfil, em % do máximo',
        zh: '风扇曲线编辑器：每配置 8 点 × 3 风扇，以最大值百分比表示',
        ja: 'ファンカーブエディタ: プロファイル別に 8 ポイント × 3 ファン、最大値の % で',
        ko: '팬 커브 편집기: 프로필별 8개 포인트 × 3개 팬, 최댓값의 % 단위',
      },
      {
        es: 'Cap de RPM editable y benchmark de máximos por ventilador (pkexec + medición real)',
        en: 'Editable RPM cap and per-fan maximum benchmark (pkexec + real measurement)',
        fr: 'Plafond de RPM modifiable et benchmark des maximums par ventilateur (pkexec + mesure réelle)',
        it: 'Cap di RPM modificabile e benchmark dei massimi per ventola (pkexec + misurazione reale)',
        pt: 'Cap de RPM editável e benchmark de máximos por ventoinha (pkexec + medição real)',
        zh: '可编辑的 RPM 上限及每风扇最大值基准测试（pkexec + 真实测量）',
        ja: '編集可能な RPM 上限とファン別最大値ベンチマーク（pkexec + 実測）',
        ko: '편집 가능한 RPM 상한과 팬별 최댓값 벤치마크(pkexec + 실측)',
      },
      {
        es: 'Frecuencias en vivo: GPU núcleo/VRAM en MHz, CPU en GHz',
        en: 'Live frequencies: GPU core/VRAM in MHz, CPU in GHz',
        fr: 'Fréquences en direct : cœur/VRAM GPU en MHz, CPU en GHz',
        it: 'Frequenze in tempo reale: core/VRAM GPU in MHz, CPU in GHz',
        pt: 'Frequências ao vivo: núcleo/VRAM da GPU em MHz, CPU em GHz',
        zh: '实时频率：GPU 核心/显存（MHz），CPU（GHz）',
        ja: 'リアルタイム周波数: GPU コア/VRAM を MHz、CPU を GHz で',
        ko: '실시간 주파수: GPU 코어/VRAM은 MHz, CPU는 GHz',
      },
      {
        es: 'Clic en RAM → qué procesos consumen la memoria, con cierre desde la app',
        en: 'Click on RAM → which processes consume memory, with kill from the app',
        fr: 'Clic sur la RAM → quels processus consomment la mémoire, avec fermeture depuis l\'app',
        it: 'Clic sulla RAM → quali processi consumano la memoria, con chiusura dall\'app',
        pt: 'Clique na RAM → quais processos consomem a memória, com encerramento pela app',
        zh: '点击内存 → 查看哪些进程占用内存，可在应用内结束',
        ja: 'RAM をクリック → どのプロセスがメモリを消費しているか、アプリから終了可能',
        ko: 'RAM 클릭 → 어떤 프로세스가 메모리를 소비하는지, 앱에서 종료 가능',
      },
      {
        es: 'Salud de discos SMART (botón en Sistema, pkexec + smartctl)',
        en: 'SMART disk health (button in System, pkexec + smartctl)',
        fr: 'Santé des disques SMART (bouton dans Système, pkexec + smartctl)',
        it: 'Salute dei dischi SMART (pulsante in Sistema, pkexec + smartctl)',
        pt: 'Saúde dos discos SMART (botão em Sistema, pkexec + smartctl)',
        zh: 'SMART 磁盘健康度（系统中的按钮，pkexec + smartctl）',
        ja: 'SMART ディスク健康度（システム内のボタン、pkexec + smartctl）',
        ko: 'SMART 디스크 수명(시스템 버튼, pkexec + smartctl)',
      },
      {
        es: 'Botón REPORTAR ERROR → abre issue en GitHub con info del sistema',
        en: 'REPORT BUG button → opens a GitHub issue with system info',
        fr: 'Bouton SIGNALER UN BUG → ouvre une issue GitHub avec infos système',
        it: 'Pulsante SEGNALA BUG → apre una issue su GitHub con info di sistema',
        pt: 'Botão REPORTAR ERRO → abre issue no GitHub com info do sistema',
        zh: '报告错误按钮 → 在 GitHub 上创建附带系统信息的 issue',
        ja: 'バグ報告ボタン → システム情報付きで GitHub の issue を開く',
        ko: '오류 신고 버튼 → 시스템 정보와 함께 GitHub 이슈 생성',
      },
      {
        es: 'Eje de tiempo en las 4 gráficas ("hace N min" / "ahora")',
        en: 'Time axis on all 4 graphs ("N min ago" / "now")',
        fr: 'Axe temporel sur les 4 graphiques (« il y a N min » / « maintenant »)',
        it: 'Asse temporale nei 4 grafici ("N min fa" / "ora")',
        pt: 'Eixo de tempo nos 4 gráficos ("há N min" / "agora")',
        zh: '4 个图表的时间轴（"N 分钟前" / "现在"）',
        ja: '4 つのグラフの時間軸（「N 分前」/「現在」）',
        ko: '4개 그래프의 시간축("N분 전" / "지금")',
      },
      {
        es: 'Tamaño de letra configurable (A−/Normal/A+/A++) y scrollbars temáticas',
        en: 'Configurable font size (A−/Normal/A+/A++) and themed scrollbars',
        fr: 'Taille de police configurable (A−/Normal/A+/A++) et barres de défilement thématiques',
        it: 'Dimensione del testo configurabile (A−/Normale/A+/A++) e scrollbar a tema',
        pt: 'Tamanho de fonte configurável (A−/Normal/A+/A++) e scrollbars temáticas',
        zh: '可配置字号（A−/正常/A+/A++）和主题化滚动条',
        ja: '設定可能なフォントサイズ（A−/標準/A+/A++）とテーマ対応スクロールバー',
        ko: '구성 가능한 글꼴 크기(A−/보통/A+/A++)와 테마 스크롤바',
      },
      {
        es: 'AGENTS.md + docs/HANDOFF.md: memoria compartida para agentes IA',
        en: 'AGENTS.md + docs/HANDOFF.md: shared memory for AI agents',
        fr: 'AGENTS.md + docs/HANDOFF.md : mémoire partagée pour les agents IA',
        it: 'AGENTS.md + docs/HANDOFF.md: memoria condivisa per agenti IA',
        pt: 'AGENTS.md + docs/HANDOFF.md: memória compartilhada para agentes de IA',
        zh: 'AGENTS.md + docs/HANDOFF.md：AI 智能体的共享记忆',
        ja: 'AGENTS.md + docs/HANDOFF.md: AI エージェント向けの共有メモリ',
        ko: 'AGENTS.md + docs/HANDOFF.md: AI 에이전트용 공유 메모리',
      },
    ],
  },
  {
    date: '2026-06-10',
    version: 'v8.0–8.1',
    title: {
      es: 'Iluminación Aura: backend + UI + modo música',
      en: 'Aura lighting: backend + UI + music mode',
      fr: 'Éclairage Aura : backend + UI + mode musique',
      it: 'Illuminazione Aura: backend + UI + modalità musica',
      pt: 'Iluminação Aura: backend + UI + modo música',
      zh: 'Aura 灯效：后端 + UI + 音乐模式',
      ja: 'Aura ライティング: バックエンド + UI + ミュージックモード',
      ko: 'Aura 조명: 백엔드 + UI + 음악 모드',
    },
    points: [
      {
        es: 'Backend aura.py: detecta asusctl, lista efectos reales del hardware, guarda perfiles en aura.json',
        en: 'aura.py backend: detects asusctl, lists real hardware effects, saves profiles in aura.json',
        fr: 'Backend aura.py : détecte asusctl, liste les effets matériels réels, enregistre les profils dans aura.json',
        it: 'Backend aura.py: rileva asusctl, elenca gli effetti hardware reali, salva i profili in aura.json',
        pt: 'Backend aura.py: detecta asusctl, lista efeitos reais do hardware, salva perfis em aura.json',
        zh: 'aura.py 后端：检测 asusctl，列出真实硬件效果，将配置保存到 aura.json',
        ja: 'aura.py バックエンド: asusctl を検出し、実ハードウェアのエフェクトを列挙、aura.json にプロファイルを保存',
        ko: 'aura.py 백엔드: asusctl 감지, 실제 하드웨어 효과 나열, aura.json에 프로필 저장',
      },
      {
        es: 'Bloque 08 Iluminación con selector de efecto, color, velocidad, dirección, brillo, perfiles guardados',
        en: 'Block 08 Lighting with effect, color, speed, direction, brightness selector and saved profiles',
        fr: 'Bloc 08 Éclairage avec sélecteur d\'effet, couleur, vitesse, direction, luminosité et profils enregistrés',
        it: 'Blocco 08 Illuminazione con selettore di effetto, colore, velocità, direzione, luminosità e profili salvati',
        pt: 'Bloco 08 Iluminação com seletor de efeito, cor, velocidade, direção, brilho e perfis salvos',
        zh: '08 灯效区块：效果、颜色、速度、方向、亮度选择器及已保存配置',
        ja: 'ブロック 08 ライティング: エフェクト、色、速度、方向、明るさのセレクタと保存済みプロファイル',
        ko: '08 조명 블록: 효과, 색상, 속도, 방향, 밝기 선택기와 저장된 프로필',
      },
      {
        es: 'Modo música: captura audio del sistema vía PipeWire y ajusta brillo/color en tiempo real',
        en: 'Music mode: captures system audio via PipeWire and adjusts brightness/color in real time',
        fr: 'Mode musique : capture l\'audio système via PipeWire et ajuste luminosité/couleur en temps réel',
        it: 'Modalità musica: cattura l\'audio di sistema via PipeWire e regola luminosità/colore in tempo reale',
        pt: 'Modo música: captura o áudio do sistema via PipeWire e ajusta brilho/cor em tempo real',
        zh: '音乐模式：通过 PipeWire 捕获系统音频，实时调整亮度/颜色',
        ja: 'ミュージックモード: PipeWire でシステム音声をキャプチャし、明るさ/色をリアルタイムに調整',
        ko: '음악 모드: PipeWire로 시스템 오디오를 캡처해 밝기/색상을 실시간 조정',
      },
      {
        es: 'Benchmark GPU local mejorado (4× vkcube immediate = ~99% de carga real)',
        en: 'Improved local GPU benchmark (4× vkcube immediate = ~99% real load)',
        fr: 'Benchmark GPU local amélioré (4× vkcube immediate = ~99% de charge réelle)',
        it: 'Benchmark GPU locale migliorato (4× vkcube immediate = ~99% di carico reale)',
        pt: 'Benchmark de GPU local melhorado (4× vkcube immediate = ~99% de carga real)',
        zh: '改进的本地 GPU 基准测试（4× vkcube immediate = 约 99% 真实负载）',
        ja: '改良されたローカル GPU ベンチマーク（4× vkcube immediate = 実負荷 約 99%）',
        ko: '개선된 로컬 GPU 벤치마크(4× vkcube immediate = 실제 부하 약 99%)',
      },
      {
        es: 'Umbrales y colores de alerta editables desde la app (botón ALERTAS → backend settings.py)',
        en: 'Editable alert thresholds and colors from the app (ALERTS button → settings.py backend)',
        fr: 'Seuils et couleurs d\'alerte modifiables depuis l\'app (bouton ALERTES → backend settings.py)',
        it: 'Soglie e colori di avviso modificabili dall\'app (pulsante AVVISI → backend settings.py)',
        pt: 'Limiares e cores de alerta editáveis pela app (botão ALERTAS → backend settings.py)',
        zh: '可在应用内编辑告警阈值和颜色（告警按钮 → settings.py 后端）',
        ja: 'アプリからアラートのしきい値と色を編集可能（アラートボタン → settings.py バックエンド）',
        ko: '앱에서 경고 임계값과 색상 편집 가능(경고 버튼 → settings.py 백엔드)',
      },
    ],
  },
  {
    date: '2026-06-10',
    version: 'v8.2',
    title: {
      es: 'Overlay para juegos + Aura honesto',
      en: 'Game overlay + honest Aura',
      fr: 'Overlay de jeu + Aura honnête',
      it: 'Overlay di gioco + Aura onesto',
      pt: 'Overlay de jogo + Aura honesto',
      zh: '游戏叠加层 + 诚实的 Aura',
      ja: 'ゲームオーバーレイ + 正直な Aura',
      ko: '게임 오버레이 + 정직한 Aura',
    },
    points: [
      {
        es: 'Overlay siempre encima, transparente, click-through y sin robar foco',
        en: 'Always-on-top overlay, transparent, click-through and without stealing focus',
        fr: 'Overlay toujours au-dessus, transparent, click-through et sans voler le focus',
        it: 'Overlay sempre in primo piano, trasparente, click-through e senza rubare il focus',
        pt: 'Overlay sempre por cima, transparente, click-through e sem roubar o foco',
        zh: '叠加层始终置顶、透明、可点击穿透且不抢占焦点',
        ja: '常に最前面・透明・クリックスルーでフォーカスを奪わないオーバーレイ',
        ko: '항상 위에 표시되고 투명하며 클릭 통과되고 포커스를 빼앗지 않는 오버레이',
      },
      {
        es: 'Aura: detecta SupportedBasicModes por D-Bus → solo ofrece los efectos que el teclado soporta de verdad',
        en: 'Aura: detects SupportedBasicModes via D-Bus → only offers the effects the keyboard truly supports',
        fr: 'Aura : détecte SupportedBasicModes via D-Bus → ne propose que les effets réellement pris en charge par le clavier',
        it: 'Aura: rileva SupportedBasicModes via D-Bus → offre solo gli effetti realmente supportati dalla tastiera',
        pt: 'Aura: detecta SupportedBasicModes via D-Bus → só oferece os efeitos que o teclado realmente suporta',
        zh: 'Aura：通过 D-Bus 检测 SupportedBasicModes → 仅提供键盘真正支持的效果',
        ja: 'Aura: D-Bus で SupportedBasicModes を検出 → キーボードが本当に対応するエフェクトのみ提示',
        ko: 'Aura: D-Bus로 SupportedBasicModes 감지 → 키보드가 실제로 지원하는 효과만 제공',
      },
      {
        es: 'Perfiles Aura como lista interactiva (color, etiqueta, inicio, APLICAR, borrar con confirmación)',
        en: 'Aura profiles as an interactive list (color, label, startup, APPLY, delete with confirmation)',
        fr: 'Profils Aura sous forme de liste interactive (couleur, étiquette, démarrage, APPLIQUER, supprimer avec confirmation)',
        it: 'Profili Aura come lista interattiva (colore, etichetta, avvio, APPLICA, elimina con conferma)',
        pt: 'Perfis Aura como lista interativa (cor, rótulo, início, APLICAR, excluir com confirmação)',
        zh: 'Aura 配置以交互列表呈现（颜色、标签、开机启动、应用、带确认删除）',
        ja: 'Aura プロファイルをインタラクティブなリストで（色、ラベル、起動、適用、確認付き削除）',
        ko: 'Aura 프로필을 상호작용 목록으로(색상, 라벨, 시작, 적용, 확인 후 삭제)',
      },
      {
        es: 'Cap de RPM real: curvas en JSON del usuario, servicio root las lee en cada cambio de perfil',
        en: 'Real RPM cap: curves in the user JSON, root service reads them on every profile change',
        fr: 'Plafond de RPM réel : courbes dans le JSON utilisateur, le service root les lit à chaque changement de profil',
        it: 'Cap di RPM reale: curve nel JSON dell\'utente, il servizio root le legge a ogni cambio di profilo',
        pt: 'Cap de RPM real: curvas no JSON do usuário, serviço root as lê a cada mudança de perfil',
        zh: '真实 RPM 上限：曲线存于用户 JSON，root 服务在每次切换配置时读取',
        ja: '実 RPM 上限: カーブをユーザー JSON に保存、root サービスがプロファイル変更ごとに読み込み',
        ko: '실제 RPM 상한: 사용자 JSON의 커브를 root 서비스가 프로필 변경마다 읽음',
      },
    ],
  },
  {
    date: '2026-06-10',
    version: 'v8.3',
    title: {
      es: 'Cap verificado + Aura arreglado de raíz + overlay AVG/FPS',
      en: 'Verified cap + Aura fixed at the root + AVG/FPS overlay',
      fr: 'Plafond vérifié + Aura corrigé à la racine + overlay AVG/FPS',
      it: 'Cap verificato + Aura corretto alla radice + overlay AVG/FPS',
      pt: 'Cap verificado + Aura corrigido na raiz + overlay AVG/FPS',
      zh: '已验证上限 + Aura 彻底修复 + AVG/FPS 叠加层',
      ja: '検証済み上限 + Aura を根本から修正 + AVG/FPS オーバーレイ',
      ko: '검증된 상한 + Aura 근본 수정 + AVG/FPS 오버레이',
    },
    points: [
      {
        es: 'Cap ya no se "hornea" en la curva; subir o quitar el cap libera RPM al instante',
        en: 'The cap is no longer "baked" into the curve; raising or removing the cap frees RPM instantly',
        fr: 'Le plafond n\'est plus « cuit » dans la courbe ; augmenter ou retirer le plafond libère les RPM instantanément',
        it: 'Il cap non viene più "cotto" nella curva; alzare o rimuovere il cap libera gli RPM all\'istante',
        pt: 'O cap não é mais "assado" na curva; aumentar ou remover o cap libera RPM na hora',
        zh: '上限不再"烘焙"进曲线；提高或移除上限会立即释放 RPM',
        ja: '上限がカーブに「焼き込まれ」なくなった；上限を上げる/外すと即座に RPM が解放される',
        ko: '상한이 더 이상 커브에 "구워지지" 않음; 상한을 올리거나 제거하면 즉시 RPM 해제',
      },
      {
        es: 'Calibración PWM→RPM real (7 escalones, espera estabilización < 75 RPM delta)',
        en: 'Real PWM→RPM calibration (7 steps, waits for stabilization < 75 RPM delta)',
        fr: 'Calibration PWM→RPM réelle (7 paliers, attend la stabilisation < 75 RPM delta)',
        it: 'Calibrazione PWM→RPM reale (7 step, attende la stabilizzazione < 75 RPM delta)',
        pt: 'Calibração PWM→RPM real (7 degraus, espera estabilização < 75 RPM delta)',
        zh: '真实 PWM→RPM 校准（7 个台阶，等待稳定至 < 75 RPM 偏差）',
        ja: '実 PWM→RPM キャリブレーション（7 段階、安定化を待つ < 75 RPM デルタ）',
        ko: '실제 PWM→RPM 보정(7단계, 안정화 대기 < 75 RPM 편차)',
      },
      {
        es: 'Aura: label asesino corregido (los chips estaban dentro de <label> que reenviaba al Static)',
        en: 'Aura: killer label fixed (the chips were inside a <label> that re-routed to Static)',
        fr: 'Aura : label tueur corrigé (les chips étaient dans un <label> qui réacheminait vers Static)',
        it: 'Aura: label assassino corretto (i chip erano dentro un <label> che reindirizzava a Static)',
        pt: 'Aura: label assassino corrigido (os chips estavam dentro de um <label> que reenviava para Static)',
        zh: 'Aura：致命的 label 已修复（chips 位于 <label> 内，导致跳转到 Static）',
        ja: 'Aura: 致命的な label を修正（chips が <label> 内にあり Static に転送されていた）',
        ko: 'Aura: 치명적인 label 수정(chips가 Static으로 다시 보내던 <label> 안에 있었음)',
      },
      {
        es: 'Aura: ya no reconstruye los chips cada segundo (firma de estado)',
        en: 'Aura: no longer rebuilds the chips every second (state signature)',
        fr: 'Aura : ne reconstruit plus les chips chaque seconde (signature d\'état)',
        it: 'Aura: non ricostruisce più i chip ogni secondo (firma di stato)',
        pt: 'Aura: não reconstrói mais os chips a cada segundo (assinatura de estado)',
        zh: 'Aura：不再每秒重建 chips（状态签名）',
        ja: 'Aura: 毎秒 chips を再構築しなくなった（状態シグネチャ）',
        ko: 'Aura: 더 이상 매초 chips를 재생성하지 않음(상태 시그니처)',
      },
      {
        es: 'Overlay: CPU muestra promedio AVG; FPS reales vía MangoHud (opt-in)',
        en: 'Overlay: CPU shows AVG average; real FPS via MangoHud (opt-in)',
        fr: 'Overlay : le CPU affiche la moyenne AVG ; FPS réels via MangoHud (opt-in)',
        it: 'Overlay: la CPU mostra la media AVG; FPS reali via MangoHud (opt-in)',
        pt: 'Overlay: a CPU mostra a média AVG; FPS reais via MangoHud (opt-in)',
        zh: '叠加层：CPU 显示 AVG 平均值；通过 MangoHud 获取真实 FPS（可选启用）',
        ja: 'オーバーレイ: CPU は AVG 平均を表示；MangoHud 経由の実 FPS（オプトイン）',
        ko: '오버레이: CPU는 AVG 평균 표시; MangoHud를 통한 실제 FPS(옵트인)',
      },
      {
        es: 'Modales arrastrables, ALERTAS con iconos/colores, EXPORTAR/IMPORTAR CONFIG',
        en: 'Draggable modals, ALERTS with icons/colors, EXPORT/IMPORT CONFIG',
        fr: 'Fenêtres déplaçables, ALERTES avec icônes/couleurs, EXPORTER/IMPORTER CONFIG',
        it: 'Modali trascinabili, AVVISI con icone/colori, ESPORTA/IMPORTA CONFIG',
        pt: 'Modais arrastáveis, ALERTAS com ícones/cores, EXPORTAR/IMPORTAR CONFIG',
        zh: '可拖动弹窗、带图标/颜色的告警、导出/导入配置',
        ja: 'ドラッグ可能なモーダル、アイコン/色付きアラート、設定のエクスポート/インポート',
        ko: '드래그 가능한 모달, 아이콘/색상이 있는 경고, 설정 내보내기/가져오기',
      },
      {
        es: 'Modo música: captura el monitor del sink, no el micrófono; brillo por D-Bus directo (~20 ms)',
        en: 'Music mode: captures the sink monitor, not the microphone; brightness via direct D-Bus (~20 ms)',
        fr: 'Mode musique : capture le monitor du sink, pas le micro ; luminosité via D-Bus direct (~20 ms)',
        it: 'Modalità musica: cattura il monitor del sink, non il microfono; luminosità via D-Bus diretto (~20 ms)',
        pt: 'Modo música: captura o monitor do sink, não o microfone; brilho via D-Bus direto (~20 ms)',
        zh: '音乐模式：捕获 sink 的 monitor 而非麦克风；亮度通过直连 D-Bus（约 20 ms）',
        ja: 'ミュージックモード: マイクではなく sink のモニターをキャプチャ；明るさは直接 D-Bus で（約 20 ms）',
        ko: '음악 모드: 마이크가 아닌 sink 모니터를 캡처; 밝기는 직접 D-Bus로(~20 ms)',
      },
    ],
  },
  {
    date: '2026-06-12',
    version: 'v8.4',
    title: {
      es: 'Identidad visual propia + hover en gráficas + nombre GPU real',
      en: 'Own visual identity + graph hover + real GPU name',
      fr: 'Identité visuelle propre + survol des graphiques + nom GPU réel',
      it: 'Identità visiva propria + hover sui grafici + nome GPU reale',
      pt: 'Identidade visual própria + hover nos gráficos + nome real da GPU',
      zh: '专属视觉识别 + 图表悬停 + 真实 GPU 名称',
      ja: '独自のビジュアルアイデンティティ + グラフのホバー + 実 GPU 名',
      ko: '고유 비주얼 아이덴티티 + 그래프 호버 + 실제 GPU 이름',
    },
    points: [
      {
        es: 'Identidad visual que no parezca "hecha por IA": esquinas cortadas, placas numeradas inclinadas, rayado diagonal',
        en: 'Visual identity that does not look "made by AI": cut corners, tilted numbered plates, diagonal hatching',
        fr: 'Identité visuelle qui ne semble pas « faite par IA » : coins coupés, plaques numérotées inclinées, hachures diagonales',
        it: 'Identità visiva che non sembri "fatta dall\'IA": angoli tagliati, targhette numerate inclinate, tratteggio diagonale',
        pt: 'Identidade visual que não pareça "feita por IA": cantos cortados, placas numeradas inclinadas, hachura diagonal',
        zh: '不显得"由 AI 制作"的视觉识别：切角、倾斜的编号铭牌、对角线斜纹',
        ja: '「AI 製」に見えないビジュアルアイデンティティ: 角の切り欠き、傾いた番号プレート、斜めのハッチング',
        ko: '"AI가 만든" 것처럼 보이지 않는 비주얼 아이덴티티: 잘린 모서리, 기울어진 번호판, 대각선 빗금',
      },
      {
        es: 'Bloques renumerados en orden visual: 01 CPU → 04 Iluminación; 05 Historial → 09 Procesos',
        en: 'Blocks renumbered in visual order: 01 CPU → 04 Lighting; 05 History → 09 Processes',
        fr: 'Blocs renumérotés dans l\'ordre visuel : 01 CPU → 04 Éclairage ; 05 Historique → 09 Processus',
        it: 'Blocchi rinumerati in ordine visivo: 01 CPU → 04 Illuminazione; 05 Cronologia → 09 Processi',
        pt: 'Blocos renumerados em ordem visual: 01 CPU → 04 Iluminação; 05 Histórico → 09 Processos',
        zh: '区块按视觉顺序重新编号：01 CPU → 04 灯效；05 历史 → 09 进程',
        ja: 'ブロックを視覚的な順に番号付け直し: 01 CPU → 04 ライティング；05 履歴 → 09 プロセス',
        ko: '블록을 시각적 순서로 재번호: 01 CPU → 04 조명; 05 기록 → 09 프로세스',
      },
      {
        es: 'Hover en las 4 gráficas: crosshair punteado, valor exacto y hace cuántos segundos fue',
        en: 'Hover on all 4 graphs: dotted crosshair, exact value and how many seconds ago it was',
        fr: 'Survol des 4 graphiques : croisillon pointillé, valeur exacte et il y a combien de secondes',
        it: 'Hover sui 4 grafici: crosshair punteggiato, valore esatto e quanti secondi fa è stato',
        pt: 'Hover nos 4 gráficos: crosshair pontilhado, valor exato e há quantos segundos foi',
        zh: '4 个图表的悬停：虚线十字准星、精确数值及距今几秒',
        ja: '4 つのグラフのホバー: 点線のクロスヘア、正確な値、何秒前かを表示',
        ko: '4개 그래프 호버: 점선 십자선, 정확한 값, 몇 초 전인지 표시',
      },
      {
        es: '+2 temas: Neón (cian/magenta) y Atardecer (oro/rosa) → ya son 8 paletas × claro/oscuro',
        en: '+2 themes: Neon (cyan/magenta) and Sunset (gold/pink) → now 8 palettes × light/dark',
        fr: '+2 thèmes : Néon (cyan/magenta) et Crépuscule (or/rose) → désormais 8 palettes × clair/sombre',
        it: '+2 temi: Neon (ciano/magenta) e Tramonto (oro/rosa) → ora 8 palette × chiaro/scuro',
        pt: '+2 temas: Neon (ciano/magenta) e Entardecer (ouro/rosa) → agora 8 paletas × claro/escuro',
        zh: '新增 2 套主题：霓虹（青/品红）和黄昏（金/粉）→ 现已 8 套配色 × 明/暗',
        ja: '+2 テーマ: ネオン（シアン/マゼンタ）とサンセット（ゴールド/ピンク）→ これで 8 パレット × ライト/ダーク',
        ko: '테마 2개 추가: 네온(시안/마젠타)과 노을(금/분홍) → 이제 8개 팔레트 × 라이트/다크',
      },
      {
        es: 'Modo claro con identidad real: paneles tintados por paleta (antes todos "blanco plano")',
        en: 'Light mode with real identity: panels tinted per palette (previously all "flat white")',
        fr: 'Mode clair avec identité réelle : panneaux teintés par palette (avant tous « blanc plat »)',
        it: 'Modalità chiara con identità reale: pannelli tinti per palette (prima tutti "bianco piatto")',
        pt: 'Modo claro com identidade real: painéis tingidos por paleta (antes todos "branco chapado")',
        zh: '具备真实识别的明亮模式：面板按配色着色（此前全是"纯平白"）',
        ja: '本物のアイデンティティを持つライトモード: パネルをパレット別に着色（以前はすべて「フラットな白」）',
        ko: '진짜 정체성을 가진 라이트 모드: 패널을 팔레트별로 색조 처리(이전엔 모두 "평평한 흰색")',
      },
      {
        es: 'Nombre de GPU detectado (nvidia-smi), ya no hardcodeado como "RTX 4060"',
        en: 'GPU name detected (nvidia-smi), no longer hardcoded as "RTX 4060"',
        fr: 'Nom du GPU détecté (nvidia-smi), plus codé en dur comme « RTX 4060 »',
        it: 'Nome della GPU rilevato (nvidia-smi), non più hardcoded come "RTX 4060"',
        pt: 'Nome da GPU detectado (nvidia-smi), não mais hardcoded como "RTX 4060"',
        zh: 'GPU 名称由检测获得（nvidia-smi），不再硬编码为"RTX 4060"',
        ja: 'GPU 名を検出（nvidia-smi）、もう「RTX 4060」とハードコードしない',
        ko: 'GPU 이름을 감지(nvidia-smi), 더 이상 "RTX 4060"으로 하드코딩하지 않음',
      },
      {
        es: 'Consumo GPU por power.draw.average → no se desploma a 1 W en micro-sueños',
        en: 'GPU draw via power.draw.average → no longer collapses to 1 W during micro-sleeps',
        fr: 'Consommation GPU via power.draw.average → ne s\'effondre plus à 1 W lors des micro-sommeils',
        it: 'Consumo GPU via power.draw.average → non crolla più a 1 W nei micro-sonni',
        pt: 'Consumo da GPU via power.draw.average → não despenca mais para 1 W em micro-sonos',
        zh: 'GPU 功耗采用 power.draw.average → 微睡眠时不再骤降到 1 W',
        ja: 'GPU 消費を power.draw.average で取得 → マイクロスリープ中に 1 W へ落ち込まない',
        ko: 'GPU 소비를 power.draw.average로 → 마이크로 슬립 중 1 W로 떨어지지 않음',
      },
      {
        es: 'Detección de teclados RGB USB de terceros vía sysfs (control sujeto a protocolo verificado)',
        en: 'Detection of third-party USB RGB keyboards via sysfs (control subject to a verified protocol)',
        fr: 'Détection de claviers RGB USB tiers via sysfs (contrôle soumis à un protocole vérifié)',
        it: 'Rilevamento di tastiere RGB USB di terze parti via sysfs (controllo soggetto a protocollo verificato)',
        pt: 'Detecção de teclados RGB USB de terceiros via sysfs (controle sujeito a protocolo verificado)',
        zh: '通过 sysfs 检测第三方 USB RGB 键盘（控制以已验证协议为准）',
        ja: 'サードパーティ製 USB RGB キーボードを sysfs で検出（制御は検証済みプロトコルが前提）',
        ko: 'sysfs를 통한 서드파티 USB RGB 키보드 감지(제어는 검증된 프로토콜 전제)',
      },
    ],
  },
  {
    date: '2026-06-13',
    version: 'v9.0.0',
    title: {
      es: 'Centro de Poder + wizard + 4 estados + 12 temas + grid Aura',
      en: 'Power Center + wizard + 4 states + 12 themes + Aura grid',
      fr: 'Centre de puissance + assistant + 4 états + 12 thèmes + grille Aura',
      it: 'Centro di potenza + wizard + 4 stati + 12 temi + griglia Aura',
      pt: 'Central de Energia + wizard + 4 estados + 12 temas + grade Aura',
      zh: '功耗中心 + 向导 + 4 种状态 + 12 套主题 + Aura 网格',
      ja: '電力センター + ウィザード + 4 状態 + 12 テーマ + Aura グリッド',
      ko: '전력 센터 + 마법사 + 4가지 상태 + 12개 테마 + Aura 그리드',
    },
    points: [
      {
        es: 'Centro de Poder: PL1 (28–140 W), PL2 (28–175 W), GPU Dynamic Boost (5–25 W), Thermal Target (75–87 °C)',
        en: 'Power Center: PL1 (28–140 W), PL2 (28–175 W), GPU Dynamic Boost (5–25 W), Thermal Target (75–87 °C)',
        fr: 'Centre de puissance : PL1 (28–140 W), PL2 (28–175 W), GPU Dynamic Boost (5–25 W), Thermal Target (75–87 °C)',
        it: 'Centro di potenza: PL1 (28–140 W), PL2 (28–175 W), GPU Dynamic Boost (5–25 W), Thermal Target (75–87 °C)',
        pt: 'Central de Energia: PL1 (28–140 W), PL2 (28–175 W), GPU Dynamic Boost (5–25 W), Thermal Target (75–87 °C)',
        zh: '功耗中心：PL1（28–140 W）、PL2（28–175 W）、GPU Dynamic Boost（5–25 W）、Thermal Target（75–87 °C）',
        ja: '電力センター: PL1（28–140 W）、PL2（28–175 W）、GPU Dynamic Boost（5–25 W）、Thermal Target（75–87 °C）',
        ko: '전력 센터: PL1(28–140 W), PL2(28–175 W), GPU Dynamic Boost(5–25 W), Thermal Target(75–87 °C)',
      },
      {
        es: 'Cada escritura recortada dos veces al mín/máx del firmware; diálogo de consentimiento; RESET A FÁBRICA',
        en: 'Every write double-clamped to the firmware min/max; consent dialog; FACTORY RESET',
        fr: 'Chaque écriture bridée deux fois au min/max du firmware ; dialogue de consentement ; RÉINITIALISATION USINE',
        it: 'Ogni scrittura clampata due volte al min/max del firmware; dialogo di consenso; RESET DI FABBRICA',
        pt: 'Cada escrita com duplo clamp ao mín/máx do firmware; diálogo de consentimento; RESET DE FÁBRICA',
        zh: '每次写入都双重钳制到固件的最小/最大值；同意对话框；恢复出厂设置',
        ja: '各書き込みをファームウェアの最小/最大で二重クランプ；同意ダイアログ；工場出荷時リセット',
        ko: '모든 쓰기를 펌웨어 최소/최대로 이중 클램프; 동의 대화상자; 공장 초기화',
      },
      {
        es: 'device_profiles.json + rangos en vivo de sysfs → funciona en cualquier portátil con asus-armoury',
        en: 'device_profiles.json + live sysfs ranges → works on any laptop with asus-armoury',
        fr: 'device_profiles.json + plages live de sysfs → fonctionne sur tout portable avec asus-armoury',
        it: 'device_profiles.json + range live di sysfs → funziona su qualsiasi portatile con asus-armoury',
        pt: 'device_profiles.json + faixas ao vivo do sysfs → funciona em qualquer laptop com asus-armoury',
        zh: 'device_profiles.json + 来自 sysfs 的实时范围 → 适用于任何带 asus-armoury 的笔记本',
        ja: 'device_profiles.json + sysfs のライブ範囲 → asus-armoury を備えた任意のノートで動作',
        ko: 'device_profiles.json + sysfs의 실시간 범위 → asus-armoury가 있는 모든 노트북에서 동작',
      },
      {
        es: '+4 temas (12 total): Neon Nights, Cyberpunk, Aurora, Alba; modos claros completamente rehechos',
        en: '+4 themes (12 total): Neon Nights, Cyberpunk, Aurora, Dawn; light modes completely redone',
        fr: '+4 thèmes (12 au total) : Neon Nights, Cyberpunk, Aurora, Aube ; modes clairs entièrement refaits',
        it: '+4 temi (12 in totale): Neon Nights, Cyberpunk, Aurora, Alba; modalità chiare completamente rifatte',
        pt: '+4 temas (12 no total): Neon Nights, Cyberpunk, Aurora, Alvorada; modos claros completamente refeitos',
        zh: '新增 4 套主题（共 12 套）：Neon Nights、Cyberpunk、Aurora、黎明；明亮模式彻底重做',
        ja: '+4 テーマ（合計 12）: Neon Nights、Cyberpunk、Aurora、夜明け；ライトモードを全面的に作り直し',
        ko: '테마 4개 추가(총 12개): Neon Nights, Cyberpunk, Aurora, 새벽; 라이트 모드 완전 재작업',
      },
      {
        es: 'Grid de 9 modos Aura con honestidad: 5 HW reales + Música + 3 marcados explícitamente',
        en: 'Honest grid of 9 Aura modes: 5 real HW + Music + 3 explicitly marked',
        fr: 'Grille honnête de 9 modes Aura : 5 HW réels + Musique + 3 marqués explicitement',
        it: 'Griglia onesta di 9 modalità Aura: 5 HW reali + Musica + 3 contrassegnate esplicitamente',
        pt: 'Grade honesta de 9 modos Aura: 5 HW reais + Música + 3 marcados explicitamente',
        zh: '诚实的 9 种 Aura 模式网格：5 个真实硬件 + 音乐 + 3 个明确标注',
        ja: '正直な 9 つの Aura モードのグリッド: 実 HW 5 + ミュージック + 明示マーク 3',
        ko: '정직한 9가지 Aura 모드 그리드: 실제 HW 5개 + 음악 + 명시적으로 표시된 3개',
      },
      {
        es: 'Wizard de primera vez: 5 pasos repetibles (bienvenida → fans → calibración → benchmark → tour)',
        en: 'First-run wizard: 5 repeatable steps (welcome → fans → calibration → benchmark → tour)',
        fr: 'Assistant de première utilisation : 5 étapes répétables (bienvenue → ventilos → calibration → benchmark → visite)',
        it: 'Wizard al primo avvio: 5 passi ripetibili (benvenuto → ventole → calibrazione → benchmark → tour)',
        pt: 'Wizard de primeira vez: 5 passos repetíveis (boas-vindas → ventoinhas → calibração → benchmark → tour)',
        zh: '首次运行向导：5 个可重复步骤（欢迎 → 风扇 → 校准 → 基准 → 导览）',
        ja: '初回ウィザード: 繰り返し可能な 5 ステップ（ようこそ → ファン → キャリブレーション → ベンチマーク → ツアー）',
        ko: '첫 실행 마법사: 반복 가능한 5단계(환영 → 팬 → 보정 → 벤치마크 → 둘러보기)',
      },
      {
        es: '4 estados por widget: skeleton / sin datos / error por widget, ventilador dañado mostrado PARADO',
        en: '4 states per widget: skeleton / no data / per-widget error, a broken fan shown STOPPED',
        fr: '4 états par widget : squelette / sans données / erreur par widget, ventilateur cassé affiché ARRÊTÉ',
        it: '4 stati per widget: skeleton / senza dati / errore per widget, ventola guasta mostrata FERMA',
        pt: '4 estados por widget: skeleton / sem dados / erro por widget, ventoinha danificada mostrada PARADA',
        zh: '每个组件 4 种状态：骨架 / 无数据 / 组件级错误，损坏风扇显示为停止',
        ja: 'ウィジェットごとに 4 状態: スケルトン / データなし / ウィジェット別エラー、故障ファンは停止と表示',
        ko: '위젯별 4가지 상태: 스켈레톤 / 데이터 없음 / 위젯별 오류, 고장난 팬은 정지로 표시',
      },
      {
        es: 'docs/supported-devices.md, CONTRIBUTING.md, plantillas de issues, CI GitHub Actions (preparado para open source)',
        en: 'docs/supported-devices.md, CONTRIBUTING.md, issue templates, GitHub Actions CI (prepared for open source)',
        fr: 'docs/supported-devices.md, CONTRIBUTING.md, modèles d\'issues, CI GitHub Actions (préparé pour l\'open source)',
        it: 'docs/supported-devices.md, CONTRIBUTING.md, template di issue, CI GitHub Actions (preparato per l\'open source)',
        pt: 'docs/supported-devices.md, CONTRIBUTING.md, modelos de issue, CI GitHub Actions (preparado para open source)',
        zh: 'docs/supported-devices.md、CONTRIBUTING.md、issue 模板、GitHub Actions CI（为开源做好准备）',
        ja: 'docs/supported-devices.md、CONTRIBUTING.md、issue テンプレート、GitHub Actions CI（オープンソースに向けた準備）',
        ko: 'docs/supported-devices.md, CONTRIBUTING.md, 이슈 템플릿, GitHub Actions CI(오픈소스 준비)',
      },
    ],
  },
  {
    date: '2026-06-15',
    version: 'v10.0.0',
    title: {
      es: 'i18n 8 idiomas + tablero arrastrable + neón puro + Roadmap + offsets GPU NVML + guardián térmico',
      en: 'i18n 8 languages + draggable dashboard + pure neon + Roadmap + NVML GPU offsets + thermal guardian',
      fr: 'i18n 8 langues + tableau de bord déplaçable + néon pur + Roadmap + offsets GPU NVML + gardien thermique',
      it: 'i18n 8 lingue + dashboard trascinabile + neon puro + Roadmap + offset GPU NVML + guardiano termico',
      pt: 'i18n 8 idiomas + painel arrastável + neon puro + Roadmap + offsets de GPU NVML + guardião térmico',
      zh: 'i18n 8 种语言 + 可拖动仪表盘 + 纯霓虹 + 路线图 + NVML GPU 偏移 + 热守护',
      ja: 'i18n 8 言語 + ドラッグ可能なダッシュボード + 純ネオン + ロードマップ + NVML GPU オフセット + サーマルガーディアン',
      ko: 'i18n 8개 언어 + 드래그 가능한 대시보드 + 순수 네온 + 로드맵 + NVML GPU 오프셋 + 열 가디언',
    },
    points: [
      {
        es: 'Internacionalización completa: 8 idiomas (es/en/fr/it/pt/zh/ja/ko), selector en topbar, 100% de claves core',
        en: 'Full internationalization: 8 languages (es/en/fr/it/pt/zh/ja/ko), topbar selector, 100% of core keys',
        fr: 'Internationalisation complète : 8 langues (es/en/fr/it/pt/zh/ja/ko), sélecteur dans la topbar, 100% des clés core',
        it: 'Internazionalizzazione completa: 8 lingue (es/en/fr/it/pt/zh/ja/ko), selettore nella topbar, 100% delle chiavi core',
        pt: 'Internacionalização completa: 8 idiomas (es/en/fr/it/pt/zh/ja/ko), seletor na topbar, 100% das chaves core',
        zh: '完整国际化：8 种语言（es/en/fr/it/pt/zh/ja/ko），顶栏选择器，100% 核心键',
        ja: '完全な国際化: 8 言語（es/en/fr/it/pt/zh/ja/ko）、トップバーのセレクタ、コアキーの 100%',
        ko: '완전한 국제화: 8개 언어(es/en/fr/it/pt/zh/ja/ko), 상단바 선택기, 코어 키 100%',
      },
      {
        es: 'Tablero reordenable y arrastrable: drag-and-drop por bloques, ocultar/mostrar, layout persistido',
        en: 'Reorderable and draggable dashboard: drag-and-drop by blocks, hide/show, persisted layout',
        fr: 'Tableau de bord réordonnable et déplaçable : glisser-déposer par blocs, masquer/afficher, disposition persistée',
        it: 'Dashboard riordinabile e trascinabile: drag-and-drop per blocchi, nascondi/mostra, layout persistente',
        pt: 'Painel reordenável e arrastável: drag-and-drop por blocos, ocultar/mostrar, layout persistido',
        zh: '可重排可拖动的仪表盘：按区块拖放、隐藏/显示、布局持久化',
        ja: '並べ替え可能でドラッグできるダッシュボード: ブロック単位のドラッグ＆ドロップ、非表示/表示、レイアウトを永続化',
        ko: '재정렬 및 드래그 가능한 대시보드: 블록 단위 드래그 앤 드롭, 숨기기/표시, 레이아웃 유지',
      },
      {
        es: 'Offsets GPU (núcleo/memoria) vía NVML: rangos seguros por device_profiles.json, rango avanzado con doble consentimiento',
        en: 'GPU offsets (core/memory) via NVML: safe ranges from device_profiles.json, advanced range with double consent',
        fr: 'Offsets GPU (cœur/mémoire) via NVML : plages sûres depuis device_profiles.json, plage avancée avec double consentement',
        it: 'Offset GPU (core/memoria) via NVML: range sicuri da device_profiles.json, range avanzato con doppio consenso',
        pt: 'Offsets de GPU (núcleo/memória) via NVML: faixas seguras de device_profiles.json, faixa avançada com duplo consentimento',
        zh: '通过 NVML 设置 GPU 偏移（核心/显存）：安全范围来自 device_profiles.json，高级范围需双重同意',
        ja: 'NVML による GPU オフセット（コア/メモリ）: device_profiles.json から安全範囲、上級範囲は二重同意付き',
        ko: 'NVML을 통한 GPU 오프셋(코어/메모리): device_profiles.json의 안전 범위, 고급 범위는 이중 동의',
      },
      {
        es: 'Guardián térmico: systemd unit con lógica consciente de carga CPU/GPU e histéresis de bajada',
        en: 'Thermal guardian: systemd unit with CPU/GPU load-aware logic and down hysteresis',
        fr: 'Gardien thermique : unit systemd avec logique consciente de la charge CPU/GPU et hystérésis de descente',
        it: 'Guardiano termico: unit systemd con logica consapevole del carico CPU/GPU e isteresi in discesa',
        pt: 'Guardião térmico: unit systemd com lógica consciente da carga CPU/GPU e histerese de descida',
        zh: '热守护：带 CPU/GPU 负载感知逻辑和下降迟滞的 systemd 单元',
        ja: 'サーマルガーディアン: CPU/GPU 負荷を意識したロジックと下降ヒステリシスを持つ systemd ユニット',
        ko: '열 가디언: CPU/GPU 부하 인식 로직과 하강 히스테리시스를 갖춘 systemd 유닛',
      },
      {
        es: 'Roadmap interactivo: timeline expandible con hitos completados y por hacer',
        en: 'Interactive roadmap: expandable timeline with completed and to-do milestones',
        fr: 'Roadmap interactive : timeline déroulable avec jalons accomplis et à faire',
        it: 'Roadmap interattiva: timeline espandibile con traguardi completati e da fare',
        pt: 'Roadmap interativo: timeline expansível com marcos concluídos e a fazer',
        zh: '交互式路线图：可展开的时间线，含已完成和待办里程碑',
        ja: 'インタラクティブなロードマップ: 完了済みと未着手のマイルストーンを持つ展開可能なタイムライン',
        ko: '대화형 로드맵: 완료 및 할 일 마일스톤을 갖춘 확장 가능한 타임라인',
      },
      {
        es: 'Neón reactivo puro: glow de números por nivel de alerta (frío/normal/caliente/crítico), no por color de tema',
        en: 'Pure reactive neon: number glow by alert level (cold/normal/hot/critical), not by theme color',
        fr: 'Néon réactif pur : glow des chiffres par niveau d\'alerte (froid/normal/chaud/critique), pas par couleur de thème',
        it: 'Neon reattivo puro: glow dei numeri per livello di allerta (freddo/normale/caldo/critico), non per colore del tema',
        pt: 'Neon reativo puro: glow dos números por nível de alerta (frio/normal/quente/crítico), não por cor do tema',
        zh: '纯反应式霓虹：数字辉光按告警级别（冷/正常/热/危急）而非主题颜色',
        ja: '純粋なリアクティブネオン: 数字のグローをアラートレベル別（冷/通常/熱/危険）で、テーマ色ではなく',
        ko: '순수 반응형 네온: 숫자 글로우를 경고 수준별(차가움/보통/뜨거움/위급)로, 테마 색상이 아님',
      },
      {
        es: 'Benchmarks con historial clickable: cada resultado abre un modal de detalle con gráficas',
        en: 'Benchmarks with clickable history: each result opens a detail modal with graphs',
        fr: 'Benchmarks avec historique cliquable : chaque résultat ouvre une fenêtre de détail avec graphiques',
        it: 'Benchmark con cronologia cliccabile: ogni risultato apre una modale di dettaglio con grafici',
        pt: 'Benchmarks com histórico clicável: cada resultado abre um modal de detalhe com gráficos',
        zh: '基准测试带可点击历史：每个结果打开带图表的详情弹窗',
        ja: 'クリック可能な履歴付きベンチマーク: 各結果がグラフ付きの詳細モーダルを開く',
        ko: '클릭 가능한 기록이 있는 벤치마크: 각 결과가 그래프 포함 상세 모달을 엶',
      },
      {
        es: 'Fix Aura: HARDWARE_CAP_OVERRIDE para teclados de 4 zonas (breathe 1 color sin segundos)',
        en: 'Aura fix: HARDWARE_CAP_OVERRIDE for 4-zone keyboards (breathe 1 color without seconds)',
        fr: 'Correctif Aura : HARDWARE_CAP_OVERRIDE pour claviers à 4 zones (breathe 1 couleur sans secondes)',
        it: 'Fix Aura: HARDWARE_CAP_OVERRIDE per tastiere a 4 zone (breathe 1 colore senza secondi)',
        pt: 'Fix Aura: HARDWARE_CAP_OVERRIDE para teclados de 4 zonas (breathe 1 cor sem segundos)',
        zh: 'Aura 修复：为 4 区键盘提供 HARDWARE_CAP_OVERRIDE（呼吸单色、无秒数）',
        ja: 'Aura 修正: 4 ゾーンキーボード向け HARDWARE_CAP_OVERRIDE（breathe 単色、秒数なし）',
        ko: 'Aura 수정: 4존 키보드용 HARDWARE_CAP_OVERRIDE(단색 호흡, 초 단위 없음)',
      },
    ],
  },
  {
    date: '2026-06-16',
    version: 'v11.0.0',
    title: {
      es: 'Ventiladores inteligentes + modo edición + neón reactivo + sesión de juego',
      en: 'Smart fans + edit mode + reactive neon + game session',
      fr: 'Ventilateurs intelligents + mode édition + néon réactif + session de jeu',
      it: 'Ventole intelligenti + modalità modifica + neon reattivo + sessione di gioco',
      pt: 'Ventoinhas inteligentes + modo edição + neon reativo + sessão de jogo',
      zh: '智能风扇 + 编辑模式 + 反应式霓虹 + 游戏会话',
      ja: 'スマートファン + 編集モード + リアクティブネオン + ゲームセッション',
      ko: '스마트 팬 + 편집 모드 + 반응형 네온 + 게임 세션',
    },
    points: [
      {
        es: 'Ventiladores inteligentes: curvas por perfil con histéresis (subir inmediato, bajar escalonado tras 20 s)',
        en: 'Smart fans: per-profile curves with hysteresis (ramp up immediately, step down after 20 s)',
        fr: 'Ventilateurs intelligents : courbes par profil avec hystérésis (montée immédiate, descente échelonnée après 20 s)',
        it: 'Ventole intelligenti: curve per profilo con isteresi (salita immediata, discesa a gradini dopo 20 s)',
        pt: 'Ventoinhas inteligentes: curvas por perfil com histerese (subir imediato, descer escalonado após 20 s)',
        zh: '智能风扇：按配置的曲线带迟滞（立即升速，20 秒后逐级降速）',
        ja: 'スマートファン: ヒステリシス付きのプロファイル別カーブ（上昇は即時、下降は 20 秒後に段階的）',
        ko: '스마트 팬: 히스테리시스가 있는 프로필별 커브(즉시 상승, 20초 후 단계적 하강)',
      },
      {
        es: 'Guardián consciente de carga: modula agresividad por uso CPU/GPU + temperatura + tendencia',
        en: 'Load-aware guardian: modulates aggressiveness by CPU/GPU usage + temperature + trend',
        fr: 'Gardien conscient de la charge : module l\'agressivité selon l\'usage CPU/GPU + température + tendance',
        it: 'Guardiano consapevole del carico: modula l\'aggressività per uso CPU/GPU + temperatura + tendenza',
        pt: 'Guardião consciente da carga: modula a agressividade por uso CPU/GPU + temperatura + tendência',
        zh: '负载感知守护：依据 CPU/GPU 使用率 + 温度 + 趋势调节激进程度',
        ja: '負荷を意識したガーディアン: CPU/GPU 使用率 + 温度 + トレンドで強度を調整',
        ko: '부하 인식 가디언: CPU/GPU 사용량 + 온도 + 추세로 공격성 조절',
      },
      {
        es: 'Neón por nivel: glow/box-shadow de números atado a variables de nivel (--lvl-cold/ok/hot/crit), no al acento',
        en: 'Neon by level: number glow/box-shadow bound to level variables (--lvl-cold/ok/hot/crit), not the accent',
        fr: 'Néon par niveau : glow/box-shadow des chiffres lié aux variables de niveau (--lvl-cold/ok/hot/crit), pas à l\'accent',
        it: 'Neon per livello: glow/box-shadow dei numeri legato alle variabili di livello (--lvl-cold/ok/hot/crit), non all\'accento',
        pt: 'Neon por nível: glow/box-shadow dos números atado a variáveis de nível (--lvl-cold/ok/hot/crit), não ao acento',
        zh: '按级别的霓虹：数字的 glow/box-shadow 绑定到级别变量（--lvl-cold/ok/hot/crit），而非强调色',
        ja: 'レベル別ネオン: 数字の glow/box-shadow をレベル変数（--lvl-cold/ok/hot/crit）に紐付け、アクセントではない',
        ko: '레벨별 네온: 숫자의 glow/box-shadow를 레벨 변수(--lvl-cold/ok/hot/crit)에 연결, 강조색이 아님',
      },
      {
        es: 'Bordes neón en tarjetas: glow del acento del tema, sutil y visible',
        en: 'Neon borders on cards: theme accent glow, subtle yet visible',
        fr: 'Bordures néon sur les cartes : glow de l\'accent du thème, subtil et visible',
        it: 'Bordi neon sulle schede: glow dell\'accento del tema, sottile ma visibile',
        pt: 'Bordas neon nos cartões: glow do acento do tema, sutil e visível',
        zh: '卡片霓虹边框：主题强调色辉光，微妙且可见',
        ja: 'カードのネオンボーダー: テーマアクセントのグロー、控えめだが視認できる',
        ko: '카드의 네온 테두리: 테마 강조색 글로우, 은은하지만 보임',
      },
      {
        es: 'Modo edición del tablero: toggle en barra superior; arrastre/ocultación solo cuando está activo',
        en: 'Dashboard edit mode: topbar toggle; drag/hide only when active',
        fr: 'Mode édition du tableau de bord : bascule dans la topbar ; glisser/masquer seulement quand actif',
        it: 'Modalità modifica della dashboard: toggle nella topbar; trascinamento/occultamento solo quando attiva',
        pt: 'Modo edição do painel: toggle na topbar; arrastar/ocultar só quando ativo',
        zh: '仪表盘编辑模式：顶栏开关；仅在激活时可拖动/隐藏',
        ja: 'ダッシュボード編集モード: トップバーのトグル；ドラッグ/非表示は有効時のみ',
        ko: '대시보드 편집 모드: 상단바 토글; 드래그/숨기기는 활성화 시에만',
      },
      {
        es: 'Sesión de juego: graba CPU/GPU temp, RPM, watts, RAM; resumen con gráficas; comparar vs baseline; detecta el juego',
        en: 'Game session: records CPU/GPU temp, RPM, watts, RAM; summary with graphs; compare vs baseline; detects the game',
        fr: 'Session de jeu : enregistre temp CPU/GPU, RPM, watts, RAM ; résumé avec graphiques ; comparer vs baseline ; détecte le jeu',
        it: 'Sessione di gioco: registra temp CPU/GPU, RPM, watt, RAM; riepilogo con grafici; confronto vs baseline; rileva il gioco',
        pt: 'Sessão de jogo: grava temp CPU/GPU, RPM, watts, RAM; resumo com gráficos; comparar vs baseline; detecta o jogo',
        zh: '游戏会话：记录 CPU/GPU 温度、RPM、瓦数、内存；带图表的摘要；与基线对比；检测游戏',
        ja: 'ゲームセッション: CPU/GPU 温度、RPM、ワット、RAM を記録；グラフ付き要約；ベースラインと比較；ゲームを検出',
        ko: '게임 세션: CPU/GPU 온도, RPM, 와트, RAM 기록; 그래프 포함 요약; 베이스라인과 비교; 게임 감지',
      },
      {
        es: 'Temas con carácter: 11 animaciones CSS por tema (Magma=lava, Océano=agua, Glaciar=hielo, Reactor=pulso)',
        en: 'Themes with character: 11 CSS animations per theme (Magma=lava, Ocean=water, Glacier=ice, Reactor=pulse)',
        fr: 'Thèmes avec du caractère : 11 animations CSS par thème (Magma=lave, Océan=eau, Glacier=glace, Réacteur=pulsation)',
        it: 'Temi con carattere: 11 animazioni CSS per tema (Magma=lava, Oceano=acqua, Ghiacciaio=ghiaccio, Reattore=pulsazione)',
        pt: 'Temas com caráter: 11 animações CSS por tema (Magma=lava, Oceano=água, Glaciar=gelo, Reator=pulso)',
        zh: '有个性的主题：每套主题 11 个 CSS 动画（Magma=熔岩，海洋=水，冰川=冰，反应堆=脉冲）',
        ja: '個性のあるテーマ: テーマごとに 11 の CSS アニメーション（Magma=溶岩、オーシャン=水、グレイシア=氷、リアクター=パルス）',
        ko: '개성 있는 테마: 테마별 11개 CSS 애니메이션(Magma=용암, 오션=물, 글레이셔=얼음, 리액터=펄스)',
      },
      {
        es: 'Menú de núcleos CPU: grid con frecuencia y temperatura por núcleo',
        en: 'CPU cores menu: grid with frequency and temperature per core',
        fr: 'Menu des cœurs CPU : grille avec fréquence et température par cœur',
        it: 'Menu dei core CPU: griglia con frequenza e temperatura per core',
        pt: 'Menu de núcleos da CPU: grade com frequência e temperatura por núcleo',
        zh: 'CPU 核心菜单：每核心的频率和温度网格',
        ja: 'CPU コアメニュー: コア別の周波数と温度のグリッド',
        ko: 'CPU 코어 메뉴: 코어별 주파수와 온도 그리드',
      },
      {
        es: 'Modal de detalle de benchmark: gráficas grandes con ejes, eventos importantes, tabla de resumen',
        en: 'Benchmark detail modal: large graphs with axes, important events, summary table',
        fr: 'Fenêtre de détail de benchmark : grands graphiques avec axes, événements importants, tableau récapitulatif',
        it: 'Modale di dettaglio del benchmark: grafici grandi con assi, eventi importanti, tabella di riepilogo',
        pt: 'Modal de detalhe de benchmark: gráficos grandes com eixos, eventos importantes, tabela de resumo',
        zh: '基准详情弹窗：带坐标轴的大图表、重要事件、摘要表',
        ja: 'ベンチマーク詳細モーダル: 軸付きの大きなグラフ、重要なイベント、要約テーブル',
        ko: '벤치마크 상세 모달: 축이 있는 큰 그래프, 중요 이벤트, 요약 표',
      },
    ],
  },
  {
    date: '2026-06-16',
    version: 'v11.1–11.2',
    title: {
      es: 'Pulido visual + rejilla de núcleos',
      en: 'Visual polish + core grid',
      fr: 'Finitions visuelles + grille de cœurs',
      it: 'Rifinitura visiva + griglia dei core',
      pt: 'Polimento visual + grade de núcleos',
      zh: '视觉打磨 + 核心网格',
      ja: 'ビジュアルの仕上げ + コアグリッド',
      ko: '시각적 다듬기 + 코어 그리드',
    },
    points: [
      {
        es: 'Temas con tinte estático (sin animación continua que castigue CPU/GPU)',
        en: 'Themes with static tint (no continuous animation that taxes CPU/GPU)',
        fr: 'Thèmes avec teinte statique (pas d\'animation continue qui pénalise le CPU/GPU)',
        it: 'Temi con tinta statica (senza animazione continua che penalizzi CPU/GPU)',
        pt: 'Temas com tinta estática (sem animação contínua que castigue CPU/GPU)',
        zh: '静态着色主题（无持续动画拖累 CPU/GPU）',
        ja: '静的な色合いのテーマ（CPU/GPU を消耗する連続アニメーションなし）',
        ko: '정적 색조 테마(CPU/GPU를 소모하는 연속 애니메이션 없음)',
      },
      {
        es: 'Glow de números moderado y reactivo por nivel',
        en: 'Moderate, level-reactive number glow',
        fr: 'Glow des chiffres modéré et réactif par niveau',
        it: 'Glow dei numeri moderato e reattivo per livello',
        pt: 'Glow dos números moderado e reativo por nível',
        zh: '适度且按级别反应的数字辉光',
        ja: '控えめでレベルに応じた数字のグロー',
        ko: '적당하고 레벨에 반응하는 숫자 글로우',
      },
      {
        es: 'Rejilla de núcleos por CPU; ejes legibles en las gráficas de benchmark',
        en: 'Per-CPU core grid; readable axes in benchmark graphs',
        fr: 'Grille de cœurs par CPU ; axes lisibles dans les graphiques de benchmark',
        it: 'Griglia dei core per CPU; assi leggibili nei grafici di benchmark',
        pt: 'Grade de núcleos por CPU; eixos legíveis nos gráficos de benchmark',
        zh: '每 CPU 的核心网格；基准图表坐标轴清晰可读',
        ja: 'CPU ごとのコアグリッド；ベンチマークグラフの読みやすい軸',
        ko: 'CPU별 코어 그리드; 벤치마크 그래프의 읽기 쉬운 축',
      },
    ],
  },
  {
    date: '2026-06-17',
    version: 'v12.0.0',
    title: {
      es: 'Integración multiagente: neón por nivel, fans inteligentes, sesión de juego',
      en: 'Multi-agent integration: neon by level, smart fans, game session',
      fr: 'Intégration multi-agent : néon par niveau, ventilateurs intelligents, session de jeu',
      it: 'Integrazione multiagente: neon per livello, ventole intelligenti, sessione di gioco',
      pt: 'Integração multiagente: neon por nível, ventoinhas inteligentes, sessão de jogo',
      zh: '多智能体集成：按级别霓虹、智能风扇、游戏会话',
      ja: 'マルチエージェント統合: レベル別ネオン、スマートファン、ゲームセッション',
      ko: '멀티에이전트 통합: 레벨별 네온, 스마트 팬, 게임 세션',
    },
    points: [
      {
        es: 'Neón por nivel de alerta consolidado; temas con carácter (animaciones baratas por paleta)',
        en: 'Consolidated alert-level neon; themes with character (cheap per-palette animations)',
        fr: 'Néon par niveau d\'alerte consolidé ; thèmes avec du caractère (animations peu coûteuses par palette)',
        it: 'Neon per livello di allerta consolidato; temi con carattere (animazioni economiche per palette)',
        pt: 'Neon por nível de alerta consolidado; temas com caráter (animações baratas por paleta)',
        zh: '整合的告警级别霓虹；有个性的主题（按配色的低开销动画）',
        ja: 'アラートレベル別ネオンを統合；個性のあるテーマ（パレット別の軽量アニメーション）',
        ko: '통합된 경고 수준 네온; 개성 있는 테마(팔레트별 가벼운 애니메이션)',
      },
      {
        es: 'Ventiladores con curvas suaves por perfil e histéresis; guardián térmico consciente de carga',
        en: 'Fans with smooth per-profile curves and hysteresis; load-aware thermal guardian',
        fr: 'Ventilateurs avec courbes douces par profil et hystérésis ; gardien thermique conscient de la charge',
        it: 'Ventole con curve morbide per profilo e isteresi; guardiano termico consapevole del carico',
        pt: 'Ventoinhas com curvas suaves por perfil e histerese; guardião térmico consciente da carga',
        zh: '带平滑的按配置曲线和迟滞的风扇；负载感知热守护',
        ja: 'プロファイル別の滑らかなカーブとヒステリシスを持つファン；負荷を意識したサーマルガーディアン',
        ko: '프로필별 부드러운 커브와 히스테리시스가 있는 팬; 부하 인식 열 가디언',
      },
      {
        es: 'Sesión de juego con resumen y comparación; i18n y dashboard mejorados',
        en: 'Game session with summary and comparison; improved i18n and dashboard',
        fr: 'Session de jeu avec résumé et comparaison ; i18n et tableau de bord améliorés',
        it: 'Sessione di gioco con riepilogo e confronto; i18n e dashboard migliorati',
        pt: 'Sessão de jogo com resumo e comparação; i18n e painel melhorados',
        zh: '带摘要和对比的游戏会话；改进的 i18n 和仪表盘',
        ja: '要約と比較を備えたゲームセッション；i18n とダッシュボードを改善',
        ko: '요약과 비교가 있는 게임 세션; 개선된 i18n과 대시보드',
      },
    ],
  },
  {
    date: '2026-06-17',
    version: 'v13.0.0',
    title: {
      es: 'Centro de Poder seguro + sesión de juego comparativa + listo para open source',
      en: 'Safe Power Center + comparative game session + ready for open source',
      fr: 'Centre de puissance sûr + session de jeu comparative + prêt pour l\'open source',
      it: 'Centro di potenza sicuro + sessione di gioco comparativa + pronto per l\'open source',
      pt: 'Central de Energia segura + sessão de jogo comparativa + pronto para open source',
      zh: '安全功耗中心 + 对比式游戏会话 + 开源就绪',
      ja: '安全な電力センター + 比較型ゲームセッション + オープンソース対応',
      ko: '안전한 전력 센터 + 비교형 게임 세션 + 오픈소스 준비 완료',
    },
    points: [
      {
        es: 'Perfiles Ahorro/Balance/Performance que aplican límites de poder REALES (CPU/GPU) con recorte seguro, además de las curvas de ventilador',
        en: 'Saver/Balance/Performance profiles that apply REAL power limits (CPU/GPU) with safe clamping, on top of the fan curves',
        fr: 'Profils Économie/Équilibre/Performance appliquant de VRAIES limites de puissance (CPU/GPU) avec bridage sûr, en plus des courbes de ventilateur',
        it: 'Profili Risparmio/Bilanciato/Performance che applicano limiti di potenza REALI (CPU/GPU) con clamp sicuro, oltre alle curve delle ventole',
        pt: 'Perfis Economia/Equilíbrio/Performance que aplicam limites de potência REAIS (CPU/GPU) com clamp seguro, além das curvas de ventoinha',
        zh: '节能/平衡/性能配置在风扇曲线之外，应用真实的功耗限制（CPU/GPU）并安全钳制',
        ja: '省電力/バランス/パフォーマンスのプロファイルが、ファンカーブに加えて実際の電力制限（CPU/GPU）を安全クランプ付きで適用',
        ko: '절약/균형/성능 프로필이 팬 커브에 더해 실제 전력 제한(CPU/GPU)을 안전 클램프와 함께 적용',
      },
      {
        es: 'Centro de Poder: aviso de riesgos por cada cambio, rieles de seguridad, doble consentimiento fuera de rango y modo avanzado por marca/componente con documentación oficial',
        en: 'Power Center: risk warning on every change, safety rails, double consent out of range and an advanced mode per brand/component with official documentation',
        fr: 'Centre de puissance : avertissement de risques à chaque changement, garde-fous, double consentement hors plage et mode avancé par marque/composant avec documentation officielle',
        it: 'Centro di potenza: avviso di rischi a ogni modifica, guardrail di sicurezza, doppio consenso fuori range e modalità avanzata per marca/componente con documentazione ufficiale',
        pt: 'Central de Energia: aviso de riscos a cada mudança, trilhos de segurança, duplo consentimento fora da faixa e modo avançado por marca/componente com documentação oficial',
        zh: '功耗中心：每次更改的风险提示、安全护栏、超出范围的双重同意，以及按品牌/部件提供带官方文档的高级模式',
        ja: '電力センター: 変更ごとのリスク警告、セーフティレール、範囲外での二重同意、メーカー/コンポーネント別の公式ドキュメント付き上級モード',
        ko: '전력 센터: 변경마다 위험 경고, 안전 가드레일, 범위 초과 시 이중 동의, 브랜드/부품별 공식 문서 포함 고급 모드',
      },
      {
        es: 'Sesión de juego: gráficas neón ampliables con zoom, comparación original vs ajustada en %, costo en energía y notas',
        en: 'Game session: zoomable neon graphs, original vs tuned comparison in %, energy cost and notes',
        fr: 'Session de jeu : graphiques néon zoomables, comparaison originale vs ajustée en %, coût énergétique et notes',
        it: 'Sessione di gioco: grafici neon ingrandibili, confronto originale vs ottimizzata in %, costo energetico e note',
        pt: 'Sessão de jogo: gráficos neon ampliáveis com zoom, comparação original vs ajustada em %, custo de energia e notas',
        zh: '游戏会话：可缩放的霓虹图表、原始 vs 调优按 % 对比、能耗及备注',
        ja: 'ゲームセッション: ズーム可能なネオングラフ、元 vs 調整後の % 比較、消費エネルギー、メモ',
        ko: '게임 세션: 확대 가능한 네온 그래프, 원본 vs 튜닝 % 비교, 에너지 비용, 메모',
      },
      {
        es: 'Núcleos: P-cores (rendimiento) y E-cores (eficiencia) diferenciados, GHz en la celda y detalle por núcleo',
        en: 'Cores: P-cores (performance) and E-cores (efficiency) differentiated, GHz in the cell and per-core detail',
        fr: 'Cœurs : P-cores (performance) et E-cores (efficacité) différenciés, GHz dans la cellule et détail par cœur',
        it: 'Core: P-core (prestazioni) ed E-core (efficienza) differenziati, GHz nella cella e dettaglio per core',
        pt: 'Núcleos: P-cores (desempenho) e E-cores (eficiência) diferenciados, GHz na célula e detalhe por núcleo',
        zh: '核心：区分 P 核（性能）和 E 核（能效），单元格显示 GHz，并提供单核详情',
        ja: 'コア: P コア（性能）と E コア（効率）を区別、セルに GHz、コア別の詳細',
        ko: '코어: P코어(성능)와 E코어(효율) 구분, 셀에 GHz, 코어별 상세',
      },
      {
        es: 'Arreglos: cambio de perfil sin "rebote"; todos los textos de bloques cambian de idioma',
        en: 'Fixes: profile change without "bounce"; all block texts change language',
        fr: 'Correctifs : changement de profil sans « rebond » ; tous les textes de blocs changent de langue',
        it: 'Fix: cambio di profilo senza "rimbalzo"; tutti i testi dei blocchi cambiano lingua',
        pt: 'Correções: mudança de perfil sem "rebote"; todos os textos dos blocos mudam de idioma',
        zh: '修复：切换配置不再"回弹"；所有区块文本随语言切换',
        ja: '修正: プロファイル変更時の「跳ね返り」をなくす；全ブロックのテキストが言語切り替えに対応',
        ko: '수정: 프로필 변경 시 "되튐" 없음; 모든 블록 텍스트가 언어에 따라 변경',
      },
      {
        es: 'Limpieza para publicar: versión unificada, roadmap honesto y sin datos personales',
        en: 'Cleanup for release: unified version, honest roadmap and no personal data',
        fr: 'Nettoyage pour publier : version unifiée, roadmap honnête et sans données personnelles',
        it: 'Pulizia per pubblicare: versione unificata, roadmap onesta e senza dati personali',
        pt: 'Limpeza para publicar: versão unificada, roadmap honesto e sem dados pessoais',
        zh: '发布前清理：统一版本、诚实路线图、无个人数据',
        ja: '公開向けクリーンアップ: バージョン統一、正直なロードマップ、個人データなし',
        ko: '공개를 위한 정리: 통일된 버전, 정직한 로드맵, 개인정보 없음',
      },
    ],
  },
  {
    date: '2026-06-18',
    version: 'v14.0.0',
    title: {
      es: 'Carpeta única + guardián 2 modos + instalación 1 línea',
      en: 'Single folder + 2-mode guardian + 1-line install',
      fr: 'Dossier unique + gardien 2 modes + installation en 1 ligne',
      it: 'Cartella unica + guardiano a 2 modalità + installazione in 1 riga',
      pt: 'Pasta única + guardião 2 modos + instalação em 1 linha',
      zh: '单一文件夹 + 双模式守护 + 一行安装',
      ja: '単一フォルダ + 2 モードのガーディアン + 1 行インストール',
      ko: '단일 폴더 + 2모드 가디언 + 한 줄 설치',
    },
    points: [
      {
        es: 'Scripts consolidados al repo: todo en una sola carpeta, sin dispersión por el sistema',
        en: 'Scripts consolidated into the repo: everything in a single folder, no scattering across the system',
        fr: 'Scripts consolidés dans le dépôt : tout dans un seul dossier, sans dispersion dans le système',
        it: 'Script consolidati nel repo: tutto in un\'unica cartella, senza dispersione nel sistema',
        pt: 'Scripts consolidados no repo: tudo em uma única pasta, sem dispersão pelo sistema',
        zh: '脚本整合进仓库：全部集中在单一文件夹，不再散落于系统各处',
        ja: 'スクリプトをリポジトリに集約: すべてを単一フォルダに、システム内に散らばらせない',
        ko: '스크립트를 저장소에 통합: 모두 단일 폴더에, 시스템 곳곳에 흩어지지 않음',
      },
      {
        es: 'Guardián con 2 modos: Protección (puede limitar) y Gaming (solo ventiladores, sin throttling)',
        en: 'Guardian with 2 modes: Protection (may throttle) and Gaming (fans only, no throttling)',
        fr: 'Gardien à 2 modes : Protection (peut limiter) et Gaming (ventilateurs seuls, sans throttling)',
        it: 'Guardiano con 2 modalità: Protezione (può limitare) e Gaming (solo ventole, senza throttling)',
        pt: 'Guardião com 2 modos: Proteção (pode limitar) e Gaming (só ventoinhas, sem throttling)',
        zh: '双模式守护：保护（可限制）和游戏（仅风扇，不降频）',
        ja: '2 モードのガーディアン: 保護（制限可能）とゲーミング（ファンのみ、スロットリングなし）',
        ko: '2모드 가디언: 보호(제한 가능)와 게이밍(팬만, 스로틀링 없음)',
      },
      {
        es: 'rog-power-source ahora opt-in: ya no rebota el perfil ni provoca "ladrillazos" por fuente de energía',
        en: 'rog-power-source now opt-in: no longer bounces the profile or causes "bricking" by power source',
        fr: 'rog-power-source désormais opt-in : ne fait plus rebondir le profil ni ne provoque de « brique » selon la source d\'alimentation',
        it: 'rog-power-source ora opt-in: non fa più rimbalzare il profilo né provoca "brick" in base alla fonte di alimentazione',
        pt: 'rog-power-source agora opt-in: não faz mais o perfil "rebotar" nem provoca "brick" pela fonte de energia',
        zh: 'rog-power-source 现为可选启用：不再因电源切换导致配置回弹或"变砖"',
        ja: 'rog-power-source をオプトインに: 電源によるプロファイルの跳ね返りや「文鎮化」を起こさない',
        ko: 'rog-power-source를 옵트인으로: 전원에 따른 프로필 되튐이나 "벽돌화"를 더 이상 일으키지 않음',
      },
      {
        es: 'Autostart minimizado sin castigar el rendimiento (backend congelado hasta mostrarse)',
        en: 'Minimized autostart without hurting performance (backend frozen until shown)',
        fr: 'Démarrage automatique minimisé sans pénaliser les performances (backend gelé jusqu\'à l\'affichage)',
        it: 'Avvio automatico minimizzato senza penalizzare le prestazioni (backend congelato fino alla visualizzazione)',
        pt: 'Autostart minimizado sem prejudicar o desempenho (backend congelado até ser mostrado)',
        zh: '最小化自启动且不拖累性能（后端在显示前保持冻结）',
        ja: '最小化での自動起動でも性能を損なわない（表示までバックエンドを凍結）',
        ko: '성능을 해치지 않는 최소화 자동 시작(표시될 때까지 백엔드 동결)',
      },
      {
        es: 'Instalar/desinstalar en 1 línea + wizard de Mantenimiento en la app',
        en: 'Install/uninstall in 1 line + Maintenance wizard in the app',
        fr: 'Installer/désinstaller en 1 ligne + assistant de Maintenance dans l\'app',
        it: 'Installa/disinstalla in 1 riga + wizard di Manutenzione nell\'app',
        pt: 'Instalar/desinstalar em 1 linha + wizard de Manutenção na app',
        zh: '一行安装/卸载 + 应用内维护向导',
        ja: '1 行でインストール/アンインストール + アプリ内のメンテナンスウィザード',
        ko: '한 줄 설치/제거 + 앱 내 유지보수 마법사',
      },
      {
        es: 'Modo seguro para TTY (rog-monitor-safe-mode.sh) como vía de recuperación',
        en: 'Safe mode for TTY (rog-monitor-safe-mode.sh) as a recovery path',
        fr: 'Mode sûr pour TTY (rog-monitor-safe-mode.sh) comme voie de récupération',
        it: 'Modalità sicura per TTY (rog-monitor-safe-mode.sh) come via di ripristino',
        pt: 'Modo seguro para TTY (rog-monitor-safe-mode.sh) como via de recuperação',
        zh: 'TTY 安全模式（rog-monitor-safe-mode.sh）作为恢复途径',
        ja: 'TTY 向けセーフモード（rog-monitor-safe-mode.sh）を復旧経路として',
        ko: 'TTY용 안전 모드(rog-monitor-safe-mode.sh)를 복구 경로로',
      },
    ],
  },
  {
    date: '2026-06-19',
    version: 'v15.0.0',
    title: {
      es: 'Fix caps por perfil + i18n total + overlay fino + guardián gaming con cap',
      en: 'Fix per-profile caps + full i18n + slim overlay + gaming guardian with cap',
      fr: 'Correctif des plafonds par profil + i18n total + overlay fin + gardien gaming avec plafond',
      it: 'Fix dei cap per profilo + i18n totale + overlay sottile + guardiano gaming con cap',
      pt: 'Fix dos caps por perfil + i18n total + overlay fino + guardião gaming com cap',
      zh: '修复按配置上限 + 完整 i18n + 纤细叠加层 + 带上限的游戏守护',
      ja: 'プロファイル別上限の修正 + 完全 i18n + スリムなオーバーレイ + 上限付きゲーミングガーディアン',
      ko: '프로필별 상한 수정 + 완전한 i18n + 슬림 오버레이 + 상한 있는 게이밍 가디언',
    },
    points: [
      {
        es: 'Bug arreglado: los caps de RPM por perfil ahora persisten de forma independiente',
        en: 'Bug fixed: per-profile RPM caps now persist independently',
        fr: 'Bug corrigé : les plafonds de RPM par profil persistent désormais de façon indépendante',
        it: 'Bug corretto: i cap di RPM per profilo ora persistono in modo indipendente',
        pt: 'Bug corrigido: os caps de RPM por perfil agora persistem de forma independente',
        zh: '修复 bug：按配置的 RPM 上限现可独立持久化',
        ja: 'バグ修正: プロファイル別の RPM 上限が独立して永続化されるように',
        ko: '버그 수정: 프로필별 RPM 상한이 이제 독립적으로 유지됨',
      },
      {
        es: 'i18n TOTAL: 411 claves × 8 idiomas cableadas; el idioma persiste al backend y los eventos nuevos llegan traducidos',
        en: 'FULL i18n: 411 keys × 8 languages wired; the language persists to the backend and new events arrive translated',
        fr: 'i18n TOTAL : 411 clés × 8 langues câblées ; la langue persiste au backend et les nouveaux événements arrivent traduits',
        it: 'i18n TOTALE: 411 chiavi × 8 lingue cablate; la lingua persiste al backend e i nuovi eventi arrivano tradotti',
        pt: 'i18n TOTAL: 411 chaves × 8 idiomas cabeadas; o idioma persiste no backend e os novos eventos chegam traduzidos',
        zh: '完整 i18n：411 个键 × 8 种语言全部接线；语言持久化到后端，新事件以翻译后送达',
        ja: '完全 i18n: 411 キー × 8 言語を配線；言語はバックエンドに永続化され、新規イベントは翻訳済みで届く',
        ko: '완전한 i18n: 411개 키 × 8개 언어 연결; 언어가 백엔드에 유지되고 새 이벤트가 번역되어 도착',
      },
      {
        es: 'Overlay rediseñado: una sola fila fina arriba-centro, consciente del tema',
        en: 'Redesigned overlay: a single slim row at top-center, theme-aware',
        fr: 'Overlay redessiné : une seule rangée fine en haut au centre, consciente du thème',
        it: 'Overlay ridisegnato: una singola riga sottile in alto al centro, consapevole del tema',
        pt: 'Overlay redesenhado: uma única linha fina no topo-centro, consciente do tema',
        zh: '重新设计的叠加层：顶部居中的单行纤细布局，感知主题',
        ja: '再設計したオーバーレイ: 上部中央の単一スリム行、テーマ対応',
        ko: '재설계된 오버레이: 상단 중앙의 단일 슬림 행, 테마 인식',
      },
      {
        es: 'Guardián Gaming con cap de ventilador configurable (por defecto = máximo medido)',
        en: 'Gaming Guardian with configurable fan cap (default = measured maximum)',
        fr: 'Gardien Gaming avec plafond de ventilateur configurable (par défaut = maximum mesuré)',
        it: 'Guardiano Gaming con cap della ventola configurabile (predefinito = massimo misurato)',
        pt: 'Guardião Gaming com cap de ventoinha configurável (padrão = máximo medido)',
        zh: '游戏守护带可配置的风扇上限（默认 = 实测最大值）',
        ja: 'ゲーミングガーディアンに設定可能なファン上限（デフォルト = 実測最大値）',
        ko: '게이밍 가디언에 구성 가능한 팬 상한(기본값 = 측정된 최댓값)',
      },
    ],
  },
  {
    date: '2026-06-20',
    version: 'v16.0.0',
    title: {
      es: 'Roadmap competitivo alineado + multilingüe',
      en: 'Competitive aligned roadmap + multilingual',
      fr: 'Roadmap compétitive alignée + multilingue',
      it: 'Roadmap competitiva allineata + multilingue',
      pt: 'Roadmap competitivo alinhado + multilíngue',
      zh: '对标对齐的路线图 + 多语言',
      ja: '競争力ある整列ロードマップ + 多言語',
      ko: '경쟁력 있는 정렬 로드맵 + 다국어',
    },
    points: [
      {
        es: 'Roadmap reposicionado: "Armoury Crate para Linux" — seguro, bonito, todo-en-uno, sin telemetría',
        en: 'Repositioned roadmap: "Armoury Crate for Linux" — safe, beautiful, all-in-one, no telemetry',
        fr: 'Roadmap repositionnée : « Armoury Crate pour Linux » — sûr, beau, tout-en-un, sans télémétrie',
        it: 'Roadmap riposizionata: "Armoury Crate per Linux" — sicuro, bello, tutto-in-uno, senza telemetria',
        pt: 'Roadmap reposicionado: "Armoury Crate para Linux" — seguro, bonito, tudo-em-um, sem telemetria',
        zh: '重新定位的路线图："Linux 版 Armoury Crate" — 安全、美观、一体化、无遥测',
        ja: 'リポジショニングしたロードマップ: 「Linux 版 Armoury Crate」— 安全・美しい・オールインワン・テレメトリなし',
        ko: '재포지셔닝된 로드맵: "Linux용 Armoury Crate" — 안전하고 아름다운 올인원, 텔레메트리 없음',
      },
      {
        es: 'Fases claras de futuro (P1 DIFERENCIADORES → P2 ALCANCE → P3 ECOSISTEMA)',
        en: 'Clear future phases (P1 DIFFERENTIATORS → P2 REACH → P3 ECOSYSTEM)',
        fr: 'Phases futures claires (P1 DIFFÉRENCIATEURS → P2 PORTÉE → P3 ÉCOSYSTÈME)',
        it: 'Fasi future chiare (P1 DIFFERENZIATORI → P2 PORTATA → P3 ECOSISTEMA)',
        pt: 'Fases futuras claras (P1 DIFERENCIAIS → P2 ALCANCE → P3 ECOSSISTEMA)',
        zh: '清晰的未来阶段（P1 差异化 → P2 覆盖 → P3 生态）',
        ja: '明確な今後のフェーズ（P1 差別化 → P2 リーチ → P3 エコシステム）',
        ko: '명확한 향후 단계(P1 차별화 → P2 도달 범위 → P3 생태계)',
      },
      {
        es: 'Roadmap multilingüe en los 8 idiomas; se re-renderiza al cambiar de idioma',
        en: 'Multilingual roadmap in all 8 languages; re-renders on language change',
        fr: 'Roadmap multilingue dans les 8 langues ; se re-rend au changement de langue',
        it: 'Roadmap multilingue nelle 8 lingue; si ri-renderizza al cambio di lingua',
        pt: 'Roadmap multilíngue nos 8 idiomas; re-renderiza ao mudar de idioma',
        zh: '8 种语言的多语言路线图；切换语言时重新渲染',
        ja: '8 言語の多言語ロードマップ；言語変更時に再レンダリング',
        ko: '8개 언어의 다국어 로드맵; 언어 변경 시 다시 렌더링',
      },
      {
        es: 'Títulos de la línea de tiempo alineados en una sola columna (grid de cabecera)',
        en: 'Timeline titles aligned in a single column (header grid)',
        fr: 'Titres de la timeline alignés sur une seule colonne (grille d\'en-tête)',
        it: 'Titoli della timeline allineati in una singola colonna (griglia di intestazione)',
        pt: 'Títulos da timeline alinhados em uma única coluna (grid de cabeçalho)',
        zh: '时间线标题对齐到单一列（表头网格）',
        ja: 'タイムラインのタイトルを単一カラムに整列（ヘッダーグリッド）',
        ko: '타임라인 제목을 단일 열에 정렬(헤더 그리드)',
      },
    ],
  },
  {
    date: '2026-06-23',
    version: 'v17.0.0',
    title: {
      es: 'Pulido pre-lanzamiento open source',
      en: 'Pre-launch open source polish',
      fr: 'Finitions pré-lancement open source',
      it: 'Rifinitura pre-lancio open source',
      pt: 'Polimento pré-lançamento open source',
      zh: '开源发布前的打磨',
      ja: 'オープンソース公開前の仕上げ',
      ko: '오픈소스 출시 전 다듬기',
    },
    points: [
      {
        es: 'Arreglado el congelamiento crítico: watchdog que fuerza SIGCONT y respawnea el backend si deja de emitir datos al restaurar la ventana (KDE/Wayland); estado "reconectando…" en la UI',
        en: 'Fixed the critical freeze: a watchdog that forces SIGCONT and respawns the backend if it stops emitting data when the window is restored (KDE/Wayland); "reconnecting…" state in the UI',
        fr: 'Correction du gel critique : un watchdog qui force SIGCONT et relance le backend s\'il cesse d\'émettre des données au restaurer la fenêtre (KDE/Wayland) ; état « reconnexion… » dans l\'UI',
        it: 'Risolto il blocco critico: un watchdog che forza SIGCONT e fa il respawn del backend se smette di emettere dati al ripristino della finestra (KDE/Wayland); stato "riconnessione…" nell\'UI',
        pt: 'Corrigido o congelamento crítico: um watchdog que força SIGCONT e faz respawn do backend se ele parar de emitir dados ao restaurar a janela (KDE/Wayland); estado "reconectando…" na UI',
        zh: '修复关键卡死：看门狗在还原窗口（KDE/Wayland）后若后端停止发送数据则强制 SIGCONT 并重启后端；UI 显示"重新连接中…"状态',
        ja: '致命的なフリーズを修正: ウィンドウ復元時（KDE/Wayland）にバックエンドがデータ送信を止めたら SIGCONT を強制し再起動するウォッチドッグ；UI に「再接続中…」状態',
        ko: '치명적 멈춤 수정: 창 복원(KDE/Wayland) 시 백엔드가 데이터 전송을 멈추면 SIGCONT를 강제하고 재시작하는 워치독; UI에 "재연결 중…" 상태',
      },
      {
        es: 'Diálogos de confirmación ahora SIEMPRE encima del fondo oscuro (z-index corregido); toasts rediseñados con variantes ok/aviso/error (color e icono)',
        en: 'Confirmation dialogs now ALWAYS above the dark backdrop (z-index fixed); toasts redesigned with ok/warning/error variants (color and icon)',
        fr: 'Les dialogues de confirmation sont désormais TOUJOURS au-dessus du fond sombre (z-index corrigé) ; toasts redessinés avec variantes ok/avertissement/erreur (couleur et icône)',
        it: 'I dialoghi di conferma ora sono SEMPRE sopra lo sfondo scuro (z-index corretto); toast ridisegnati con varianti ok/avviso/errore (colore e icona)',
        pt: 'Os diálogos de confirmação agora ficam SEMPRE acima do fundo escuro (z-index corrigido); toasts redesenhados com variantes ok/aviso/erro (cor e ícone)',
        zh: '确认对话框现始终位于深色背景之上（修复 z-index）；toast 重新设计，含 ok/警告/错误 变体（颜色与图标）',
        ja: '確認ダイアログが常に暗い背景の上に表示されるように（z-index を修正）；トーストを ok/警告/エラーのバリアント（色とアイコン）で再設計',
        ko: '확인 대화상자가 이제 항상 어두운 배경 위에 표시됨(z-index 수정); 토스트를 ok/경고/오류 변형(색상과 아이콘)으로 재설계',
      },
      {
        es: 'Pre-confirmación temática antes de pedir la contraseña: lista los valores exactos que se van a aplicar; la contraseña sigue gestionada por pkexec, nunca por la app',
        en: 'Themed pre-confirmation before asking for the password: lists the exact values about to be applied; the password is still handled by pkexec, never by the app',
        fr: 'Pré-confirmation thématisée avant de demander le mot de passe : liste les valeurs exactes sur le point d\'être appliquées ; le mot de passe reste géré par pkexec, jamais par l\'app',
        it: 'Pre-conferma a tema prima di chiedere la password: elenca i valori esatti che stanno per essere applicati; la password è ancora gestita da pkexec, mai dall\'app',
        pt: 'Pré-confirmação temática antes de pedir a senha: lista os valores exatos que serão aplicados; a senha continua gerida pelo pkexec, nunca pela app',
        zh: '请求密码前的主题化预确认：列出即将应用的精确值；密码仍由 pkexec 处理，绝不经由应用',
        ja: 'パスワードを求める前のテーマ付き事前確認: これから適用する正確な値を列挙；パスワードは引き続き pkexec が管理し、アプリは扱わない',
        ko: '비밀번호를 요청하기 전 테마 사전 확인: 적용될 정확한 값을 나열; 비밀번호는 여전히 pkexec가 처리하며 앱은 절대 다루지 않음',
      },
      {
        es: 'CONFIGURACIÓN ahora es un botón de primer nivel (un clic) y el idioma 🌐 está siempre visible; eliminado el selector de idioma duplicado; barra de navegación colapsable',
        en: 'SETTINGS is now a top-level button (one click) and the language 🌐 is always visible; removed the duplicate language selector; collapsible navigation bar',
        fr: 'CONFIGURATION est désormais un bouton de premier niveau (un clic) et la langue 🌐 est toujours visible ; sélecteur de langue dupliqué supprimé ; barre de navigation repliable',
        it: 'IMPOSTAZIONI ora è un pulsante di primo livello (un clic) e la lingua 🌐 è sempre visibile; rimosso il selettore di lingua duplicato; barra di navigazione comprimibile',
        pt: 'CONFIGURAÇÃO agora é um botão de primeiro nível (um clique) e o idioma 🌐 está sempre visível; removido o seletor de idioma duplicado; barra de navegação recolhível',
        zh: '配置现为一级按钮（一键）且语言 🌐 始终可见；移除重复的语言选择器；导航栏可折叠',
        ja: '設定が第一階層のボタン（ワンクリック）になり、言語 🌐 は常に表示；重複した言語セレクタを削除；折りたためるナビゲーションバー',
        ko: '설정이 이제 최상위 버튼(한 번 클릭)이고 언어 🌐는 항상 표시; 중복된 언어 선택기 제거; 접을 수 있는 내비게이션 바',
      },
      {
        es: 'Perfiles de poder con transición animada y tooltips por botón; al agarrar un ventilador se pausa su animación de giro y se reanuda al soltar',
        en: 'Power profiles with animated transition and per-button tooltips; grabbing a fan pauses its spin animation and resumes it on release',
        fr: 'Profils de puissance avec transition animée et infobulles par bouton ; saisir un ventilateur met en pause son animation de rotation et la reprend au relâcher',
        it: 'Profili di potenza con transizione animata e tooltip per pulsante; afferrando una ventola si mette in pausa la sua animazione di rotazione e si riprende al rilascio',
        pt: 'Perfis de potência com transição animada e tooltips por botão; ao segurar uma ventoinha pausa-se a animação de giro e retoma-se ao soltar',
        zh: '功耗配置带动画过渡和逐按钮提示；抓住风扇时暂停其旋转动画，松开后恢复',
        ja: '電力プロファイルにアニメーション付き遷移とボタンごとのツールチップ；ファンを掴むと回転アニメーションが一時停止し、離すと再開',
        ko: '전력 프로필에 애니메이션 전환과 버튼별 툴팁; 팬을 잡으면 회전 애니메이션이 멈추고 놓으면 재개',
      },
      {
        es: 'Hover en núcleos ahora muestra un tooltip flotante sin descuadrar la rejilla; quitado el indicador "Live" titilante',
        en: 'Hovering cores now shows a floating tooltip without breaking the grid layout; removed the blinking "Live" indicator',
        fr: 'Le survol des cœurs affiche désormais une infobulle flottante sans désaligner la grille ; indicateur « Live » clignotant supprimé',
        it: 'L\'hover sui core ora mostra un tooltip flottante senza scompaginare la griglia; rimosso l\'indicatore "Live" lampeggiante',
        pt: 'O hover nos núcleos agora mostra um tooltip flutuante sem desalinhar a grade; removido o indicador "Live" piscante',
        zh: '悬停核心现显示浮动提示而不打乱网格；移除闪烁的"Live"指示器',
        ja: 'コアのホバーでグリッドを崩さずフローティングツールチップを表示；点滅する「Live」インジケーターを削除',
        ko: '코어 호버 시 그리드를 흐트러뜨리지 않고 떠 있는 툴팁 표시; 깜박이는 "Live" 표시기 제거',
      },
      {
        es: 'Info (i) explicando los modos de VRAM (C/G/CG); lista de procesos por RAM ordenable (RAM/nombre/PID) igual que la de CPU',
        en: 'Info (i) explaining the VRAM modes (C/G/CG); RAM process list sortable (RAM/name/PID) just like the CPU one',
        fr: 'Info (i) expliquant les modes de VRAM (C/G/CG) ; liste de processus par RAM triable (RAM/nom/PID) comme celle du CPU',
        it: 'Info (i) che spiega le modalità VRAM (C/G/CG); lista dei processi per RAM ordinabile (RAM/nome/PID) come quella della CPU',
        pt: 'Info (i) explicando os modos de VRAM (C/G/CG); lista de processos por RAM ordenável (RAM/nome/PID) igual à da CPU',
        zh: '信息（i）说明 VRAM 模式（C/G/CG）；按 RAM 的进程列表可排序（RAM/名称/PID），与 CPU 列表一致',
        ja: 'VRAM モード（C/G/CG）を説明する情報（i）；RAM のプロセス一覧を CPU と同様にソート可能（RAM/名前/PID）',
        ko: 'VRAM 모드(C/G/CG)를 설명하는 정보(i); RAM 프로세스 목록을 CPU와 동일하게 정렬 가능(RAM/이름/PID)',
      },
      {
        es: 'Arreglos de layout a zoom alto: eliminado el hueco rosa bajo Iluminación y la caja de detección de teclado que crecía sin límite',
        en: 'High-zoom layout fixes: removed the pink gap under Lighting and the keyboard detection box that grew without limit',
        fr: 'Correctifs de mise en page à fort zoom : suppression de l\'espace rose sous Éclairage et de la boîte de détection du clavier qui grandissait sans limite',
        it: 'Fix di layout a zoom elevato: rimosso lo spazio rosa sotto Illuminazione e il box di rilevamento della tastiera che cresceva senza limite',
        pt: 'Correções de layout em zoom alto: removido o vão rosa sob Iluminação e a caixa de detecção de teclado que crescia sem limite',
        zh: '高缩放布局修复：移除灯效下方的粉色空隙和无限增长的键盘检测框',
        ja: '高ズーム時のレイアウト修正: ライティング下のピンクの隙間と、無制限に大きくなるキーボード検出ボックスを除去',
        ko: '고배율 레이아웃 수정: 조명 아래의 분홍색 빈틈과 무한히 커지던 키보드 감지 상자 제거',
      },
      {
        es: 'Roadmap 100% traducido a los 8 idiomas (historial completo, no solo lo futuro)',
        en: 'Roadmap 100% translated into all 8 languages (full history, not just the future)',
        fr: 'Roadmap traduite à 100% dans les 8 langues (historique complet, pas seulement le futur)',
        it: 'Roadmap tradotta al 100% nelle 8 lingue (cronologia completa, non solo il futuro)',
        pt: 'Roadmap 100% traduzido nos 8 idiomas (histórico completo, não só o futuro)',
        zh: '路线图 100% 翻译为 8 种语言（完整历史，不只是未来）',
        ja: 'ロードマップを 8 言語に 100% 翻訳（未来だけでなく履歴全体）',
        ko: '로드맵을 8개 언어로 100% 번역(미래뿐 아니라 전체 기록)',
      },
    ],
  },
  {
    date: '2026-06-24',
    version: 'v18.0.0',
    title: {
      es: 'Diagnóstico de hardware: discos, batería, hub de pruebas y eventos explicados',
      en: 'Hardware diagnostics: disks, battery, test hub and explained events',
      fr: 'Diagnostic matériel : disques, batterie, hub de tests et événements expliqués',
      it: 'Diagnostica hardware: dischi, batteria, hub di test ed eventi spiegati',
      pt: 'Diagnóstico de hardware: discos, bateria, hub de testes e eventos explicados',
      zh: '硬件诊断：磁盘、电池、测试中心和事件说明',
      ja: 'ハードウェア診断: ディスク、バッテリー、テストハブ、イベント解説',
      ko: '하드웨어 진단: 디스크, 배터리, 테스트 허브 및 이벤트 설명',
    },
    points: [
      {
        es: 'Panel de salud de batería: desgaste / salud %, ciclos de carga, capacidad actual vs diseño y consumo en vivo',
        en: 'Battery health panel: wear / health %, charge cycles, current vs design capacity and live draw',
        fr: 'Panneau de santé de la batterie : usure / santé %, cycles de charge, capacité actuelle vs conception et consommation en direct',
        it: 'Pannello salute batteria: usura / salute %, cicli di carica, capacità attuale vs progetto e consumo in tempo reale',
        pt: 'Painel de saúde da bateria: desgaste / saúde %, ciclos de carga, capacidade atual vs projeto e consumo ao vivo',
        zh: '电池健康面板：损耗/健康 %、充电循环、当前与设计容量及实时功耗',
        ja: 'バッテリー健康パネル: 劣化/健康 %、充電サイクル、現在対設計容量、リアルタイム消費',
        ko: '배터리 건강 패널: 마모/건강 %, 충전 주기, 현재 대 설계 용량, 실시간 소비',
      },
      {
        es: 'Panel de discos en vivo (uso, temperatura, modelo, sistema de archivos, lectura/escritura) + SMART bajo demanda con pkexec: horas encendido, ciclos, desgaste SSD y sectores reasignados',
        en: 'Live disk panel (usage, temperature, model, filesystem, read/write) + on-demand SMART via pkexec: power-on hours, cycles, SSD wear and reallocated sectors',
        fr: 'Panneau de disques en direct (utilisation, température, modèle, système de fichiers, lecture/écriture) + SMART à la demande via pkexec : heures de fonctionnement, cycles, usure SSD et secteurs réalloués',
        it: 'Pannello dischi in tempo reale (uso, temperatura, modello, filesystem, lettura/scrittura) + SMART su richiesta via pkexec: ore di accensione, cicli, usura SSD e settori riallocati',
        pt: 'Painel de discos ao vivo (uso, temperatura, modelo, sistema de arquivos, leitura/escrita) + SMART sob demanda via pkexec: horas ligado, ciclos, desgaste SSD e setores realocados',
        zh: '实时磁盘面板（使用率、温度、型号、文件系统、读/写）+ 通过 pkexec 按需 SMART：通电时间、循环次数、SSD 损耗和重映射扇区',
        ja: 'ライブディスクパネル（使用率、温度、モデル、ファイルシステム、読み書き）+ pkexec によるオンデマンド SMART: 通電時間、サイクル、SSD 劣化、代替処理済みセクタ',
        ko: '실시간 디스크 패널(사용량, 온도, 모델, 파일시스템, 읽기/쓰기) + pkexec를 통한 온디맨드 SMART: 전원 켜짐 시간, 주기, SSD 마모, 재할당 섹터',
      },
      {
        es: 'Hub de Diagnóstico: tarjetas de CPU/GPU/iGPU/batería/ventiladores/placa madre + pruebas interactivas de teclado, sonido (canales L/R) y pantalla (colores a pantalla completa)',
        en: 'Diagnostics hub: CPU/GPU/iGPU/battery/fans/motherboard cards + interactive keyboard, sound (L/R channels) and display (full-screen colors) tests',
        fr: 'Hub de diagnostic : cartes CPU/GPU/iGPU/batterie/ventilateurs/carte mère + tests interactifs clavier, son (canaux G/D) et écran (couleurs plein écran)',
        it: 'Hub diagnostica: schede CPU/GPU/iGPU/batteria/ventole/scheda madre + test interattivi di tastiera, audio (canali L/R) e schermo (colori a tutto schermo)',
        pt: 'Hub de diagnóstico: cartões de CPU/GPU/iGPU/bateria/ventoinhas/placa-mãe + testes interativos de teclado, som (canais E/D) e tela (cores em tela cheia)',
        zh: '诊断中心：CPU/GPU/iGPU/电池/风扇/主板信息卡 + 交互式键盘、声音（左/右声道）和显示（全屏颜色）测试',
        ja: '診断ハブ: CPU/GPU/iGPU/バッテリー/ファン/マザーボードのカード + 対話式のキーボード、音（L/R チャンネル）、ディスプレイ（全画面カラー）テスト',
        ko: '진단 허브: CPU/GPU/iGPU/배터리/팬/메인보드 카드 + 대화형 키보드, 소리(L/R 채널), 디스플레이(전체 화면 색상) 테스트',
      },
      {
        es: 'Eventos clicables y categorizados por tipo, con un modal que explica qué es y cómo funciona cada evento en los 8 idiomas',
        en: 'Clickable events categorized by type, with a modal explaining what each event is and how it works in all 8 languages',
        fr: 'Événements cliquables et catégorisés par type, avec une fenêtre expliquant ce qu\'est chaque événement et son fonctionnement dans les 8 langues',
        it: 'Eventi cliccabili e categorizzati per tipo, con un modale che spiega cos\'è e come funziona ogni evento nelle 8 lingue',
        pt: 'Eventos clicáveis e categorizados por tipo, com um modal que explica o que é e como funciona cada evento nos 8 idiomas',
        zh: '可点击并按类型分类的事件，提供以 8 种语言解释每个事件是什么及如何工作的弹窗',
        ja: 'タイプ別に分類されたクリック可能なイベント。各イベントが何で、どう動くかを 8 言語で説明するモーダル付き',
        ko: '유형별로 분류된 클릭 가능한 이벤트와 각 이벤트가 무엇이며 어떻게 작동하는지 8개 언어로 설명하는 모달',
      },
      {
        es: 'Detalle de benchmark traducido y exportaciones (benchmark/eventos) generadas en el idioma activo; arreglado el neón de la columna por-núcleo en Procesos',
        en: 'Benchmark detail translated and exports (benchmark/events) generated in the active language; fixed the per-core column neon in Processes',
        fr: 'Détail du benchmark traduit et exports (benchmark/événements) générés dans la langue active ; correction du néon de la colonne par cœur dans Processus',
        it: 'Dettaglio benchmark tradotto ed esportazioni (benchmark/eventi) generate nella lingua attiva; corretto il neon della colonna per-core in Processi',
        pt: 'Detalhe do benchmark traduzido e exportações (benchmark/eventos) geradas no idioma ativo; corrigido o neon da coluna por núcleo em Processos',
        zh: 'Benchmark 详情已翻译，导出（benchmark/事件）按当前语言生成；修复了进程中按核心列的霓虹效果',
        ja: 'ベンチマーク詳細を翻訳、エクスポート（ベンチマーク/イベント）をアクティブ言語で生成；プロセスのコア別カラムのネオンを修正',
        ko: '벤치마크 상세 번역 및 내보내기(벤치마크/이벤트)를 활성 언어로 생성; 프로세스의 코어별 열 네온 수정',
      },
    ],
  },
  {
    date: '2026-06-25',
    version: 'v19.0.0',
    title: {
      es: 'Preparación de lanzamiento: transparencia, Diagnóstico y AppImage',
      en: 'Launch prep: transparency, Diagnostics and AppImage',
      fr: 'Préparation du lancement : transparence, Diagnostic et AppImage',
      it: 'Preparazione al lancio: trasparenza, Diagnostica e AppImage',
      pt: 'Preparação do lançamento: transparência, Diagnóstico e AppImage',
      zh: '发布准备：透明化、诊断与 AppImage',
      ja: 'ローンチ準備: 透明性、診断、AppImage',
      ko: '출시 준비: 투명성, 진단, AppImage',
    },
    points: [
      {
        es: 'Comandos del sistema: lista cada comando pkexec con el comando literal + qué hace + por qué pide root, en 8 idiomas (también en las confirmaciones de Poder y SMART)',
        en: 'System commands: lists every pkexec command with the literal command + what it does + why it needs root, in 8 languages (also in the Power and SMART confirms)',
        fr: 'Commandes système : liste chaque commande pkexec avec la commande littérale + ce qu\'elle fait + pourquoi root, en 8 langues (aussi dans les confirmations Puissance et SMART)',
        it: 'Comandi di sistema: elenca ogni comando pkexec con il comando letterale + cosa fa + perché serve root, in 8 lingue (anche nelle conferme Potenza e SMART)',
        pt: 'Comandos do sistema: lista cada comando pkexec com o comando literal + o que faz + porque pede root, em 8 idiomas (também nas confirmações de Energia e SMART)',
        zh: '系统命令：以 8 种语言列出每条 pkexec 命令的字面命令 + 作用 + 为何需要 root（功率与 SMART 确认中也会显示）',
        ja: 'システムコマンド: すべての pkexec コマンドを、リテラルなコマンド + 何をするか + なぜ root が必要かと共に 8 言語で一覧（電力と SMART の確認にも表示）',
        ko: '시스템 명령: 모든 pkexec 명령을 리터럴 명령 + 동작 + root 필요 이유와 함께 8개 언어로 나열(전력 및 SMART 확인에도 표시)',
      },
      {
        es: 'Diagnóstico ya abre (chocaba un _t global con roadmap.js); hueco abajo-izquierda reequilibrado',
        en: 'Diagnostics now opens (a global _t clashed with roadmap.js); bottom-left dead space rebalanced',
        fr: 'Le Diagnostic s\'ouvre désormais (un _t global entrait en conflit avec roadmap.js) ; espace mort en bas à gauche rééquilibré',
        it: 'La Diagnostica ora si apre (un _t globale era in conflitto con roadmap.js); spazio morto in basso a sinistra riequilibrato',
        pt: 'O Diagnóstico já abre (um _t global colidia com roadmap.js); espaço morto em baixo à esquerda reequilibrado',
        zh: '诊断现在可以打开了（全局 _t 与 roadmap.js 冲突）；左下角空白已重新平衡',
        ja: '診断が開くように（グローバル _t が roadmap.js と衝突していた）；左下の余白を再調整',
        ko: '진단이 이제 열림(전역 _t가 roadmap.js와 충돌했음); 좌하단 빈 공간 재배치',
      },
      {
        es: 'AppImage, CI con validación i18n, guía de traducción y documentación pública al día',
        en: 'AppImage, CI with i18n validation, translation guide and public docs kept current',
        fr: 'AppImage, CI avec validation i18n, guide de traduction et documentation publique à jour',
        it: 'AppImage, CI con validazione i18n, guida alla traduzione e documentazione pubblica aggiornata',
        pt: 'AppImage, CI com validação i18n, guia de tradução e documentação pública em dia',
        zh: 'AppImage、含 i18n 校验的 CI、翻译指南与最新公开文档',
        ja: 'AppImage、i18n 検証付き CI、翻訳ガイド、最新の公開ドキュメント',
        ko: 'AppImage, i18n 검증 CI, 번역 가이드, 최신 공개 문서',
      },
    ],
  },
  {
    date: '2026-06-26',
    version: 'v20.0.0',
    title: {
      es: 'Pulido público: media, i18n y roadmap limpio',
      en: 'Public polish: media, i18n and clean roadmap',
      fr: 'Finition publique : médias, i18n et roadmap propre',
      it: 'Pulizia pubblica: media, i18n e roadmap ordinata',
      pt: 'Polimento público: mídia, i18n e roadmap limpo',
      zh: '公开发布打磨：媒体、i18n 与路线图清理',
      ja: '公開向け仕上げ: メディア、i18n、整理済みロードマップ',
      ko: '공개 마감: 미디어, i18n, 정리된 로드맵',
    },
    points: [
      {
        es: 'README con GIF corto arriba de las screenshots, manteniendo toda la galería existente',
        en: 'README with a short GIF above the screenshots, keeping the existing gallery intact',
        fr: 'README avec un court GIF au-dessus des captures, sans retirer la galerie existante',
        it: 'README con una GIF breve sopra gli screenshot, mantenendo intatta la galleria esistente',
        pt: 'README com um GIF curto acima das screenshots, mantendo toda a galeria existente',
        zh: 'README 在截图上方加入短 GIF，并保留现有图库',
        ja: 'README に短い GIF をスクリーンショットの上へ追加し、既存ギャラリーは維持',
        ko: 'README에 짧은 GIF를 스크린샷 위에 추가하고 기존 갤러리는 유지',
      },
      {
        es: 'i18n de cola larga: hover de gráficas, etiquetas generadas de curvas de ventilador y Guardian en Power Center respetan el idioma activo',
        en: 'Long-tail i18n: chart hover, generated fan-curve labels and the Power Center Guardian respect the active language',
        fr: 'i18n de finition : survol des graphiques, libellés générés des courbes de ventilateurs et Gardien du centre d’alimentation suivent la langue active',
        it: 'i18n di rifinitura: hover dei grafici, etichette generate delle curve ventole e Guardian nel Centro Alimentazione seguono la lingua attiva',
        pt: 'i18n de acabamento: hover dos gráficos, etiquetas geradas das curvas de ventoinhas e Guardião no Centro de Energia seguem o idioma ativo',
        zh: '细节 i18n：图表悬停、风扇曲线生成标签以及电源中心守护均跟随当前语言',
        ja: '細部 i18n: グラフのホバー、生成されるファンカーブのラベル、Power Center のガーディアンが現在の言語に追従',
        ko: '세부 i18n: 차트 hover, 생성된 팬 커브 라벨, Power Center 가디언이 활성 언어를 따름',
      },
      {
        es: 'Roadmap público: v19 restaurado, checklist de lanzamiento retirado y Flatpak movido a P2',
        en: 'Public roadmap: v19 restored, launch checklist retired and Flatpak moved to P2',
        fr: 'Roadmap publique : v19 restaurée, checklist de lancement retirée et Flatpak déplacé en P2',
        it: 'Roadmap pubblica: v19 ripristinata, checklist di lancio rimossa e Flatpak spostato in P2',
        pt: 'Roadmap público: v19 restaurada, checklist de lançamento retirada e Flatpak movido para P2',
        zh: '公开路线图：恢复 v19，移除发布清单，并将 Flatpak 移至 P2',
        ja: '公開ロードマップ: v19 を復元、ローンチチェックリストを整理し、Flatpak を P2 へ移動',
        ko: '공개 로드맵: v19 복원, 출시 체크리스트 정리, Flatpak을 P2로 이동',
      },
    ],
  },
  {
    date: '2026-10-10',
    version: 'v21.0.0',
    title: {
      es: 'Release de endurecimiento: auditoría completa',
      en: 'Hardening release: full audit',
      fr: 'Version de durcissement : audit complet',
      it: 'Release di hardening: audit completo',
      pt: 'Release de endurecimento: auditoria completa',
      zh: '加固版本：全面审计',
      ja: '堅牢化リリース：全面監査',
      ko: '강화 릴리스: 전체 감사',
    },
    points: [
      {
        es: 'Root solo ejecuta copias de root (/usr/local/libexec/rog-monitor); entradas de poder y ventiladores validadas; servicios systemd endurecidos; desinstalación completa y guía de recuperación',
        en: 'Root only runs root-owned copies (/usr/local/libexec/rog-monitor); validated power and fan inputs; hardened systemd units; complete uninstall and recovery guide',
        fr: 'Root n’exécute que des copies root (/usr/local/libexec/rog-monitor) ; entrées puissance/ventilateurs validées ; unités systemd durcies ; désinstallation complète et guide de récupération',
        it: 'Root esegue solo copie di root (/usr/local/libexec/rog-monitor); input di potenza e ventole validati; unità systemd irrobustite; disinstallazione completa e guida di ripristino',
        pt: 'Root só executa cópias de root (/usr/local/libexec/rog-monitor); entradas de energia e ventoinhas validadas; unidades systemd endurecidas; desinstalação completa e guia de recuperação',
        zh: 'root 只运行 root 拥有的副本（/usr/local/libexec/rog-monitor）；功耗与风扇输入校验；systemd 单元加固；完整卸载与恢复指南',
        ja: 'root は root 所有のコピーのみ実行（/usr/local/libexec/rog-monitor）；電力・ファン入力を検証；systemd ユニットを堅牢化；完全アンインストールと復旧ガイド',
        ko: 'root는 root 소유 사본만 실행(/usr/local/libexec/rog-monitor); 전력·팬 입력 검증; systemd 유닛 강화; 완전 제거 및 복구 가이드',
      },
      {
        es: 'NVML en vez de nvidia-smi y la dGPU ya no se despierta; contrato de datos versionado con tests; arreglado el salto "galería" de la TUI',
        en: 'NVML instead of nvidia-smi and the dGPU is no longer woken up; versioned data contract with tests; TUI "gallery" jump fixed',
        fr: 'NVML au lieu de nvidia-smi et le dGPU n’est plus réveillé ; contrat de données versionné avec tests ; saut « galerie » de la TUI corrigé',
        it: 'NVML al posto di nvidia-smi e la dGPU non viene più svegliata; contratto dati versionato con test; corretto il salto "galleria" della TUI',
        pt: 'NVML em vez de nvidia-smi e a dGPU não é mais acordada; contrato de dados versionado com testes; corrigido o salto "galeria" da TUI',
        zh: '用 NVML 取代 nvidia-smi，不再唤醒独显；带测试的版本化数据契约；修复 TUI 的“图库”跳动',
        ja: 'nvidia-smi の代わりに NVML、dGPU を起こさない；テスト付きのバージョン管理されたデータ契約；TUI の「ギャラリー」ジャンプを修正',
        ko: 'nvidia-smi 대신 NVML, dGPU를 깨우지 않음; 테스트가 있는 버전 관리 데이터 계약; TUI "갤러리" 점프 수정',
      },
      {
        es: 'Guardián con simulación y restauración segura; eventos con enfriamiento e histéresis; benchmarks reproducibles (p50/p95/p99); más de 160 tests y prueba E2E',
        en: 'Guardian with simulation and safe restore; events with cooldown and hysteresis; reproducible benchmarks (p50/p95/p99); 160+ tests and an E2E smoke',
        fr: 'Gardien avec simulation et restauration sûre ; événements avec délai et hystérésis ; benchmarks reproductibles (p50/p95/p99) ; plus de 160 tests et un E2E',
        it: 'Guardian con simulazione e ripristino sicuro; eventi con cooldown e isteresi; benchmark riproducibili (p50/p95/p99); oltre 160 test e smoke E2E',
        pt: 'Guardião com simulação e restauração segura; eventos com espera e histerese; benchmarks reproduzíveis (p50/p95/p99); mais de 160 testes e E2E',
        zh: '守护：模拟模式与安全恢复；事件冷却与迟滞；可复现基准（p50/p95/p99）；160+ 测试与 E2E 冒烟测试',
        ja: 'ガーディアン：シミュレーションと安全な復元；クールダウンとヒステリシス付きイベント；再現可能なベンチマーク（p50/p95/p99）；160 以上のテストと E2E',
        ko: '가디언: 시뮬레이션과 안전한 복원; 쿨다운·히스테리시스 이벤트; 재현 가능한 벤치마크(p50/p95/p99); 160개 이상 테스트와 E2E',
      },
    ],
  },
  {
    date: '2026-10-14',
    version: 'v22.0.0',
    title: {
      es: 'Gráficas editables, estados claros, ventiladores reactivos y robustez',
      en: 'Editable charts, clear states, reactive fans and robustness',
      fr: 'Graphiques modifiables, états clairs, ventilateurs réactifs et robustesse',
      it: 'Grafici modificabili, stati chiari, ventole reattive e robustezza',
      pt: 'Gráficos editáveis, estados claros, ventoinhas reativas e robustez',
      zh: '可编辑图表、清晰状态、响应式风扇与稳健性',
      ja: '編集できるグラフ、明確な状態表示、反応するファン、堅牢性',
      ko: '편집 가능한 그래프, 명확한 상태, 반응형 팬, 견고성',
    },
    points: [
      {
        es: 'Uso % en la tarjeta CPU; procesos en núcleos ocupados (2.35) en vez de "235 %"; RAM y swap en GiB con eje 0..total; % siempre 0-100',
        en: 'Usage % on the CPU card; processes shown as cores used (2.35) instead of "235 %"; RAM and swap in GiB on a 0..total axis; % always 0-100',
        fr: 'Utilisation % sur la carte CPU ; processus en cœurs utilisés (2,35) au lieu de « 235 % » ; RAM et swap en Gio sur un axe 0..total ; % toujours 0-100',
        it: 'Uso % nella scheda CPU; processi in core usati (2.35) invece di "235 %"; RAM e swap in GiB con asse 0..totale; % sempre 0-100',
        pt: 'Uso % no cartão da CPU; processos em núcleos usados (2.35) em vez de "235 %"; RAM e swap em GiB com eixo 0..total; % sempre 0-100',
        zh: 'CPU 卡片显示使用率 %；进程以占用核心数（2.35）而非“235 %”显示；内存和交换分区以 GiB 显示，坐标 0..总量；百分比固定 0-100',
        ja: 'CPU カードに使用率 %；プロセスは「235 %」ではなく使用コア数（2.35）；RAM とスワップは GiB で 0..合計軸；% は常に 0-100',
        ko: 'CPU 카드에 사용률 %; 프로세스는 "235 %" 대신 사용 코어 수(2.35); RAM과 스왑은 0..전체 축의 GiB; %는 항상 0-100',
      },
      {
        es: 'Ventiladores que se quedaban pegados arriba con el equipo frío: se detectan y se reaplica la curva; los límites de potencia del perfil se reintentan si el firmware está ocupado',
        en: 'Fans that stayed stuck high with the machine cool are detected and the curve is re-applied; profile power limits are retried when the firmware is busy',
        fr: 'Ventilateurs restés bloqués en haut machine froide : détectés et courbe réappliquée ; limites de puissance du profil réessayées si le firmware est occupé',
        it: 'Ventole rimaste bloccate in alto a macchina fredda: rilevate e curva riapplicata; limiti di potenza del profilo ritentati se il firmware è occupato',
        pt: 'Ventoinhas presas no alto com a máquina fria: detectadas e a curva é reaplicada; limites de potência do perfil são tentados de novo se o firmware estiver ocupado',
        zh: '机器变凉后风扇仍卡在高速：自动检测并重新应用曲线；固件忙时重试配置的功耗限制',
        ja: '冷えた後も高回転のままのファンを検出してカーブを再適用；ファームウェアがビジーならプロファイルの電力制限を再試行',
        ko: '식은 뒤에도 고속에 멈춘 팬을 감지해 커브 재적용; 펌웨어가 바쁘면 프로필 전력 제한 재시도',
      },
      {
        es: 'Alertas de RAM, swap y disco lleno; IOPS y % ocupado en discos',
        en: 'RAM, swap and disk-full alerts; IOPS and % busy on disks',
        fr: 'Alertes RAM, swap et disque plein ; IOPS et % occupé des disques',
        it: 'Avvisi di RAM, swap e disco pieno; IOPS e % occupato sui dischi',
        pt: 'Alertas de RAM, swap e disco cheio; IOPS e % ocupado nos discos',
        zh: '内存、交换分区与磁盘将满告警；磁盘显示 IOPS 和繁忙 %',
        ja: 'RAM・スワップ・ディスク満杯アラート；ディスクに IOPS と使用中 %',
        ko: 'RAM·스왑·디스크 가득 참 알림; 디스크에 IOPS와 사용 중 %',
      },
      {
        es: 'Editor de gráficas del Historial: reordena con flechas, asa de arrastre o teclado, oculta o muestra cada una y expande cualquiera en un modal grande',
        en: 'History chart editor: reorder with arrows, a drag handle or the keyboard, hide or show each chart and expand any of them into a large modal',
        fr: 'Éditeur de graphiques de l’Historique : réordonner avec des flèches, une poignée de glissement ou le clavier, masquer ou afficher chaque graphique et en agrandir un dans une grande fenêtre',
        it: 'Editor dei grafici dello Storico: riordina con frecce, maniglia di trascinamento o tastiera, nascondi o mostra ogni grafico ed espandine uno in una finestra grande',
        pt: 'Editor de gráficos do Histórico: reordene com setas, alça de arrastar ou teclado, oculte ou mostre cada gráfico e expanda qualquer um num modal grande',
        zh: '历史图表编辑器：可用箭头、拖动手柄或键盘调整顺序，显示或隐藏每张图表，并把任意图表放大到大窗口',
        ja: '履歴グラフエディタ：矢印・ドラッグハンドル・キーボードで並べ替え、各グラフの表示/非表示を切り替え、任意のグラフを大きなモーダルに拡大',
        ko: '기록 그래프 편집기: 화살표·드래그 핸들·키보드로 순서 변경, 각 그래프 표시/숨김, 원하는 그래프를 큰 모달로 확대',
      },
      {
        es: 'Estados claros: si el backend deja de mandar muestras, la app muestra «SIN DATOS · N s» a los 6 s y atenúa los paneles y el overlay; un valor ilegible aparece como N/D, no como un 0 falso',
        en: 'Clear states: if the backend stops sending samples the app shows "NO DATA · N s" after 6 s and dims the panels and the overlay; an unreadable value shows N/A instead of a fake 0',
        fr: 'États clairs : si le backend n’envoie plus d’échantillons, l’app affiche « PAS DE DONNÉES · N s » après 6 s et atténue les panneaux et l’overlay ; une valeur illisible s’affiche N/D et non un faux 0',
        it: 'Stati chiari: se il backend smette di inviare campioni, l’app mostra «NESSUN DATO · N s» dopo 6 s e attenua pannelli e overlay; un valore illeggibile appare come N/D, non come uno 0 falso',
        pt: 'Estados claros: se o backend parar de enviar amostras, o app mostra «SEM DADOS · N s» após 6 s e atenua os painéis e o overlay; um valor ilegível aparece como N/D, não como um 0 falso',
        zh: '清晰状态：后端停止发送样本 6 秒后，应用显示“无数据 · N 秒”并淡化面板和叠加层；无法读取的值显示为 N/A，而不是假的 0',
        ja: '明確な状態表示：バックエンドがサンプルを送らなくなって 6 秒後に「データなし · N 秒」を表示し、パネルとオーバーレイを淡色化；読み取れない値は偽の 0 ではなく N/A と表示',
        ko: '명확한 상태: 백엔드가 샘플 전송을 멈추면 6초 뒤 "데이터 없음 · N초"를 표시하고 패널과 오버레이를 흐리게 처리; 읽을 수 없는 값은 가짜 0 대신 N/A로 표시',
      },
      {
        es: 'Historial de benchmarks: las tarjetas ya no se recortan y la lista hace scroll; EXPAND se lee bien y borrar una prueba ofrece Deshacer',
        en: 'Benchmark history: cards are no longer clipped and the list scrolls; EXPAND is readable and deleting a run offers Undo',
        fr: 'Historique des benchmarks : les cartes ne sont plus coupées et la liste défile ; EXPAND est lisible et supprimer un test propose Annuler',
        it: 'Storico dei benchmark: le schede non vengono più tagliate e l’elenco scorre; EXPAND è leggibile ed eliminare una prova offre Annulla',
        pt: 'Histórico de benchmarks: os cartões não são mais cortados e a lista rola; EXPAND é legível e apagar um teste oferece Desfazer',
        zh: '基准历史：卡片不再被截断，列表可滚动；EXPAND 清晰可读，删除一次测试时可“撤销”',
        ja: 'ベンチマーク履歴：カードが切れなくなり、リストはスクロール可能；EXPAND が読みやすくなり、実行結果の削除は「元に戻す」に対応',
        ko: '벤치마크 기록: 카드가 더 이상 잘리지 않고 목록이 스크롤됨; EXPAND가 잘 읽히고 결과 삭제 시 "실행 취소" 제공',
      },
      {
        es: 'Las tres tablas de procesos (CPU, RAM y todos) comparten diseño y orden: números idénticos sin importar la columna ordenada, con aria-sort para lectores de pantalla',
        en: 'The three process tables (CPU, RAM and all processes) share one look and sort model: identical numerics whichever column is sorted, with aria-sort for screen readers',
        fr: 'Les trois tableaux de processus (CPU, RAM et tous) partagent le même style et le même tri : chiffres identiques quelle que soit la colonne triée, avec aria-sort pour les lecteurs d’écran',
        it: 'Le tre tabelle dei processi (CPU, RAM e tutti) condividono aspetto e ordinamento: numeri identici qualunque sia la colonna ordinata, con aria-sort per gli screen reader',
        pt: 'As três tabelas de processos (CPU, RAM e todos) compartilham aparência e ordenação: números idênticos seja qual for a coluna ordenada, com aria-sort para leitores de tela',
        zh: '三张进程表（CPU、内存、全部进程）共用同一外观与排序模型：无论按哪一列排序，数字样式一致，并提供 aria-sort 供读屏软件使用',
        ja: '3 つのプロセス表（CPU・RAM・全プロセス）は外観と並べ替えを共通化：どの列で並べても数値の表示は同一で、スクリーンリーダー向けに aria-sort を付与',
        ko: '세 프로세스 표(CPU·RAM·전체)가 같은 모양과 정렬 모델을 공유: 어떤 열로 정렬해도 숫자 표시가 동일하며 화면 낭독기용 aria-sort 제공',
      },
      {
        es: 'Ventiladores reactivos en los 3 perfiles (Ahorro, Balance, Performance): vigilante del bug de firmware desde 3000 rpm frente al sensor más caliente, curvas desde 50 °C y Ahorro (quiet) ahora aplica su PL1/PL2 (requiere install-system.sh)',
        en: 'Reactive fans in all 3 profiles (Saver, Balance, Performance): a firmware-bug watchdog from 3000 rpm against the hottest sensor, curves from 50 °C and Saver (quiet) now applies its PL1/PL2 (needs install-system.sh)',
        fr: 'Ventilateurs réactifs dans les 3 profils (Économie, Équilibre, Performance) : surveillance du bug de firmware dès 3000 rpm face au capteur le plus chaud, courbes dès 50 °C et Économie (quiet) applique désormais ses PL1/PL2 (nécessite install-system.sh)',
        it: 'Ventole reattive nei 3 profili (Risparmio, Bilanciato, Performance): sorveglianza del bug del firmware da 3000 rpm rispetto al sensore più caldo, curve da 50 °C e Risparmio (quiet) ora applica i suoi PL1/PL2 (richiede install-system.sh)',
        pt: 'Ventoinhas reativas nos 3 perfis (Economia, Equilíbrio, Performance): vigia do bug de firmware a partir de 3000 rpm contra o sensor mais quente, curvas desde 50 °C e Economia (quiet) agora aplica seus PL1/PL2 (requer install-system.sh)',
        zh: '3 个配置（节能、平衡、性能）的风扇均可响应：固件缺陷看门狗在 3000 rpm 起对照最热传感器，曲线从 50 °C 开始，节能（quiet）现在会应用其 PL1/PL2（需运行 install-system.sh）',
        ja: '3 つのプロファイル（省電力・バランス・パフォーマンス）すべてでファンが反応：3000 rpm から最も熱いセンサーと照合するファームウェア不具合ウォッチドッグ、カーブは 50 °C から、省電力（quiet）も PL1/PL2 を適用（install-system.sh が必要）',
        ko: '3개 프로필(절전·균형·성능) 모두에서 반응하는 팬: 3000 rpm부터 가장 뜨거운 센서와 비교하는 펌웨어 버그 감시, 커브는 50 °C부터, 절전(quiet)도 이제 PL1/PL2 적용(install-system.sh 필요)',
      },
      {
        es: 'Robustez: un lector que falla ya no tumba todo el ciclo; RAM, uptime, red, throttle y CA ilegibles son null (N/D) en vez de un 0 inventado; una lectura NaN ya no contamina los benchmarks',
        en: 'Robustness: a failing reader no longer drops the whole tick; unreadable RAM, uptime, network, throttle and AC values are null (N/A) instead of a made-up 0; a NaN reading no longer poisons benchmarks',
        fr: 'Robustesse : un lecteur défaillant ne fait plus tomber tout le cycle ; RAM, uptime, réseau, throttle et secteur illisibles valent null (N/D) au lieu d’un 0 inventé ; une lecture NaN ne contamine plus les benchmarks',
        it: 'Robustezza: un lettore guasto non fa più cadere l’intero ciclo; RAM, uptime, rete, throttle e alimentazione illeggibili valgono null (N/D) invece di uno 0 inventato; una lettura NaN non contamina più i benchmark',
        pt: 'Robustez: um leitor que falha não derruba mais o ciclo inteiro; RAM, uptime, rede, throttle e energia da tomada ilegíveis valem null (N/D) em vez de um 0 inventado; uma leitura NaN não contamina mais os benchmarks',
        zh: '稳健性：单个读取器失败不再拖垮整个采样周期；无法读取的内存、运行时间、网络、降频和市电状态为 null（N/A），而不是编造的 0；NaN 读数不再污染基准测试',
        ja: '堅牢性：読み取り器が 1 つ失敗しても周期全体が落ちなくなった；読めない RAM・稼働時間・ネットワーク・スロットリング・AC の値は作り物の 0 ではなく null（N/A）；NaN の読み取りがベンチマークを汚さなくなった',
        ko: '견고성: 읽기 모듈 하나가 실패해도 전체 주기가 중단되지 않음; 읽을 수 없는 RAM·가동 시간·네트워크·스로틀·AC 값은 지어낸 0 대신 null(N/A); NaN 값이 벤치마크를 오염시키지 않음',
      },
      {
        es: 'Energía de la batería: los valores en µAh ya no se informan como Wh',
        en: 'Battery energy: values in µAh are no longer reported as Wh',
        fr: 'Énergie de la batterie : les valeurs en µAh ne sont plus présentées comme des Wh',
        it: 'Energia della batteria: i valori in µAh non vengono più riportati come Wh',
        pt: 'Energia da bateria: valores em µAh não são mais informados como Wh',
        zh: '电池能量：以 µAh 为单位的数值不再被当作 Wh 显示',
        ja: 'バッテリーのエネルギー：µAh の値を Wh として表示しないよう修正',
        ko: '배터리 에너지: µAh 값을 더 이상 Wh로 표시하지 않음',
      },
      {
        es: 'Cobertura en CI: Python debe mantenerse en 80 % o más (medido ≈95 %) y Node en 90 % o más de líneas',
        en: 'Coverage in CI: Python must stay at or above 80 % (measured about 95 %) and Node at or above 90 % of lines',
        fr: 'Couverture en CI : Python doit rester à 80 % ou plus (mesuré ≈95 %) et Node à 90 % ou plus des lignes',
        it: 'Copertura in CI: Python deve restare almeno all’80 % (misurato ≈95 %) e Node ad almeno il 90 % delle righe',
        pt: 'Cobertura no CI: Python deve ficar em 80 % ou mais (medido ≈95 %) e Node em 90 % ou mais das linhas',
        zh: 'CI 覆盖率：Python 必须保持在 80 % 以上（实测约 95 %），Node 行覆盖率不低于 90 %',
        ja: 'CI のカバレッジ：Python は 80 % 以上を維持（実測は約 95 %）、Node は行カバレッジ 90 % 以上',
        ko: 'CI 커버리지: Python은 80 % 이상 유지(실측 약 95 %), Node는 라인 커버리지 90 % 이상',
      },
      {
        es: 'Electron actualizado a Electron 44 (e2e 31/31)',
        en: 'Electron updated to Electron 44 (e2e 31/31)',
        fr: 'Electron mis à jour vers Electron 44 (e2e 31/31)',
        it: 'Electron aggiornato a Electron 44 (e2e 31/31)',
        pt: 'Electron atualizado para Electron 44 (e2e 31/31)',
        zh: 'Electron 升级到 Electron 44（e2e 31/31 通过）',
        ja: 'Electron を Electron 44 に更新（e2e 31/31 合格）',
        ko: 'Electron을 Electron 44로 업데이트(e2e 31/31 통과)',
      },
      {
        es: 'La app abierta gasta mucha menos CPU (≈30-60 % → ≈11-19 %, animaciones a saltos) y muestrea cada 1,00 s exactos; escrituras de configuración atómicas; la TUI ya no gira en vacío sin terminal',
        en: 'The open app uses far less CPU (~30-60 % → ~11-19 %, stepped animations) and samples every exact 1.00 s; atomic config writes; the TUI no longer spins without a terminal',
        fr: 'L’app ouverte consomme bien moins de CPU (~30-60 % → ~11-19 %, animations par paliers) et échantillonne à 1,00 s exactes ; écritures de configuration atomiques ; la TUI ne tourne plus à vide sans terminal',
        it: 'L’app aperta usa molta meno CPU (~30-60 % → ~11-19 %, animazioni a scatti) e campiona ogni 1,00 s esatti; scritture di configurazione atomiche; la TUI non gira più a vuoto senza terminale',
        pt: 'O app aberto gasta bem menos CPU (~30-60 % → ~11-19 %, animações em passos) e amostra a cada 1,00 s exatos; escritas de configuração atômicas; a TUI não gira mais à toa sem terminal',
        zh: '打开的应用 CPU 占用大幅下降（约 30-60 % → 约 11-19 %，分步动画），精确每 1.00 秒采样；配置原子写入；无终端时 TUI 不再空转',
        ja: '開いたアプリの CPU 使用を大幅削減（約 30-60 % → 約 11-19 %、段階アニメーション）、正確に 1.00 秒ごとにサンプリング；設定ファイルのアトミック書き込み；端末がなくても TUI が空回りしない',
        ko: '열린 앱의 CPU 사용 대폭 감소(약 30-60 % → 약 11-19 %, 단계 애니메이션), 정확히 1.00초마다 샘플링; 설정 원자적 쓰기; 터미널이 없을 때 TUI가 헛돌지 않음',
      },
    ],
  },
  {
    date: '2026-12-14',
    version: 'v24.0.0',
    title: {
      es: 'Terminal en Windows y macOS, shell Tauri e historial a largo plazo',
      en: 'Terminal UI on Windows and macOS, Tauri shell and long-term history',
      fr: 'Interface terminal sous Windows et macOS, shell Tauri et historique long terme',
      it: 'Interfaccia terminale su Windows e macOS, shell Tauri e storico a lungo termine',
      pt: 'Interface de terminal no Windows e no macOS, shell Tauri e histórico de longo prazo',
      zh: 'Windows 与 macOS 终端界面、Tauri 外壳和长期历史记录',
      ja: 'Windows と macOS のターミナル UI、Tauri シェル、長期履歴',
      ko: 'Windows·macOS 터미널 UI, Tauri 셸, 장기 기록',
    },
    points: [
      {
        es: 'La TUI corre en solo lectura en Windows (WinAPI) y macOS (libSystem e IOKit, sin root): CPU, RAM, discos, red, batería, procesos y GPU; en macOS las temperaturas y ventiladores no se exponen sin root',
        en: 'The TUI runs read-only on Windows (WinAPI) and macOS (libSystem and IOKit, no root): CPU, RAM, disks, network, battery, processes and GPU; on macOS temperatures and fans are not exposed without root',
        fr: 'La TUI fonctionne en lecture seule sous Windows (WinAPI) et macOS (libSystem et IOKit, sans root) : CPU, RAM, disques, réseau, batterie, processus et GPU ; sous macOS, températures et ventilateurs ne sont pas exposés sans root',
        it: 'La TUI funziona in sola lettura su Windows (WinAPI) e macOS (libSystem e IOKit, senza root): CPU, RAM, dischi, rete, batteria, processi e GPU; su macOS temperature e ventole non sono esposte senza root',
        pt: 'A TUI roda só de leitura no Windows (WinAPI) e no macOS (libSystem e IOKit, sem root): CPU, RAM, discos, rede, bateria, processos e GPU; no macOS temperaturas e ventoinhas não são expostas sem root',
        zh: 'TUI 以只读方式运行于 Windows（WinAPI）和 macOS（libSystem 与 IOKit，无需 root）：CPU、内存、磁盘、网络、电池、进程和 GPU；macOS 在无 root 时不提供温度和风扇数据',
        ja: 'TUI が Windows（WinAPI）と macOS（libSystem と IOKit、root 不要）で読み取り専用で動作：CPU・RAM・ディスク・ネットワーク・バッテリー・プロセス・GPU。macOS では root なしに温度とファンは取得不可',
        ko: 'TUI가 Windows(WinAPI)와 macOS(libSystem·IOKit, root 불필요)에서 읽기 전용으로 동작: CPU·RAM·디스크·네트워크·배터리·프로세스·GPU. macOS에서는 root 없이 온도와 팬을 제공하지 않음',
      },
      {
        es: 'Shell de escritorio Tauri 2 (vista previa, opcional): mismo renderer y backend, ~240 MB frente a ~437 MB de Electron; compila también en macOS en CI',
        en: 'Tauri 2 desktop shell (preview, opt-in): same renderer and backend, ~240 MB vs ~437 MB for Electron; also compiles on macOS in CI',
        fr: 'Shell de bureau Tauri 2 (aperçu, optionnel) : même renderer et backend, ~240 Mo contre ~437 Mo pour Electron ; compile aussi sous macOS en CI',
        it: 'Shell desktop Tauri 2 (anteprima, facoltativa): stesso renderer e backend, ~240 MB contro ~437 MB di Electron; compila anche su macOS in CI',
        pt: 'Shell de desktop Tauri 2 (prévia, opcional): mesmo renderer e backend, ~240 MB contra ~437 MB do Electron; também compila no macOS no CI',
        zh: 'Tauri 2 桌面外壳（预览，可选）：相同的渲染器和后端，约 240 MB 对比 Electron 的约 437 MB；CI 中也能在 macOS 上编译',
        ja: 'Tauri 2 デスクトップシェル（プレビュー、任意）：同じレンダラーとバックエンドで約 240 MB（Electron は約 437 MB）。CI で macOS 向けにもビルド',
        ko: 'Tauri 2 데스크톱 셸(미리보기, 선택): 같은 렌더러와 백엔드, Electron 약 437 MB 대비 약 240 MB. CI에서 macOS 빌드도 통과',
      },
      {
        es: 'Historial persistente (SQLite, 24 h / 7 d / 30 d), «Mi sistema», inventario de drivers, profundidad de discos y vista de espacio en disco',
        en: 'Persistent history (SQLite, 24 h / 7 d / 30 d), "My system", driver inventory, disk depth and a disk space view',
        fr: 'Historique persistant (SQLite, 24 h / 7 j / 30 j), « Mon système », inventaire des pilotes, détails des disques et vue de l’espace disque',
        it: 'Storico persistente (SQLite, 24 h / 7 g / 30 g), «Il mio sistema», inventario dei driver, dettagli dei dischi e vista dello spazio su disco',
        pt: 'Histórico persistente (SQLite, 24 h / 7 d / 30 d), «Meu sistema», inventário de drivers, detalhes dos discos e vista do espaço em disco',
        zh: '持久历史记录（SQLite，24 小时 / 7 天 / 30 天）、“我的系统”、驱动清单、磁盘深度信息和磁盘空间视图',
        ja: '永続履歴（SQLite、24 時間 / 7 日 / 30 日）、「マイシステム」、ドライバー一覧、ディスク詳細、ディスク使用量ビュー',
        ko: '영구 기록(SQLite, 24시간 / 7일 / 30일), "내 시스템", 드라이버 목록, 디스크 상세 정보, 디스크 공간 보기',
      },
      {
        es: 'Overlay con 3 aspectos, orden de filas, vista previa y 1% low; veredicto de benchmarks y subpruebas por grupo de núcleos; modo música por zonas',
        en: 'Overlay with 3 skins, row order, live preview and 1% low; benchmark verdicts and sub-tests per core group; music mode by zones',
        fr: 'Overlay avec 3 apparences, ordre des lignes, aperçu et 1% low ; verdict des benchmarks et sous-tests par groupe de cœurs ; mode musique par zones',
        it: 'Overlay con 3 aspetti, ordine delle righe, anteprima e 1% low; verdetto dei benchmark e sotto-test per gruppo di core; modalità musica a zone',
        pt: 'Overlay com 3 aparências, ordem das linhas, prévia e 1% low; veredito dos benchmarks e subtestes por grupo de núcleos; modo música por zonas',
        zh: '叠加层支持 3 种外观、行顺序、实时预览和 1% low；基准测试结论与按核心组的子测试；分区音乐模式',
        ja: 'オーバーレイに 3 種の外観、行の並び順、ライブプレビュー、1% low。ベンチマークの判定とコアグループ別サブテスト。ゾーン別ミュージックモード',
        ko: '오버레이 3가지 모양, 행 순서, 실시간 미리보기, 1% low; 벤치마크 판정과 코어 그룹별 하위 테스트; 구역별 음악 모드',
      },
      {
        es: 'Política polkit para los ayudantes root y widget de Plasma 6',
        en: 'A polkit policy for the root helpers and a Plasma 6 widget',
        fr: 'Politique polkit pour les assistants root et widget Plasma 6',
        it: 'Policy polkit per gli helper root e widget Plasma 6',
        pt: 'Política polkit para os ajudantes root e widget do Plasma 6',
        zh: 'root 助手的 polkit 策略和 Plasma 6 小部件',
        ja: 'root ヘルパー用 polkit ポリシーと Plasma 6 ウィジェット',
        ko: 'root 도우미용 polkit 정책과 Plasma 6 위젯',
      },
    ],
  },
];

// Pendientes (por hacer) — roadmap COMPETITIVO en fases P1/P2/P3.
// Posicionamiento: "Armoury Crate para Linux — seguro, bonito, todo-en-uno,
// sin telemetría". Todos los campos de texto son mapas {es,en,…} (8 idiomas).
const ROADMAP_TODO = [
  {
    phase: {
      es: 'P1 · DIFERENCIADORES — lo que nadie más trae junto',
      en: 'P1 · DIFFERENTIATORS — what nobody else bundles',
      fr: 'P1 · DIFFÉRENCIATEURS — ce que personne d\'autre ne regroupe',
      it: 'P1 · DIFFERENZIATORI — ciò che nessun altro mette insieme',
      pt: 'P1 · DIFERENCIAIS — o que ninguém mais junta',
      zh: 'P1 · 差异化 — 别人没有整合的功能',
      ja: 'P1 · 差別化 — 他社が統合していない要素',
      ko: 'P1 · 차별화 — 아무도 한데 묶지 않은 것',
    },
    note: {
      es: 'Las funciones estrella que hacen único a ROG Monitor.',
      en: 'The standout features that make ROG Monitor unique.',
      fr: 'Les fonctions phares qui rendent ROG Monitor unique.',
      it: 'Le funzioni di punta che rendono unico ROG Monitor.',
      pt: 'Os recursos de destaque que tornam o ROG Monitor único.',
      zh: '让 ROG Monitor 与众不同的明星功能。',
      ja: 'ROG Monitor を唯一無二にする目玉機能。',
      ko: 'ROG Monitor를 특별하게 만드는 대표 기능.',
    },
    items: [
      {
        title: {
          es: 'Overlay personalizable',
          en: 'Customizable overlay',
          fr: 'Overlay personnalisable',
          it: 'Overlay personalizzabile',
          pt: 'Overlay personalizável',
          zh: '可自定义叠加层',
          ja: 'カスタマイズ可能なオーバーレイ',
          ko: '맞춤형 오버레이',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: overlay opcional click-through, elegir monitor, 7 posiciones más un desplazamiento X/Y acotado a la pantalla, tamaños S/M/L/XL, 3 aspectos (Clásico, Sin fondo, Fila compacta), orden de filas, vista previa en vivo en el editor y cada dato por separado (uso, temperatura, W y frecuencia de CPU/GPU; RAM; VRAM; FPS con MangoHud; ventiladores; lectura/escritura de disco; batería % y W); colocarlo arrastrándolo con el ratón en un mapa del monitor (o con las flechas). Falta: probarlo en KDE Wayland sobre un juego',
            en: 'Status: PARTIAL — done: opt-in click-through overlay, monitor picker, 7 positions plus an X/Y offset kept on screen, sizes S/M/L/XL, 3 skins (Classic, Plain, Compact row), row order, live preview in the editor and each reading on its own (CPU/GPU usage, temperature, watts and clock; RAM; VRAM; FPS via MangoHud; fans; disk read/write; battery % and W); placement by dragging it with the mouse on a map of the monitor (or with the arrow keys). Missing: a real test on KDE Wayland over a game',
            fr: 'État : PARTIEL — fait : overlay optionnel click-through, choix du moniteur, 7 positions plus un décalage X/Y gardé à l\'écran, tailles S/M/L/XL, 3 apparences (Classique, Sans fond, Ligne compacte), ordre des lignes, aperçu en direct dans l\'éditeur et chaque mesure séparément (utilisation, température, watts et fréquence CPU/GPU ; RAM ; VRAM ; FPS via MangoHud ; ventilateurs ; lecture/écriture disque ; batterie % et W); placement à la souris sur une carte de l\'écran (ou avec les flèches). Manque : test réel sous KDE Wayland en jeu',
            it: 'Stato: PARZIALE — fatto: overlay opzionale click-through, scelta monitor, 7 posizioni più uno spostamento X/Y tenuto sullo schermo, dimensioni S/M/L/XL, 3 aspetti (Classico, Senza sfondo, Riga compatta), ordine delle righe, anteprima dal vivo nell\'editor e ogni dato separato (uso, temperatura, watt e frequenza CPU/GPU; RAM; VRAM; FPS con MangoHud; ventole; lettura/scrittura disco; batteria % e W); posizionamento trascinandolo col mouse su una mappa del monitor (o con le frecce). Manca: test reale su KDE Wayland in gioco',
            pt: 'Estado: PARCIAL — feito: overlay opcional click-through, escolha do monitor, 7 posições mais um deslocamento X/Y mantido no ecrã, tamanhos S/M/L/XL, 3 aspetos (Clássico, Sem fundo, Linha compacta), ordem das linhas, pré-visualização ao vivo no editor e cada dado em separado (uso, temperatura, W e frequência de CPU/GPU; RAM; VRAM; FPS com MangoHud; ventoinhas; leitura/escrita de disco; bateria % e W); colocá-lo arrastando com o rato num mapa do monitor (ou com as setas). Falta: teste real no KDE Wayland num jogo',
            zh: '状态：部分完成 — 已完成：可选点击穿透悬浮窗、选择显示器、7 个位置加限制在屏幕内的 X/Y 偏移、S/M/L/XL 大小、3 种外观（经典、无背景、紧凑单行）、行顺序、编辑器内实时预览，每项数据可单独开关（CPU/GPU 占用率、温度、功耗和频率；内存；显存；MangoHud 的 FPS；风扇；磁盘读/写；电池 % 和 W）；在显示器示意图上用鼠标拖动摆放（或用方向键）。待完成：在 KDE Wayland 游戏中实测',
            ja: '状態：一部完了 — 済み：任意のクリックスルー・オーバーレイ、モニター選択、7 つの位置と画面内に収まる X/Y オフセット、サイズ S/M/L/XL、3 つの外観（クラシック、背景なし、コンパクト 1 行）、行の並び順、エディター内のライブプレビュー、各項目の個別オン/オフ（CPU/GPU の使用率・温度・電力・クロック、RAM、VRAM、MangoHud の FPS、ファン、ディスク読み/書き、バッテリー % と W）、モニターの図上でマウスでドラッグして配置（矢印キーでも可）。未完：KDE Wayland のゲーム上での実機テスト',
            ko: '상태: 부분 완료 — 완료: 선택형 클릭 통과 오버레이, 모니터 선택, 7개 위치와 화면 안에 머무는 X/Y 오프셋, 크기 S/M/L/XL, 모양 3가지(클래식, 배경 없음, 한 줄 압축), 줄 순서, 편집기 안 실시간 미리 보기, 항목별 켜기/끄기(CPU/GPU 사용률·온도·전력·클럭, RAM, VRAM, MangoHud FPS, 팬, 디스크 읽기/쓰기, 배터리 %와 W), 모니터 지도에서 마우스로 끌어 배치(화살표 키도 가능). 남음: KDE Wayland 게임 위 실제 테스트',
          },
          {
            es: 'Muchos temas/skins de overlay, posición libre y elegir el monitor (en 2 pantallas, ponerlo en la otra)',
            en: 'Many overlay themes/skins, free placement and per-monitor choice (on dual screens, park it on the other)',
            fr: 'Nombreux thèmes/skins d\'overlay, placement libre et choix du moniteur (sur deux écrans, le mettre sur l\'autre)',
            it: 'Tanti temi/skin per l\'overlay, posizione libera e scelta del monitor (con due schermi, mettilo sull\'altro)',
            pt: 'Muitos temas/skins de overlay, posição livre e escolha do monitor (em 2 telas, colocá-lo na outra)',
            zh: '多种叠加层主题/皮肤、自由摆放并可选显示器（双屏时放到另一块屏）',
            ja: '多数のオーバーレイのテーマ/スキン、自由配置とモニター選択（2画面ならもう一方へ）',
            ko: '다양한 오버레이 테마/스킨, 자유 배치 및 모니터 선택(듀얼 화면이면 다른 화면에 배치)',
          },
          {
            es: 'Elegir qué mostrar: FPS, CPU, GPU, ventiladores, RAM, VRAM, discos, batería',
            en: 'Pick what to show: FPS, CPU, GPU, fans, RAM, VRAM, disks, battery',
            fr: 'Choisir quoi afficher : FPS, CPU, GPU, ventilateurs, RAM, VRAM, disques, batterie',
            it: 'Scegliere cosa mostrare: FPS, CPU, GPU, ventole, RAM, VRAM, dischi, batteria',
            pt: 'Escolher o que mostrar: FPS, CPU, GPU, ventoinhas, RAM, VRAM, discos, bateria',
            zh: '自选显示内容：FPS、CPU、GPU、风扇、RAM、VRAM、磁盘、电池',
            ja: '表示項目を選択：FPS、CPU、GPU、ファン、RAM、VRAM、ディスク、バッテリー',
            ko: '표시 항목 선택: FPS, CPU, GPU, 팬, RAM, VRAM, 디스크, 배터리',
          },
          {
            es: 'Ligero de verdad: sin coste medible de FPS; minimalista para 1 monitor, completo para 2',
            en: 'Truly lightweight: no measurable FPS cost; minimal for one monitor, full for two',
            fr: 'Vraiment léger : aucun coût FPS mesurable ; minimal pour un écran, complet pour deux',
            it: 'Davvero leggero: nessun costo FPS misurabile; minimale con un monitor, completo con due',
            pt: 'Realmente leve: sem custo de FPS mensurável; mínimo para um monitor, completo para dois',
            zh: '真正轻量：无可测量的 FPS 损耗；单屏极简，双屏完整',
            ja: '本当に軽量：測定可能な FPS コストなし；1画面はミニマル、2画面はフル',
            ko: '진짜 가벼움: 측정 가능한 FPS 비용 없음; 단일 모니터는 미니멀, 듀얼은 풀',
          },
        ],
      },
      {
        title: {
          es: 'Benchmarks serios (tortura real)',
          en: 'Serious benchmarks (true torture)',
          fr: 'Benchmarks sérieux (vraie torture)',
          it: 'Benchmark seri (vera tortura)',
          pt: 'Benchmarks sérios (tortura real)',
          zh: '严肃的基准测试（真正的拷机）',
          ja: '本格ベンチマーク（真の拷問テスト）',
          ko: '진지한 벤치마크(진짜 고문 테스트)',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho (v21): pruebas de carga CPU y GPU local reproducibles con condiciones, calentamiento, repeticiones, p50/p95/p99, rendimiento, throttling y veredicto del tope de ventiladores. Hecho (sin publicar): veredicto por run estable / throttling / margen con sus razones y cifras, CPU separado entero/flotante/bulk por P-core/E-core, y AVX medido de verdad con código nativo (escalar, AVX2+FMA y AVX-512 en GFLOP/s por hilo). Hecho (sin publicar): estrés de GPU con path tracing en Vulkan: unos 40 000 triángulos con su BVH armado en la CPU, 1920×1080 y 4 rebotes por camino, medido en caminos por segundo y con veredicto por caída de rendimiento; recorre el BVH por software, así que corre en cualquier GPU Vulkan sin núcleos RT. Falta: lo de abajo',
            en: 'Status: PARTIAL — done (v21): reproducible CPU and local-GPU load tests with conditions, warm-up, repetitions, p50/p95/p99, throughput, throttling and fan-cap verdict. Done (unreleased): per-run verdict stable / throttling / headroom with its reasons and numbers, the CPU int/float/bulk split per P-core/E-core, and an honest AVX measurement with native code (scalar, AVX2+FMA and AVX-512 in GFLOP/s per thread). Done (unreleased): a GPU stress by path tracing in Vulkan: about 40 000 triangles with their BVH built on the CPU, 1920×1080 and 4 bounces per path, measured in paths per second with a throughput-drop verdict; it walks the BVH in software, so it runs on any Vulkan GPU without RT cores. Missing: the items below',
            fr: 'État : PARTIEL — fait (v21) : tests de charge CPU et GPU local reproductibles avec conditions, préchauffage, répétitions, p50/p95/p99, débit, throttling et verdict du plafond ventilateurs. Fait (non publié) : verdict par test stable / throttling / marge avec ses raisons et chiffres, CPU séparé entier/flottant/bulk par P-core/E-core, et AVX vraiment mesuré avec du code natif (scalaire, AVX2+FMA et AVX-512 en GFLOP/s par thread). Fait (non publié) : un stress GPU par path tracing Vulkan : environ 40 000 triangles avec leur BVH construit sur le CPU, 1920×1080 et 4 rebonds par chemin, mesuré en chemins par seconde avec verdict sur la baisse de débit ; le BVH est parcouru en logiciel, donc il tourne sur tout GPU Vulkan sans cœurs RT. Manque : ce qui suit',
            it: 'Stato: PARZIALE — fatto (v21): test di carico CPU e GPU locale riproducibili con condizioni, riscaldamento, ripetizioni, p50/p95/p99, throughput, throttling e verdetto del cap ventole. Fatto (non pubblicato): verdetto per test stabile / throttling / margine con motivi e numeri, CPU separato intero/virgola mobile/bulk per P-core/E-core, e AVX misurato davvero con codice nativo (scalare, AVX2+FMA e AVX-512 in GFLOP/s per thread). Fatto (non pubblicato): uno stress GPU con path tracing in Vulkan: circa 40 000 triangoli con il loro BVH costruito sulla CPU, 1920×1080 e 4 rimbalzi per cammino, misurato in cammini al secondo con verdetto sul calo di throughput; il BVH è percorso in software, quindi gira su qualsiasi GPU Vulkan senza core RT. Manca: quanto sotto',
            pt: 'Estado: PARCIAL — feito (v21): testes de carga de CPU e GPU local reproduzíveis com condições, aquecimento, repetições, p50/p95/p99, vazão, throttling e veredito do teto das ventoinhas. Feito (não publicado): veredito por teste estável / throttling / margem com motivos e números, CPU separado inteiro/flutuante/bulk por P-core/E-core, e AVX medido de verdade com código nativo (escalar, AVX2+FMA e AVX-512 em GFLOP/s por thread). Feito (não publicado): estresse de GPU com path tracing em Vulkan: cerca de 40 000 triângulos com o BVH montado na CPU, 1920×1080 e 4 ricochetes por caminho, medido em caminhos por segundo com veredito pela queda de desempenho; o BVH é percorrido em software, então roda em qualquer GPU Vulkan sem núcleos RT. Falta: o abaixo',
            zh: '状态：部分完成 — 已完成（v21）：可复现的 CPU 与本地 GPU 负载测试，含条件记录、预热、重复、p50/p95/p99、吞吐、降频与风扇上限结论。已完成（未发布）：每次运行的稳定 / 降频 / 余量结论及其原因与数值，按 P 核/E 核的 CPU 整数/浮点/批量拆分，以及用原生代码真实测量 AVX（标量、AVX2+FMA 和 AVX-512，每线程 GFLOP/s）。已完成（未发布）：Vulkan 路径追踪 GPU 压力测试：约 40 000 个三角形，BVH 在 CPU 上构建，1920×1080，每条路径 4 次反弹，以每秒路径数衡量并按吞吐下降给出结论；BVH 由软件遍历，因此可在任何 Vulkan GPU 上运行，无需 RT 核心。待完成：以下各项',
            ja: '状態：一部完了 — 済み（v21）：条件記録・ウォームアップ・反復・p50/p95/p99・スループット・スロットリング・ファン上限判定付きの再現可能な CPU/ローカル GPU 負荷テスト。済み（未リリース）：実行ごとの安定 / スロットリング / 余裕の判定（理由と数値付き）、P コア/E コア別の CPU 整数/浮動小数/バルク分割、ネイティブコードによる本物の AVX 測定（スカラー、AVX2+FMA、AVX-512、スレッドあたり GFLOP/s）。済み（未リリース）：Vulkan のパストレーシングによる GPU ストレス：約 40 000 個の三角形（BVH は CPU で構築）、1920×1080、1 パスあたり 4 バウンス、毎秒パス数で測定しスループット低下で判定。BVH はソフトウェアで走査するため、RT コアのない任意の Vulkan GPU で動きます。未完：以下',
            ko: '상태: 부분 완료 — 완료(v21): 조건 기록·워밍업·반복·p50/p95/p99·처리량·스로틀링·팬 상한 판정이 있는 재현 가능한 CPU/로컬 GPU 부하 테스트. 완료(미출시): 실행별 안정 / 스로틀링 / 여유 판정(이유와 수치 포함), P코어/E코어별 CPU 정수/실수/벌크 분리, 네이티브 코드로 실제 측정한 AVX(스칼라, AVX2+FMA, AVX-512, 스레드당 GFLOP/s). 완료(미출시): Vulkan 경로 추적 GPU 스트레스: 삼각형 약 40 000개(BVH는 CPU에서 생성), 1920×1080, 경로당 4회 반사, 초당 경로 수로 측정하고 처리량 하락으로 판정; BVH를 소프트웨어로 탐색하므로 RT 코어 없는 모든 Vulkan GPU에서 동작합니다. 남음: 아래 항목',
          },
          {
            es: 'Probarlo en una GPU real (NVIDIA, AMD e Intel): en CI solo corre en un dispositivo Vulkan por software',
            en: 'Try it on real GPUs (NVIDIA, AMD and Intel): in CI it only runs on a software Vulkan device',
            fr: 'L’essayer sur de vrais GPU (NVIDIA, AMD et Intel) : en CI il ne tourne que sur un périphérique Vulkan logiciel',
            it: 'Provarlo su GPU reali (NVIDIA, AMD e Intel): in CI gira solo su un dispositivo Vulkan software',
            pt: 'Testá-lo em GPUs reais (NVIDIA, AMD e Intel): no CI só roda num dispositivo Vulkan por software',
            zh: '在真实 GPU（NVIDIA、AMD 和 Intel）上测试：CI 中只在软件 Vulkan 设备上运行',
            ja: '実際の GPU（NVIDIA、AMD、Intel）で試す：CI ではソフトウェア Vulkan デバイスでのみ実行',
            ko: '실제 GPU(NVIDIA, AMD, Intel)에서 시험: CI에서는 소프트웨어 Vulkan 장치에서만 실행',
          },
          {
            es: 'Un camino opcional con núcleos RT (ray query) cuando la GPU los tenga, sin dejar de correr en las que no — NO asumir RTX',
            en: 'An optional RT-core path (ray query) when the GPU has them, still running on GPUs without them — do NOT assume RTX',
            fr: 'Un chemin optionnel avec cœurs RT (ray query) quand le GPU en a, en tournant toujours sur ceux qui n’en ont pas — ne PAS supposer RTX',
            it: 'Un percorso opzionale con core RT (ray query) quando la GPU li ha, continuando a girare su quelle senza — NON dare per scontato RTX',
            pt: 'Um caminho opcional com núcleos RT (ray query) quando a GPU os tiver, sem deixar de rodar nas que não têm — NÃO assumir RTX',
            zh: '在 GPU 有 RT 核心时提供可选的 RT 路径（ray query），没有时照常运行 — 不假设是 RTX',
            ja: 'GPU に RT コアがあるときの任意の RT 経路（ray query）。ない GPU でも動き続ける — RTX を前提にしない',
            ko: 'GPU에 RT 코어가 있을 때 선택적 RT 경로(ray query), 없는 GPU에서도 계속 동작 — RTX를 가정하지 않음',
          },
        ],
      },
      {
        title: {
          es: 'Helper privilegiado único',
          en: 'Single privileged helper',
          fr: 'Helper privilégié unique',
          it: 'Helper privilegiato unico',
          pt: 'Helper privilegiado único',
          zh: '单一特权助手',
          ja: '単一の特権ヘルパー',
          ko: '단일 권한 헬퍼',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho (v21): un único punto de entrada de root (rog-ctl.sh) con argumentos validados y lista permitida en la app; hecho (v23): política polkit que pide la contraseña una vez y la recuerda unos minutos en la sesión activa (no en remoto); hecho (v24): un helper residente (rog-helperd, activado por socket de systemd) que corre los tres helpers como un solo proceso root y le pregunta a polkit por el proceso que llama, con las mismas acciones y la misma regla sin contraseña; la app, Tauri y la TUI lo usan y vuelven a pkexec si no está. Los ventiladores y la calibración siguen por pkexec. Falta: probarlo en una instalación real y la política polkit en Fedora Atomic (ahí pide la contraseña cada vez)',
            en: 'Status: PARTIAL — done (v21): a single root entry point (rog-ctl.sh) with validated arguments and an allowlist in the app; done (v23): a polkit policy that asks for the password once and remembers it for a few minutes in the active session (never remote); done (v24): a resident helper (rog-helperd, started by a systemd socket) that runs the three helpers as one root process and asks polkit about the calling process, with the same actions and the same passwordless rule; the app, Tauri and the TUI use it and fall back to pkexec when it is missing. Fans and calibration stay on pkexec. Missing: a test on a real install and the polkit policy on Fedora Atomic (it asks for the password every time there)',
            fr: 'État : PARTIEL — fait (v21) : un seul point d’entrée root (rog-ctl.sh) avec arguments validés et liste autorisée dans l’app ; fait (v23) : une politique polkit qui demande le mot de passe une fois et le garde quelques minutes dans la session active (jamais à distance) ; fait (v24) : un helper résident (rog-helperd, lancé par un socket systemd) qui exécute les trois helpers dans un seul processus root et interroge polkit sur le processus appelant, avec les mêmes actions et la même règle sans mot de passe ; l’app, Tauri et la TUI l’utilisent et reviennent à pkexec s’il manque. Les ventilateurs et la calibration restent sur pkexec. Manque : un test sur une vraie installation et la politique polkit sur Fedora Atomic (le mot de passe y est demandé à chaque fois)',
            it: 'Stato: PARZIALE — fatto (v21): un unico punto d’ingresso root (rog-ctl.sh) con argomenti validati e allowlist nell’app; fatto (v23): una policy polkit che chiede la password una volta e la ricorda per qualche minuto nella sessione attiva (mai da remoto); fatto (v24): un helper residente (rog-helperd, avviato da un socket systemd) che esegue i tre helper in un solo processo root e chiede a polkit del processo chiamante, con le stesse azioni e la stessa regola senza password; l’app, Tauri e la TUI lo usano e tornano a pkexec se manca. Ventole e calibrazione restano su pkexec. Manca: un test su un’installazione reale e la policy polkit su Fedora Atomic (lì chiede la password ogni volta)',
            pt: 'Estado: PARCIAL — feito (v21): um único ponto de entrada root (rog-ctl.sh) com argumentos validados e lista permitida no app; feito (v23): política polkit que pede a senha uma vez e a guarda por alguns minutos na sessão ativa (nunca remota); feito (v24): um helper residente (rog-helperd, iniciado por um socket do systemd) que executa os três helpers num só processo root e consulta o polkit sobre o processo que chama, com as mesmas ações e a mesma regra sem senha; o app, o Tauri e a TUI o usam e voltam ao pkexec se ele faltar. Ventoinhas e calibração continuam no pkexec. Falta: testar numa instalação real e a política polkit no Fedora Atomic (lá a senha é pedida sempre)',
            zh: '状态：部分完成 — 已完成（v21）：唯一的 root 入口（rog-ctl.sh），参数校验并在应用中设白名单；已完成（v23）：polkit 策略，只问一次密码并在活动会话中记住几分钟（远程不行）；已完成（v24）：常驻助手（rog-helperd，由 systemd 套接字启动），以一个 root 进程运行这三个助手，并针对调用进程询问 polkit，使用相同的动作和相同的免密规则；应用、Tauri 和 TUI 都会使用它，不存在时回退到 pkexec。风扇和校准仍走 pkexec。缺少：在真实安装上测试，以及 Fedora Atomic 上的 polkit 策略（那里每次都要输入密码）',
            ja: '状態：一部完了 — 完了（v21）：引数を検証する単一の root 入口（rog-ctl.sh）とアプリ内の許可リスト；完了（v23）：パスワードを一度だけ尋ね、アクティブなセッションで数分間覚える polkit ポリシー（リモートは不可）；完了（v24）：常駐ヘルパー（rog-helperd、systemd ソケットで起動）が 3 つのヘルパーを 1 つの root プロセスで実行し、呼び出し元プロセスについて polkit に確認する（同じアクションと同じパスワード不要ルール）。アプリ、Tauri、TUI がこれを使い、ない場合は pkexec に戻る。ファンとキャリブレーションは pkexec のまま。未完了：実際のインストールでの検証と、Fedora Atomic での polkit ポリシー（そこでは毎回パスワードを尋ねる）',
            ko: '상태: 부분 완료 — 완료(v21): 인수를 검증하는 단일 root 진입점(rog-ctl.sh)과 앱 내 허용 목록; 완료(v23): 비밀번호를 한 번만 묻고 활성 세션에서 몇 분간 기억하는 polkit 정책(원격은 불가); 완료(v24): 상주 헬퍼(rog-helperd, systemd 소켓으로 시작)가 세 헬퍼를 하나의 root 프로세스로 실행하고 호출한 프로세스에 대해 polkit에 묻습니다(같은 액션, 같은 비밀번호 없는 규칙). 앱, Tauri, TUI가 이를 사용하고 없으면 pkexec로 돌아갑니다. 팬과 보정은 계속 pkexec. 남은 것: 실제 설치에서 테스트, Fedora Atomic의 polkit 정책(거기서는 매번 비밀번호를 묻습니다)',
          },
          {
            es: 'Reemplazar prompts pkexec dispersos por un helper polkit auditado, manteniendo transparencia, límites seguros y ruta de recuperación',
            en: 'Replace scattered pkexec prompts with an audited polkit helper while keeping transparency, safe limits and a recovery path',
            fr: 'Remplacer les prompts pkexec dispersés par un helper polkit audité, tout en gardant transparence, limites sûres et voie de récupération',
            it: 'Sostituire i prompt pkexec sparsi con un helper polkit auditato, mantenendo trasparenza, limiti sicuri e percorso di recupero',
            pt: 'Substituir prompts pkexec dispersos por um helper polkit auditado, mantendo transparência, limites seguros e via de recuperação',
            zh: '用经过审计的 polkit 助手替代分散的 pkexec 提示，同时保留透明度、安全限制和恢复路径',
            ja: '散在する pkexec プロンプトを監査済みの polkit ヘルパーに置き換え、透明性・安全な上限・復旧手段を維持',
            ko: '흩어진 pkexec 프롬프트를 감사된 polkit 헬퍼로 대체하되 투명성, 안전 제한, 복구 경로를 유지',
          },
        ],
      },
    ],
  },
  {
    phase: {
      es: 'P2 · ALCANCE — más hardware, más profundidad',
      en: 'P2 · REACH — more hardware, more depth',
      fr: 'P2 · PORTÉE — plus de matériel, plus de profondeur',
      it: 'P2 · PORTATA — più hardware, più profondità',
      pt: 'P2 · ALCANCE — mais hardware, mais profundidade',
      zh: 'P2 · 覆盖 — 更多硬件，更深功能',
      ja: 'P2 · リーチ — より多くのハードと深さ',
      ko: 'P2 · 도달 범위 — 더 많은 하드웨어, 더 깊은 기능',
    },
    note: {
      es: 'Casi hecho. Abrir ROG Monitor a más equipos y al nivel de las herramientas dedicadas; lo que falta sigue en cada ítem.',
      en: 'Mostly done. Open ROG Monitor to more machines and to the level of dedicated tools; what is left is listed in each item.',
      fr: 'Presque fait. Ouvrir ROG Monitor à plus de machines et au niveau des outils dédiés ; ce qui reste est listé dans chaque point.',
      it: 'Quasi fatto. Aprire ROG Monitor a più macchine e al livello degli strumenti dedicati; ciò che manca è indicato in ogni voce.',
      pt: 'Quase feito. Abrir o ROG Monitor a mais máquinas e ao nível das ferramentas dedicadas; o que falta continua em cada item.',
      zh: '基本完成。让 ROG Monitor 支持更多设备，并达到专用工具的水平；剩余部分在各条目中列出。',
      ja: 'ほぼ完了。ROG Monitor をより多くの機種と専用ツール並みの水準へ。残りは各項目に記載。',
      ko: '거의 완료. ROG Monitor를 더 많은 기기와 전용 도구 수준으로 확장; 남은 부분은 각 항목에 있음.',
    },
    items: [
      {
        title: {
          es: 'AMD',
          en: 'AMD',
          fr: 'AMD',
          it: 'AMD',
          pt: 'AMD',
          zh: 'AMD',
          ja: 'AMD',
          ko: 'AMD',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: control de GPU AMD estilo CoreCtrl en el Centro de Poder y la TUI (límite de potencia dentro del rango que da el driver y nivel de rendimiento auto/bajo/alto, por rog-ctl.sh amdgpu con contraseña), potencia del paquete por RAPL en AMD (zona intel-rapl o amd-rapl; energy_uj requiere root), lecturas hwmon de amdgpu y platform_profile genérico. Falta: límites de CPU con ryzenadj, curvas de reloj/voltaje de amdgpu, más SKUs ASUS y probarlo en un portátil AMD real',
            en: 'Status: PARTIAL — done: CoreCtrl-style AMD GPU control in the Power Center and the TUI (power limit inside the range the driver reports and the auto/low/high performance level, through rog-ctl.sh amdgpu with the password), package power via RAPL on AMD (intel-rapl or amd-rapl zone; energy_uj needs root), amdgpu hwmon reads and the generic platform_profile. Missing: CPU limits with ryzenadj, amdgpu clock/voltage curves, more ASUS SKUs and a test on a real AMD laptop',
            fr: 'État : PARTIEL — fait : contrôle du GPU AMD façon CoreCtrl dans le Centre de puissance et la TUI (limite de puissance dans la plage donnée par le pilote et niveau de performance auto/bas/élevé, via rog-ctl.sh amdgpu avec le mot de passe), puissance du package via RAPL sur AMD (zone intel-rapl ou amd-rapl ; energy_uj exige root), lectures hwmon amdgpu et platform_profile générique. Manque : limites CPU avec ryzenadj, courbes fréquence/tension amdgpu, plus de SKU ASUS et un test sur un vrai portable AMD',
            it: 'Stato: PARZIALE — fatto: controllo della GPU AMD in stile CoreCtrl nel Centro di potenza e nella TUI (limite di potenza entro l’intervallo dato dal driver e livello di prestazioni auto/basso/alto, tramite rog-ctl.sh amdgpu con la password), potenza del package via RAPL su AMD (zona intel-rapl o amd-rapl; energy_uj richiede root), letture hwmon amdgpu e platform_profile generico. Manca: limiti CPU con ryzenadj, curve frequenza/tensione amdgpu, più SKU ASUS e un test su un vero portatile AMD',
            pt: 'Estado: PARCIAL — feito: controle da GPU AMD estilo CoreCtrl no Centro de Energia e na TUI (limite de potência dentro da faixa informada pelo driver e nível de desempenho auto/baixo/alto, via rog-ctl.sh amdgpu com a senha), potência do pacote via RAPL em AMD (zona intel-rapl ou amd-rapl; energy_uj exige root), leituras hwmon do amdgpu e platform_profile genérico. Falta: limites de CPU com ryzenadj, curvas de clock/tensão do amdgpu, mais SKUs ASUS e um teste num portátil AMD real',
            zh: '状态：部分完成 — 已完成：电源中心和 TUI 中的 CoreCtrl 式 AMD 显卡控制（在驱动给出的范围内设置功耗上限，以及 auto/low/high 性能级别，通过 rog-ctl.sh amdgpu 并需要密码）、AMD 上通过 RAPL 读取封装功耗（intel-rapl 或 amd-rapl 区域；energy_uj 需要 root）、amdgpu hwmon 读数和通用 platform_profile。缺少：用 ryzenadj 设置 CPU 限制、amdgpu 频率/电压曲线、更多 ASUS 型号，以及在真实 AMD 笔记本上测试',
            ja: '状態：一部完了 — 済み：パワーセンターと TUI での CoreCtrl 風 AMD GPU 制御（ドライバーが示す範囲内の電力制限と auto/low/high のパフォーマンスレベル。rog-ctl.sh amdgpu 経由でパスワードが必要）、AMD での RAPL によるパッケージ電力（intel-rapl または amd-rapl ゾーン。energy_uj は root が必要）、amdgpu の hwmon 読み取り、汎用 platform_profile。未完了：ryzenadj による CPU 制限、amdgpu のクロック/電圧カーブ、ASUS 対応機種の追加、実機の AMD ノートでの検証',
            ko: '상태: 부분 완료 — 완료: 파워 센터와 TUI의 CoreCtrl 방식 AMD GPU 제어(드라이버가 알려 주는 범위 안의 전력 제한과 auto/low/high 성능 수준, rog-ctl.sh amdgpu를 통해 비밀번호 필요), AMD에서 RAPL로 패키지 전력 읽기(intel-rapl 또는 amd-rapl 영역; energy_uj는 root 필요), amdgpu hwmon 읽기와 일반 platform_profile. 남은 것: ryzenadj로 CPU 제한, amdgpu 클럭/전압 곡선, ASUS 모델 추가, 실제 AMD 노트북에서 테스트',
          },
          {
            es: 'CPU por ryzenadj/RAPL; GPU amdgpu estilo CoreCtrl; más SKUs ASUS; genérico de solo lectura',
            en: 'CPU via ryzenadj/RAPL; CoreCtrl-style amdgpu; more ASUS SKUs; generic read-only',
            fr: 'CPU via ryzenadj/RAPL ; amdgpu façon CoreCtrl ; plus de SKU ASUS ; générique en lecture seule',
            it: 'CPU via ryzenadj/RAPL; amdgpu stile CoreCtrl; più SKU ASUS; generico in sola lettura',
            pt: 'CPU via ryzenadj/RAPL; amdgpu estilo CoreCtrl; mais SKUs ASUS; genérico só-leitura',
            zh: 'CPU 用 ryzenadj/RAPL；CoreCtrl 风格的 amdgpu；更多 ASUS 型号；通用只读',
            ja: 'CPU は ryzenadj/RAPL；CoreCtrl 風 amdgpu；ASUS SKU を追加；汎用は読み取り専用',
            ko: 'CPU는 ryzenadj/RAPL; CoreCtrl 스타일 amdgpu; 더 많은 ASUS SKU; 범용 읽기 전용',
          },
        ],
      },
      {
        title: {
          es: 'Packaging Flatpak',
          en: 'Flatpak packaging',
          fr: 'Packaging Flatpak',
          it: 'Packaging Flatpak',
          pt: 'Empacotamento Flatpak',
          zh: 'Flatpak 打包',
          ja: 'Flatpak パッケージ',
          ko: 'Flatpak 패키징',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: manifiesto (packaging/flatpak, freedesktop 25.08 + base de Electron, fuentes fijadas), compilación real con flatpak-builder en CI con prueba dentro del sandbox (JSON, TUI, archivos, permisos y la app de escritorio bajo Xvfb) y paquete .flatpak descargable, y puente opcional al host (flatpak override) para las acciones privilegiadas, el perfil de energía y el modo de GPU, con la misma comprobación de ayudantes de root. Falta: probarlo en un ASUS, Aura/RGB por el puente y flatpak-builder-lint',
            en: 'Status: PARTIAL — done: the manifest (packaging/flatpak, freedesktop 25.08 + Electron base app, pinned sources), a real flatpak-builder build in CI with a smoke run inside the sandbox (JSON, TUI, files, permissions and the desktop app under Xvfb) and a downloadable .flatpak bundle, and an opt-in host bridge (flatpak override) for the privileged actions, the power profile and the GPU mode, with the same root-owned helper check. Missing: a test on an ASUS laptop, Aura/RGB through the bridge and flatpak-builder-lint',
            fr: 'État : PARTIEL — fait : le manifeste (packaging/flatpak, freedesktop 25.08 + base Electron, sources épinglées), une vraie compilation flatpak-builder en CI avec un test dans le sandbox (JSON, TUI, fichiers, permissions et l’app de bureau sous Xvfb) et un paquet .flatpak téléchargeable, et un pont optionnel vers l’hôte (flatpak override) pour les actions privilégiées, le profil d’énergie et le mode GPU, avec la même vérification des assistants root. Manque : un test sur un ASUS, Aura/RGB via le pont et flatpak-builder-lint',
            it: 'Stato: PARZIALE — fatto: il manifest (packaging/flatpak, freedesktop 25.08 + base Electron, sorgenti fissate), una vera build flatpak-builder in CI con un test nel sandbox (JSON, TUI, file, permessi e l’app desktop sotto Xvfb) e un pacchetto .flatpak scaricabile, e un ponte opzionale verso l’host (flatpak override) per le azioni privilegiate, il profilo energetico e la modalità GPU, con lo stesso controllo degli helper root. Manca: un test su un ASUS, Aura/RGB tramite il ponte e flatpak-builder-lint',
            pt: 'Estado: PARCIAL — feito: o manifesto (packaging/flatpak, freedesktop 25.08 + base Electron, fontes fixadas), uma compilação real com flatpak-builder em CI com teste dentro do sandbox (JSON, TUI, ficheiros, permissões e a app de ambiente de trabalho sob Xvfb) e um pacote .flatpak descarregável, e uma ponte opcional para o host (flatpak override) para as ações privilegiadas, o perfil de energia e o modo da GPU, com a mesma verificação dos ajudantes root. Falta: testar num ASUS, Aura/RGB pela ponte e flatpak-builder-lint',
            zh: '状态：部分完成 — 已完成：清单（packaging/flatpak，freedesktop 25.08 + Electron 基础应用，固定来源）、CI 中真正的 flatpak-builder 构建并在沙盒内做冒烟测试（JSON、TUI、文件、权限，以及在 Xvfb 下运行的桌面应用），可下载的 .flatpak 包，以及可选的主机桥接（flatpak override），用于特权操作、电源配置和 GPU 模式，root 辅助程序检查规则不变。待完成：在 ASUS 笔记本上实测、通过桥接控制 Aura/RGB，以及 flatpak-builder-lint',
            ja: '状態：一部完了 — 済み：マニフェスト（packaging/flatpak、freedesktop 25.08 + Electron ベースアプリ、固定ソース）、CI での実際の flatpak-builder ビルドとサンドボックス内のスモークテスト（JSON、TUI、ファイル、権限、Xvfb 上のデスクトップアプリ）、ダウンロード可能な .flatpak パッケージ、そして特権操作・電源プロファイル・GPU モード用のオプトインのホストブリッジ（flatpak override。root ヘルパーの確認は同じ）。未完：ASUS ノートでの実機テスト、ブリッジ経由の Aura/RGB、flatpak-builder-lint',
            ko: '상태: 부분 완료 — 완료: 매니페스트(packaging/flatpak, freedesktop 25.08 + Electron 기본 앱, 고정 소스), CI의 실제 flatpak-builder 빌드와 샌드박스 안 스모크 테스트(JSON, TUI, 파일, 권한, Xvfb의 데스크톱 앱), 내려받을 수 있는 .flatpak 패키지, 그리고 특권 작업·전원 프로필·GPU 모드용 선택형 호스트 브리지(flatpak override, root 도우미 검사는 동일). 남음: ASUS 노트북 실기 테스트, 브리지를 통한 Aura/RGB, flatpak-builder-lint',
          },
          {
            es: 'Formato opcional; requiere pruebas en hardware real porque el sandbox choca con /sys, udev, pkexec y systemd si no se diseñan bien permisos/portales',
            en: 'Optional format; needs real-hardware testing because the sandbox conflicts with /sys, udev, pkexec and systemd unless permissions/portals are designed carefully',
            fr: 'Format optionnel ; nécessite des tests sur matériel réel car le sandbox entre en conflit avec /sys, udev, pkexec et systemd si permissions/portails ne sont pas conçus soigneusement',
            it: 'Formato opzionale; richiede test su hardware reale perché il sandbox confligge con /sys, udev, pkexec e systemd se permessi/portali non sono progettati con cura',
            pt: 'Formato opcional; precisa de testes em hardware real porque o sandbox entra em conflito com /sys, udev, pkexec e systemd se permissões/portais não forem bem desenhados',
            zh: '可选格式；需要真实硬件测试，因为如果权限/门户设计不谨慎，沙箱会与 /sys、udev、pkexec 和 systemd 冲突',
            ja: '任意の配布形式。権限/ポータルを慎重に設計しないと sandbox が /sys、udev、pkexec、systemd と衝突するため、実機テストが必要',
            ko: '선택 패키지 형식. 권한/포털을 신중히 설계하지 않으면 sandbox가 /sys, udev, pkexec, systemd와 충돌하므로 실제 하드웨어 테스트가 필요',
          },
        ],
      },
      {
        title: {
          es: 'Más profundidad en discos',
          en: 'Disk depth',
          fr: 'Plus de profondeur sur les disques',
          it: 'Più profondità sui dischi',
          pt: 'Mais profundidade nos discos',
          zh: '磁盘功能深化',
          ja: 'ディスク機能の拡充',
          ko: '디스크 기능 심화',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: temperatura de todos los discos (hwmon NVMe, drivetemp SATA o la caché SMART con su edad), último y próximo TRIM (fstrim.timer) y TRIM continuo (discard), y la última autoprueba SMART guardada. Falta: ver abajo',
            en: 'Status: PARTIAL — done: temperature of every disk (NVMe hwmon, SATA drivetemp or the SMART cache with its age), last and next TRIM (fstrim.timer) and continuous TRIM (discard), and the last saved SMART self-test. Missing: see below',
            fr: 'État : PARTIEL — fait : température de chaque disque (hwmon NVMe, drivetemp SATA ou le cache SMART avec son âge), dernier et prochain TRIM (fstrim.timer) et TRIM continu (discard), et le dernier autotest SMART enregistré. Manque : voir ci-dessous',
            it: 'Stato: PARZIALE — fatto: temperatura di ogni disco (hwmon NVMe, drivetemp SATA o la cache SMART con la sua età), ultimo e prossimo TRIM (fstrim.timer) e TRIM continuo (discard), e l’ultimo autotest SMART salvato. Manca: vedi sotto',
            pt: 'Estado: PARCIAL — feito: temperatura de todos os discos (hwmon NVMe, drivetemp SATA ou a cache SMART com a sua idade), último e próximo TRIM (fstrim.timer) e TRIM contínuo (discard), e o último autoteste SMART guardado. Falta: ver abaixo',
            zh: '状态：部分完成 — 已完成：所有磁盘的温度（NVMe hwmon、SATA drivetemp 或带时效的 SMART 缓存）、上次与下次 TRIM（fstrim.timer）和连续 TRIM（discard），以及已保存的最近一次 SMART 自检。待完成：见下文',
            ja: '状態：一部完了 — 済み：全ディスクの温度（NVMe hwmon、SATA drivetemp、または経過時間付き SMART キャッシュ）、前回と次回の TRIM（fstrim.timer）と連続 TRIM（discard）、保存済みの最新 SMART セルフテスト。未完：下記参照',
            ko: '상태: 부분 완료 — 완료: 모든 디스크 온도(NVMe hwmon, SATA drivetemp 또는 경과 시간이 표시된 SMART 캐시), 마지막·다음 TRIM(fstrim.timer)과 연속 TRIM(discard), 저장된 최근 SMART 자체 검사. 남은 것: 아래 참조',
          },
          {
            es: 'Vista de uso de espacio bajo demanda y de solo lectura (treemap tipo WizTree con navegación por carpetas, archivos más grandes y totales por extensión) desde el panel de Discos; el análisis corre en otro proceso.',
            en: 'On-demand, read-only disk space view (WizTree-like treemap with folder drill-down, largest files and per-extension totals) from the Disks panel; the scan runs in a separate process.',
            fr: 'Vue de l’espace disque à la demande et en lecture seule (treemap façon WizTree avec navigation par dossier, plus gros fichiers et totaux par extension) depuis le panneau Disques ; l’analyse tourne dans un processus séparé.',
            it: 'Vista dello spazio su disco su richiesta e in sola lettura (treemap stile WizTree con navigazione per cartelle, file più grandi e totali per estensione) dal pannello Dischi; l’analisi gira in un processo separato.',
            pt: 'Vista de uso de espaço a pedido e só de leitura (treemap estilo WizTree com navegação por pastas, maiores ficheiros e totais por extensão) a partir do painel Discos; a análise corre noutro processo.',
            zh: '从磁盘面板按需打开的只读磁盘空间视图（WizTree 式矩形树图，可逐级进入文件夹，含最大文件与按扩展名统计），扫描在独立进程中运行。',
            ja: 'ディスクパネルから開くオンデマンド・読み取り専用の容量ビュー（WizTree 風ツリーマップ、フォルダーの掘り下げ、最大ファイル、拡張子別合計）。スキャンは別プロセスで実行。',
            ko: '디스크 패널에서 여는 온디맨드·읽기 전용 공간 사용량 보기(WizTree식 트리맵, 폴더 탐색, 가장 큰 파일, 확장자별 합계). 분석은 별도 프로세스에서 실행.',
          },
          {
            es: 'Hecho (sin publicar): «Mostrar en la carpeta» desde el treemap, historial de temperatura por disco (vista de 24 h) y avisos de falla predictiva con la caché SMART (bloques de reserva, desgaste, sectores reasignados, pendientes o ilegibles). Falta: iniciar autotests SMART desde la app (necesita una nueva acción root)',
            en: 'Done (unreleased): "Show in folder" from the treemap, per-disk temperature history (24 h view) and predictive-failure alerts from the cached SMART (spare blocks, wear, reallocated, pending or unreadable sectors). Missing: starting SMART self-tests from the app (needs a new root action)',
            fr: 'Fait (non publié) : « Afficher dans le dossier » depuis le treemap, historique de température par disque (vue 24 h) et alertes de défaillance prédictive à partir du cache SMART (blocs de réserve, usure, secteurs réalloués, en attente ou illisibles). Manque : lancer des auto-tests SMART depuis l’app (nouvelle action root)',
            it: 'Fatto (non pubblicato): «Mostra nella cartella» dal treemap, storico della temperatura per disco (vista 24 h) e avvisi di guasto predittivo dalla cache SMART (blocchi di riserva, usura, settori riallocati, in attesa o illeggibili). Manca: avviare self-test SMART dall’app (serve una nuova azione root)',
            pt: 'Feito (não publicado): «Mostrar na pasta» a partir do treemap, histórico de temperatura por disco (vista de 24 h) e alertas de falha preditiva a partir da cache SMART (blocos de reserva, desgaste, setores realocados, pendentes ou ilegíveis). Falta: iniciar autotestes SMART na app (precisa de uma nova ação root)',
            zh: '已完成（未发布）：从矩形树图“在文件夹中显示”、每块磁盘的温度历史（24 小时视图），以及基于 SMART 缓存的预测性故障告警（备用块、磨损、重新分配、待处理或不可读扇区）。待完成：在应用中启动 SMART 自检（需要新的 root 操作）',
            ja: '済み（未リリース）：ツリーマップから「フォルダーで表示」、ディスクごとの温度履歴（24 時間ビュー）、SMART キャッシュによる故障予兆アラート（予備ブロック、摩耗、代替処理済み・保留中・読めないセクター）。未完：アプリからの SMART セルフテスト開始（新しい root 操作が必要）',
            ko: '완료(미출시): 트리맵에서 「폴더에서 보기」, 디스크별 온도 기록(24시간 보기), SMART 캐시 기반 고장 예측 알림(예비 블록, 마모, 재할당·대기·읽을 수 없는 섹터). 남은 것: 앱에서 SMART 자체 테스트 시작(새 root 작업 필요)',
          },
        ],
      },
      {
        title: {
          es: 'Procedencia del equipo y horas de uso',
          en: 'System provenance and usage hours',
          fr: 'Provenance du système et heures d\'usage',
          it: 'Provenienza del sistema e ore d\'uso',
          pt: 'Procedência do equipamento e horas de uso',
          zh: '系统来源与使用时长',
          ja: 'システム由来と使用時間',
          ko: '시스템 출처 및 사용 시간',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: vista «Mi sistema» (app: Sistema → Mi sistema; TUI: s) con fabricante/modelo/BIOS, instalación estimada, horas y ciclos de disco, batería y horas de CPU/GPU marcadas como no expuestas, cada dato con fuente y confianza. Falta: contadores de ventiladores, periféricos, números de serie (root) e informe exportable',
            en: 'Status: PARTIAL — done: "My system" view (app: System → My system; TUI: s) with manufacturer/model/BIOS, install estimate, disk hours and cycles, battery, and CPU/GPU hours marked as not exposed, every value with source and confidence. Missing: fan counters, peripherals, serial numbers (root) and an exportable report',
            fr: 'État : PARTIEL — fait : vue « Mon système » (app : Système → Mon système ; TUI : s) avec fabricant/modèle/BIOS, installation estimée, heures et cycles des disques, batterie, et heures CPU/GPU indiquées comme non exposées, chaque valeur avec source et fiabilité. Manque : compteurs des ventilateurs, périphériques, numéros de série (root) et rapport exportable',
            it: 'Stato: PARZIALE — fatto: vista «Il mio sistema» (app: Sistema → Il mio sistema; TUI: s) con produttore/modello/BIOS, installazione stimata, ore e cicli dei dischi, batteria e ore CPU/GPU segnate come non esposte, ogni valore con fonte e affidabilità. Manca: contatori delle ventole, periferiche, numeri di serie (root) e report esportabile',
            pt: 'Estado: PARCIAL — feito: vista «O meu sistema» (app: Sistema → O meu sistema; TUI: s) com fabricante/modelo/BIOS, instalação estimada, horas e ciclos dos discos, bateria e horas de CPU/GPU marcadas como não expostas, cada valor com fonte e confiança. Falta: contadores das ventoinhas, periféricos, números de série (root) e relatório exportável',
            zh: '状态：部分完成 — 已完成：“我的系统”视图（应用：系统 → 我的系统；TUI：s），包含制造商/型号/BIOS、估计安装时间、磁盘时长与次数、电池，以及标为未公开的 CPU/GPU 时长，每项都有来源和可信度。待完成：风扇计数、外设、序列号（root）和可导出报告',
            ja: '状態：一部完了 — 済み：「マイシステム」ビュー（アプリ：システム → マイシステム、TUI：s）。メーカー/モデル/BIOS、推定インストール日、ディスクの時間と回数、バッテリー、非公開と明示した CPU/GPU 時間を、取得元と信頼度付きで表示。未完：ファンのカウンター、周辺機器、シリアル番号（root）、エクスポート可能なレポート',
            ko: '상태: 부분 완료 — 완료: "내 시스템" 보기(앱: 시스템 → 내 시스템, TUI: s)로 제조사/모델/BIOS, 추정 설치일, 디스크 시간과 횟수, 배터리, 노출되지 않음으로 표시한 CPU/GPU 시간을 출처와 신뢰도와 함께 표시. 남음: 팬 카운터, 주변기기, 일련번호(root), 내보내기 보고서',
          },
          {
            es: 'Nueva vista "Info de mi sistema": modelo, BIOS/DMI, discos, batería, GPU, ventiladores y periféricos en un informe claro',
            en: 'New "My System Info" view: model, BIOS/DMI, disks, battery, GPU, fans and peripherals in one clear report',
            fr: 'Nouvelle vue « Infos de mon système » : modèle, BIOS/DMI, disques, batterie, GPU, ventilateurs et périphériques dans un rapport clair',
            it: 'Nuova vista "Info del mio sistema": modello, BIOS/DMI, dischi, batteria, GPU, ventole e periferiche in un report chiaro',
            pt: 'Nova vista "Info do meu sistema": modelo, BIOS/DMI, discos, bateria, GPU, ventoinhas e periféricos num relatório claro',
            zh: '新的“我的系统信息”视图：型号、BIOS/DMI、磁盘、电池、GPU、风扇和外设集中成清晰报告',
            ja: '新しい「マイシステム情報」ビュー：モデル、BIOS/DMI、ディスク、バッテリー、GPU、ファン、周辺機器を明確なレポートに統合',
            ko: '새 "내 시스템 정보" 보기: 모델, BIOS/DMI, 디스크, 배터리, GPU, 팬, 주변기기를 명확한 보고서로 표시',
          },
          {
            es: 'Señales de uso: horas encendido de SSD/NVMe por SMART, ciclos y desgaste de batería, fecha/modelo de BIOS y contadores que firmware, drivers o kernel expongan para CPU/GPU/fans',
            en: 'Usage signals: SSD/NVMe power-on hours via SMART, battery cycles and wear, BIOS date/model, and counters exposed by firmware, drivers or the kernel for CPU/GPU/fans',
            fr: 'Signaux d\'usage : heures de fonctionnement SSD/NVMe via SMART, cycles et usure batterie, date/modèle BIOS et compteurs exposés par firmware, pilotes ou noyau pour CPU/GPU/ventilos',
            it: 'Segnali d\'uso: ore di accensione SSD/NVMe via SMART, cicli e usura batteria, data/modello BIOS e contatori esposti da firmware, driver o kernel per CPU/GPU/ventole',
            pt: 'Sinais de uso: horas ligado de SSD/NVMe via SMART, ciclos e desgaste da bateria, data/modelo da BIOS e contadores expostos por firmware, drivers ou kernel para CPU/GPU/ventoinhas',
            zh: '使用信号：通过 SMART 读取 SSD/NVMe 通电小时、电池循环与损耗、BIOS 日期/型号，以及固件、驱动或内核暴露的 CPU/GPU/风扇计数器',
            ja: '使用シグナル：SMART による SSD/NVMe 通電時間、バッテリーサイクルと劣化、BIOS 日付/モデル、ファームウェア・ドライバー・カーネルが公開する CPU/GPU/ファンのカウンター',
            ko: '사용 신호: SMART 기반 SSD/NVMe 전원 켜짐 시간, 배터리 사이클과 마모, BIOS 날짜/모델, 펌웨어/드라이버/커널이 공개하는 CPU/GPU/팬 카운터',
          },
          {
            es: 'Anti-scam honesto: cada dato muestra fuente y confianza ("reportado por hardware", "estimado por kernel" o "no expuesto") para detectar equipos vendidos como nuevos sin inventar horas donde no existen',
            en: 'Honest anti-scam report: every value shows source and confidence ("hardware-reported", "kernel-estimated" or "not exposed") to flag machines sold as new without inventing hours where none exist',
            fr: 'Rapport anti-arnaque honnête : chaque valeur affiche source et confiance (« rapporté par le matériel », « estimé par le noyau » ou « non exposé ») pour signaler les machines vendues neuves sans inventer d\'heures',
            it: 'Report anti-truffa onesto: ogni valore mostra fonte e affidabilità ("riportato dall\'hardware", "stimato dal kernel" o "non esposto") per segnalare macchine vendute come nuove senza inventare ore',
            pt: 'Relatório anti-golpe honesto: cada valor mostra fonte e confiança ("reportado pelo hardware", "estimado pelo kernel" ou "não exposto") para sinalizar máquinas vendidas como novas sem inventar horas',
            zh: '诚实的防骗报告：每个数值都显示来源和可信度（“硬件报告”、“内核估算”或“未暴露”），帮助标记被当作新机出售的可疑设备，但不凭空编造小时数',
            ja: '誠実な詐欺対策レポート：各値に出典と信頼度（「ハードウェア報告」「カーネル推定」「非公開」）を表示し、新品として売られた疑わしい機体を示すが、存在しない使用時間は捏造しない',
            ko: '정직한 사기 방지 보고서: 모든 값에 출처와 신뢰도("하드웨어 보고", "커널 추정", "노출 안 됨")를 표시해 새 제품으로 판매된 의심 장비를 찾되 없는 시간을 꾸며내지 않음',
          },
        ],
      },
      {
        title: {
          es: 'Gestor de drivers',
          en: 'Driver manager',
          fr: 'Gestionnaire de pilotes',
          it: 'Gestore driver',
          pt: 'Gestor de drivers',
          zh: '驱动管理器',
          ja: 'ドライバーマネージャー',
          ko: '드라이버 관리자',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: inventario de solo lectura (kernel, GPU con módulo NVIDIA vs librería y Mesa, Wi-Fi/Bluetooth/Ethernet con firmware de Wi-Fi, todos los dispositivos PCI, piezas ASUS), familia de la distro y la orden para copiar (la app no la ejecuta); modal SISTEMA > DRIVERS y vista d en la TUI. Falta: comprobar la última versión (requiere red), avisos de firmware faltante (root) y actualizaciones guiadas con recuperación',
            en: 'Status: PARTIAL — done: read-only inventory (kernel, GPU with NVIDIA module vs library and Mesa, Wi-Fi/Bluetooth/Ethernet with Wi-Fi firmware, every PCI device, ASUS pieces), distro family and the command to copy (the app never runs it); SYSTEM > DRIVERS modal and TUI view d. Missing: latest-version checks (need network), missing-firmware messages (root) and guided updates with a recovery path',
            fr: 'État : PARTIEL — fait : inventaire en lecture seule (noyau, GPU avec module NVIDIA vs bibliothèque et Mesa, Wi-Fi/Bluetooth/Ethernet avec micrologiciel Wi-Fi, tous les périphériques PCI, éléments ASUS), famille de la distribution et la commande à copier (l’app ne l’exécute pas) ; modal SYSTÈME > PILOTES et vue d dans la TUI. Manque : vérifier la dernière version (réseau requis), messages de micrologiciel manquant (root) et mises à jour guidées avec récupération',
            it: 'Stato: PARZIALE — fatto: inventario in sola lettura (kernel, GPU con modulo NVIDIA vs libreria e Mesa, Wi-Fi/Bluetooth/Ethernet con firmware Wi-Fi, tutti i dispositivi PCI, componenti ASUS), famiglia della distribuzione e il comando da copiare (l’app non lo esegue); modale SISTEMA > DRIVER e vista d nella TUI. Manca: controllo dell’ultima versione (serve la rete), messaggi di firmware mancante (root) e aggiornamenti guidati con ripristino',
            pt: 'Estado: PARCIAL — feito: inventário só de leitura (kernel, GPU com módulo NVIDIA vs biblioteca e Mesa, Wi-Fi/Bluetooth/Ethernet com firmware de Wi-Fi, todos os dispositivos PCI, peças ASUS), família da distribuição e o comando para copiar (a app não o executa); modal SISTEMA > DRIVERS e vista d na TUI. Falta: verificar a última versão (requer rede), mensagens de firmware em falta (root) e atualizações guiadas com recuperação',
            zh: '状态：部分完成 — 已完成：只读清单（内核、GPU 的 NVIDIA 模块与用户库及 Mesa、Wi-Fi/蓝牙/以太网及 Wi-Fi 固件、所有 PCI 设备、ASUS 组件），识别发行版家族并给出可复制的命令（应用不会执行）；系统 > 驱动 弹窗和 TUI 的 d 视图。待完成：检查最新版本（需要联网）、缺失固件提示（需要 root）以及带恢复路径的引导式更新',
            ja: '状態：一部完了 — 済み：読み取り専用の一覧（カーネル、NVIDIA モジュールとライブラリ・Mesa を含む GPU、Wi-Fi ファームウェア付きの Wi-Fi/Bluetooth/イーサネット、全 PCI デバイス、ASUS の構成要素）、ディストリの系統判定とコピー用コマンド（アプリは実行しない）；システム > ドライバー のモーダルと TUI の d ビュー。未完：最新版の確認（ネットワークが必要）、ファームウェア欠落メッセージ（root）、復旧手段付きのガイド付き更新',
            ko: '상태: 부분 완료 — 완료: 읽기 전용 목록(커널, NVIDIA 모듈 대 라이브러리와 Mesa를 포함한 GPU, Wi-Fi 펌웨어를 포함한 Wi-Fi/블루투스/이더넷, 모든 PCI 장치, ASUS 구성 요소), 배포판 계열 감지와 복사용 명령(앱은 실행하지 않음); 시스템 > 드라이버 모달과 TUI의 d 보기. 남음: 최신 버전 확인(네트워크 필요), 펌웨어 누락 메시지(root), 복구 경로가 있는 안내식 업데이트',
          },
          {
            es: 'Ver qué drivers hay (GPU/Wi-Fi/chipset) y sus versiones, marcar los desactualizados y ofrecer actualización segura (NVIDIA/Mesa/firmware) vía el gestor de paquetes — inventario de solo lectura primero, con ruta de recuperación',
            en: 'See installed drivers (GPU/Wi-Fi/chipset) and versions, flag outdated ones and offer safe updates (NVIDIA/Mesa/firmware) via the package manager — read-only inventory first, with a recovery path',
            fr: 'Voir les pilotes installés (GPU/Wi-Fi/chipset) et leurs versions, signaler les obsolètes et proposer des mises à jour sûres (NVIDIA/Mesa/firmware) via le gestionnaire de paquets — inventaire en lecture seule d\'abord, avec voie de récupération',
            it: 'Vedere i driver installati (GPU/Wi-Fi/chipset) e le versioni, segnalare quelli obsoleti e offrire aggiornamenti sicuri (NVIDIA/Mesa/firmware) tramite il gestore pacchetti — prima inventario in sola lettura, con percorso di recupero',
            pt: 'Ver os drivers instalados (GPU/Wi-Fi/chipset) e versões, assinalar os desatualizados e oferecer atualizações seguras (NVIDIA/Mesa/firmware) via gestor de pacotes — inventário só-leitura primeiro, com via de recuperação',
            zh: '查看已安装的驱动（GPU/Wi-Fi/芯片组）及版本，标记过时项并通过包管理器提供安全更新（NVIDIA/Mesa/固件）——先只读清单，带恢复路径',
            ja: 'インストール済みドライバー（GPU/Wi-Fi/チップセット）とバージョンを表示し、古いものを警告、パッケージマネージャー経由で安全に更新（NVIDIA/Mesa/ファームウェア）— まず読み取り専用の一覧、復旧手段付き',
            ko: '설치된 드라이버(GPU/Wi-Fi/칩셋)와 버전 확인, 오래된 항목 표시, 패키지 관리자를 통한 안전한 업데이트(NVIDIA/Mesa/펌웨어) 제공 — 먼저 읽기 전용 목록, 복구 경로 포함',
          },
        ],
      },
      {
        title: {
          es: 'Diseño inteligente que aprovecha el espacio',
          en: 'Smarter, space-aware layout',
          fr: 'Disposition intelligente qui exploite l\'espace',
          it: 'Layout intelligente che sfrutta lo spazio',
          pt: 'Layout inteligente que aproveita o espaço',
          zh: '善用空间的智能布局',
          ja: 'スペースを活かすスマートなレイアウト',
          ko: '공간을 활용하는 스마트 레이아웃',
        },
        points: [
          {
            es: 'Estado: PENDIENTE — se probó una rejilla de pistas iguales y se quitó, porque partía los paneles largos (Historial ancho, Iluminación abajo, ventiladores y Sistema grandes) en cajitas; el tablero vuelve a sus dos columnas. Falta: rellenar huecos sin perder las dos columnas',
            en: 'Status: PENDING — a grid of equal tracks was tried and removed, because it split the long panels (wide History, Lighting at the bottom, big fans and System) into small boxes; the dashboard is back to its two columns. Missing: filling gaps without losing the two columns',
            fr: 'État : EN ATTENTE — une grille de pistes égales a été essayée puis retirée, car elle découpait les longs panneaux (Historique large, Éclairage en bas, grands ventilateurs et Système) en petites cases ; le tableau de bord revient à ses deux colonnes. Manque : combler les trous sans perdre les deux colonnes',
            it: 'Stato: IN ATTESA — è stata provata una griglia di colonne uguali e poi rimossa, perché spezzava i pannelli lunghi (Cronologia larga, Illuminazione in basso, ventole e Sistema grandi) in riquadri piccoli; il cruscotto torna alle sue due colonne. Manca: riempire i buchi senza perdere le due colonne',
            pt: 'Estado: PENDENTE — foi testada uma grelha de colunas iguais e retirada, porque partia os painéis longos (Histórico largo, Iluminação em baixo, ventoinhas e Sistema grandes) em caixinhas; o painel volta às suas duas colunas. Falta: preencher buracos sem perder as duas colunas',
            zh: '状态：待定 — 曾尝试等宽列网格，后已移除，因为它把长面板（宽的历史、底部的灯效、大的风扇和系统）切成了小方块；仪表板恢复为两列。待完成：在保留两列的前提下填补空隙',
            ja: '状態：保留 — 等幅トラックのグリッドを試しましたが、長いパネル（幅広の履歴、下のライティング、大きなファンとシステム）を小さな箱に分けてしまうため取り除きました。ダッシュボードは 2 列に戻りました。未完：2 列のまま隙間を埋めること',
            ko: '상태: 보류 — 같은 폭의 트랙 그리드를 시도했다가 제거했습니다. 긴 패널(넓은 기록, 아래쪽 조명, 큰 팬과 시스템)을 작은 상자로 나눴기 때문입니다. 대시보드는 두 열로 돌아왔습니다. 남음: 두 열을 유지한 채 빈틈 채우기',
          },
          {
            es: 'Rellenar automáticamente los huecos (p. ej. el espacio que deja Iluminación cuando es corto), tarjetas más densas en ventanas pequeñas y un orden por defecto limpio sin grandes zonas vacías',
            en: 'Auto-fill empty areas (e.g. the gap the Lighting block leaves when short), denser cards on small windows and a clean default arrangement with no large dead space',
            fr: 'Remplir automatiquement les zones vides (p. ex. l\'espace laissé par Éclairage quand il est court), des cartes plus denses sur petites fenêtres et un agencement par défaut net sans grandes zones mortes',
            it: 'Riempire automaticamente le aree vuote (es. lo spazio lasciato da Illuminazione quando è corto), schede più dense su finestre piccole e una disposizione predefinita pulita senza grandi spazi morti',
            pt: 'Preencher automaticamente as áreas vazias (ex. o espaço que a Iluminação deixa quando é curta), cartões mais densos em janelas pequenas e um arranjo padrão limpo sem grandes zonas mortas',
            zh: '自动填充空白区域（例如灯效块较短时留下的空隙），小窗口下更紧凑的卡片，以及没有大片空白的整洁默认布局',
            ja: '空き領域を自動で埋める（例: ライティングが短いときの隙間）、小さいウィンドウでは密なカード、大きな余白のない整然とした既定配置',
            ko: '빈 영역 자동 채우기(예: 조명 블록이 짧을 때 생기는 공백), 작은 창에서 더 조밀한 카드, 큰 빈 공간 없는 깔끔한 기본 배치',
          },
        ],
      },
      {
        title: {
          es: 'RGB completo',
          en: 'Full RGB',
          fr: 'RGB complet',
          it: 'RGB completo',
          pt: 'RGB completo',
          zh: '完整 RGB',
          ja: 'フル RGB',
          ko: '완전한 RGB',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: modo música por zonas (bandas FFT graves a la izquierda, agudos a la derecha, una zona por escritura a la cadencia de siempre), opción arcoíris y sensibilidad, con vista previa de zonas. Solo si asusd anuncia Key1..Key4 y asusctl acepta --zone; si no, una zona. Falta: probarlo en un teclado real de 4 zonas, teclados por tecla, puente OpenRGB para periféricos no-ASUS y AniMe Matrix',
            en: 'Status: PARTIAL — done: music mode by zones (FFT bands, bass left to treble right, one zone per write at the same cadence as before), a rainbow option and sensitivity, with a zone preview. Only when asusd reports Key1..Key4 and asusctl accepts --zone; otherwise one zone. Missing: a test on a real 4-zone keyboard, per-key keyboards, OpenRGB bridge for non-ASUS peripherals and AniMe Matrix',
            fr: 'État : PARTIEL — fait : mode musique par zones (bandes FFT, graves à gauche, aigus à droite, une zone par écriture à la cadence habituelle), option arc-en-ciel et sensibilité, avec aperçu des zones. Seulement si asusd annonce Key1..Key4 et qu\'asusctl accepte --zone ; sinon une zone. Manque : test sur un vrai clavier 4 zones, claviers par touche, pont OpenRGB pour périphériques non-ASUS et AniMe Matrix',
            it: 'Stato: PARZIALE — fatto: modalità musica per zone (bande FFT, bassi a sinistra, acuti a destra, una zona per scrittura alla cadenza di sempre), opzione arcobaleno e sensibilità, con anteprima delle zone. Solo se asusd annuncia Key1..Key4 e asusctl accetta --zone; altrimenti una zona. Manca: test su una vera tastiera a 4 zone, tastiere per tasto, ponte OpenRGB per periferiche non-ASUS e AniMe Matrix',
            pt: 'Estado: PARCIAL — feito: modo música por zonas (bandas FFT, graves à esquerda, agudos à direita, uma zona por escrita na cadência de sempre), opção arco-íris e sensibilidade, com pré-visualização das zonas. Só se o asusd anunciar Key1..Key4 e o asusctl aceitar --zone; senão uma zona. Falta: teste num teclado real de 4 zonas, teclados por tecla, ponte OpenRGB para periféricos não-ASUS e AniMe Matrix',
            zh: '状态：部分完成 — 已完成：分区音乐模式（FFT 频段，低音在左、高音在右，每次写入一个分区，频率与以前相同）、彩虹选项和灵敏度，并有分区预览。仅当 asusd 报告 Key1..Key4 且 asusctl 接受 --zone 时启用，否则为单一区域。待完成：在真实 4 区键盘上测试、逐键键盘、面向非 ASUS 外设的 OpenRGB 桥接、AniMe Matrix',
            ja: '状態：一部完了 — 済み：ゾーン別ミュージックモード（FFT 帯域、低音は左・高音は右、書き込みごとに 1 ゾーンで従来と同じ頻度）、レインボーと感度の設定、ゾーンのプレビュー。asusd が Key1..Key4 を報告し asusctl が --zone を受け付ける場合のみ。それ以外は単一ゾーン。未完：実機の 4 ゾーンキーボードでの検証、キー単位キーボード、非 ASUS 周辺機器向け OpenRGB ブリッジ、AniMe Matrix',
            ko: '상태: 부분 완료 — 완료: 구역별 뮤직 모드(FFT 대역, 저음 왼쪽·고음 오른쪽, 쓰기마다 한 구역씩 기존과 같은 빈도), 무지개 옵션과 감도, 구역 미리보기. asusd가 Key1..Key4를 보고하고 asusctl이 --zone을 받을 때만 사용, 아니면 단일 구역. 남음: 실제 4구역 키보드 테스트, 키별 키보드, 비 ASUS 주변기기용 OpenRGB 브리지, AniMe Matrix',
          },
          {
            es: 'Redragon BLOQUEADO hasta captura USB (Sinowealth, riesgo de ladrillazo): nunca enviar comandos a ciegas',
            en: 'Redragon BLOCKED until USB capture (Sinowealth, brick risk): never send blind commands',
            fr: 'Redragon BLOQUÉ jusqu\'à capture USB (Sinowealth, risque de brique) : jamais de commandes à l\'aveugle',
            it: 'Redragon BLOCCATO fino alla cattura USB (Sinowealth, rischio brick): mai comandi alla cieca',
            pt: 'Redragon BLOQUEADO até captura USB (Sinowealth, risco de brick): nunca enviar comandos às cegas',
            zh: 'Redragon 在完成 USB 抓包前封锁（Sinowealth，有变砖风险）：绝不盲发指令',
            ja: 'Redragon は USB キャプチャまで封鎖（Sinowealth、文鎮化リスク）：盲目的にコマンドを送らない',
            ko: 'Redragon은 USB 캡처 전까지 차단(Sinowealth, 벽돌화 위험): 절대 맹목적 명령 금지',
          },
        ],
      },
    ],
  },
  {
    phase: {
      es: 'P3 · ECOSISTEMA — comunidad y largo plazo',
      en: 'P3 · ECOSYSTEM — community and long term',
      fr: 'P3 · ÉCOSYSTÈME — communauté et long terme',
      it: 'P3 · ECOSISTEMA — community e lungo termine',
      pt: 'P3 · ECOSSISTEMA — comunidade e longo prazo',
      zh: 'P3 · 生态 — 社区与长期',
      ja: 'P3 · エコシステム — コミュニティと長期',
      ko: 'P3 · 생태계 — 커뮤니티와 장기',
    },
    note: {
      es: 'Lo siguiente. Lo grande, ya con la comunidad: historial, perfiles compartidos y más OEMs.',
      en: 'Next up. The big stuff, with the community: history, shared profiles and more OEMs.',
      fr: 'La suite. Le grand œuvre, avec la communauté : historique, profils partagés et plus d\'OEM.',
      it: 'Il prossimo passo. Le cose grandi, con la community: cronologia, profili condivisi e più OEM.',
      pt: 'O próximo passo. O grande, com a comunidade: histórico, perfis compartilhados e mais OEMs.',
      zh: '下一步。更大的目标，携手社区：历史、共享配置和更多 OEM。',
      ja: '次はここ。大きな構想をコミュニティと: 履歴、共有プロファイル、より多くの OEM。',
      ko: '다음 단계. 큰 그림을 커뮤니티와 함께: 기록, 공유 프로필, 더 많은 OEM.',
    },
    items: [
      {
        title: {
          es: 'Historial persistente + panel térmico',
          en: 'Persistent history + thermal panel',
          fr: 'Historique persistant + panneau thermique',
          it: 'Cronologia persistente + pannello termico',
          pt: 'Histórico persistente + painel térmico',
          zh: '持久化历史 + 热力面板',
          ja: '永続履歴 + サーマルパネル',
          ko: '영구 기록 + 열 패널',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: una fila por minuto en SQLite (un solo escritor, 30 días por defecto), ventana «Largo plazo» en la app (24 h / 7 d / 30 d, exportar CSV, activar y retención) y vista de 24 h en la TUI (l). Falta: exportador Prometheus/Grafana',
            en: 'Status: PARTIAL — done: one row per minute in SQLite (single writer, 30 days by default), a "Long-term" window in the app (24 h / 7 d / 30 d, CSV export, on/off and retention) and a 24 h view in the TUI (l). Missing: Prometheus/Grafana exporter',
            fr: 'État : PARTIEL — fait : une ligne par minute dans SQLite (un seul écrivain, 30 jours par défaut), fenêtre « Long terme » dans l’app (24 h / 7 j / 30 j, export CSV, activation et rétention) et vue 24 h dans la TUI (l). Manque : exportateur Prometheus/Grafana',
            it: 'Stato: PARZIALE — fatto: una riga al minuto in SQLite (un solo scrittore, 30 giorni predefiniti), finestra «Lungo termine» nell’app (24 h / 7 g / 30 g, export CSV, attivazione e conservazione) e vista 24 h nella TUI (l). Manca: esportatore Prometheus/Grafana',
            pt: 'Estado: PARCIAL — feito: uma linha por minuto em SQLite (um só escritor, 30 dias por omissão), janela «Longo prazo» na app (24 h / 7 d / 30 d, exportar CSV, ativar e retenção) e vista de 24 h na TUI (l). Falta: exportador Prometheus/Grafana',
            zh: '状态：部分完成 — 已完成：SQLite 每分钟一行（单一写入者，默认 30 天）、应用中的“长期”窗口（24 小时 / 7 天 / 30 天、导出 CSV、开关和保留期）以及 TUI 中的 24 小时视图（l）。待完成：Prometheus/Grafana 导出器',
            ja: '状態：一部完了 — 済み：SQLite に 1 分ごとに 1 行（書き込みは 1 プロセスのみ、既定 30 日）、アプリの「長期」ウィンドウ（24 時間 / 7 日 / 30 日、CSV エクスポート、オン/オフと保持期間）、TUI の 24 時間ビュー（l）。未完：Prometheus/Grafana エクスポーター',
            ko: '상태: 부분 완료 — 완료: SQLite에 1분마다 한 줄(단일 기록 프로세스, 기본 30일), 앱의 "장기" 창(24시간 / 7일 / 30일, CSV 내보내기, 켜기/끄기와 보관 기간), TUI의 24시간 보기(l). 남은 작업: Prometheus/Grafana 익스포터',
          },
        ],
      },
      {
        title: {
          es: 'Perfiles de dispositivo crowdsourced',
          en: 'Crowdsourced device profiles',
          fr: 'Profils d\'appareils participatifs',
          it: 'Profili dispositivo crowdsourced',
          pt: 'Perfis de dispositivo crowdsourced',
          zh: '众包设备配置',
          ja: 'クラウドソース型デバイスプロファイル',
          ko: '크라우드소싱 기기 프로필',
        },
        points: [
          {
            es: 'device_profiles.json crowdsourced + web simple para compartir perfiles ya calibrados',
            en: 'Crowdsourced device_profiles.json + simple web to share calibrated profiles',
            fr: 'device_profiles.json participatif + web simple pour partager des profils calibrés',
            it: 'device_profiles.json crowdsourced + web semplice per condividere profili calibrati',
            pt: 'device_profiles.json crowdsourced + web simples para compartilhar perfis calibrados',
            zh: '众包 device_profiles.json + 简单网站，共享已校准的配置',
            ja: 'クラウドソース型 device_profiles.json + 校正済みプロファイルを共有する簡易 Web',
            ko: '크라우드소싱 device_profiles.json + 보정된 프로필 공유용 간단한 웹',
          },
        ],
      },
      {
        title: {
          es: 'Widget de Plasma, accesibilidad y más OEMs',
          en: 'Plasma widget, accessibility and more OEMs',
          fr: 'Widget Plasma, accessibilité et plus d\'OEM',
          it: 'Widget Plasma, accessibilità e più OEM',
          pt: 'Widget do Plasma, acessibilidade e mais OEMs',
          zh: 'Plasma 小部件、无障碍及更多 OEM',
          ja: 'Plasma ウィジェット、アクセシビリティ、より多くの OEM',
          ko: 'Plasma 위젯, 접근성, 더 많은 OEM',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: widget de Plasma 6 (packaging/plasma: temperatura y uso de CPU/GPU y el perfil, desde rog-monitor --json-summary), un pase de accesibilidad en la app (controles con nombre, diálogos etiquetados, foco atrapado en los modales, estado no solo por color) y el platform_profile genérico en solo lectura («Perfil de plataforma» en la app y la TUI cuando falta la interfaz ASUS). Falta: cambiar el perfil (requiere root y el helper privilegiado), probar el widget en una sesión real de Plasma y más OEMs (Lenovo/HP/Acer/MSI reales)',
            en: 'Status: PARTIAL — done: a Plasma 6 widget (packaging/plasma: CPU/GPU temperature and usage plus the profile, from rog-monitor --json-summary), an accessibility pass on the app (named controls, labelled dialogs, focus kept inside modals, state not shown by colour alone) and the generic platform_profile read-only ("Platform profile" in the app and the TUI when the ASUS interface is missing). Missing: changing the profile (needs root and the privileged helper), testing the widget in a real Plasma session and more OEMs (real Lenovo/HP/Acer/MSI)',
            fr: 'État : PARTIEL — fait : widget Plasma 6 (packaging/plasma : température et utilisation CPU/GPU et le profil, via rog-monitor --json-summary), une passe d’accessibilité sur l’app (contrôles nommés, dialogues étiquetés, focus gardé dans les modales, état pas seulement par la couleur) et le platform_profile générique en lecture seule (« Profil de plateforme » dans l’app et la TUI quand l’interface ASUS manque). Manque : changer le profil (exige root et l’assistant privilégié), tester le widget dans une vraie session Plasma et plus d’OEM (vrais Lenovo/HP/Acer/MSI)',
            it: 'Stato: PARZIALE — fatto: widget Plasma 6 (packaging/plasma: temperatura e utilizzo CPU/GPU e il profilo, da rog-monitor --json-summary), un passaggio di accessibilità sull’app (controlli con nome, dialoghi etichettati, focus tenuto nei modali, stato non solo a colori) e il platform_profile generico in sola lettura («Profilo piattaforma» nell’app e nella TUI quando manca l’interfaccia ASUS). Manca: cambiare il profilo (richiede root e l’helper privilegiato), provare il widget in una vera sessione Plasma e più OEM (veri Lenovo/HP/Acer/MSI)',
            pt: 'Estado: PARCIAL — feito: widget do Plasma 6 (packaging/plasma: temperatura e uso de CPU/GPU e o perfil, a partir de rog-monitor --json-summary), uma passagem de acessibilidade na app (controlos com nome, diálogos rotulados, foco mantido nos modais, estado não só pela cor) e o platform_profile genérico só de leitura («Perfil da plataforma» na app e na TUI quando falta a interface ASUS). Falta: mudar o perfil (exige root e o helper privilegiado), testar o widget numa sessão real do Plasma e mais OEMs (Lenovo/HP/Acer/MSI reais)',
            zh: '状态：部分完成 — 已完成：Plasma 6 小部件（packaging/plasma：CPU/GPU 温度与使用率及电源模式，来自 rog-monitor --json-summary）、应用的无障碍改进（控件有名称、对话框有标题、焦点保持在模态框内、状态不只靠颜色），以及只读的通用 platform_profile（缺少 ASUS 接口时在应用和 TUI 中显示为“平台配置文件”）。待完成：更改配置（需要 root 和特权助手）、在真实 Plasma 会话中测试小部件，以及更多 OEM（真实的 Lenovo/HP/Acer/MSI）',
            ja: '状態：一部完了 — 済み：Plasma 6 ウィジェット（packaging/plasma：CPU/GPU の温度と使用率、プロファイルを rog-monitor --json-summary から表示）、アプリのアクセシビリティ改善（名前付きのコントロール、ラベル付きダイアログ、モーダル内のフォーカス保持、色だけに頼らない状態表示）、読み取り専用の汎用 platform_profile（ASUS インターフェースがない場合にアプリと TUI で「プラットフォームプロファイル」として表示）。未完：プロファイルの変更（root と特権ヘルパーが必要）、実際の Plasma セッションでのウィジェット検証、より多くの OEM（実機 Lenovo/HP/Acer/MSI）',
            ko: '상태: 부분 완료 — 완료: Plasma 6 위젯(packaging/plasma: rog-monitor --json-summary로 CPU/GPU 온도와 사용률, 프로필 표시), 앱 접근성 개선(이름 있는 컨트롤, 레이블이 붙은 대화상자, 모달 안 포커스 유지, 색에만 의존하지 않는 상태 표시), 읽기 전용 범용 platform_profile(ASUS 인터페이스가 없으면 앱과 TUI에서 "플랫폼 프로필"로 표시). 남음: 프로필 변경(root와 권한 도우미 필요), 실제 Plasma 세션에서 위젯 테스트, 더 많은 OEM(실제 Lenovo/HP/Acer/MSI)',
          },
          {
            es: 'Widget de Plasma, accesibilidad, más OEMs (Legion/Omen/Predator/MSI) vía platform_profile genérico',
            en: 'Plasma widget, accessibility, more OEMs (Legion/Omen/Predator/MSI) via generic platform_profile',
            fr: 'Widget Plasma, accessibilité, plus d\'OEM (Legion/Omen/Predator/MSI) via platform_profile générique',
            it: 'Widget Plasma, accessibilità, più OEM (Legion/Omen/Predator/MSI) via platform_profile generico',
            pt: 'Widget do Plasma, acessibilidade, mais OEMs (Legion/Omen/Predator/MSI) via platform_profile genérico',
            zh: 'Plasma 小部件、无障碍、经由通用 platform_profile 支持更多 OEM（Legion/Omen/Predator/MSI）',
            ja: 'Plasma ウィジェット、アクセシビリティ、汎用 platform_profile 経由でより多くの OEM（Legion/Omen/Predator/MSI）',
            ko: '범용 platform_profile을 통한 Plasma 위젯, 접근성, 더 많은 OEM(Legion/Omen/Predator/MSI)',
          },
        ],
      },
      {
        title: {
          es: 'Soporte para macOS',
          en: 'macOS support',
          fr: 'Prise en charge de macOS',
          it: 'Supporto per macOS',
          pt: 'Suporte ao macOS',
          zh: 'macOS 支持',
          ja: 'macOS 対応',
          ko: 'macOS 지원',
        },
        points: [
          {
            es: 'Estado: PARCIAL — hecho: TUI de solo lectura en macOS (CPU total y por núcleo, RAM, swap, volúmenes, red, batería con ciclos y salud, procesos y uso de GPU, sin root) y el shell Tauri compila en macOS en CI. Falta: temperaturas, ventiladores y vatios (macOS solo los da con root vía powermetrics o el SMC), una app de escritorio para macOS probada y empaquetada, y pruebas en un Mac real',
            en: 'Status: PARTIAL — done: read-only TUI on macOS (CPU total and per core, RAM, swap, volumes, network, battery with cycles and health, processes and GPU usage, no root) and the Tauri shell compiles on macOS in CI. Missing: temperatures, fans and watts (macOS only gives them with root through powermetrics or the SMC), a tested and packaged macOS desktop app, and testing on a real Mac',
            fr: 'État : PARTIEL — fait : TUI en lecture seule sous macOS (CPU total et par cœur, RAM, swap, volumes, réseau, batterie avec cycles et santé, processus et utilisation du GPU, sans root) et le shell Tauri compile sous macOS en CI. Manque : températures, ventilateurs et watts (macOS ne les donne qu’avec root via powermetrics ou le SMC), une app de bureau macOS testée et empaquetée, et des essais sur un vrai Mac',
            it: 'Stato: PARZIALE — fatto: TUI in sola lettura su macOS (CPU totale e per core, RAM, swap, volumi, rete, batteria con cicli e salute, processi e uso della GPU, senza root) e la shell Tauri compila su macOS in CI. Manca: temperature, ventole e watt (macOS li fornisce solo con root tramite powermetrics o lo SMC), un’app desktop per macOS testata e pacchettizzata, e prove su un Mac reale',
            pt: 'Estado: PARCIAL — feito: TUI só de leitura no macOS (CPU total e por núcleo, RAM, swap, volumes, rede, bateria com ciclos e saúde, processos e uso da GPU, sem root) e o shell Tauri compila no macOS no CI. Falta: temperaturas, ventoinhas e watts (o macOS só os dá com root via powermetrics ou o SMC), uma app de desktop para macOS testada e empacotada, e testes num Mac real',
            zh: '状态：部分完成 — 已完成：macOS 上的只读 TUI（CPU 总体与每核、内存、交换、卷、网络、含循环次数和健康度的电池、进程和 GPU 使用率，无需 root），Tauri 外壳在 CI 中可于 macOS 编译。待完成：温度、风扇和功耗（macOS 只有通过 root 的 powermetrics 或 SMC 才提供）、经过测试和打包的 macOS 桌面应用，以及在真实 Mac 上测试',
            ja: '状態：一部完了 — 済み：macOS で読み取り専用の TUI（CPU 全体とコア別、RAM、スワップ、ボリューム、ネットワーク、サイクル数と健全性付きバッテリー、プロセス、GPU 使用率、root 不要）、CI で Tauri シェルが macOS 向けにビルド可能。未完：温度・ファン・電力（macOS では root の powermetrics か SMC でしか取得できない）、テスト済みでパッケージ化された macOS デスクトップアプリ、実機の Mac での検証',
            ko: '상태: 부분 완료 — 완료: macOS 읽기 전용 TUI(CPU 전체와 코어별, RAM, 스왑, 볼륨, 네트워크, 사이클·상태가 있는 배터리, 프로세스, GPU 사용률, root 불필요)와 CI에서 macOS용 Tauri 셸 빌드. 남음: 온도·팬·전력(macOS는 root 권한의 powermetrics나 SMC로만 제공), 테스트·패키징된 macOS 데스크톱 앱, 실제 Mac에서의 테스트',
          },
        ],
      },
      {
        title: {
          es: 'App de Windows',
          en: 'Windows app',
          fr: 'Application Windows',
          it: 'App per Windows',
          pt: 'App para Windows',
          zh: 'Windows 应用',
          ja: 'Windows アプリ',
          ko: 'Windows 앱',
        },
        points: [
          {
            es: 'Versión para Windows que controle el mismo equipo (poder/ventiladores/RGB/overlay) donde las apps del fabricante son pesadas o intrusivas — reutilizando el núcleo Python y la UI de escritorio, con un ayudante privilegiado nativo en vez de pkexec. Linux sigue siendo el foco; es a largo plazo',
            en: 'A Windows build to control the same machine (power/fans/RGB/overlay) where vendor apps are heavy or intrusive — reusing the Python core and the desktop UI, with a native privileged helper instead of pkexec. Linux stays the focus; long-term',
            fr: 'Une version Windows pour contrôler la même machine (alimentation/ventilateurs/RGB/overlay) là où les apps du fabricant sont lourdes ou intrusives — en réutilisant le cœur Python et l\'UI de bureau, avec un assistant privilégié natif au lieu de pkexec. Linux reste la priorité ; à long terme',
            it: 'Una build Windows per controllare la stessa macchina (alimentazione/ventole/RGB/overlay) dove le app del produttore sono pesanti o invadenti — riutilizzando il core Python e la UI desktop, con un helper privilegiato nativo invece di pkexec. Linux resta il focus; a lungo termine',
            pt: 'Uma versão Windows para controlar a mesma máquina (energia/ventoinhas/RGB/overlay) onde as apps do fabricante são pesadas ou intrusivas — reutilizando o núcleo Python e a UI de desktop, com um ajudante privilegiado nativo em vez de pkexec. Linux continua o foco; a longo prazo',
            zh: '面向 Windows 的版本，在厂商应用笨重或侵入时控制同一台设备（电源/风扇/RGB/叠加层）——复用 Python 核心与桌面 UI，用原生特权助手替代 pkexec。仍以 Linux 为重点；属长期目标',
            ja: 'メーカー製アプリが重い・侵襲的な場合に同じ PC を制御する Windows 版（電力/ファン/RGB/オーバーレイ）。Python コアとデスクトップ UI を再利用し、pkexec の代わりにネイティブの特権ヘルパーを使用。Linux が引き続き主軸で、長期的な方向性',
            ko: '제조사 앱이 무겁거나 침습적인 경우 동일한 PC를 제어하는 Windows 빌드(전원/팬/RGB/오버레이) — Python 코어와 데스크톱 UI를 재사용하고 pkexec 대신 네이티브 권한 도우미 사용. Linux가 계속 핵심이며 장기 방향',
          },
        ],
      },
    ],
  },
];

/* ============================================================
   RENDER
   ============================================================ */

function _t(key, fallback) {
  // Usa window.t si ya está implementado; sino el fallback literal
  try { const r = window.t(key); if (r !== key) return r; } catch (e) { /* noop */ }
  return fallback;
}

// _loc(v): si v es un mapa {es,en,…} devuelve el idioma activo con fallback a
// es → en → primer valor disponible. Si v es un string, lo devuelve tal cual
// (se asume que ya está en es). Así conviven campos traducidos y literales.
function _loc(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    let lang = 'es';
    try { if (window.i18n && typeof window.i18n.get === 'function') lang = window.i18n.get(); } catch (e) { /* noop */ }
    return v[lang] || v.es || v.en || v[Object.keys(v)[0]] || '';
  }
  return String(v);
}

function _escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _buildCurrentStatus() {
  const features = ROADMAP_CURRENT.features
    .map((f) => `<li>${_escHtml(_loc(f))}</li>`)
    .join('');
  return `
    <div class="roadmap-status-pill">${_escHtml(_loc(ROADMAP_CURRENT.label))}</div>
    <ul class="roadmap-current-list">${features}</ul>
  `;
}

function _buildTimelineItem(item, isDone, idx) {
  const cls = isDone ? 'done' : 'todo';
  const idPrefix = isDone ? 'rdone' : 'rtodo';
  const arrowId = `${idPrefix}-arrow-${idx}`;
  const bodyId = `${idPrefix}-body-${idx}`;

  // La celda de fecha/versión SIEMPRE se emite (aunque vacía) para que las 3
  // columnas del grid de cabecera existan en todas las filas → todos los
  // títulos arrancan en la misma x, tengan fecha o no.
  const dateText = isDone && item.date
    ? `${item.date}${item.version ? ' · ' + item.version : ''}`
    : (item.version || '');
  const dateHtml = `<span class="roadmap-item-date">${_escHtml(dateText)}</span>`;

  const pointsHtml = item.points && item.points.length
    ? `<ul>${item.points.map((p) => `<li>${_escHtml(_loc(p))}</li>`).join('')}</ul>`
    : '';

  return `
    <div class="roadmap-item ${cls}" data-rdx="${idPrefix}-${idx}">
      <div class="roadmap-item-head" role="button" tabindex="0" aria-expanded="false" aria-controls="${bodyId}">
        ${dateHtml}
        <span class="roadmap-item-title">${_escHtml(_loc(item.title))}</span>
        <span class="roadmap-item-arrow" id="${arrowId}" aria-hidden="true">▼</span>
      </div>
      <div class="roadmap-item-body" id="${bodyId}">
        ${pointsHtml}
      </div>
    </div>
  `;
}

function _buildRoadmapContent() {
  // Orden cronológico: más viejo arriba → más reciente justo encima de "POR HACER"
  const doneItems = ROADMAP_DONE;

  const doneHtml = doneItems
    .map((item, i) => _buildTimelineItem(item, true, i))
    .join('');

  // POR HACER: cada FASE es un bloque (encabezado + nota + su mini-timeline).
  // idx continuo entre fases para IDs únicos de cada ítem expandible.
  let todoIdx = 0;
  const todoHtml = ROADMAP_TODO.map((phase) => {
    const itemsHtml = (phase.items || [])
      .map((item) => _buildTimelineItem(item, false, todoIdx++))
      .join('');
    const noteHtml = phase.note
      ? `<p class="roadmap-phase-note">${_escHtml(_loc(phase.note))}</p>` : '';
    return `
      <div class="roadmap-phase">
        <div class="roadmap-phase-head">${_escHtml(_loc(phase.phase))}</div>
        ${noteHtml}
        <div class="roadmap-timeline">${itemsHtml}</div>
      </div>`;
  }).join('');

  return `
    <h3 id="roadmap-modal-title" data-i18n="roadmap.title">${_t('roadmap.title', 'Roadmap')}</h3>
    ${_buildCurrentStatus()}

    <div class="roadmap-sep" data-i18n="roadmap.done">${_t('roadmap.done', 'HECHO ▲')}</div>
    <div class="roadmap-timeline" id="roadmap-done-list">
      ${doneHtml}
    </div>

    <div class="roadmap-sep" data-i18n="roadmap.todo">${_t('roadmap.todo', 'POR HACER ▼')}</div>
    <div id="roadmap-todo-list">
      ${todoHtml}
    </div>

    <div class="roadmap-close-row">
      <button class="ghost modal-close" id="roadmap-close" data-i18n="common.close">${_t('common.close', 'Cerrar')}</button>
    </div>
  `;
}

function _fillModal() {
  const modal = document.getElementById('roadmap-modal');
  if (!modal) return;

  // Solo poner el contenido si el modal-card no existe aún
  if (!modal.querySelector('.modal-card')) {
    const card = document.createElement('div');
    card.className = 'modal-card roadmap-card';
    modal.appendChild(card);
  }

  const card = modal.querySelector('.modal-card');
  card.innerHTML = `<div class="roadmap-scroll">${_buildRoadmapContent()}</div>`;

  // Botón cerrar
  const closeBtn = card.querySelector('#roadmap-close');
  if (closeBtn) closeBtn.addEventListener('click', closeRoadmapModal);
}

function _wireExpandToggle(container) {
  if (!container) return;
  container.querySelectorAll('.roadmap-item-head').forEach((head) => {
    head.addEventListener('click', () => {
      const item = head.closest('.roadmap-item');
      if (!item) return;
      const isOpen = item.classList.toggle('open');
      head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); head.click(); }
    });
  });
}

/* ============================================================
   OPEN / CLOSE
   ============================================================ */

function openRoadmapModal() {
  const modal = document.getElementById('roadmap-modal');
  if (!modal) return;

  // ABRIR SIEMPRE PRIMERO: si rellenar lanzara una excepción, el modal igual
  // queda visible (antes, un throw en _fillModal cortaba antes de quitar
  // 'hidden' y el modal nunca aparecía — bug histórico ya corregido).
  modal.classList.remove('hidden');

  try {
    const card = modal.querySelector('.modal-card');
    if (!card || !card.querySelector('.roadmap-timeline')) {
      _fillModal();
      _wireExpandToggle(modal);
    }
  } catch (e) {
    const card = modal.querySelector('.modal-card');
    if (card) {
      card.innerHTML = '<div class="roadmap-scroll"><h3 id="roadmap-modal-title">Roadmap</h3>'
        + '<p class="sub">No se pudo cargar el contenido del roadmap.</p>'
        + '<button class="ghost modal-close" id="roadmap-close">Cerrar</button></div>';
      const c = card.querySelector('#roadmap-close');
      if (c) c.addEventListener('click', closeRoadmapModal);
    }
    console.error('[roadmap] fallo al rellenar:', e);
  }
}

function closeRoadmapModal() {
  const modal = document.getElementById('roadmap-modal');
  if (modal) modal.classList.add('hidden');
}

/* ============================================================
   INICIALIZACIÓN
   ============================================================ */

(function initRoadmap() {
  // Rellenar el modal inmediatamente para que el HTML sea válido desde el primer instante.
  // Envuelto en try/catch: si algo más abajo en este IIFE lanzara una excepción
  // (p. ej. window.i18n.register con firma distinta) no debe dejar el modal vacío
  // ni impedir que el botón de la topbar quede cableado.
  try { _fillModal(); } catch (e) { /* se reintenta en openRoadmapModal() */ }

  // Botón del topbar — listener directo + DELEGACIÓN en document como red de
  // seguridad: si por cualquier motivo el listener directo no quedó (orden de
  // carga, nodo reemplazado por el sistema i18n, etc.), la delegación lo capta.
  const btn = document.getElementById('roadmap-btn');
  if (btn) {
    btn.addEventListener('click', openRoadmapModal);
  }
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t && t.closest && t.closest('#roadmap-btn')) {
      e.preventDefault();
      openRoadmapModal();
    }
  });

  // Cerrar con clic en el overlay (fuera del modal-card)
  const modal = document.getElementById('roadmap-modal');
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeRoadmapModal();
    });
    // Cablear expanders tras llenar
    _wireExpandToggle(modal);
  }

  // Re-render si cambia el idioma
  if (window.i18n && typeof window.i18n.onChange === 'function') {
    window.i18n.onChange(() => {
      const m = document.getElementById('roadmap-modal');
      if (m) {
        const card = m.querySelector('.modal-card');
        if (card) {
          card.innerHTML = `<div class="roadmap-scroll">${_buildRoadmapContent()}</div>`;
          const closeBtn = card.querySelector('#roadmap-close');
          if (closeBtn) closeBtn.addEventListener('click', closeRoadmapModal);
          _wireExpandToggle(m);
        }
      }
    });
  }

  // Registrar traducciones propias en los 8 idiomas (formato CORE {clave:{lang}}).
  // El contenido de la timeline va por mapas {es,en,…} + _loc(); aquí solo las
  // etiquetas estáticas (cabeceras, separadores y el botón Cerrar como fallback
  // por si common.close no estuviera registrado por el core).
  if (window.i18n && typeof window.i18n.register === 'function') {
    window.i18n.register({
      'roadmap.title': {
        es: 'Roadmap', en: 'Roadmap', fr: 'Feuille de route', it: 'Roadmap',
        pt: 'Roadmap', zh: '路线图', ja: 'ロードマップ', ko: '로드맵',
      },
      'roadmap.done': {
        es: 'HECHO ▲', en: 'DONE ▲', fr: 'FAIT ▲', it: 'FATTO ▲',
        pt: 'FEITO ▲', zh: '已完成 ▲', ja: '完了 ▲', ko: '완료 ▲',
      },
      'roadmap.todo': {
        es: 'POR HACER ▼', en: 'TO DO ▼', fr: 'À FAIRE ▼', it: 'DA FARE ▼',
        pt: 'A FAZER ▼', zh: '待办 ▼', ja: '未着手 ▼', ko: '할 일 ▼',
      },
      'roadmap.current': {
        es: 'Estado actual', en: 'Current status', fr: 'État actuel', it: 'Stato attuale',
        pt: 'Estado atual', zh: '当前状态', ja: '現在の状態', ko: '현재 상태',
      },
      'common.close': {
        es: 'Cerrar', en: 'Close', fr: 'Fermer', it: 'Chiudi',
        pt: 'Fechar', zh: '关闭', ja: '閉じる', ko: '닫기',
      },
    });
  }
})();
