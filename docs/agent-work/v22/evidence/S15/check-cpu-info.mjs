export default async ({ ev, call, sleep, shot }) => {
  await ev(`(() => { const style=document.createElement('style'); style.textContent='*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}'; document.head.appendChild(style); return true; })()`);
  let passed = 0, failed = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
    ok ? passed++ : failed++;
  };
  const click = async (selector) => {
    await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' }); true`);
    const point = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await sleep(100);
  };
  const key = async (value, code = value) => {
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: value, code });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code });
    await sleep(100);
  };
  const state = () => ev(`(() => {
    const modal = document.getElementById('cores-modal');
    return { visible: !modal.classList.contains('hidden'), role: modal.getAttribute('role'),
      focus: document.activeElement.id,
      tabs: [...modal.querySelectorAll('[role="tab"]')].map((tab) => ({ id: tab.id,
        selected: tab.getAttribute('aria-selected'), index: tab.tabIndex,
        panel: document.getElementById(tab.getAttribute('aria-controls')).classList.contains('hidden') })),
      rows: Object.fromEntries([...modal.querySelectorAll('[data-cpu-info]')].map((row) => [row.dataset.cpuInfo, row.querySelector('dd').firstChild.textContent])) };
  })()`);

  await click('#procs-cores-btn');
  let result = await state();
  check('Núcleos abre como diálogo y enfoca la pestaña seleccionada', result.visible && result.role === 'dialog' && result.focus === 'cores-tab-grid');
  check('tablist tiene una sola parada y paneles relacionados', result.tabs.length === 2 && result.tabs[0].selected === 'true' && result.tabs[0].index === 0 && !result.tabs[0].panel && result.tabs[1].index === -1 && result.tabs[1].panel);
  await key('ArrowRight'); result = await state();
  check('flecha derecha activa Información y mueve el foco', result.focus === 'cores-tab-info' && result.tabs[1].selected === 'true' && !result.tabs[1].panel && result.tabs[0].panel);
  check('Intel: topología explícita 14 físicos, 20 lógicos, 6 P y 8 E', result.rows.physical_cores === '14' && result.rows.logical_cpus === '20' && result.rows.performance_cores === '6' && result.rows.efficiency_cores === '8', JSON.stringify(result.rows));
  check('caché y frecuencia tienen unidades; microcódigo visible', result.rows.l3 === '24 MiB' && /GHz$/.test(result.rows.base_ghz) && /GHz$/.test(result.rows.max_ghz) && !!result.rows.microcode);
  await key('Tab'); result = await state();
  check('Tab llega al panel de información para permitir desplazamiento', result.focus === 'cores-panel-info');
  await key('Escape'); result = await state();
  check('Escape cierra y devuelve el foco al botón de origen', !result.visible && result.focus === 'procs-cores-btn');
  await click('#procs-cores-btn'); result = await state();
  check('reabrir conserva Información y su foco', result.visible && result.focus === 'cores-tab-info');
  await key('Home'); result = await state();
  check('Home selecciona Núcleos', result.focus === 'cores-tab-grid' && result.tabs[0].selected === 'true');
  await click('#cores-grid .core-tile');
  check('detalle de núcleo abre con foco en Cerrar', await ev(`!document.getElementById('core-detail-modal').classList.contains('hidden') && document.activeElement.id === 'core-detail-close'`));
  await key('Escape');
  check('Escape en detalle conserva rejilla y devuelve foco a su núcleo', await ev(`document.getElementById('core-detail-modal').classList.contains('hidden') && !document.getElementById('cores-modal').classList.contains('hidden') && document.activeElement.classList.contains('core-tile')`));
  await click('#cores-tab-grid');
  await key('End'); result = await state();
  check('End selecciona Información', result.focus === 'cores-tab-info' && result.tabs[1].selected === 'true');
  await key('ArrowRight'); result = await state();
  check('flecha desde la última pestaña vuelve a la primera', result.focus === 'cores-tab-grid');
  await click('#cores-tab-info');
  for (const lang of ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
    const translated = await ev(`(() => { i18n.set('${lang}'); const row = (key) => document.querySelector('[data-cpu-info="' + key + '"] dd').firstChild.textContent;
      return { label: document.querySelector('[data-cpu-info="model"] dt').textContent, expected: t('cpu.info.model'),
        supported: row('virtualization_supported'), firmware: row('virtualization_firmware'),
        nested: row('virtualization_nested'), yes: t('cpu.info.yes'), no: t('cpu.info.no'), unknown: t('cpu.info.unknown'),
        tab: document.getElementById('cores-tab-info').textContent, expectedTab: t('cpu.info.tab_info') }; })()`);
    check(`${lang}: traducción real y virtualización separada`, translated.label === translated.expected && translated.tab === translated.expectedTab && translated.supported === translated.yes && translated.firmware === translated.unknown && translated.nested === translated.no, JSON.stringify(translated));
  }
  await ev(`i18n.set('es'); true`);
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const layout = await ev(`(() => { const modal=document.querySelector('#cores-modal .cores-card'); const panel=document.getElementById('cores-panel-info'); const r=modal.getBoundingClientRect(); return { width: r.width, left: r.left, right: r.right, top:r.top, bottom:r.bottom, viewport: innerWidth, height: innerHeight, overflow: panel.scrollWidth > panel.clientWidth + 1 }; })()`);
    check(`${width}×${height}: información legible sin desborde horizontal`, layout.width > 0 && !layout.overflow && layout.left >= 0 && layout.right <= layout.viewport && layout.top >= 0 && layout.bottom <= layout.height + 1, JSON.stringify(layout));
    if (process.env.ROG_EVIDENCE_DIR && shot) await shot(process.env.ROG_EVIDENCE_DIR + '/cpu-info-' + width + '.png');
  }
  await click('#cores-close'); result = await state();
  check('Cerrar devuelve foco y permite volver a abrir', !result.visible && result.focus === 'procs-cores-btn');
  await click('#cpu-block'); result = await state();
  check('tarjeta CPU abre el mismo detalle', result.visible);
  await key('Escape');
  check('Escape devuelve foco a tarjeta CPU', await ev(`document.activeElement.id === 'cpu-block'`));
  await key('Enter'); result = await state();
  check('Enter abre el detalle desde tarjeta CPU', result.visible);
  await key('Escape');
  console.log(`${passed}/${passed + failed} aserciones OK`);
  console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
  if (failed) throw new Error(`${failed} comprobaciones de Información CPU fallaron`);
};
