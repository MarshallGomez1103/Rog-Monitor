/*
 * v25 i18n dictionary: registers 8-language strings for the v25 shell,
 * summary dashboard, and credits page via window.i18n.register().
 * Classic IIFE exposing window.RogV25I18n and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

  const ENTRIES = {
    /* ---- shell groups ---- */
    'v25.group.overview':    { en: 'Overview', es: 'Vista general', fr: 'Vue d’ensemble', it: 'Panoramica', pt: 'Visão geral', zh: '概览', ja: '概要', ko: '개요' },
    'v25.group.performance': { en: 'Performance', es: 'Rendimiento', fr: 'Performances', it: 'Prestazioni', pt: 'Desempenho', zh: '性能', ja: 'パフォーマンス', ko: '성능' },
    'v25.group.network':     { en: 'Network', es: 'Red', fr: 'Réseau', it: 'Rete', pt: 'Rede', zh: '网络', ja: 'ネットワーク', ko: '네트워크' },
    'v25.group.cooling':     { en: 'Cooling & Power', es: 'Refrigeración y energía', fr: 'Refroidissement et énergie', it: 'Raffreddamento ed energia', pt: 'Arrefecimento e energia', zh: '散热与电源', ja: '冷却と電源', ko: '냉각 및 전원' },
    'v25.group.system':      { en: 'System', es: 'Sistema', fr: 'Système', it: 'Sistema', pt: 'Sistema', zh: '系统', ja: 'システム', ko: '시스템' },
    'v25.group.tools':       { en: 'Tools', es: 'Herramientas', fr: 'Outils', it: 'Strumenti', pt: 'Ferramentas', zh: '工具', ja: 'ツール', ko: '도구' },
    'v25.group.about':       { en: 'About', es: 'Acerca de', fr: 'À propos', it: 'Informazioni', pt: 'Sobre', zh: '关于', ja: '情報', ko: '정보' },

    /* ---- shell pages & subtitles ---- */
    'v25.page.sum':          { en: 'Summary', es: 'Resumen', fr: 'Résumé', it: 'Riepilogo', pt: 'Resumo', zh: '摘要', ja: 'サマリー', ko: '요약' },
    'v25.page.sum_sub':      { en: 'Overview', es: 'Vista general', fr: 'Vue d’ensemble', it: 'Panoramica', pt: 'Visão geral', zh: '概览', ja: '概要', ko: '개요' },
    'v25.page.cpu':          { en: 'CPU', es: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
    'v25.page.cpu_sub':      { en: 'Processor', es: 'Procesador', fr: 'Processeur', it: 'Processore', pt: 'Processador', zh: '处理器', ja: 'プロセッサ', ko: '프로세서' },
    'v25.page.mem':          { en: 'Memory', es: 'Memoria', fr: 'Mémoire', it: 'Memoria', pt: 'Memória', zh: '内存', ja: 'メモリ', ko: '메모리' },
    'v25.page.mem_sub':      { en: 'RAM & Swap', es: 'RAM y swap', fr: 'RAM et swap', it: 'RAM e swap', pt: 'RAM e swap', zh: 'RAM 与交换空间', ja: 'RAM とスワップ', ko: 'RAM 및 스왑' },
    'v25.page.g0':           { en: 'GPU 0', es: 'GPU 0', fr: 'GPU 0', it: 'GPU 0', pt: 'GPU 0', zh: 'GPU 0', ja: 'GPU 0', ko: 'GPU 0' },
    'v25.page.g0_sub':       { en: 'Integrated', es: 'Integrada', fr: 'Intégré', it: 'Integrata', pt: 'Integrada', zh: '集成显卡', ja: '統合型', ko: '내장형' },
    'v25.page.g1':           { en: 'GPU 1', es: 'GPU 1', fr: 'GPU 1', it: 'GPU 1', pt: 'GPU 1', zh: 'GPU 1', ja: 'GPU 1', ko: 'GPU 1' },
    'v25.page.g1_sub':       { en: 'Dedicated', es: 'Dedicada', fr: 'Dédié', it: 'Dedicata', pt: 'Dedicada', zh: '独立显卡', ja: '専用', ko: '외장형' },
    'v25.page.d0':           { en: 'Disk 0', es: 'Disco 0', fr: 'Disque 0', it: 'Disco 0', pt: 'Disco 0', zh: '磁盘 0', ja: 'ディスク 0', ko: '디스크 0' },
    'v25.page.d0_sub':       { en: 'Primary storage', es: 'Almacenamiento', fr: 'Stockage principal', it: 'Archiviazione primaria', pt: 'Armazenamento principal', zh: '主存储', ja: 'プライマリストレージ', ko: '기본 저장장치' },
    'v25.page.d1':           { en: 'Disk 1', es: 'Disco 1', fr: 'Disque 1', it: 'Disco 1', pt: 'Disco 1', zh: '磁盘 1', ja: 'ディスク 1', ko: '디스크 1' },
    'v25.page.d1_sub':       { en: 'Secondary storage', es: 'Segundo disco', fr: 'Stockage secondaire', it: 'Archiviazione secondaria', pt: 'Armazenamento secundário', zh: '次要存储', ja: 'セカンダリストレージ', ko: '보조 저장장치' },
    'v25.page.wifi':         { en: 'Wi-Fi', es: 'Wi-Fi', fr: 'Wi-Fi', it: 'Wi-Fi', pt: 'Wi-Fi', zh: 'Wi-Fi', ja: 'Wi-Fi', ko: 'Wi-Fi' },
    'v25.page.wifi_sub':     { en: 'Wireless', es: 'Inalámbrica', fr: 'Sans fil', it: 'Senza fili', pt: 'Sem fios', zh: '无线网络', ja: 'ワイヤレス', ko: '무선' },
    'v25.page.eth':          { en: 'Ethernet', es: 'Ethernet', fr: 'Ethernet', it: 'Ethernet', pt: 'Ethernet', zh: '以太网', ja: 'イーサネット', ko: '이더넷' },
    'v25.page.eth_sub':      { en: 'Wired', es: 'Cableada', fr: 'Filaire', it: 'Cablata', pt: 'Com fios', zh: '有线网络', ja: '有線', ko: '유선' },
    'v25.page.ts':           { en: 'Tailscale', es: 'Tailscale', fr: 'Tailscale', it: 'Tailscale', pt: 'Tailscale', zh: 'Tailscale', ja: 'Tailscale', ko: 'Tailscale' },
    'v25.page.ts_sub':       { en: 'Mesh VPN', es: 'Red en malla', fr: 'VPN maillé', it: 'VPN mesh', pt: 'VPN em malha', zh: '网状 VPN', ja: 'メッシュ VPN', ko: '메시 VPN' },
    'v25.page.wg':           { en: 'WireGuard', es: 'WireGuard', fr: 'WireGuard', it: 'WireGuard', pt: 'WireGuard', zh: 'WireGuard', ja: 'WireGuard', ko: 'WireGuard' },
    'v25.page.wg_sub':       { en: 'VPN tunnel', es: 'Túnel VPN', fr: 'Tunnel VPN', it: 'Tunnel VPN', pt: 'Túnel VPN', zh: 'VPN 隧道', ja: 'VPN トンネル', ko: 'VPN 터널' },
    'v25.page.fan1':         { en: 'CPU Fan', es: 'Ventilador CPU', fr: 'Ventilateur CPU', it: 'Ventola CPU', pt: 'Ventoinha CPU', zh: 'CPU 风扇', ja: 'CPU ファン', ko: 'CPU 팬' },
    'v25.page.fan2':         { en: 'GPU Fan', es: 'Ventilador GPU', fr: 'Ventilateur GPU', it: 'Ventola GPU', pt: 'Ventoinha GPU', zh: 'GPU 风扇', ja: 'GPU ファン', ko: 'GPU 팬' },
    'v25.page.fan3':         { en: 'Mid Fan', es: 'Ventilador medio', fr: 'Ventilateur central', it: 'Ventola centrale', pt: 'Ventoinha central', zh: '中间风扇', ja: '中央ファン', ko: '중앙 팬' },
    'v25.page.thermal':      { en: 'Thermal', es: 'Térmico', fr: 'Thermique', it: 'Termico', pt: 'Térmico', zh: '温度', ja: '温度', ko: '열 관리' },
    'v25.page.thermal_sub':  { en: 'Sensors', es: 'Sensores', fr: 'Capteurs', it: 'Sensori', pt: 'Sensores', zh: '传感器', ja: 'センサー', ko: '센서' },
    'v25.page.bat':          { en: 'Battery', es: 'Batería', fr: 'Batterie', it: 'Batteria', pt: 'Bateria', zh: '电池', ja: 'バッテリー', ko: '배터리' },
    'v25.page.energy':       { en: 'Power', es: 'Energía', fr: 'Énergie', it: 'Energia', pt: 'Energia', zh: '电源', ja: '電源', ko: '전원' },
    'v25.page.procs':        { en: 'Processes', es: 'Procesos', fr: 'Processus', it: 'Processi', pt: 'Processos', zh: '进程', ja: 'プロセス', ko: '프로세스' },
    'v25.page.svc':          { en: 'Startup & Services', es: 'Inicio y servicios', fr: 'Démarrage et services', it: 'Avvio e servizi', pt: 'Arranque e serviços', zh: '启动与服务', ja: 'スタートアップとサービス', ko: '시작 및 서비스' },
    'v25.page.svc_sub':      { en: 'systemd', es: 'systemd', fr: 'systemd', it: 'systemd', pt: 'systemd', zh: 'systemd', ja: 'systemd', ko: 'systemd' },
    'v25.page.info':         { en: 'System Info', es: 'Información', fr: 'Infos système', it: 'Info sistema', pt: 'Info do sistema', zh: '系统信息', ja: 'システム情報', ko: '시스템 정보' },
    'v25.page.info_sub':     { en: 'Hardware & OS', es: 'Equipo y sistema', fr: 'Matériel et OS', it: 'Hardware e OS', pt: 'Hardware e SO', zh: '硬件与系统', ja: 'ハードウェアと OS', ko: '하드웨어 및 OS' },
    'v25.page.map':          { en: 'Disk Usage', es: 'Uso del disco', fr: 'Utilisation disque', it: 'Uso disco', pt: 'Uso do disco', zh: '磁盘占用', ja: 'ディスク使用量', ko: '디스크 사용량' },
    'v25.page.map_sub':      { en: 'Folder map', es: 'Mapa de carpetas', fr: 'Carte des dossiers', it: 'Mappa cartelle', pt: 'Mapa de pastas', zh: '文件夹分布', ja: 'フォルダーマップ', ko: '폴더 맵' },
    'v25.page.light':        { en: 'Lighting', es: 'Luces', fr: 'Éclairage', it: 'Illuminazione', pt: 'Iluminação', zh: '灯光', ja: 'ライティング', ko: '조명' },
    'v25.page.light_sub':    { en: 'Aura & RGB', es: 'Aura y RGB', fr: 'Aura et RGB', it: 'Aura e RGB', pt: 'Aura e RGB', zh: 'Aura 与 RGB', ja: 'Aura と RGB', ko: 'Aura 및 RGB' },
    'v25.page.bench':        { en: 'Benchmarks', es: 'Benchmarks', fr: 'Benchmarks', it: 'Benchmark', pt: 'Benchmarks', zh: '基准测试', ja: 'ベンチマーク', ko: '벤치마크' },
    'v25.page.ev':           { en: 'Events', es: 'Eventos', fr: 'Événements', it: 'Eventi', pt: 'Eventos', zh: '事件', ja: 'イベント', ko: '이벤트' },
    'v25.page.srv':          { en: 'Servers', es: 'Servidores', fr: 'Serveurs', it: 'Server', pt: 'Servidores', zh: '服务器', ja: 'サーバー', ko: '서버' },
    'v25.page.cred_sub':     { en: 'Inspiration', es: 'Inspiración', fr: 'Inspiration', it: 'Ispirazione', pt: 'Inspiração', zh: '灵感来源', ja: 'インスピレーション', ko: '영감' },

    /* ---- shell nav & states ---- */
    'v25.nav.open_sidebar':  { en: 'Open sidebar', es: 'Abrir panel', fr: 'Ouvrir le panneau', it: 'Apri pannello', pt: 'Abrir painel', zh: '打开侧边栏', ja: 'サイドバーを開く', ko: '사이드바 열기' },
    'v25.nav.close_sidebar': { en: 'Close sidebar', es: 'Cerrar panel', fr: 'Fermer le panneau', it: 'Chiudi pannello', pt: 'Fechar painel', zh: '关闭侧边栏', ja: 'サイドバーを閉じる', ko: '사이드바 닫기' },
    'v25.nav.cycle_theme':   { en: 'Change theme', es: 'Cambiar tema', fr: 'Changer de thème', it: 'Cambia tema', pt: 'Mudar tema', zh: '切换主题', ja: 'テーマを変更', ko: '테마 변경' },
    'v25.nav.more':          { en: 'Menu', es: 'Menú', fr: 'Menu', it: 'Menu', pt: 'Menu', zh: '菜单', ja: 'メニュー', ko: '메뉴' },
    'v25.nav.sections':      { en: 'Sections', es: 'Secciones', fr: 'Sections', it: 'Sezioni', pt: 'Secções', zh: '分区', ja: 'セクション', ko: '섹션' },
    'v25.nav.devices':       { en: 'Devices', es: 'Dispositivos', fr: 'Appareils', it: 'Dispositivi', pt: 'Dispositivos', zh: '设备', ja: 'デバイス', ko: '장치' },
    'v25.nav.skip':          { en: 'Skip to content', es: 'Saltar al contenido', fr: 'Aller au contenu', it: 'Vai al contenuto', pt: 'Ir para o conteúdo', zh: '跳到正文', ja: '本文へ移動', ko: '본문으로 건너뛰기' },
    'v25.theme.neon':        { en: 'Neon', es: 'Neón', fr: 'Néon', it: 'Neon', pt: 'Néons', zh: '霓虹', ja: 'ネオン', ko: '네온' },
    'v25.theme.dark':        { en: 'Dark', es: 'Oscuro', fr: 'Sombre', it: 'Scuro', pt: 'Escuro', zh: '深色', ja: 'ダーク', ko: '다크' },
    'v25.theme.light':       { en: 'Light', es: 'Claro', fr: 'Clair', it: 'Chiaro', pt: 'Claro', zh: '浅色', ja: 'ライト', ko: '라이트' },
    'v25.bat.on_ac':         { en: 'On AC', es: 'Con cargador', fr: 'Sur secteur', it: 'Collegato', pt: 'Na corrente', zh: '已接电源', ja: 'AC 接続中', ko: 'AC 전원' },
    'v25.bat.on_battery':    { en: 'On battery', es: 'En batería', fr: 'Sur batterie', it: 'A batteria', pt: 'Em bateria', zh: '使用电池', ja: 'バッテリー駆動', ko: '배터리 사용' },
    'v25.procs.unit':        { en: 'processes', es: 'procesos', fr: 'processus', it: 'processi', pt: 'processos', zh: '个进程', ja: 'プロセス', ko: '개 프로세스' },
    'v25.ev.unit':           { en: 'events', es: 'eventos', fr: 'événements', it: 'eventi', pt: 'eventos', zh: '条事件', ja: '件のイベント', ko: '개 이벤트' },

    /* ---- summary page ---- */
    'summary.cpu':           { en: 'CPU', es: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
    'summary.gpu':           { en: 'GPU', es: 'GPU', fr: 'GPU', it: 'GPU', pt: 'GPU', zh: 'GPU', ja: 'GPU', ko: 'GPU' },
    'summary.memory':        { en: 'Memory', es: 'Memoria', fr: 'Mémoire', it: 'Memoria', pt: 'Memória', zh: '内存', ja: 'メモリ', ko: '메모리' },
    'summary.power':         { en: 'Power', es: 'Energía', fr: 'Énergie', it: 'Energia', pt: 'Energia', zh: '电源', ja: '電源', ko: '전원' },
    'summary.history':       { en: 'History', es: 'Historial', fr: 'Historique', it: 'Cronologia', pt: 'Histórico', zh: '历史', ja: '履歴', ko: '기록' },
    'summary.fans':          { en: 'Fans', es: 'Ventiladores', fr: 'Ventilateurs', it: 'Ventole', pt: 'Ventoinhas', zh: '风扇', ja: 'ファン', ko: '팬' },
    'summary.disks':         { en: 'Disks', es: 'Discos', fr: 'Disques', it: 'Dischi', pt: 'Discos', zh: '磁盘', ja: 'ディスク', ko: '디스크' },
    'summary.network':       { en: 'Network', es: 'Red', fr: 'Réseau', it: 'Rete', pt: 'Rede', zh: '网络', ja: 'ネットワーク', ko: '네트워크' },
    'summary.ram':           { en: 'RAM', es: 'RAM', fr: 'RAM', it: 'RAM', pt: 'RAM', zh: 'RAM', ja: 'RAM', ko: 'RAM' },
    'summary.vram':          { en: 'VRAM', es: 'VRAM', fr: 'VRAM', it: 'VRAM', pt: 'VRAM', zh: 'VRAM', ja: 'VRAM', ko: 'VRAM' },
    'summary.swap_line':     { en: 'Swap {used} / {total} GiB{zram}', es: 'Swap {used} de {total} GiB{zram}', fr: 'Swap {used} sur {total} Gio{zram}', it: 'Swap {used} di {total} GiB{zram}', pt: 'Swap {used} de {total} GiB{zram}', zh: '交换空间 {used} / {total} GiB{zram}', ja: 'スワップ {used} / {total} GiB{zram}', ko: '스왑 {used} / {total} GiB{zram}' },
    'summary.zram_tag':      { en: ' · zram', es: ' · zram', fr: ' · zram', it: ' · zram', pt: ' · zram', zh: ' · zram', ja: ' · zram', ko: ' · zram' },
    'summary.package':       { en: 'Package', es: 'Paquete', fr: 'Package', it: 'Package', pt: 'Pacote', zh: '封装', ja: 'パッケージ', ko: '패키지' },
    'summary.max':           { en: 'Max', es: 'Máx.', fr: 'Max', it: 'Max', pt: 'Máx.', zh: '最高', ja: '最大', ko: '최대' },
    'summary.avg':           { en: 'Avg', es: 'Prom.', fr: 'Moy.', it: 'Media', pt: 'Média', zh: '平均', ja: '平均', ko: '평균' },
    'summary.gpu_core':      { en: 'Core', es: 'Núcleo', fr: 'Cœur', it: 'Core', pt: 'Núcleo', zh: '核心', ja: 'コア', ko: '코어' },
    'summary.hotspot':       { en: 'Hotspot {temp} °C', es: 'Punto caliente {temp} °C', fr: 'Point chaud {temp} °C', it: 'Hotspot {temp} °C', pt: 'Ponto quente {temp} °C', zh: '热点 {temp} °C', ja: 'ホットスポット {temp} °C', ko: '핫스팟 {temp} °C' },
    'summary.avg_max':       { en: 'Avg {avg} · Max {max}', es: 'Promedio {avg} · Máx. {max}', fr: 'Moy. {avg} · Max {max}', it: 'Media {avg} · Max {max}', pt: 'Média {avg} · Máx. {max}', zh: '平均 {avg} · 最高 {max}', ja: '平均 {avg} · 最大 {max}', ko: '평균 {avg} · 최대 {max}' },
    'summary.temp_tip':      { en: 'Package: the sensor the processor uses to throttle (100 °C limit). Max: hottest core. Avg: mean across cores.', es: 'Paquete: el sensor que usa el procesador para bajar la velocidad (límite 100 °C). Máx.: el núcleo más caliente. Promedio: media de los núcleos.', fr: 'Package : capteur utilisé par le processeur pour limiter sa fréquence (limite 100 °C). Max : cœur le plus chaud. Moy. : moyenne des cœurs.', it: 'Package: il sensore usato dal processore per ridurre la frequenza (limite 100 °C). Max: core più caldo. Media: media dei core.', pt: 'Pacote: o sensor que o processador usa para reduzir a velocidade (limite 100 °C). Máx.: núcleo mais quente. Média: média dos núcleos.', zh: '封装温度：处理器用来降频的传感器（上限 100 °C）。最高：最热核心。平均：所有核心均值。', ja: 'パッケージ：プロセッサがクロック制御に使うセンサー（上限 100 °C）。最大：最も高温のコア。平均：全コアの平均。', ko: '패키지: 프로세서가 스로틀링에 사용하는 센서(상한 100 °C). 최대: 가장 뜨거운 코어. 평균: 전체 코어 평균.' },
    'summary.gpu_temp_tip':  { en: 'Core: primary GPU sensor. Hotspot: hottest spot on the silicon.', es: 'Núcleo: el sensor principal de la GPU. Punto caliente: la zona más caliente del chip.', fr: 'Cœur : capteur principal du GPU. Point chaud : zone la plus chaude de la puce.', it: 'Core: sensore principale della GPU. Hotspot: punto più caldo del chip.', pt: 'Núcleo: sensor principal da GPU. Ponto quente: zona mais quente do chip.', zh: '核心：GPU 主传感器。热点：芯片上温度最高的区域。', ja: 'コア：GPU の主要センサー。ホットスポット：チップ上で最も高温の部分。', ko: '코어: 기본 GPU 센서. 핫스팟: 칩에서 가장 뜨거운 지점.' },
    'summary.usage':         { en: 'Usage', es: 'Uso', fr: 'Utilisation', it: 'Uso', pt: 'Uso', zh: '使用率', ja: '使用率', ko: '사용률' },
    'summary.watt':          { en: 'Power', es: 'Potencia', fr: 'Puissance', it: 'Potenza', pt: 'Potência', zh: '功耗', ja: '電力', ko: '전력' },
    'summary.clock':         { en: 'Clock', es: 'Reloj', fr: 'Fréquence', it: 'Frequenza', pt: 'Frequência', zh: '频率', ja: 'クロック', ko: '클럭' },
    'summary.on_ac':         { en: 'On AC', es: 'Con cargador', fr: 'Sur secteur', it: 'Collegato', pt: 'Na corrente', zh: '已接电源', ja: 'AC 接続中', ko: 'AC 전원' },
    'summary.on_battery':    { en: 'On battery', es: 'En batería', fr: 'Sur batterie', it: 'A batteria', pt: 'Em bateria', zh: '使用电池', ja: 'バッテリー駆動', ko: '배터리 사용' },
    'summary.limit_fmt':     { en: 'limit {pct} %', es: 'límite {pct} %', fr: 'limite {pct} %', it: 'limite {pct} %', pt: 'limite {pct} %', zh: '上限 {pct} %', ja: '上限 {pct} %', ko: '제한 {pct} %' },
    'summary.health_epp':    { en: 'Health {health} · EPP {epp}', es: 'Salud {health} · EPP {epp}', fr: 'Santé {health} · EPP {epp}', it: 'Salute {health} · EPP {epp}', pt: 'Saúde {health} · EPP {epp}', zh: '健康度 {health} · EPP {epp}', ja: '健全性 {health} · EPP {epp}', ko: '수명 {health} · EPP {epp}' },
    'summary.fan_limit_hint':{ en: 'Line marks your curve limit', es: 'La raya marca el límite de tu curva', fr: 'Le trait indique la limite de votre courbe', it: 'La linea indica il limite della curva', pt: 'A linha marca o limite da tua curva', zh: '竖线标示你的曲线上限', ja: '縦線はカーブの上限を示します', ko: '선은 곡선 상한을 나타냅니다' },
    'summary.fan_limit_title':{ en: 'Curve limit {pct} %', es: 'Límite de curva {pct} %', fr: 'Limite de courbe {pct} %', it: 'Limite curva {pct} %', pt: 'Limite da curva {pct} %', zh: '曲线上限 {pct} %', ja: 'カーブ上限 {pct} %', ko: '곡선 상한 {pct} %' },
    'summary.recv':          { en: 'Recv', es: 'Recibe', fr: 'Reçu', it: 'Ricevuto', pt: 'Recebe', zh: '接收', ja: '受信', ko: '수신' },
    'summary.send':          { en: 'Send', es: 'Envía', fr: 'Envoyé', it: 'Inviato', pt: 'Envia', zh: '发送', ja: '送信', ko: '송신' },
    'summary.win_1m':        { en: '1 min', es: '1 min', fr: '1 min', it: '1 min', pt: '1 min', zh: '1 分钟', ja: '1 分', ko: '1분' },
    'summary.win_3m':        { en: '3 min', es: '3 min', fr: '3 min', it: '3 min', pt: '3 min', zh: '3 分钟', ja: '3 分', ko: '3분' },
    'summary.win_15m':       { en: '15 min', es: '15 min', fr: '15 min', it: '15 min', pt: '15 min', zh: '15 分钟', ja: '15 分', ko: '15분' },
    'summary.ago_fmt':       { en: '{m} min ago', es: 'hace {m} min', fr: 'il y a {m} min', it: '{m} min fa', pt: 'há {m} min', zh: '{m} 分钟前', ja: '{m} 分前', ko: '{m}분 전' },
    'summary.now':           { en: 'now', es: 'ahora', fr: 'maintenant', it: 'ora', pt: 'agora', zh: '现在', ja: '現在', ko: '지금' },
    'summary.cpu_temp':      { en: 'CPU Temperature', es: 'Temperatura CPU', fr: 'Température CPU', it: 'Temperatura CPU', pt: 'Temperatura CPU', zh: 'CPU 温度', ja: 'CPU 温度', ko: 'CPU 온도' },
    'summary.cpu_power':     { en: 'CPU Power', es: 'Potencia CPU', fr: 'Puissance CPU', it: 'Potenza CPU', pt: 'Potência CPU', zh: 'CPU 功耗', ja: 'CPU 電力', ko: 'CPU 전력' },
    'summary.cpu_usage':     { en: 'CPU Usage', es: 'Uso CPU', fr: 'Utilisation CPU', it: 'Uso CPU', pt: 'Uso CPU', zh: 'CPU 使用率', ja: 'CPU 使用率', ko: 'CPU 사용률' },
    'summary.gpu_temp':      { en: 'GPU Temperature', es: 'Temperatura GPU', fr: 'Température GPU', it: 'Temperatura GPU', pt: 'Temperatura GPU', zh: 'GPU 温度', ja: 'GPU 温度', ko: 'GPU 온도' },
    'summary.gpu_power':     { en: 'GPU Power', es: 'Potencia GPU', fr: 'Puissance GPU', it: 'Potenza GPU', pt: 'Potência GPU', zh: 'GPU 功耗', ja: 'GPU 電力', ko: 'GPU 전력' },
    'summary.gpu_usage':     { en: 'GPU Usage', es: 'Uso GPU', fr: 'Utilisation GPU', it: 'Uso GPU', pt: 'Uso GPU', zh: 'GPU 使用率', ja: 'GPU 使用率', ko: 'GPU 사용률' },
    'summary.rpm_fmt':       { en: '{rpm} rpm', es: '{rpm} rpm', fr: '{rpm} tr/min', it: '{rpm} rpm', pt: '{rpm} rpm', zh: '{rpm} rpm', ja: '{rpm} rpm', ko: '{rpm} rpm' },
    'summary.no_data':       { en: '—', es: '—', fr: '—', it: '—', pt: '—', zh: '—', ja: '—', ko: '—' },
    'summary.fan_cpu':       { en: 'CPU', es: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
    'summary.fan_gpu':       { en: 'GPU', es: 'GPU', fr: 'GPU', it: 'GPU', pt: 'GPU', zh: 'GPU', ja: 'GPU', ko: 'GPU' },
    'summary.fan_mid':       { en: 'Mid', es: 'Medio', fr: 'Central', it: 'Centrale', pt: 'Central', zh: '中间', ja: '中央', ko: '중앙' },
    'summary.disk_io':       { en: '↓ {read} · ↑ {write} MB/s', es: '↓ {read} · ↑ {write} MB/s', fr: '↓ {read} · ↑ {write} Mo/s', it: '↓ {read} · ↑ {write} MB/s', pt: '↓ {read} · ↑ {write} MB/s', zh: '↓ {read} · ↑ {write} MB/s', ja: '↓ {read} · ↑ {write} MB/s', ko: '↓ {read} · ↑ {write} MB/s' },
    'summary.mem_pair':      { en: '{used} / {total} GiB · {pct} %', es: '{used} de {total} GiB · {pct} %', fr: '{used} / {total} Gio · {pct} %', it: '{used} / {total} GiB · {pct} %', pt: '{used} / {total} GiB · {pct} %', zh: '{used} / {total} GiB · {pct} %', ja: '{used} / {total} GiB · {pct} %', ko: '{used} / {total} GiB · {pct} %' },
    'summary.disk_pair':     { en: '{used} / {total} GB', es: '{used} de {total} GB', fr: '{used} / {total} Go', it: '{used} / {total} GB', pt: '{used} / {total} GB', zh: '{used} / {total} GB', ja: '{used} / {total} GB', ko: '{used} / {total} GB' },

    /* ---- credits page ---- */
    'credits.title':         { en: 'Credits', es: 'Créditos', fr: 'Crédits', it: 'Crediti', pt: 'Créditos', zh: '致谢', ja: 'クレジット', ko: '크레딧' },
    'credits.intro':         { en: 'The design of Rog-Monitor is inspired by these applications. We borrow visual ideas; the code is ours. Thanks to the people who make them.', es: 'El diseño de Rog-Monitor se inspira en estas aplicaciones. Tomamos ideas de cómo se ven; el código es nuestro. Gracias a quienes las hacen.', fr: 'Le design de Rog-Monitor s’inspire de ces applications. Nous empruntons des idées visuelles ; le code est le nôtre. Merci à celles et ceux qui les créent.', it: 'Il design di Rog-Monitor si ispira a queste applicazioni. Prendiamo spunto dall’aspetto visivo; il codice è nostro. Grazie a chi le realizza.', pt: 'O design do Rog-Monitor inspira-se nestas aplicações. Aproveitamos ideias visuais; o código é nosso. Obrigado a quem as faz.', zh: 'Rog-Monitor 的设计灵感来自这些应用。我们借鉴了视觉理念，代码均为自研。感谢它们的作者。', ja: 'Rog-Monitor のデザインはこれらのアプリから着想を得ています。見た目のアイデアを参考にしていますが、コードは独自に書いています。開発者の皆さまに感謝します。', ko: 'Rog-Monitor의 디자인은 아래 애플리케이션에서 영감을 받았습니다. 시각적 아이디어를 참고했고 코드는 직접 작성했습니다. 제작해 주신 분들께 감사드립니다.' },
    'credits.mission_desc':  { en: 'Per-component pages, flat-fill graphs, and the thumbnail sidebar list.', es: 'La página por componente, las gráficas de color plano y la lista lateral con miniaturas.', fr: 'Pages par composant, graphiques à remplissage plat et barre latérale avec miniatures.', it: 'Pagine per componente, grafici a riempimento piatto e barra laterale con miniature.', pt: 'Páginas por componente, gráficos de preenchimento plano e barra lateral com miniaturas.', zh: '按组件划分的页面、纯色填充图表以及带缩略图的侧边栏列表。', ja: 'コンポーネント別ページ、フラット塗りのグラフ、サムネイル付きサイドバー一覧。', ko: '구성 요소별 페이지, 단색 채우기 그래프, 썸네일 사이드바 목록.' },
    'credits.resources_desc':{ en: 'The collapsible sidebar, cards, and typography.', es: 'El panel lateral que se abre y se cierra, las tarjetas y la tipografía.', fr: 'La barre latérale rétractable, les cartes et la typographie.', it: 'La barra laterale richiudibile, le schede e la tipografia.', pt: 'A barra lateral recolhível, os cartões e a tipografia.', zh: '可折叠侧边栏、卡片布局以及排版风格。', ja: '折りたたみ可能なサイドバー、カード、タイポグラフィ。', ko: '접을 수 있는 사이드바, 카드 및 타이포그래피.' },
    'credits.tmog_desc':     { en: 'The full sidebar list, power and thermal pages, and the theme concept.', es: 'La lista completa del panel, las páginas de energía y térmico, y la idea de los temas.', fr: 'La liste complète du panneau, les pages énergie et thermique, et l’idée des thèmes.', it: 'L’elenco completo nel pannello, le pagine energia e termico, e l’idea dei temi.', pt: 'A lista completa do painel, as páginas de energia e térmico, e a ideia dos temas.', zh: '完整的侧边栏列表、电源与散热页面以及多主题理念。', ja: '充実したサイドバー一覧、電源・温度ページ、テーマのアイデア。', ko: '전체 사이드바 목록, 전원 및 열 페이지, 테마 아이디어.' },
    'credits.btop_desc':     { en: 'The Neon-on-pure-black theme idea.', es: 'La idea del tema Neón sobre negro puro.', fr: 'L’idée du thème Néon sur noir pur.', it: 'L’idea del tema Neon su nero puro.', pt: 'A ideia do tema Néons sobre preto puro.', zh: '纯黑底霓虹主题的灵感。', ja: 'ピュアブラック上のネオンテーマのアイデア。', ko: '순수 블랙 배경의 네온 테마 아이디어.' },

    /* ---- cpu page ---- */
    'cpu.title':               { en: 'CPU', es: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
    'cpu.grid_head':           { en: 'Logical CPU utilization', es: 'Uso por CPU lógica', fr: 'Utilisation par CPU logique', it: 'Utilizzo per CPU logica', pt: 'Uso por CPU lógica', zh: '逻辑 CPU 使用率', ja: '論理 CPU 使用率', ko: '논리 CPU 사용률' },
    'cpu.grid_summary_hybrid': { en: '{cores} cores ({p} P + {e} E) · {threads} threads', es: '{cores} núcleos ({p} P + {e} E) · {threads} hilos', fr: '{cores} cœurs ({p} P + {e} E) · {threads} threads', it: '{cores} core ({p} P + {e} E) · {threads} thread', pt: '{cores} núcleos ({p} P + {e} E) · {threads} threads', zh: '{cores} 核心（{p} P + {e} E）· {threads} 线程', ja: '{cores} コア（{p} P + {e} E）· {threads} スレッド', ko: '{cores}코어({p} P + {e} E) · {threads}스레드' },
    'cpu.grid_summary_uniform':{ en: '{cores} cores · {threads} threads', es: '{cores} núcleos · {threads} hilos', fr: '{cores} cœurs · {threads} threads', it: '{cores} core · {threads} thread', pt: '{cores} núcleos · {threads} threads', zh: '{cores} 核心 · {threads} 线程', ja: '{cores} コア · {threads} スレッド', ko: '{cores}코어 · {threads}스레드' },
    'cpu.grid_scale':          { en: '100 %', es: '100 %', fr: '100 %', it: '100 %', pt: '100 %', zh: '100 %', ja: '100 %', ko: '100 %' },
    'cpu.core_label':          { en: 'C{n}', es: 'C{n}', fr: 'C{n}', it: 'C{n}', pt: 'C{n}', zh: 'C{n}', ja: 'C{n}', ko: 'C{n}' },
    'cpu.core_p':              { en: 'P', es: 'P', fr: 'P', it: 'P', pt: 'P', zh: 'P', ja: 'P', ko: 'P' },
    'cpu.core_e':              { en: 'E', es: 'E', fr: 'E', it: 'E', pt: 'E', zh: 'E', ja: 'E', ko: 'E' },
    'cpu.temp_card_title':     { en: 'Temperatures', es: 'Temperaturas', fr: 'Températures', it: 'Temperature', pt: 'Temperaturas', zh: '温度', ja: '温度', ko: '온도' },
    'cpu.temp_package':        { en: 'Package', es: 'Paquete', fr: 'Package', it: 'Package', pt: 'Pacote', zh: '封装', ja: 'パッケージ', ko: '패키지' },
    'cpu.temp_package_desc':   { en: 'The sensor the CPU uses to throttle frequency.', es: 'El sensor que usa el procesador para bajar la frecuencia.', fr: 'Le capteur utilisé par le CPU pour réduire la fréquence.', it: 'Il sensore usato dalla CPU per ridurre la frequenza.', pt: 'O sensor que o processador usa para reduzir a frequência.', zh: '处理器用于触发降频的主传感器。', ja: 'CPU がクロック制御に使うセンサー。', ko: 'CPU가 클럭 제한에 사용하는 센서입니다.' },
    'cpu.temp_max':            { en: 'Max', es: 'Máximo', fr: 'Max', it: 'Max', pt: 'Máximo', zh: '最高', ja: '最大', ko: '최대' },
    'cpu.temp_max_desc':       { en: 'Hottest core reported right now.', es: 'El núcleo más caliente en este momento.', fr: 'Cœur le plus chaud en ce moment.', it: 'Il core più caldo in questo momento.', pt: 'O núcleo mais quente neste momento.', zh: '当前温度最高的核心。', ja: '現在最も高温のコア。', ko: '현재 가장 뜨거운 코어입니다.' },
    'cpu.temp_avg':            { en: 'Avg', es: 'Promedio', fr: 'Moyenne', it: 'Media', pt: 'Média', zh: '平均', ja: '平均', ko: '평균' },
    'cpu.temp_avg_desc':       { en: 'Mean across reported cores to track trend.', es: 'Media de los núcleos para seguir la tendencia.', fr: 'Moyenne des cœurs pour suivre la tendance.', it: 'Media dei core per seguire la tendenza.', pt: 'Média entre os núcleos para acompanhar a tendência.', zh: '已报告核心的均值，用于观察趋势。', ja: '推移を見るための各コアの平均。', ko: '추세를 보기 위한 코어 평균입니다.' },
    'cpu.graph_pkg_temp':      { en: 'Package temperature', es: 'Temperatura del paquete', fr: 'Température du package', it: 'Temperatura package', pt: 'Temperatura do pacote', zh: '封装温度', ja: 'パッケージ温度', ko: '패키지 온도' },
    'cpu.graph_pkg_power':     { en: 'Package power', es: 'Potencia del paquete', fr: 'Puissance du package', it: 'Potenza package', pt: 'Potência do pacote', zh: '封装功耗', ja: 'パッケージ電力', ko: '패키지 전력' },
    'cpu.stats_title':         { en: 'Live stats', es: 'Métricas actuales', fr: 'Mesures en direct', it: 'Dati in tempo reale', pt: 'Métricas atuais', zh: '实时指标', ja: 'リアルタイム指標', ko: '실시간 지표' },
    'cpu.specs_title':         { en: 'Specifications', es: 'Especificaciones', fr: 'Spécifications', it: 'Specifiche', pt: 'Especificações', zh: '规格', ja: '仕様', ko: '사양' },
    'cpu.stat_usage':          { en: 'Usage', es: 'Uso', fr: 'Utilisation', it: 'Utilizzo', pt: 'Uso', zh: '使用率', ja: '使用率', ko: '사용률' },
    'cpu.stat_clock':          { en: 'Clock', es: 'Reloj', fr: 'Fréquence', it: 'Frequenza', pt: 'Frequência', zh: '频率', ja: 'クロック', ko: '클럭' },
    'cpu.stat_processes':      { en: 'Processes', es: 'Procesos', fr: 'Processus', it: 'Processi', pt: 'Processos', zh: '进程', ja: 'プロセス', ko: '프로세스' },
    'cpu.stat_threads':        { en: 'Threads', es: 'Hilos', fr: 'Threads', it: 'Thread', pt: 'Threads', zh: '线程', ja: 'スレッド', ko: '스레드' },
    'cpu.stat_fds':            { en: 'File descriptors', es: 'Descriptores', fr: 'Descripteurs', it: 'Descrittori', pt: 'Descritores', zh: '文件描述符', ja: 'ファイル記述子', ko: '파일 디스크립터' },
    'cpu.stat_uptime':         { en: 'Uptime', es: 'Encendido', fr: 'Temps actif', it: 'Tempo attivo', pt: 'Tempo ativo', zh: '运行时间', ja: '稼働時間', ko: '가동 시간' },
    'cpu.stat_package':        { en: 'Package', es: 'Paquete', fr: 'Package', it: 'Package', pt: 'Pacote', zh: '封装', ja: 'パッケージ', ko: '패키지' },
    'cpu.stat_power':          { en: 'Power', es: 'Potencia', fr: 'Puissance', it: 'Potenza', pt: 'Potência', zh: '功耗', ja: '電力', ko: '전력' },
    'cpu.spec_base':           { en: 'Base clock', es: 'Velocidad base', fr: 'Fréquence de base', it: 'Frequenza base', pt: 'Frequência base', zh: '基础频率', ja: 'ベースクロック', ko: '기본 클럭' },
    'cpu.spec_turbo':          { en: 'Max turbo', es: 'Turbo máx.', fr: 'Turbo max', it: 'Turbo max', pt: 'Turbo máx.', zh: '最大睿频', ja: '最大ブースト', ko: '최대 터보' },
    'cpu.spec_sockets':        { en: 'Sockets', es: 'Sockets', fr: 'Sockets', it: 'Socket', pt: 'Sockets', zh: '插槽', ja: 'ソケット', ko: '소켓' },
    'cpu.spec_cores':          { en: 'Physical cores', es: 'Núcleos físicos', fr: 'Cœurs physiques', it: 'Core fisici', pt: 'Núcleos físicos', zh: '物理核心', ja: '物理コア', ko: '물리 코어' },
    'cpu.spec_logical':        { en: 'Logical CPUs', es: 'Procesadores lógicos', fr: 'CPU logiques', it: 'CPU logiche', pt: 'CPUs lógicas', zh: '逻辑处理器', ja: '論理 CPU', ko: '논리 프로세서' },
    'cpu.spec_virt':           { en: 'Virtualization', es: 'Virtualización', fr: 'Virtualisation', it: 'Virtualizzazione', pt: 'Virtualização', zh: '虚拟化', ja: '仮想化', ko: '가상화' },
    'cpu.spec_l1':             { en: 'L1 cache', es: 'Caché L1', fr: 'Cache L1', it: 'Cache L1', pt: 'Cache L1', zh: 'L1 缓存', ja: 'L1 キャッシュ', ko: 'L1 캐시' },
    'cpu.spec_l2':             { en: 'L2 cache', es: 'Caché L2', fr: 'Cache L2', it: 'Cache L2', pt: 'Cache L2', zh: 'L2 缓存', ja: 'L2 キャッシュ', ko: 'L2 캐시' },
    'cpu.spec_l3':             { en: 'L3 cache', es: 'Caché L3', fr: 'Cache L3', it: 'Cache L3', pt: 'Cache L3', zh: 'L3 缓存', ja: 'L3 キャッシュ', ko: 'L3 캐시' },
    'cpu.spec_power_limits':   { en: 'PL1 / PL2', es: 'PL1 / PL2', fr: 'PL1 / PL2', it: 'PL1 / PL2', pt: 'PL1 / PL2', zh: 'PL1 / PL2', ja: 'PL1 / PL2', ko: 'PL1 / PL2' },
    'cpu.spec_thermal_ceiling':{ en: 'Thermal ceiling', es: 'Techo térmico', fr: 'Plafond thermique', it: 'Limite termico', pt: 'Teto térmico', zh: '温度上限', ja: '温度上限', ko: '온도 상한' },
    'cpu.spec_driver':         { en: 'cpufreq driver', es: 'Driver cpufreq', fr: 'Pilote cpufreq', it: 'Driver cpufreq', pt: 'Driver cpufreq', zh: 'cpufreq 驱动', ja: 'cpufreq ドライバー', ko: 'cpufreq 드라이버' },
    'cpu.spec_governor':       { en: 'Governor', es: 'Gobernador', fr: 'Gouverneur', it: 'Governor', pt: 'Governador', zh: '调速器', ja: 'ガバナー', ko: '거버너' },
    'cpu.spec_epp':            { en: 'EPP', es: 'EPP', fr: 'EPP', it: 'EPP', pt: 'EPP', zh: 'EPP', ja: 'EPP', ko: 'EPP' },
    'cpu.spec_throttling':     { en: 'Throttling', es: 'Estrangulamiento', fr: 'Limitation thermique', it: 'Throttling', pt: 'Estrangulamento', zh: '降频', ja: 'スロットリング', ko: '스로틀링' },
    'cpu.spec_load':           { en: 'Load 1 / 5 / 15', es: 'Carga 1 / 5 / 15', fr: 'Charge 1 / 5 / 15', it: 'Carico 1 / 5 / 15', pt: 'Carga 1 / 5 / 15', zh: '负载 1 / 5 / 15', ja: '負荷 1 / 5 / 15', ko: '부하 1 / 5 / 15' },
    'cpu.spec_boot_hours':     { en: 'Power-on hours', es: 'Horas encendida', fr: 'Heures sous tension', it: 'Ore di accensione', pt: 'Horas ligada', zh: '开机时长', ja: '通電時間', ko: '사용 시간' },
    'cpu.boot_hours_val':      { en: '{h} h · journalctl --list-boots', es: '{h} h · journalctl --list-boots', fr: '{h} h · journalctl --list-boots', it: '{h} h · journalctl --list-boots', pt: '{h} h · journalctl --list-boots', zh: '{h} 小时 · journalctl --list-boots', ja: '{h} 時間 · journalctl --list-boots', ko: '{h}시간 · journalctl --list-boots' },
    'cpu.boot_hours_tip':      { en: 'Summed from retained OS boot logs (journalctl --list-boots), including suspend/sleep. The CPU chip does not store lifetime hours.', es: 'Suma de arranques conservados en el diario del SO (journalctl --list-boots), incluida la suspensión. El chip de CPU no guarda horas de vida.', fr: 'Somme issue des journaux de démarrage conservés par l’OS (journalctl --list-boots), veille incluse. Le CPU ne stocke pas d’heures cumulées.', it: 'Somma dai log di avvio conservati dal SO (journalctl --list-boots), sospensione inclusa. La CPU non memorizza ore cumulative.', pt: 'Soma dos registos de arranque mantidos pelo SO (journalctl --list-boots), incluindo suspensão. O chip de CPU não guarda horas acumuladas.', zh: '由系统保留的启动日志（journalctl --list-boots）汇总，含休眠时间。CPU 芯片本身不记录累计寿命时长。', ja: 'OS が保持する起動ログ（journalctl --list-boots）の合算値（スリープ含む）。CPU チップは累積稼働時間を保持しません。', ko: 'OS가 보관한 부팅 로그(journalctl --list-boots) 합계(절전 포함)입니다. CPU 칩은 누적 사용 시간을 저장하지 않습니다.' },
    'cpu.throttle_fmt':        { en: '{count} events · {ms} ms', es: '{count} eventos · {ms} ms', fr: '{count} événements · {ms} ms', it: '{count} eventi · {ms} ms', pt: '{count} eventos · {ms} ms', zh: '{count} 次 · {ms} ms', ja: '{count} 回 · {ms} ms', ko: '{count}회 · {ms} ms' },
    'cpu.throttle_count_only': { en: '{count} events', es: '{count} eventos', fr: '{count} événements', it: '{count} eventi', pt: '{count} eventos', zh: '{count} 次', ja: '{count} 回', ko: '{count}회' },
    'cpu.virt_supported':      { en: 'Supported', es: 'Compatible', fr: 'Pris en charge', it: 'Supportata', pt: 'Suportada', zh: '支持', ja: '対応', ko: '지원' },
    'cpu.virt_unsupported':    { en: 'No', es: 'No', fr: 'Non', it: 'No', pt: 'Não', zh: '否', ja: '非対応', ko: '미지원' },
    'cpu.no_data':             { en: '—', es: '—', fr: '—', it: '—', pt: '—', zh: '—', ja: '—', ko: '—' },
    'cpu.uptime_dhm':          { en: '{d} d {h} h {m} min', es: '{d} d {h} h {m} min', fr: '{d} j {h} h {m} min', it: '{d} g {h} h {m} min', pt: '{d} d {h} h {m} min', zh: '{d} 天 {h} 小时 {m} 分', ja: '{d} 日 {h} 時間 {m} 分', ko: '{d}일 {h}시간 {m}분' },
    'cpu.uptime_hm':           { en: '{h} h {m} min', es: '{h} h {m} min', fr: '{h} h {m} min', it: '{h} h {m} min', pt: '{h} h {m} min', zh: '{h} 小时 {m} 分', ja: '{h} 時間 {m} 分', ko: '{h}시간 {m}분' },
    'cpu.uptime_m':            { en: '{m} min', es: '{m} min', fr: '{m} min', it: '{m} min', pt: '{m} min', zh: '{m} 分', ja: '{m} 分', ko: '{m}분' },
  };

  const V25_STRINGS = {};
  for (const lang of LANGS) {
    V25_STRINGS[lang] = {};
  }
  for (const [key, translations] of Object.entries(ENTRIES)) {
    for (const lang of LANGS) {
      V25_STRINGS[lang][key] = translations[lang];
    }
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') {
    root.i18n.register(V25_STRINGS);
  }

  const api = {
    LANGS,
    V25_STRINGS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25I18n = api;
})(typeof window !== 'undefined' ? window : null);
