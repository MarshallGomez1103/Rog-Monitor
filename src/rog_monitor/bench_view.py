"""Benchmark report for the terminal (verdict + CPU sub-tests); no hardware.

LABELS is merged into i18n.STRINGS (like cpu_info_view). The same keys and texts
exist in desktop/renderer/bench-detail.js (tests/test_bench_view.py checks it).
"""

L8 = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")


def _l(*texts):
    return dict(zip(L8, texts, strict=True))


LABELS = {
    "bench.v.title": _l("Veredicto", "Verdict", "Verdict", "Verdetto", "Veredito", "结论", "判定", "판정"),
    "bench.v.stable": _l("ESTABLE", "STABLE", "STABLE", "STABILE", "ESTÁVEL", "稳定", "安定", "안정"),
    "bench.v.throttling": _l("THROTTLING", "THROTTLING", "THROTTLING", "THROTTLING", "THROTTLING",
                             "降频", "スロットリング", "스로틀링"),
    "bench.v.headroom": _l("MARGEN", "HEADROOM", "MARGE", "MARGINE", "MARGEM", "有余量", "余裕あり", "여유"),
    "bench.v.none": _l("SIN VEREDICTO", "NO VERDICT", "SANS VERDICT", "NESSUN VERDETTO", "SEM VEREDITO",
                       "无结论", "判定なし", "판정 없음"),
    "bench.v.explain_stable": _l(
        "Sostuvo la carga sin throttling, pero no cumple todo lo que pide MARGEN (ver razones).",
        "It sustained the load without throttling, but does not meet everything HEADROOM requires (see reasons).",
        "Il a tenu la charge sans throttling, mais ne remplit pas tout ce qu'exige MARGE (voir les raisons).",
        "Ha sostenuto il carico senza throttling, ma non soddisfa tutto ciò che richiede MARGINE (vedi motivi).",
        "Sustentou a carga sem throttling, mas não cumpre tudo o que MARGEM exige (ver motivos).",
        "持续负载且无降频，但未满足“有余量”的全部条件（见原因）。",
        "スロットリングなしで負荷を維持しましたが、「余裕あり」の条件をすべては満たしていません（理由を参照）。",
        "스로틀링 없이 부하를 유지했지만 '여유' 판정 조건을 모두 충족하지는 않습니다(이유 참고)."),
    "bench.v.explain_throttling": _l(
        "No sostuvo la carga: perdió rendimiento o tocó un límite.",
        "It did not sustain the load: it lost performance or hit a limit.",
        "Il n'a pas tenu la charge : il a perdu des performances ou atteint une limite.",
        "Non ha sostenuto il carico: ha perso prestazioni o ha toccato un limite.",
        "Não sustentou a carga: perdeu desempenho ou atingiu um limite.",
        "未能持续负载：性能下降或触及上限。",
        "負荷を維持できませんでした：性能が落ちたか、上限に達しました。",
        "부하를 유지하지 못했습니다: 성능이 떨어졌거나 한계에 닿았습니다."),
    "bench.v.explain_headroom": _l(
        "Sostuvo la carga con margen térmico de sobra: hay espacio para más potencia o menos ruido.",
        "It sustained the load with thermal margin to spare: there is room for more power or less noise.",
        "Il a tenu la charge avec de la marge thermique : il reste de la place pour plus de puissance ou moins de bruit.",
        "Ha sostenuto il carico con margine termico in abbondanza: c'è spazio per più potenza o meno rumore.",
        "Sustentou a carga com margem térmica de sobra: há espaço para mais potência ou menos ruído.",
        "持续负载且热余量充足：可以提高功率或降低噪音。",
        "十分な熱マージンで負荷を維持しました：電力を上げるか騒音を下げる余地があります。",
        "열 여유가 충분한 상태로 부하를 유지했습니다: 전력을 높이거나 소음을 줄일 여지가 있습니다."),
    "bench.v.explain_none": _l(
        "No hay datos de temperatura ni de rendimiento suficientes para decidir.",
        "There is not enough temperature or performance data to decide.",
        "Pas assez de données de température ni de performances pour trancher.",
        "Non ci sono dati di temperatura o prestazioni sufficienti per decidere.",
        "Não há dados de temperatura nem de desempenho suficientes para decidir.",
        "温度或性能数据不足，无法判定。",
        "判定に十分な温度・性能データがありません。",
        "판정할 만큼의 온도나 성능 데이터가 없습니다."),
    "bench.v.r.temp_at_limit": _l(
        "{sensor} p95 {value} °C, a {margin} °C del límite de {limit} °C.",
        "{sensor} p95 {value} °C, {margin} °C from the {limit} °C limit.",
        "{sensor} p95 {value} °C, à {margin} °C de la limite de {limit} °C.",
        "{sensor} p95 {value} °C, a {margin} °C dal limite di {limit} °C.",
        "{sensor} p95 {value} °C, a {margin} °C do limite de {limit} °C.",
        "{sensor} p95 {value} °C，距 {limit} °C 上限仅 {margin} °C。",
        "{sensor} p95 {value} °C、上限 {limit} °C まで {margin} °C。",
        "{sensor} p95 {value} °C, 한계 {limit} °C까지 {margin} °C."),
    "bench.v.r.temp_margin": _l(
        "{sensor} p95 {value} °C: {margin} °C de margen hasta {limit} °C (MARGEN pide ≥ {need} °C).",
        "{sensor} p95 {value} °C: {margin} °C of margin up to {limit} °C (HEADROOM needs ≥ {need} °C).",
        "{sensor} p95 {value} °C : {margin} °C de marge jusqu'à {limit} °C (MARGE exige ≥ {need} °C).",
        "{sensor} p95 {value} °C: {margin} °C di margine fino a {limit} °C (MARGINE richiede ≥ {need} °C).",
        "{sensor} p95 {value} °C: {margin} °C de margem até {limit} °C (MARGEM pede ≥ {need} °C).",
        "{sensor} p95 {value} °C：距 {limit} °C 有 {margin} °C 余量（有余量需 ≥ {need} °C）。",
        "{sensor} p95 {value} °C：{limit} °C まで {margin} °C の余裕（余裕ありは ≥ {need} °C）。",
        "{sensor} p95 {value} °C: {limit} °C까지 {margin} °C 여유 (여유 판정은 ≥ {need} °C)."),
    "bench.v.r.throughput_drop": _l(
        "El rendimiento cayó {value} % entre el primer y el último tercio (umbral {limit} %).",
        "Throughput fell {value} % between the first and last third (threshold {limit} %).",
        "Le débit a chuté de {value} % entre le premier et le dernier tiers (seuil {limit} %).",
        "Il throughput è sceso del {value} % tra il primo e l'ultimo terzo (soglia {limit} %).",
        "O desempenho caiu {value} % entre o primeiro e o último terço (limiar {limit} %).",
        "吞吐量在首三分之一与末三分之一之间下降 {value} %（阈值 {limit} %）。",
        "スループットが最初と最後の 3 分の 1 で {value} % 低下（しきい値 {limit} %）。",
        "처리량이 처음과 마지막 3분의 1 사이에 {value} % 떨어짐 (임계값 {limit} %)."),
    "bench.v.r.throughput_steady": _l(
        "Rendimiento sostenido: {value} % de caída entre tercios (≤ {limit} %).",
        "Sustained throughput: {value} % drop between thirds (≤ {limit} %).",
        "Débit soutenu : {value} % de baisse entre tiers (≤ {limit} %).",
        "Throughput sostenuto: {value} % di calo tra i terzi (≤ {limit} %).",
        "Desempenho sustentado: {value} % de queda entre terços (≤ {limit} %).",
        "吞吐量稳定：三分段间下降 {value} %（≤ {limit} %）。",
        "スループット維持：3 分割間の低下 {value} %（≤ {limit} %）。",
        "처리량 유지: 3분할 간 하락 {value} % (≤ {limit} %)."),
    "bench.v.r.throughput_drift": _l(
        "El rendimiento bajó {value} % entre tercios: más de {steady} % pero menos de {limit} %.",
        "Throughput slipped {value} % between thirds: more than {steady} % but less than {limit} %.",
        "Le débit a baissé de {value} % entre tiers : plus de {steady} % mais moins de {limit} %.",
        "Il throughput è calato del {value} % tra i terzi: più del {steady} % ma meno del {limit} %.",
        "O desempenho baixou {value} % entre terços: mais de {steady} % mas menos de {limit} %.",
        "吞吐量在三分段间下降 {value} %：高于 {steady} % 但低于 {limit} %。",
        "スループットが 3 分割間で {value} % 低下：{steady} % 超、{limit} % 未満。",
        "처리량이 3분할 간 {value} % 하락: {steady} % 초과, {limit} % 미만."),
    "bench.v.r.gpu_clock_drop": _l(
        "El reloj de la GPU cayó {value} % entre el primer y el último tercio (umbral {limit} %).",
        "GPU clock fell {value} % between the first and last third (threshold {limit} %).",
        "La fréquence GPU a chuté de {value} % entre le premier et le dernier tiers (seuil {limit} %).",
        "Il clock della GPU è sceso del {value} % tra il primo e l'ultimo terzo (soglia {limit} %).",
        "O clock da GPU caiu {value} % entre o primeiro e o último terço (limiar {limit} %).",
        "GPU 频率在首三分之一与末三分之一之间下降 {value} %（阈值 {limit} %）。",
        "GPU クロックが最初と最後の 3 分の 1 で {value} % 低下（しきい値 {limit} %）。",
        "GPU 클럭이 처음과 마지막 3분의 1 사이에 {value} % 떨어짐 (임계값 {limit} %)."),
    "bench.v.r.gpu_clock_steady": _l(
        "Reloj de la GPU sostenido: {value} % de caída entre tercios (≤ {limit} %).",
        "Sustained GPU clock: {value} % drop between thirds (≤ {limit} %).",
        "Fréquence GPU soutenue : {value} % de baisse entre tiers (≤ {limit} %).",
        "Clock GPU sostenuto: {value} % di calo tra i terzi (≤ {limit} %).",
        "Clock da GPU sustentado: {value} % de queda entre terços (≤ {limit} %).",
        "GPU 频率稳定：三分段间下降 {value} %（≤ {limit} %）。",
        "GPU クロック維持：3 分割間の低下 {value} %（≤ {limit} %）。",
        "GPU 클럭 유지: 3분할 간 하락 {value} % (≤ {limit} %)."),
    "bench.v.r.gpu_clock_drift": _l(
        "El reloj de la GPU bajó {value} % entre tercios: más de {steady} % pero menos de {limit} %.",
        "GPU clock slipped {value} % between thirds: more than {steady} % but less than {limit} %.",
        "La fréquence GPU a baissé de {value} % entre tiers : plus de {steady} % mais moins de {limit} %.",
        "Il clock della GPU è calato del {value} % tra i terzi: più del {steady} % ma meno del {limit} %.",
        "O clock da GPU baixou {value} % entre terços: mais de {steady} % mas menos de {limit} %.",
        "GPU 频率在三分段间下降 {value} %：高于 {steady} % 但低于 {limit} %。",
        "GPU クロックが 3 分割間で {value} % 低下：{steady} % 超、{limit} % 未満。",
        "GPU 클럭이 3분할 간 {value} % 하락: {steady} % 초과, {limit} % 미만."),
    "bench.v.r.throttle_time": _l(
        "Throttling de paquete: {value} ms, {share} % del tiempo medido (umbral {limit} %).",
        "Package throttling: {value} ms, {share} % of the measured time (threshold {limit} %).",
        "Throttling du package : {value} ms, {share} % du temps mesuré (seuil {limit} %).",
        "Throttling del package: {value} ms, {share} % del tempo misurato (soglia {limit} %).",
        "Throttling do pacote: {value} ms, {share} % do tempo medido (limiar {limit} %).",
        "封装降频：{value} ms，占测量时间的 {share} %（阈值 {limit} %）。",
        "パッケージのスロットリング：{value} ms、測定時間の {share} %（しきい値 {limit} %）。",
        "패키지 스로틀링: {value} ms, 측정 시간의 {share} % (임계값 {limit} %)."),
    "bench.v.r.clock_low": _l(
        "Reloj CPU p50 {value} GHz = {ratio} % del máximo de {max} GHz (umbral {limit} %).",
        "CPU clock p50 {value} GHz = {ratio} % of the {max} GHz maximum (threshold {limit} %).",
        "Fréquence CPU p50 {value} GHz = {ratio} % du maximum de {max} GHz (seuil {limit} %).",
        "Clock CPU p50 {value} GHz = {ratio} % del massimo di {max} GHz (soglia {limit} %).",
        "Clock da CPU p50 {value} GHz = {ratio} % do máximo de {max} GHz (limiar {limit} %).",
        "CPU 频率 p50 {value} GHz = 最高 {max} GHz 的 {ratio} %（阈值 {limit} %）。",
        "CPU クロック p50 {value} GHz = 最大 {max} GHz の {ratio} %（しきい値 {limit} %）。",
        "CPU 클럭 p50 {value} GHz = 최대 {max} GHz의 {ratio} % (임계값 {limit} %)."),
    "bench.v.r.fan_cap_exceeded": _l(
        "El ventilador {fan} llegó a {value} RPM con un tope de {limit}: el margen se logró con más RPM.",
        "Fan {fan} reached {value} RPM against a {limit} cap: the margin was bought with extra RPM.",
        "Le ventilateur {fan} a atteint {value} RPM pour une limite de {limit} : la marge vient de RPM en plus.",
        "La ventola {fan} è arrivata a {value} RPM con un limite di {limit}: il margine è venuto da RPM in più.",
        "A ventoinha {fan} chegou a {value} RPM com um teto de {limit}: a margem veio de RPM a mais.",
        "风扇 {fan} 达到 {value} RPM（上限 {limit}）：余量来自额外转速。",
        "ファン {fan} が上限 {limit} に対し {value} RPM：余裕は追加の回転数によるものです。",
        "팬 {fan}이(가) 상한 {limit}에 대해 {value} RPM 도달: 여유는 추가 회전수로 얻은 것입니다."),
    "bench.v.r.temp_unknown": _l(
        "Sin temperatura legible en este run: no se puede afirmar MARGEN.",
        "No readable temperature in this run: HEADROOM cannot be claimed.",
        "Aucune température lisible dans ce test : impossible d'affirmer MARGE.",
        "Nessuna temperatura leggibile in questo test: non si può affermare MARGINE.",
        "Sem temperatura legível neste teste: não é possível afirmar MARGEM.",
        "本次运行无可读温度：无法判定“有余量”。",
        "この実行では温度が読めないため、「余裕あり」とは言えません。",
        "이번 실행에서 온도를 읽을 수 없어 '여유'라고 할 수 없습니다."),
    "bench.v.r.sustain_unknown": _l(
        "Pocas muestras para comparar el primer y el último tercio (mínimo {min} por repetición): no se puede afirmar MARGEN.",
        "Too few samples to compare the first and last third (minimum {min} per repetition): HEADROOM cannot be claimed.",
        "Trop peu d'échantillons pour comparer le premier et le dernier tiers (minimum {min} par répétition) : impossible d'affirmer MARGE.",
        "Troppi pochi campioni per confrontare il primo e l'ultimo terzo (minimo {min} per ripetizione): non si può affermare MARGINE.",
        "Poucas amostras para comparar o primeiro e o último terço (mínimo {min} por repetição): não é possível afirmar MARGEM.",
        "样本太少，无法比较首末三分之一（每次重复至少 {min} 个）：无法判定“有余量”。",
        "最初と最後の 3 分の 1 を比べるにはサンプルが足りません（反復ごとに最低 {min}）：「余裕あり」とは言えません。",
        "처음과 마지막 3분의 1을 비교하기에 샘플이 부족합니다(반복당 최소 {min}개): '여유'라고 할 수 없습니다."),
    "bench.v.r.insufficient_data": _l(
        "Sin temperatura ni rendimiento medibles en este run.",
        "No measurable temperature or throughput in this run.",
        "Ni température ni débit mesurables dans ce test.",
        "Nessuna temperatura né throughput misurabili in questo test.",
        "Sem temperatura nem desempenho mensuráveis neste teste.",
        "本次运行没有可测量的温度或吞吐量。",
        "この実行では温度もスループットも測定できませんでした。",
        "이번 실행에는 측정 가능한 온도나 처리량이 없습니다."),
    "bench.v.thresholds_note": _l(
        "El veredicto usa límites fijos, iguales en todas las pruebas.",
        "The verdict uses fixed limits, the same for every test.",
        "Le verdict utilise des limites fixes, les mêmes pour chaque test.",
        "Il verdetto usa limiti fissi, uguali per ogni test.",
        "O veredito usa limites fixos, iguais em todos os testes.",
        "结论使用固定限值，每次测试都相同。",
        "判定には、すべてのテストで同じ固定のしきい値を使います。",
        "판정에는 모든 테스트에 동일한 고정 기준을 사용합니다."),
    "bench.split.title": _l("CPU por tipo de operación", "CPU by operation type", "CPU par type d'opération",
                            "CPU per tipo di operazione", "CPU por tipo de operação", "按运算类型的 CPU",
                            "演算タイプ別 CPU", "연산 유형별 CPU"),
    "bench.split.col_group": _l("Núcleos", "Cores", "Cœurs", "Core", "Núcleos", "核心", "コア", "코어"),
    "bench.split.col_threads": _l("Hilos", "Threads", "Threads", "Thread", "Threads", "线程", "スレッド", "스레드"),
    "bench.split.kind_int": _l("Entero", "Integer", "Entier", "Intero", "Inteiro", "整数", "整数", "정수"),
    "bench.split.kind_float": _l("Coma flotante", "Floating point", "Virgule flottante", "Virgola mobile",
                                 "Ponto flutuante", "浮点", "浮動小数点", "부동소수점"),
    "bench.split.kind_bulk": _l("Bulk (C nativo)", "Bulk (native C)", "Bulk (C natif)", "Bulk (C nativo)",
                                "Bulk (C nativo)", "批量（原生 C）", "バルク（ネイティブ C）", "벌크(네이티브 C)"),
    "bench.split.kind_vec_scalar": _l("Escalar fp32", "Scalar fp32", "Scalaire fp32", "Scalare fp32", "Escalar fp32", "标量 fp32", "スカラー fp32", "스칼라 fp32"),
    "bench.split.kind_vec_avx2": _l("AVX2 + FMA", "AVX2 + FMA", "AVX2 + FMA", "AVX2 + FMA", "AVX2 + FMA", "AVX2 + FMA", "AVX2 + FMA", "AVX2 + FMA"),
    "bench.split.kind_vec_avx512": _l("AVX-512", "AVX-512", "AVX-512", "AVX-512", "AVX-512", "AVX-512", "AVX-512", "AVX-512"),
    "bench.split.avx_measured": _l("AVX medido con código nativo (cadenas FMA en fp32, GFLOP/s por hilo), compilado una vez con {compiler}. Frente a la columna escalar muestra cuánto rinden las unidades vectoriales; si rinden mucho menos de lo esperado, suele ser el reloj bajando por calor o potencia.", "AVX measured with native code (fp32 FMA chains, GFLOP/s per thread), built once with {compiler}. Next to the scalar column it shows what the vector units give; if they give much less than expected, the clock is usually dropping for heat or power.", "AVX mesuré avec du code natif (chaînes FMA en fp32, GFLOP/s par thread), compilé une fois avec {compiler}. À côté de la colonne scalaire, il montre ce que donnent les unités vectorielles ; si elles donnent bien moins que prévu, c'est souvent la fréquence qui baisse à cause de la chaleur ou de la puissance.", "AVX misurato con codice nativo (catene FMA in fp32, GFLOP/s per thread), compilato una volta con {compiler}. Accanto alla colonna scalare mostra quanto rendono le unità vettoriali; se rendono molto meno del previsto, di solito è la frequenza che scende per calore o potenza.", "AVX medido com código nativo (cadeias FMA em fp32, GFLOP/s por thread), compilado uma vez com {compiler}. Ao lado da coluna escalar mostra quanto rendem as unidades vetoriais; se rendem muito menos do que o esperado, costuma ser a frequência a baixar por calor ou potência.", "AVX 由原生代码测量（fp32 FMA 链，每线程 GFLOP/s），用 {compiler} 编译一次。与标量列对比可看出向量单元的实际收益；若远低于预期，通常是因温度或功耗导致频率下降。", "AVX はネイティブコードで測定（fp32 の FMA チェーン、スレッドあたり GFLOP/s）。{compiler} で一度だけビルドします。スカラー列と比べるとベクトルユニットの効果がわかります。期待よりかなり低い場合は、熱や電力でクロックが下がっていることが多いです。", "AVX는 네이티브 코드로 측정했습니다(fp32 FMA 체인, 스레드당 GFLOP/s). {compiler}(으)로 한 번 빌드합니다. 스칼라 열과 비교하면 벡터 유닛의 효과가 보입니다. 기대보다 훨씬 낮다면 보통 열이나 전력 때문에 클럭이 내려간 것입니다."),
    "bench.split.avx_no_cc": _l("AVX: no medido. Hace falta un compilador de C (gcc o clang) para preparar una vez la prueba nativa; con uno instalado, el próximo benchmark de CPU la incluye.", "AVX: not measured. A C compiler (gcc or clang) is needed to build the native test once; with one installed, the next CPU benchmark includes it.", "AVX : non mesuré. Un compilateur C (gcc ou clang) est nécessaire pour préparer une fois le test natif ; une fois installé, le prochain benchmark CPU l'inclut.", "AVX: non misurato. Serve un compilatore C (gcc o clang) per preparare una volta il test nativo; una volta installato, il prossimo benchmark CPU lo include.", "AVX: não medido. É preciso um compilador de C (gcc ou clang) para preparar uma vez o teste nativo; com um instalado, o próximo benchmark de CPU inclui-o.", "AVX：未测量。需要 C 编译器（gcc 或 clang）来一次性构建原生测试；安装后，下一次 CPU 基准测试会包含它。", "AVX：未測定。ネイティブテストを一度ビルドするには C コンパイラ（gcc または clang）が必要です。インストールすると次の CPU ベンチマークから含まれます。", "AVX: 측정 안 함. 네이티브 테스트를 한 번 빌드하려면 C 컴파일러(gcc 또는 clang)가 필요합니다. 설치하면 다음 CPU 벤치마크부터 포함됩니다."),
    "bench.split.avx_not_x86": _l("AVX: no aplica, esta CPU no es x86.", "AVX: does not apply, this CPU is not x86.", "AVX : sans objet, ce processeur n'est pas x86.", "AVX: non applicabile, questa CPU non è x86.", "AVX: não se aplica, esta CPU não é x86.", "AVX：不适用，此 CPU 不是 x86。", "AVX：対象外です。この CPU は x86 ではありません。", "AVX: 해당 없음. 이 CPU는 x86이 아닙니다."),
    "bench.split.avx_failed": _l("AVX: no medido. La prueba nativa no se pudo preparar con el compilador de C de este equipo.", "AVX: not measured. The native test could not be built with this computer's C compiler.", "AVX : non mesuré. Le test natif n'a pas pu être compilé avec le compilateur C de cet ordinateur.", "AVX: non misurato. Il test nativo non è stato compilato con il compilatore C di questo computer.", "AVX: não medido. Não foi possível compilar o teste nativo com o compilador de C deste computador.", "AVX：未测量。无法用本机的 C 编译器构建原生测试。", "AVX：未測定。このコンピューターの C コンパイラでネイティブテストをビルドできませんでした。", "AVX: 측정 안 함. 이 컴퓨터의 C 컴파일러로 네이티브 테스트를 빌드하지 못했습니다."),
    "bench.split.group_P": _l("Núcleos P", "P-cores", "Cœurs P", "Core P", "Núcleos P", "P 核", "P コア", "P 코어"),
    "bench.split.group_E": _l("Núcleos E", "E-cores", "Cœurs E", "Core E", "Núcleos E", "E 核", "E コア", "E 코어"),
    "bench.split.group_all": _l("Todos", "All cores", "Tous les cœurs", "Tutti i core", "Todos", "全部核心",
                                "全コア", "전체 코어"),
    "bench.split.unpinned": _l("sin fijar", "not pinned", "non épinglé", "non fissato", "sem fixar", "未绑定",
                               "固定なし", "고정 안 됨"),
    "bench.split.note": _l(
        "Cifras por hilo. Cada sub-prueba: {warmup} s de arranque + {seconds} s medidos; cada grupo corre por separado con un proceso fijado por CPU lógica. Total {elapsed} s.",
        "Per-thread figures. Each sub-test: {warmup} s start-up + {seconds} s measured; each group runs on its own with one process pinned per logical CPU. Total {elapsed} s.",
        "Valeurs par thread. Chaque sous-test : {warmup} s de démarrage + {seconds} s mesurées ; chaque groupe tourne seul avec un processus épinglé par CPU logique. Total {elapsed} s.",
        "Valori per thread. Ogni sotto-test: {warmup} s di avvio + {seconds} s misurati; ogni gruppo gira da solo con un processo fissato per CPU logica. Totale {elapsed} s.",
        "Valores por thread. Cada subteste: {warmup} s de arranque + {seconds} s medidos; cada grupo corre sozinho com um processo fixado por CPU lógica. Total {elapsed} s.",
        "每线程数值。每个子测试：启动 {warmup} 秒 + 测量 {seconds} 秒；各组单独运行，每个逻辑 CPU 绑定一个进程。共 {elapsed} 秒。",
        "スレッドあたりの値。各サブテスト：起動 {warmup} 秒 + 測定 {seconds} 秒。各グループは単独で、論理 CPU ごとに 1 プロセスを固定して実行。合計 {elapsed} 秒。",
        "스레드당 수치. 각 하위 테스트: 시작 {warmup}초 + 측정 {seconds}초; 각 그룹은 따로 실행되며 논리 CPU마다 프로세스 하나를 고정. 총 {elapsed}초."),
    "bench.split.avx_note": _l(
        "AVX: no medido. Python no puede emitir instrucciones vectoriales; una medida AVX honesta necesita código nativo. «Bulk» usa zlib.crc32 (C de la biblioteca estándar), que puede o no usar SIMD según cómo se compiló zlib.",
        "AVX: not measured. Python cannot issue vector instructions; an honest AVX measurement needs native code. \"Bulk\" uses zlib.crc32 (standard-library C), which may or may not use SIMD depending on how zlib was built.",
        "AVX : non mesuré. Python ne peut pas émettre d'instructions vectorielles ; une mesure AVX honnête exige du code natif. « Bulk » utilise zlib.crc32 (C de la bibliothèque standard), qui peut utiliser ou non le SIMD selon la compilation de zlib.",
        "AVX: non misurato. Python non può emettere istruzioni vettoriali; una misura AVX onesta richiede codice nativo. «Bulk» usa zlib.crc32 (C della libreria standard), che può usare o meno SIMD a seconda di come è stata compilata zlib.",
        "AVX: não medido. Python não consegue emitir instruções vetoriais; uma medição AVX honesta exige código nativo. «Bulk» usa zlib.crc32 (C da biblioteca padrão), que pode ou não usar SIMD conforme a compilação do zlib.",
        "AVX：未测量。Python 无法发出向量指令；诚实的 AVX 测量需要原生代码。“批量”使用 zlib.crc32（标准库 C 实现），是否使用 SIMD 取决于 zlib 的编译方式。",
        "AVX：未測定。Python はベクトル命令を発行できず、正直な AVX 測定にはネイティブコードが必要です。「バルク」は zlib.crc32（標準ライブラリの C）を使い、SIMD を使うかは zlib のビルド次第です。",
        "AVX: 측정 안 함. Python은 벡터 명령을 낼 수 없어 정직한 AVX 측정에는 네이티브 코드가 필요합니다. '벌크'는 zlib.crc32(표준 라이브러리 C)를 쓰며, SIMD 사용 여부는 zlib 빌드에 따라 다릅니다."),
    "bench.view.temp": _l("Temperatura {sensor} p50 / p95 / p99", "{sensor} temperature p50 / p95 / p99",
                          "Température {sensor} p50 / p95 / p99", "Temperatura {sensor} p50 / p95 / p99",
                          "Temperatura {sensor} p50 / p95 / p99", "{sensor} 温度 p50 / p95 / p99",
                          "{sensor} 温度 p50 / p95 / p99", "{sensor} 온도 p50 / p95 / p99"),
    "bench.view.throughput": _l("Rendimiento", "Throughput", "Débit", "Throughput", "Desempenho", "吞吐量",
                                "スループット", "처리량"),
    "bench.view.pathtrace": _l(
        "Path tracing en Vulkan: {device}, {tris} triángulos (BVH de {nodes} nodos, armado en la CPU), {w}×{h}, {b} rebotes por camino. Recorrido del BVH por software: no usa núcleos RT.",
        "Vulkan path tracing: {device}, {tris} triangles (BVH of {nodes} nodes, built on the CPU), {w}×{h}, {b} bounces per path. BVH walked in software: no RT cores used.",
        "Path tracing Vulkan : {device}, {tris} triangles (BVH de {nodes} nœuds, construit sur le CPU), {w}×{h}, {b} rebonds par chemin. BVH parcouru en logiciel : aucun cœur RT utilisé.",
        "Path tracing Vulkan: {device}, {tris} triangoli (BVH di {nodes} nodi, costruito sulla CPU), {w}×{h}, {b} rimbalzi per cammino. BVH percorso in software: nessun core RT usato.",
        "Path tracing em Vulkan: {device}, {tris} triângulos (BVH de {nodes} nós, montado na CPU), {w}×{h}, {b} ricochetes por caminho. BVH percorrido em software: não usa núcleos RT.",
        "Vulkan 路径追踪：{device}，{tris} 个三角形（BVH {nodes} 个节点，在 CPU 上构建），{w}×{h}，每条路径 {b} 次反弹。BVH 由软件遍历：不使用 RT 核心。",
        "Vulkan パストレーシング：{device}、三角形 {tris} 個（BVH {nodes} ノード、CPU で構築）、{w}×{h}、1 パスあたり {b} バウンス。BVH はソフトウェアで走査：RT コアは使いません。",
        "Vulkan 경로 추적: {device}, 삼각형 {tris}개(BVH {nodes} 노드, CPU에서 생성), {w}×{h}, 경로당 {b}회 반사. BVH는 소프트웨어로 탐색: RT 코어를 쓰지 않습니다."),
    "bench.view.pathtrace_off": _l(
        "Sin path tracing en Vulkan ({reason}); la carga es una demo y no mide trabajo.",
        "No Vulkan path tracing ({reason}); the load is a demo and measures no work.",
        "Pas de path tracing Vulkan ({reason}) ; la charge est une démo et ne mesure aucun travail.",
        "Niente path tracing Vulkan ({reason}); il carico è una demo e non misura lavoro.",
        "Sem path tracing em Vulkan ({reason}); a carga é uma demo e não mede trabalho.",
        "未使用 Vulkan 路径追踪（{reason}）；负载是演示程序，不衡量工作量。",
        "Vulkan パストレーシングなし（{reason}）。負荷はデモで、作業量は測りません。",
        "Vulkan 경로 추적 없음({reason}); 부하는 데모라 작업량을 재지 않습니다."),
    "bench.view.failed": _l("El benchmark falló", "The benchmark failed", "Le benchmark a échoué",
                            "Il benchmark è fallito", "O benchmark falhou", "基准测试失败",
                            "ベンチマークに失敗しました", "벤치마크 실패"),
}

VERDICT_KEYS = {"stable": "bench.v.stable", "throttling": "bench.v.throttling",
                "headroom": "bench.v.headroom", None: "bench.v.none"}
EXPLAIN_KEYS = {"stable": "bench.v.explain_stable", "throttling": "bench.v.explain_throttling",
                "headroom": "bench.v.explain_headroom", None: "bench.v.explain_none"}
_GHZ_PARAMS = {"clock_low": ("value", "max")}


def fmt_num(value, digits: int = 1) -> str:
    """12.0 -> "12", 12.345 -> "12.3"; None -> "--"."""
    if value is None:
        return "--"
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    text = f"{value:.{digits}f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def reason_params(reason: dict) -> dict:
    """Parameters of a reason, already formatted for the i18n template."""
    ghz = _GHZ_PARAMS.get(reason.get("code"), ())
    out = {}
    for key, value in reason.items():
        if key == "code":
            continue
        if key == "sensor":
            out[key] = str(value).upper()
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            out[key] = fmt_num(value, 2 if key in ghz else 1)
        else:
            out[key] = str(value)
    return out


def reason_text(reason: dict, t) -> str:
    key = f"bench.v.r.{reason.get('code')}"
    try:
        return t(key).format(**reason_params(reason))
    except (KeyError, IndexError, ValueError):
        return key   # reason from a newer schema with other parameters


def verdict_lines(verdict: dict | None, t) -> list[str]:
    if not verdict:
        return []
    v = verdict.get("verdict")
    lines = [f"{t('bench.v.title')}: {t(VERDICT_KEYS.get(v, 'bench.v.none'))}",
             f"  {t(EXPLAIN_KEYS.get(v, 'bench.v.explain_none'))}"]
    lines += [f"  · {reason_text(r, t)}" for r in verdict.get("reasons") or []]
    return lines


def fmt_rate(value, unit: str) -> str:
    if value is None:
        return "--"
    if unit == "iter/s" and value >= 1e6:
        return f"{fmt_num(value / 1e6, 1)} M {unit}"
    if unit == "paths/s":
        return f"{fmt_num(value / 1e6, 2)} M {unit}"
    if unit == "GFLOP/s":
        return f"{fmt_num(value, 1)} {unit}"
    return f"{fmt_num(value, 0)} {unit}"


AVX_REASON_KEYS = {"no_compiler": "bench.split.avx_no_cc", "not_x86": "bench.split.avx_not_x86",
                   "build_failed": "bench.split.avx_failed", "probe_failed": "bench.split.avx_failed",
                   "source_missing": "bench.split.avx_failed"}


def avx_note_key(avx: dict) -> str:
    """Which note explains the AVX columns, or why there are none (older results: avx_note)."""
    if avx.get("measured"):
        return "bench.split.avx_measured"
    return AVX_REASON_KEYS.get(avx.get("reason"), "bench.split.avx_note")


def split_rows(split: dict, t) -> tuple[list[str], list[list[str]]]:
    """(header, rows) of the group × type table, per-thread values."""
    kinds = split.get("kinds") or []
    head = [t("bench.split.col_group"), t("bench.split.col_threads")] + [t(f"bench.split.kind_{k}") for k in kinds]
    rows = []
    for group in split.get("groups") or []:
        name = t(f"bench.split.group_{group.get('name')}")
        if not group.get("pinned"):
            name += f" ({t('bench.split.unpinned')})"
        res = group.get("results") or {}
        rows.append([name, f"{group.get('threads', '--')} · {group.get('cpus', '')}"] + [
            fmt_rate((res.get(k) or {}).get("per_thread"), (res.get(k) or {}).get("unit", "")) for k in kinds])
    return head, rows


def split_lines(split: dict | None, t) -> list[str]:
    if not split:
        return []
    head, rows = split_rows(split, t)
    widths = [max(len(r[i]) for r in [head] + rows) for i in range(len(head))]
    fmt_row = lambda r: "  " + "  ".join(c.ljust(widths[i]) for i, c in enumerate(r)).rstrip()  # noqa: E731
    lines = [t("bench.split.title"), fmt_row(head)] + [fmt_row(r) for r in rows]
    lines.append("  " + t("bench.split.note", seconds=split.get("seconds", "--"),
                          warmup=split.get("warmup_seconds", "--"), elapsed=fmt_num(split.get("elapsed_s"))))
    avx = split.get("avx") or {}
    lines.append("  " + t(avx_note_key(avx), compiler=avx.get("compiler") or "cc"))
    return lines


def pathtrace_lines(pt: dict | None, t) -> list[str]:
    """One line on the GPU load: what the path tracer rendered, or why it did not run."""
    if not pt:
        return []
    if pt.get("used"):
        return [t("bench.view.pathtrace", device=pt.get("device") or "GPU",
                  tris=fmt_num(pt.get("triangles"), 0), nodes=fmt_num(pt.get("bvh_nodes"), 0),
                  w=pt.get("width", "--"), h=pt.get("height", "--"), b=pt.get("bounces", "--"))]
    if pt.get("reason"):
        return [t("bench.view.pathtrace_off", reason=pt["reason"])]
    return []


def render_text(result: dict, t) -> str:
    """Terminal report: header, verdict with reasons, percentiles, throughput and split."""
    if not result.get("ok"):
        return f"{t('bench.view.failed')}: {result.get('err', '')}".rstrip(": ")
    lines = []
    kind = result.get("kind") or "cpu"
    if kind != "cpu_split":
        lines.append(f"{kind.upper()} · {result.get('seconds', '--')} s × {result.get('repetitions', 1)}"
                     f" · {result.get('tool', '')}".rstrip(" ·"))
        lines += verdict_lines(result.get("verdict"), t)
        sig = (result.get("verdict") or {}).get("signals") or {}
        temp_key = sig.get("temp_key") or ("gpu_temp" if kind == "gpu" else "cpu_temp")
        st = ((result.get("stats") or {}).get("aggregate") or {}).get(temp_key)
        if st:
            sensor = "GPU" if kind == "gpu" else "CPU"
            lines.append(f"{t('bench.view.temp', sensor=sensor)}: "
                         f"{fmt_num(st.get('p50'))} / {fmt_num(st.get('p95'))} / {fmt_num(st.get('p99'))} °C")
        thr = result.get("throughput") or {}
        if thr.get("score_ips") is not None:
            lines.append(f"{t('bench.view.throughput')}: {fmt_rate(thr['score_ips'], thr.get('unit', 'iter/s'))}")
        lines += pathtrace_lines(result.get("pathtrace"), t)
    lines += split_lines(result.get("cpu_split"), t)
    return "\n".join(lines)
