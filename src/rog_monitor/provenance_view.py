"""'My system' (provenance) and disk depth: texts and rows for the TUI.

No hardware access: it only presents what the snapshot carries. The texts (8 languages) are
the same table as desktop/renderer/sysinfo-view.js (prov.*) and disk-depth.js (disk.*);
if you change one, change the other (tests/test_provenance.py compares both).
"""

import math
import time

LANGS = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")

WORDS = {
    # --- "My system" -------------------------------------------------------------------
    "prov.title": ["Mi sistema", "My system", "Mon système", "Il mio sistema", "O meu sistema", "我的系统", "マイシステム", "내 시스템"],
    "prov.menu": ["MI SISTEMA", "MY SYSTEM", "MON SYSTÈME", "IL MIO SISTEMA", "O MEU SISTEMA", "我的系统", "マイシステム", "내 시스템"],
    "prov.menu_tip": ["Procedencia del equipo: fabricante, señales de edad y horas de uso, cada una con su fuente",
                      "System provenance: manufacturer, age signals and usage hours, each with its source",
                      "Provenance du système : fabricant, indices d’âge et heures d’utilisation, chacun avec sa source",
                      "Provenienza del sistema: produttore, indizi di età e ore di utilizzo, ciascuno con la sua fonte",
                      "Proveniência do sistema: fabricante, sinais de idade e horas de uso, cada um com a sua fonte",
                      "系统来源：制造商、使用年限线索和使用时长，均附来源",
                      "システムの来歴：メーカー、経年の手がかり、使用時間（それぞれ取得元付き）",
                      "시스템 이력: 제조사, 사용 기간 단서, 사용 시간(각각 출처 포함)"],
    "prov.intro": ["Cada dato muestra su fuente y su confianza. Lo que Linux no expone se dice, no se adivina.",
                   "Every value shows its source and confidence. What Linux does not expose is stated, never guessed.",
                   "Chaque valeur indique sa source et sa fiabilité. Ce que Linux n’expose pas est signalé, jamais deviné.",
                   "Ogni valore mostra la sua fonte e affidabilità. Ciò che Linux non espone viene indicato, mai indovinato.",
                   "Cada valor mostra a sua fonte e confiança. O que o Linux não expõe é indicado, nunca adivinhado.",
                   "每个数值都标明来源和可信度。Linux 未公开的内容会如实说明，绝不猜测。",
                   "各値に取得元と信頼度を表示します。Linux が公開しない情報は推測せず、その旨を示します。",
                   "모든 값에 출처와 신뢰도를 표시합니다. Linux가 제공하지 않는 정보는 추측하지 않고 그대로 알립니다."],
    "prov.close": ["Cerrar", "Close", "Fermer", "Chiudi", "Fechar", "关闭", "閉じる", "닫기"],
    "prov.source": ["Fuente: {source}", "Source: {source}", "Source : {source}", "Fonte: {source}", "Fonte: {source}", "来源：{source}", "取得元：{source}", "출처: {source}"],
    "prov.ago": ["leído hace {x}", "read {x} ago", "lu il y a {x}", "letto {x} fa", "lido há {x}", "{x}前读取", "{x}前に読み取り", "{x} 전에 읽음"],
    "prov.age_min": ["{n} min", "{n} min", "{n} min", "{n} min", "{n} min", "{n} 分钟", "{n} 分", "{n}분"],
    "prov.age_h": ["{n} h", "{n} h", "{n} h", "{n} h", "{n} h", "{n} 小时", "{n} 時間", "{n}시간"],
    "prov.age_d": ["{n} d", "{n} d", "{n} j", "{n} g", "{n} d", "{n} 天", "{n} 日", "{n}일"],
    "prov.duration": ["{days} d {hours} h {minutes} min", "{days} d {hours} h {minutes} min", "{days} j {hours} h {minutes} min", "{days} g {hours} h {minutes} min", "{days} d {hours} h {minutes} min", "{days} 天 {hours} 小时 {minutes} 分钟", "{days} 日 {hours} 時間 {minutes} 分", "{days}일 {hours}시간 {minutes}분"],
    "prov.group.machine": ["Fabricante y firmware", "Manufacturer and firmware", "Fabricant et micrologiciel", "Produttore e firmware", "Fabricante e firmware", "制造商与固件", "メーカーとファームウェア", "제조사 및 펌웨어"],
    "prov.group.age": ["Edad e instalación", "Age and install", "Âge et installation", "Età e installazione", "Idade e instalação", "使用年限与安装", "経年とインストール", "사용 기간 및 설치"],
    "prov.group.usage": ["Horas de uso", "Usage hours", "Heures d’utilisation", "Ore di utilizzo", "Horas de utilização", "使用时长", "使用時間", "사용 시간"],
    "prov.group.battery": ["Batería", "Battery", "Batterie", "Batteria", "Bateria", "电池", "バッテリー", "배터리"],
    "prov.conf.hardware": ["Reportado por el hardware", "Hardware-reported", "Rapporté par le matériel", "Riportato dall’hardware", "Reportado pelo hardware", "硬件报告", "ハードウェア報告値", "하드웨어 보고값"],
    "prov.conf.kernel": ["Estimación del kernel/SO", "Kernel/OS estimate", "Estimation du noyau/OS", "Stima del kernel/SO", "Estimativa do kernel/SO", "内核/系统估计", "カーネル/OS の推定", "커널/OS 추정"],
    "prov.conf.not_exposed": ["No expuesto", "Not exposed", "Non exposé", "Non esposto", "Não exposto", "未公开", "非公開", "노출되지 않음"],
    "prov.f.sys_vendor": ["Fabricante del equipo", "System manufacturer", "Fabricant du système", "Produttore del sistema", "Fabricante do sistema", "系统制造商", "システムメーカー", "시스템 제조사"],
    "prov.f.product_name": ["Modelo", "Product name", "Nom du produit", "Nome prodotto", "Nome do produto", "产品名称", "製品名", "제품명"],
    "prov.f.product_family": ["Familia", "Product family", "Famille de produits", "Famiglia di prodotti", "Família do produto", "产品系列", "製品ファミリー", "제품군"],
    "prov.f.board_vendor": ["Fabricante de la placa", "Board manufacturer", "Fabricant de la carte mère", "Produttore della scheda madre", "Fabricante da placa", "主板制造商", "マザーボードメーカー", "메인보드 제조사"],
    "prov.f.board_name": ["Placa base", "Board name", "Carte mère", "Scheda madre", "Placa-mãe", "主板型号", "マザーボード名", "메인보드 이름"],
    "prov.f.bios_vendor": ["Fabricante de la BIOS", "BIOS vendor", "Éditeur du BIOS", "Fornitore BIOS", "Fornecedor da BIOS", "BIOS 厂商", "BIOS ベンダー", "BIOS 제조사"],
    "prov.f.bios_version": ["Versión de la BIOS", "BIOS version", "Version du BIOS", "Versione BIOS", "Versão da BIOS", "BIOS 版本", "BIOS バージョン", "BIOS 버전"],
    "prov.f.bios_date": ["Fecha de la BIOS", "BIOS date", "Date du BIOS", "Data BIOS", "Data da BIOS", "BIOS 日期", "BIOS 日付", "BIOS 날짜"],
    "prov.f.serial": ["Número de serie", "Serial number", "Numéro de série", "Numero di serie", "Número de série", "序列号", "シリアル番号", "일련번호"],
    "prov.f.first_power_on": ["Primer encendido del equipo", "First power-on of the machine", "Première mise sous tension", "Prima accensione", "Primeira ligação do equipamento", "首次开机", "初回電源投入", "최초 전원 켜짐"],
    "prov.f.os_install_estimate": ["Instalación del sistema (estimada)", "OS install (estimate)", "Installation du système (estimation)", "Installazione del sistema (stima)", "Instalação do sistema (estimativa)", "系统安装（估计）", "OS インストール（推定）", "OS 설치(추정)"],
    "prov.f.root_birth": ["Creación del sistema de archivos raíz", "Root filesystem created", "Création du système de fichiers racine", "Creazione del file system root", "Criação do sistema de ficheiros raiz", "根文件系统创建时间", "ルートファイルシステム作成", "루트 파일 시스템 생성"],
    "prov.f.machine_id": ["Primer arranque (machine-id)", "First boot (machine-id)", "Premier démarrage (machine-id)", "Primo avvio (machine-id)", "Primeiro arranque (machine-id)", "首次启动（machine-id）", "初回起動（machine-id）", "첫 부팅(machine-id)"],
    "prov.f.installer_log": ["Registro del instalador", "Installer log", "Journal de l’installateur", "Log dell’installer", "Registo do instalador", "安装程序日志", "インストーラーログ", "설치 프로그램 로그"],
    "prov.f.pkg_log_first": ["Entrada más antigua del gestor de paquetes", "Oldest package manager entry", "Plus ancienne entrée du gestionnaire de paquets", "Voce più vecchia del gestore pacchetti", "Entrada mais antiga do gestor de pacotes", "包管理器最早记录", "パッケージマネージャー最古の記録", "패키지 관리자 최초 기록"],
    "prov.f.uptime": ["Tiempo desde el arranque", "Uptime since boot", "Durée depuis le démarrage", "Tempo dall’avvio", "Tempo desde o arranque", "本次开机时长", "起動からの稼働時間", "부팅 후 가동 시간"],
    "prov.f.boot_count": ["Arranques registrados", "Logged boots", "Démarrages enregistrés", "Avvii registrati", "Arranques registados", "已记录的启动次数", "記録された起動回数", "기록된 부팅 횟수"],
    "prov.f.first_boot_logged": ["Arranque más antiguo registrado", "Oldest logged boot", "Plus ancien démarrage enregistré", "Avvio registrato più vecchio", "Arranque registado mais antigo", "最早记录的启动", "記録上最古の起動", "기록된 가장 오래된 부팅"],
    "prov.f.cpu_hours": ["Horas de vida de la CPU", "CPU lifetime hours", "Heures de vie du CPU", "Ore di vita della CPU", "Horas de vida da CPU", "CPU 累计运行时长", "CPU の累積稼働時間", "CPU 누적 사용 시간"],
    "prov.f.gpu_hours": ["Horas de vida de la GPU", "GPU lifetime hours", "Heures de vie du GPU", "Ore di vita della GPU", "Horas de vida da GPU", "GPU 累计运行时长", "GPU の累積稼働時間", "GPU 누적 사용 시간"],
    "prov.f.disk_hours": ["Horas encendido · {dev}", "Power-on hours · {dev}", "Heures sous tension · {dev}", "Ore di accensione · {dev}", "Horas ligado · {dev}", "通电时间 · {dev}", "通電時間 · {dev}", "사용 시간 · {dev}"],
    "prov.f.disk_cycles": ["Ciclos de encendido · {dev}", "Power cycles · {dev}", "Cycles d’allumage · {dev}", "Cicli di accensione · {dev}", "Ciclos de arranque · {dev}", "通电次数 · {dev}", "電源投入回数 · {dev}", "전원 켠 횟수 · {dev}"],
    "prov.f.battery": ["Batería", "Battery", "Batterie", "Batteria", "Bateria", "电池", "バッテリー", "배터리"],
    "prov.f.battery_manufacturer": ["Fabricante de la batería", "Battery manufacturer", "Fabricant de la batterie", "Produttore batteria", "Fabricante da bateria", "电池制造商", "バッテリーメーカー", "배터리 제조사"],
    "prov.f.battery_model": ["Modelo de batería", "Battery model", "Modèle de batterie", "Modello batteria", "Modelo da bateria", "电池型号", "バッテリーモデル", "배터리 모델"],
    "prov.f.battery_technology": ["Química", "Chemistry", "Chimie", "Chimica", "Química", "化学类型", "化学組成", "화학 조성"],
    "prov.f.battery_cycles": ["Ciclos de carga", "Charge cycles", "Cycles de charge", "Cicli di carica", "Ciclos de carga", "充电循环次数", "充放電サイクル", "충전 사이클"],
    "prov.f.battery_energy_design": ["Capacidad de diseño", "Design capacity", "Capacité nominale", "Capacità di progetto", "Capacidade de projeto", "设计容量", "設計容量", "설계 용량"],
    "prov.f.battery_energy_full": ["Capacidad a plena carga", "Full-charge capacity", "Capacité à pleine charge", "Capacità a piena carica", "Capacidade com carga completa", "满充容量", "満充電容量", "완충 용량"],
    "prov.f.battery_health": ["Salud (actual / diseño)", "Health (full / design)", "Santé (pleine / nominale)", "Salute (piena / progetto)", "Saúde (completa / projeto)", "健康度（满充 / 设计）", "健全性（満充電 / 設計）", "상태(완충 / 설계)"],
    "prov.f.battery_manufacture_date": ["Fecha de fabricación de la batería", "Battery manufacture date", "Date de fabrication de la batterie", "Data di produzione batteria", "Data de fabrico da bateria", "电池生产日期", "バッテリー製造日", "배터리 제조일"],
    "prov.note.needs_root": ["Requiere root; no se lee.", "Needs root; not read.", "Nécessite root ; non lu.", "Richiede root; non letto.", "Requer root; não é lido.", "需要 root；未读取。", "root が必要なため読み取りません。", "root 권한 필요, 읽지 않음."],
    "prov.note.no_interface": ["Linux no expone un contador de horas de vida para esta pieza.", "Linux exposes no lifetime-hours counter for this part.", "Linux n’expose aucun compteur d’heures de vie pour ce composant.", "Linux non espone un contatore di ore di vita per questo componente.", "O Linux não expõe um contador de horas de vida para esta peça.", "Linux 未提供此部件的累计时长计数。", "Linux はこの部品の累積時間カウンターを公開していません。", "Linux는 이 부품의 누적 시간 카운터를 제공하지 않습니다."],
    "prov.note.use_hints": ["Ningún portátil expone esta fecha. Usa las horas del disco y las fechas de instalación como pistas.", "No laptop exposes this date. Use disk hours and install dates as hints.", "Aucun portable n’expose cette date. Utilisez les heures du disque et les dates d’installation comme indices.", "Nessun portatile espone questa data. Usa le ore del disco e le date di installazione come indizi.", "Nenhum portátil expõe esta data. Use as horas do disco e as datas de instalação como pistas.", "笔记本不会公开此日期。请参考磁盘时长和安装日期。", "この日付を公開するノート PC はありません。ディスク時間とインストール日を手がかりにしてください。", "이 날짜를 제공하는 노트북은 없습니다. 디스크 시간과 설치 날짜를 단서로 사용하세요."],
    "prov.note.earliest": ["La más antigua de las señales siguientes.", "Earliest of the signals below.", "La plus ancienne des indications ci-dessous.", "Il più vecchio dei segnali seguenti.", "O mais antigo dos sinais seguintes.", "以下线索中最早的一个。", "以下の手がかりのうち最も古いもの。", "아래 단서 중 가장 오래된 값."],
    "prov.note.log_lower_bound": ["Los registros pueden rotarse o borrarse: es un mínimo.", "Logs can be rotated or cleared: this is a lower bound.", "Les journaux peuvent être tournés ou effacés : c’est un minimum.", "I log possono essere ruotati o cancellati: è un minimo.", "Os registos podem ser rodados ou apagados: é um mínimo.", "日志可能被轮转或清除：这只是下限。", "ログはローテーションや削除されることがあるため下限値です。", "로그는 순환되거나 지워질 수 있어 최솟값입니다."],
    "prov.note.deployment": ["En sistemas por imagen (ostree) es el último despliegue, no la instalación.", "On image-based systems (ostree) this is the last deployment, not the install.", "Sur les systèmes à image (ostree), c’est le dernier déploiement, pas l’installation.", "Sui sistemi a immagine (ostree) è l’ultimo deployment, non l’installazione.", "Em sistemas por imagem (ostree) é a última implementação, não a instalação.", "在基于镜像的系统（ostree）上，这是最近一次部署而非安装时间。", "イメージベースのシステム（ostree）では最後のデプロイであり、インストール日ではありません。", "이미지 기반 시스템(ostree)에서는 설치가 아니라 마지막 배포 시점입니다."],
    "prov.note.bios_changes": ["Cambia al actualizar la BIOS.", "Changes when the BIOS is updated.", "Change lors d’une mise à jour du BIOS.", "Cambia quando si aggiorna il BIOS.", "Muda ao atualizar a BIOS.", "更新 BIOS 后会改变。", "BIOS を更新すると変わります。", "BIOS를 업데이트하면 바뀝니다."],
    "prov.note.smart_cache": ["De la caché SMART (última lectura en la app).", "From the SMART cache (last read in the app).", "Du cache SMART (dernière lecture dans l’app).", "Dalla cache SMART (ultima lettura nell’app).", "Da cache SMART (última leitura na app).", "来自 SMART 缓存（应用中最后一次读取）。", "SMART キャッシュより（アプリでの最終読み取り）。", "SMART 캐시(앱에서 마지막으로 읽은 값)."],
    "prov.note.not_in_cache": ["Sin datos: lee SMART en el panel de discos de la app (pide contraseña).", "No data: read SMART in the app’s disk panel (asks for a password).", "Pas de données : lisez SMART dans le panneau disques de l’app (mot de passe demandé).", "Nessun dato: leggi SMART nel pannello dischi dell’app (chiede la password).", "Sem dados: leia SMART no painel de discos da app (pede palavra-passe).", "无数据：请在应用的磁盘面板读取 SMART（需要密码）。", "データなし：アプリのディスクパネルで SMART を読み取ってください（パスワードが必要）。", "데이터 없음: 앱의 디스크 패널에서 SMART를 읽으세요(비밀번호 필요)."],
    "prov.note.journal_no_access": ["El diario del sistema no es legible sin root (grupo systemd-journal).", "The system journal is not readable without root (systemd-journal group).", "Le journal système n’est pas lisible sans root (groupe systemd-journal).", "Il journal di sistema non è leggibile senza root (gruppo systemd-journal).", "O diário do sistema não é legível sem root (grupo systemd-journal).", "系统日志在无 root 时不可读（systemd-journal 组）。", "システムジャーナルは root なしでは読めません（systemd-journal グループ）。", "시스템 저널은 root 없이 읽을 수 없습니다(systemd-journal 그룹)."],
    "prov.note.journal_retained": ["Solo cuenta lo que aún guarda el diario.", "Only counts what the journal still keeps.", "Ne compte que ce que le journal conserve encore.", "Conta solo ciò che il journal conserva ancora.", "Só conta o que o diário ainda guarda.", "仅统计日志仍保留的记录。", "ジャーナルに残っている分のみを数えます。", "저널에 남아 있는 기록만 셉니다."],
    "prov.note.may_be_unreported": ["0 puede significar que el firmware no lo reporta.", "0 can mean the firmware does not report it.", "0 peut signifier que le micrologiciel ne le rapporte pas.", "0 può significare che il firmware non lo riporta.", "0 pode significar que o firmware não o reporta.", "0 可能表示固件未报告。", "0 はファームウェアが報告していない可能性があります。", "0은 펌웨어가 보고하지 않는다는 뜻일 수 있습니다."],
    "prov.note.absent": ["No hay en este equipo.", "Not present on this machine.", "Absent sur cette machine.", "Non presente su questo computer.", "Não existe neste equipamento.", "本机不存在。", "このマシンにはありません。", "이 기기에 없습니다."],
    "prov.stale": ["OBSOLETO (>24 h)", "STALE (>24 h)", "PÉRIMÉ (>24 h)", "OBSOLETO (>24 h)", "DESATUALIZADO (>24 h)", "已过期（>24 小时）", "古いデータ（24時間超）", "오래됨 (24시간 초과)"],
    # --- Disk depth ----------------------------------------------------------------------
    "disk.temps": ["Temperaturas", "Temperatures", "Températures", "Temperature", "Temperaturas", "温度", "温度", "온도"],
    "disk.src_smart": ["caché SMART", "SMART cache", "cache SMART", "cache SMART", "cache SMART", "SMART 缓存", "SMART キャッシュ", "SMART 캐시"],
    "disk.temp_none": ["sin sensor", "no sensor", "pas de capteur", "nessun sensore", "sem sensor", "无传感器", "センサーなし", "센서 없음"],
    "disk.trim": ["TRIM", "TRIM", "TRIM", "TRIM", "TRIM", "TRIM", "TRIM", "TRIM"],
    "disk.trim_timer": ["periódico (fstrim.timer)", "periodic (fstrim.timer)", "périodique (fstrim.timer)", "periodico (fstrim.timer)", "periódico (fstrim.timer)", "定期（fstrim.timer）", "定期（fstrim.timer）", "주기적(fstrim.timer)"],
    "disk.trim_last": ["último {d}", "last {d}", "dernier {d}", "ultimo {d}", "último {d}", "上次 {d}", "前回 {d}", "마지막 {d}"],
    "disk.trim_next": ["próximo {d}", "next {d}", "prochain {d}", "prossimo {d}", "próximo {d}", "下次 {d}", "次回 {d}", "다음 {d}"],
    "disk.trim_never": ["nunca", "never", "jamais", "mai", "nunca", "从未", "未実行", "없음"],
    "disk.trim_inactive": ["temporizador inactivo", "timer inactive", "minuteur inactif", "timer inattivo", "temporizador inativo", "定时器未启用", "タイマー無効", "타이머 비활성"],
    "disk.trim_not_found": ["fstrim.timer no instalado", "fstrim.timer not installed", "fstrim.timer non installé", "fstrim.timer non installato", "fstrim.timer não instalado", "未安装 fstrim.timer", "fstrim.timer 未インストール", "fstrim.timer 미설치"],
    "disk.trim_no_systemd": ["sin systemd: no se puede leer el temporizador", "no systemd: the timer cannot be read", "pas de systemd : minuteur illisible", "senza systemd: timer non leggibile", "sem systemd: não é possível ler o temporizador", "无 systemd：无法读取定时器", "systemd なし：タイマーを読めません", "systemd 없음: 타이머를 읽을 수 없음"],
    "disk.trim_error": ["no se pudo leer fstrim.timer", "could not read fstrim.timer", "impossible de lire fstrim.timer", "impossibile leggere fstrim.timer", "não foi possível ler fstrim.timer", "无法读取 fstrim.timer", "fstrim.timer を読めませんでした", "fstrim.timer를 읽을 수 없음"],
    "disk.trim_continuous": ["continuo (discard): {m}", "continuous (discard): {m}", "continu (discard) : {m}", "continuo (discard): {m}", "contínuo (discard): {m}", "连续（discard）：{m}", "連続（discard）：{m}", "연속(discard): {m}"],
    "disk.selftest": ["Última autoprueba", "Last self-test", "Dernier autotest", "Ultimo autotest", "Último autoteste", "上次自检", "前回のセルフテスト", "마지막 자체 검사"],
    "disk.selftest_none": ["ninguna registrada", "none logged", "aucun enregistré", "nessuno registrato", "nenhum registado", "无记录", "記録なし", "기록 없음"],
    "disk.selftest_unknown": ["no está en los datos SMART guardados (actualiza SMART)", "not in the saved SMART data (refresh SMART)", "absent des données SMART enregistrées (actualisez SMART)", "non presente nei dati SMART salvati (aggiorna SMART)", "não está nos dados SMART guardados (atualize SMART)", "已保存的 SMART 数据中没有（请刷新 SMART）", "保存済み SMART データにありません（SMART を更新）", "저장된 SMART 데이터에 없음(SMART 새로고침)"],
    "disk.selftest_running": ["en curso ({p}% restante)", "in progress ({p}% left)", "en cours ({p} % restant)", "in corso ({p}% rimanente)", "em curso ({p}% restante)", "进行中（剩余 {p}%）", "実行中（残り {p}%）", "진행 중({p}% 남음)"],
    "disk.selftest_at": ["en la hora {h} de uso (hace {ago} h encendido)", "at power-on hour {h} ({ago} powered-on h ago)", "à l’heure {h} d’utilisation (il y a {ago} h sous tension)", "all’ora {h} di utilizzo ({ago} h di accensione fa)", "na hora {h} de uso (há {ago} h ligado)", "通电第 {h} 小时（{ago} 通电小时前）", "通電 {h} 時間時点（通電 {ago} 時間前）", "사용 {h}시간 시점({ago} 사용 시간 전)"],
    "disk.selftest_at_only": ["en la hora {h} de uso", "at power-on hour {h}", "à l’heure {h} d’utilisation", "all’ora {h} di utilizzo", "na hora {h} de uso", "通电第 {h} 小时", "通電 {h} 時間時点", "사용 {h}시간 시점"],
    "disk.selftest_hint": ["Iniciar una autoprueba requiere root (la app no lo hace): sudo smartctl -t short {dev}", "Starting a self-test needs root (the app does not do it): sudo smartctl -t short {dev}", "Lancer un autotest nécessite root (l’app ne le fait pas) : sudo smartctl -t short {dev}", "Avviare un autotest richiede root (l’app non lo fa): sudo smartctl -t short {dev}", "Iniciar um autoteste requer root (a app não o faz): sudo smartctl -t short {dev}", "启动自检需要 root（应用不会执行）：sudo smartctl -t short {dev}", "セルフテストの開始には root が必要です（アプリは実行しません）：sudo smartctl -t short {dev}", "자체 검사 시작에는 root가 필요합니다(앱은 실행하지 않음): sudo smartctl -t short {dev}"],
}

LABELS = {key: dict(zip(LANGS, values)) for key, values in WORDS.items()}
EXTRA_LABELS = {
    "prov.f.system_boot_hours": [
        "Horas encendido del sistema (diario)",
        "System power-on hours (journal)",
        "Heures sous tension système (journal)",
        "Ore di accensione sistema (journal)",
        "Horas ligado do sistema (diário)",
        "系统通电时长（日志）",
        "システム通電時間（ジャーナル）",
        "시스템 전원 켜짐 시간(저널)",
    ],
    "prov.note.journal_retained_includes_sleep": [
        "Suma arranques aún en el diario; incluye tiempo en suspensión.",
        "Sums boots still in the journal; includes suspend/sleep time.",
        "Additionne les démarrages encore dans le journal ; inclut la veille.",
        "Somma gli avvii ancora nel journal; include la sospensione.",
        "Soma os arranques ainda no diário; inclui tempo em suspensão.",
        "累计仍在日志中的启动时段；包含休眠时间。",
        "ジャーナルに残る起動時間を合算（スリープ時間を含む）。",
        "저널에 남은 부팅 시간을 합산하며 절전 시간을 포함합니다.",
    ],
}
LABELS.update({key: dict(zip(LANGS, values)) for key, values in EXTRA_LABELS.items()})

FIELD_ORDER_GROUPS = ("machine", "age", "usage", "battery")


def _ago(age_s, t) -> str:
    age_s = max(0, age_s or 0)
    if age_s < 3600:
        x = t("prov.age_min", n=max(1, int(age_s // 60)))
    elif age_s < 86400:
        x = t("prov.age_h", n=int(age_s // 3600))
    else:
        x = t("prov.age_d", n=int(age_s // 86400))
    return t("prov.ago", x=x)


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def format_value(f: dict, t) -> str:
    """Value text according to its `kind`. No value: "—" (the confidence already says why)."""
    v, kind = f.get("value"), f.get("kind")
    if v is None or (kind != "text" and not _finite(v)):
        return "—"
    if kind == "date":
        return time.strftime("%Y-%m-%d", time.localtime(v))
    if kind == "hours":
        return f"{v:,.0f} h".replace(",", " ")
    if kind == "count":
        return f"{v:,.0f}".replace(",", " ")
    if kind == "seconds":
        s = int(v)
        return t("prov.duration", days=s // 86400, hours=s // 3600 % 24, minutes=s // 60 % 60)
    if kind == "wh":
        return f"{v:g} Wh"
    if kind == "mah":
        return f"{v:g} mAh"
    if kind == "percent":
        return f"{v:g} %"
    return str(v)


def label(f: dict, t) -> str:
    text = t("prov.f." + str(f.get("id")))
    return text.format(dev=f.get("device") or "?") if "{dev}" in text else text


def rows(state, t) -> list[tuple]:
    """(key, label, value, source) per row, with one header per group; same
    format as cpu_info_view.rows (paging of the detail view)."""
    prov = state.get("provenance") if isinstance(state, dict) else None
    fields = prov.get("fields") if isinstance(prov, dict) else None
    if not isinstance(fields, list):
        return [("empty", t("prov.title"), t("prov.conf.not_exposed"), "")]
    out = []
    for group in FIELD_ORDER_GROUPS:
        items = [f for f in fields if isinstance(f, dict) and f.get("group") == group]
        if not items:
            continue
        out.append(("group." + group, t("prov.group." + group).upper(), "", ""))
        for f in items:
            conf = f.get("confidence") if f.get("confidence") in ("hardware", "kernel") else "not_exposed"
            parts = [format_value(f, t), t("prov.conf." + conf)]
            if f.get("age_s") is not None and f.get("value") is not None:
                parts.append(_ago(f["age_s"], t))
            if f.get("stale") and f.get("value") is not None:
                parts.append(t("prov.stale"))
            note = f.get("note")
            if isinstance(note, str) and ("prov.note." + note) in LABELS:
                parts.append(t("prov.note." + note))
            out.append((str(f.get("id")), label(f, t), " · ".join(parts), str(f.get("source") or "")))
    return out


# ---------------------------------------------------------------------------
# Disk depth (lines of the TUI SYSTEM panel)
# ---------------------------------------------------------------------------
def _date(epoch) -> str:
    return time.strftime("%Y-%m-%d", time.localtime(epoch))


def temps_line(sysd: dict, t) -> str | None:
    """'Temperatures: nvme0n1 41°C · sda 35°C drivetemp · sdb 33°C SMART cache 2 h ago ·
    no sensor: sdc' for every whole disk (mounted or not). None without disks."""
    disks = sysd.get("disk_io") if isinstance(sysd, dict) else None
    if not isinstance(disks, list) or not disks:
        return None
    parts, missing = [], []
    for d in disks:
        if not isinstance(d, dict) or not isinstance(d.get("temp_info"), dict):
            continue
        info = d["temp_info"]
        name = str(d.get("dev") or "?")
        if not _finite(info.get("c")):
            missing.append(name)  # grouped at the end: 'no sensor: vda, vdb'
            continue
        text = f"{name} {info['c']:.0f}°C"
        if info.get("source") == "drivetemp":
            text += " drivetemp"
        elif info.get("source") == "smart_cache":
            text += f" {t('disk.src_smart')} {_ago(info.get('age_s'), t)}"
        parts.append(text)
    if missing:
        parts.append(f"{t('disk.temp_none')}: " + ", ".join(missing[:6]) + (" …" if len(missing) > 6 else ""))
    if not parts:
        return None
    return f"{t('disk.temps')}: " + " · ".join(parts)


def trim_line(sysd: dict, t) -> str | None:
    trim = sysd.get("trim") if isinstance(sysd, dict) else None
    if not isinstance(trim, dict):
        return None
    timer = trim.get("timer") if isinstance(trim.get("timer"), dict) else {}
    parts = []
    if timer.get("available"):
        if timer.get("active_state") != "active":
            parts.append(t("disk.trim_inactive"))
        else:
            last = _date(timer["last_epoch"]) if _finite(timer.get("last_epoch")) else (
                timer.get("last_raw") or t("disk.trim_never"))
            text = f"{t('disk.trim_timer')} · {t('disk.trim_last', d=last)}"
            nxt = _date(timer["next_epoch"]) if _finite(timer.get("next_epoch")) else timer.get("next_raw")
            if nxt:
                text += f" · {t('disk.trim_next', d=nxt)}"
            parts.append(text)
    else:
        reason = timer.get("reason")
        parts.append(t({"no_systemd": "disk.trim_no_systemd", "not_found": "disk.trim_not_found"}
                       .get(reason, "disk.trim_error")))
    cont = [c.get("mount") for c in trim.get("continuous") or [] if isinstance(c, dict) and c.get("mount")]
    if cont:
        parts.append(t("disk.trim_continuous", m=", ".join(cont[:4])))
    return f"{t('disk.trim')}: " + " · ".join(parts)


def self_test_text(st, t) -> str:
    """Text of the last self-test of a smart_cached.self_test entry."""
    if not isinstance(st, dict):
        return t("disk.selftest_unknown")
    if st.get("in_progress"):
        p = st.get("remaining_percent")
        return t("disk.selftest_running", p=f"{p:.0f}" if _finite(p) else "?")
    last = st.get("last")
    if not isinstance(last, dict):
        return t("disk.selftest_none")
    mark = "✓" if last.get("passed") is True else ("✗" if last.get("passed") is False else "?")
    head = " ".join(x for x in (mark, last.get("type"), last.get("result") and f"· {last['result']}") if x)
    h, ago = last.get("power_on_hours"), last.get("hours_ago")
    if _finite(h) and _finite(ago):
        head += " · " + t("disk.selftest_at", h=f"{h:.0f}", ago=f"{ago:.0f}")
    elif _finite(h):
        head += " · " + t("disk.selftest_at_only", h=f"{h:.0f}")
    return head
