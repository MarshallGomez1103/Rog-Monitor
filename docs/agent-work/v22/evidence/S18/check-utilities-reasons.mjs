export default async ({ev, call, shot, sleep}) => {
  let pass=0, fail=0;
  const check=(name,ok,detail='')=>{console.log(`${ok?'PASS':'FAIL'} ${name} ${detail}`);ok?pass++:fail++;};
  const click=async selector=>{
    await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'});true`);
    const p=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
    await call('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1});
    await call('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1});
    await sleep(150);
  };
  await click('#procs-cores-btn');
  check('núcleos abre con ratón real',await ev(`!document.getElementById('cores-modal').classList.contains('hidden')`));
  const cores=await ev(`(()=>[...document.querySelectorAll('#cores-grid .core-tile')].map(x=>({text:x.querySelector('.core-temp').textContent,cls:x.className})))()`);
  check('núcleos conserva clasificación con umbrales60/78/90',cores.length>0&&cores.every(x=>{const n=parseFloat(x.text);return x.cls.includes(Number.isNaN(n)?'c-na':n<60?'c-cold':n<78?'c-normal':n<90?'c-hot':'c-crit')}),JSON.stringify(cores));
  await click('#cores-close');
  await click('[data-menu-toggle="tools"]'); await click('#power-btn'); await sleep(300);
  await click('#power-tabs [data-tab="gpu"]');
  for(const lang of ['es','en','fr','it','pt','zh','ja','ko']) {
    const state=await ev(`(()=>{i18n.set('${lang}');const e=document.querySelector('#power-gpu-panel [data-key="base_clock_offset"] .power-control-reason');return{reason:e?.textContent,expected:t('capability.reason.nvml_unavailable')}})()`);
    check(lang+': razón visible traduce por código estando abierto',state?.reason===state?.expected&&!!state?.reason,JSON.stringify(state));
  }
  await click('#power-cancel');
  const tokenCheck=await ev(`(()=>{const keys=['--state-cold','--state-normal','--state-hot','--state-critical','--state-warn','--state-cold-glow','--state-normal-glow','--state-hot-glow','--state-critical-glow'];const themes=['magma','nebula','oceano','glaciar','reactor','grafito','neon','atardecer','neon-nights','cyberpunk','aurora','alba'];const bad=[];for(const theme of themes)for(const mode of ['dark','light']){document.documentElement.dataset.theme=theme;document.documentElement.dataset.mode=mode;const s=getComputedStyle(document.documentElement);for(const k of keys)if(!s.getPropertyValue(k).trim())bad.push([theme,mode,k])}return{bad,count:themes.length*2*keys.length}})()`);
  check('tokens de estado definidos en12temas×2modos',!tokenCheck?.bad?.length,JSON.stringify(tokenCheck));
  console.log(`${pass}/${pass+fail} aserciones OK\nRESULT: ${fail?'FAIL':'PASS'}`);
  if(fail)throw Error(`${fail} comprobaciones fallaron`);
};
