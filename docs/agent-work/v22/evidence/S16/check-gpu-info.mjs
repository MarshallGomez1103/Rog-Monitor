export default async ({ ev, call, sleep, shot, setGpuFixture, getGpuApiCalls }) => {
  if (!setGpuFixture || !getGpuApiCalls) throw new Error('Esta prueba necesita las fuentes simuladas de GPU y el contador de consultas.');
  let passed = 0, failed = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); ok ? passed++ : failed++;
  };
  await ev(`(() => { const style=document.createElement('style'); style.textContent='*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}'; document.head.appendChild(style); })()`);
  const click = async (selector) => {
    await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({behavior:'instant',block:'center'}); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    const point = await ev(`(() => { const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2; return {x,y,hit:e.contains(document.elementFromPoint(x,y))}; })()`);
    if (!point?.hit) throw new Error('Control cubierto o fuera de la ventana: ' + selector);
    delete point.hit;
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await sleep(100);
  };
  const key = async (value, code = value, modifiers = 0) => {
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: value, code, modifiers });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code, modifiers });
    await sleep(100);
  };
  const fixture = async (value, state) => {
    await setGpuFixture(value);
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      if (await ev(`document.getElementById('gpu-info-modal')?.dataset.state === ${JSON.stringify(state)}`)) return;
    }
    throw new Error('No llegó el estado simulado: ' + state);
  };
  const read = () => ev(`(() => {
    const m=document.getElementById('gpu-info-modal');
    return {visible:!m.classList.contains('hidden'),state:m.dataset.state,focus:document.activeElement.id,
      disabled:document.getElementById('gpu-info-query').disabled,status:document.getElementById('gpu-info-status').textContent,
      rows:Object.fromEntries([...m.querySelectorAll('[data-gpu-info]')].map(e=>[e.dataset.gpuInfo,e.querySelector('dd').firstChild.textContent])),
      meters:m.querySelectorAll('meter').length};
  })()`);
  check('estilos del detalle GPU cargados', await ev(`!![...document.styleSheets].find(sheet=>sheet.href?.endsWith('/styles/gpu-info.css'))`));
  await setGpuFixture({}); await sleep(600);
  const before = await getGpuApiCalls();
  await click('#gpu-block');
  let result = await read();
  check('clic tarjeta GPU abre diálogo y enfoca Cerrar', result.visible && result.focus === 'gpu-info-close' && await ev(`document.getElementById('gpu-info-modal').getAttribute('role')==='dialog'`));
  check('métricas activas conservan unidades y porcentajes reales', result.rows.util_overall === '25 %' && result.rows.encoder === '0 %' && result.rows.vram_total_mib === '8192 MiB' && result.meters === 3, JSON.stringify(result.rows));
  check('3D/copia permanecen no disponibles', result.rows.engine_3d === await ev(`t('gpu.info.unknown')`) && result.rows.engine_copy === await ev(`t('gpu.info.unknown')`));
  await sleep(700);
  check('abrir y recibir ticks no consulta APIs', await getGpuApiCalls() === before);
  await key('Tab'); check('Tab queda dentro del modal', await ev(`document.activeElement.id==='gpu-info-query'`));
  await key('Tab', 'Tab', 8); check('Shift+Tab retorna a Cerrar', await ev(`document.activeElement.id==='gpu-info-close'`));
  await click('#gpu-info-query'); await sleep(200); result = await read();
  check('consulta explícita llama una vez al backend simulado', await getGpuApiCalls() === before + 1);
  check('Vulkan/OpenGL identifican el dispositivo reportado', /Fixture integrated GPU/.test(result.rows.vulkan) && /Fixture integrated renderer/.test(result.rows.opengl), JSON.stringify({vulkan:result.rows.vulkan,opengl:result.rows.opengl}));
  await click('#gpu-info-query'); check('caché 300s evita repetir consulta por clic', await getGpuApiCalls() === before + 1);
  const unknown = await ev(`t('gpu.info.unknown')`);
  for (const state of ['asleep', 'disabled', 'unavailable']) {
    await fixture({ state, reason_code: 'runtime_unknown' }, state); result = await read();
    check(`${state}: estado claro y consulta deshabilitada`, result.disabled && Object.values(result.rows).every(value => value === unknown));
  }
  await fixture({ state:'active', reason_code:'nvml_unavailable', api_error:true }, 'active');
  await click('#gpu-info-query'); result = await read();
  check('fallo de API ofrece error visible y permite reintentar', !result.disabled && result.status === await ev(`t('gpu.info.api_error')`));
  const previous = await getGpuApiCalls();
  await fixture({state:'active',encoder:{supported:true,value:12,unit:'%',source:'fixture',ts:1,stale:true}}, 'active');
  await sleep(600);
  check('muestra antigua está identificada como tal', await ev(`!!document.querySelector('[data-gpu-info="encoder"] .gpu-info-stale')`));
  for (const lang of ['es','en','fr','it','pt','zh','ja','ko']) {
    const translated = await ev(`(() => { i18n.set('${lang}'); return {label:document.querySelector('[data-gpu-info="cuda"] dt').textContent,expected:t('gpu.info.cuda'),close:document.getElementById('gpu-info-close').textContent,expectedClose:t('gpu.info.close')}; })()`);
    check(`${lang}: detalle y cierre traducidos`, translated.label === translated.expected && translated.close === translated.expectedClose);
  }
  check('cambio de idiomas no consulta APIs', await getGpuApiCalls() === previous);
  for (const [width,height] of [[1280,720],[1920,1080]]) {
    await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    const layout=await ev(`(() => {const e=document.querySelector('.gpu-info-card'),r=e.getBoundingClientRect();return{width:r.width,left:r.left,right:r.right,top:r.top,bottom:r.bottom,overflow:e.scrollWidth>e.clientWidth+1,w:innerWidth,h:innerHeight}})()`);
    check(`${width}×${height}: modal visible y sin desborde horizontal`, layout.width>0&&!layout.overflow&&layout.left>=0&&layout.right<=layout.w&&layout.top>=0&&layout.bottom<=layout.h+1,JSON.stringify(layout));
    if (process.env.ROG_EVIDENCE_DIR && shot) await shot(process.env.ROG_EVIDENCE_DIR + '/gpu-info-' + width + '.png');
  }
  await key('Escape'); result=await read();
  check('Escape cierra y restaura foco a tarjeta GPU',!result.visible&&result.focus==='gpu-block');
  await key('Enter'); result=await read(); check('Enter en tarjeta vuelve a abrir',result.visible);
  await call('Input.dispatchMouseEvent',{type:'mousePressed',x:5,y:50,button:'left',clickCount:1});
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',x:5,y:50,button:'left',clickCount:1});
  result=await read();check('clic fuera cierra',!result.visible);
  await key(' ','Space');await click('#gpu-info-close');result=await read();check('Espacio abre y botón Cerrar cierra',!result.visible&&result.focus==='gpu-block');
  console.log(`${passed}/${passed+failed} aserciones OK\nRESULT: ${failed?'FAIL':'PASS'}`);
  if(failed)throw new Error(`${failed} comprobaciones GPU fallaron`);
};
