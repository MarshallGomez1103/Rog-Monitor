export default async ({ev,call,sleep}) => {
  const selector='#procs-body tr[data-pid]';
  await ev(`document.querySelector('${selector}').scrollIntoView({block:'center'});true`);
  const point=await ev(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  await sleep(250);
  const cancelled=await ev(`!document.getElementById('confirm-modal') || document.getElementById('confirm-modal').classList.contains('hidden')`);
  const invalid=await ev(`window.rog.killProcess('321invalid')`);
  if(!cancelled || invalid.reason_code !== 'invalid_pid') throw Error('Confirmación main o PID estricto incorrectos');
  console.log('2/2 aserciones renderer OK; comprobar FIXTURE_CONFIRM en el log del arnés.');
  console.log('RESULT: PASS');
};
