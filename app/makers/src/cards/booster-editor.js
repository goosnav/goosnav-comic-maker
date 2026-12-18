import {newBooster,initialPlacement,PACK_WIDTH,PACK_HEIGHT,PACK_PPI} from './booster-model.js';
import {boosterRenderer} from './booster-render.js';
import {openScan,releaseImage} from './drawing-source.js';
import {editDrawing,renderDrawing} from './drawings.js';
import {exportName} from './project.js';

const number = (key,label,min,max) => `<label>${label}<input data-bp-field="${key}" type="number" min="${min}" max="${max}" step="1"></label>`;
const template = `
  <header class="titlebar"><h2 id="booster-editor-title">Booster pack art</h2><button class="fw-close" type="button" data-bp="close" aria-label="Close booster pack editor">×</button></header>
  <div class="bp-body">
    <section class="bp-proof" aria-label="Booster pack proof"><h3 class="fw-heading">Pack artwork</h3>
      <div class="bp-mat"><div data-bp-proof></div></div>
      <div class="bp-size">4,367 × 3,000 px · 600 ppi · 7.28 × 5 in</div>
    </section>
    <section class="bp-settings" aria-label="Pack settings"><h3 class="fw-heading">Pack details</h3>
      <label>Pack name<input data-bp-field="name" maxlength="100"></label>
      ${number('count','Cards per pack',1,999)}
      <label>Additional credit<input data-bp-field="credit" maxlength="120"></label>
      <h3 class="fw-heading">Artwork</h3>
      <label>Backdrop<select data-bp-field="backdrop"><option value="poseidon">Original Poseidon scene</option><option value="paper">Plain sky</option></select></label>
      <button type="button" data-bp="choose">Upload artwork…</button>
      <input type="file" data-bp-file hidden accept=".png,.jpg,.jpeg,.webp,.avif,.bmp,.gif,.tif,.tiff">
      <div data-bp-image-controls>
        <p data-bp-name></p><label>Fit<select data-bp-field="fit"><option value="contain">Contain</option><option value="cover">Cover</option></select></label>
        <div class="bp-pair">${number('scale','Scale (%)',5,500)}${number('angle','Rotation (°)',-180,180)}
          ${number('x','Center X (%)',-100,200)}${number('y','Center Y (%)',-100,200)}</div>
        <div class="bp-actions"><button type="button" data-bp="ink">Crop &amp; clean ink…</button><button type="button" data-bp="original" hidden>Use original pixels</button></div>
        <div class="bp-actions"><button type="button" data-bp="reset">Reset placement</button><button type="button" data-bp="remove">Remove art</button></div>
      </div>
    </section>
  </div>
  <footer><span role="status" data-bp-status></span><button type="button" data-bp="save">Save project…</button><button type="button" class="primary" data-bp="export">Export print PNG</button></footer>`;

async function previewImage(blob,ink) {
  if(ink)return renderDrawing(blob,ink.region,ink.edits,{maxSide:1200,trim:false});
  const image = await (await openScan(blob)).read(0);
  try {
    const factor = Math.min(1,1200/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.width*factor));canvas.height=Math.max(1,Math.round(image.height*factor));
    const ctx=canvas.getContext('2d');
    ctx.imageSmoothingQuality='high';ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas;
  } finally {releaseImage(image);}
}

export function openBoosterEditor({root, deck, sources, changed, send, save}) {
  const opener=root.querySelector('[data-act=booster]');
  const dialog=document.createElement('dialog');
  dialog.className='ck-booster';dialog.setAttribute('aria-labelledby','booster-editor-title');dialog.innerHTML=template;
  const q=sel=>dialog.querySelector(sel), cmd=k=>q('[data-bp="'+k+'"]');
  const status=text=>{q('[data-bp-status]').textContent=text;};
  const wrap=q('[data-bp-proof]'), file=q('[data-bp-file]');
  const inputs=[...dialog.querySelectorAll('[data-bp-field]')];
  const render=boosterRenderer();
  const model=deck.booster || newBooster();
  const notify=()=>{deck.booster=model;changed();};
  let cachedArt=null,renderTicket=0,fileTicket=0,frame=null,loading=false,exporting=false,closed=false,drag=null;
  const source=()=>model.source && sources.get(model.source.id);
  function controls() {
    for(const el of inputs) {
      if(document.activeElement!==el || el.tagName==='SELECT') el.value=model[el.dataset.bpField];
    }
    const missing=model.source && !source();
    q('[data-bp-image-controls]').hidden=!model.source;
    q('[data-bp-name]').textContent=model.source?.path || '';
    cmd('choose').textContent=missing?'Reconnect artwork…':model.source?'Replace artwork…':'Upload artwork…';
    cmd('choose').disabled=loading || exporting;
    cmd('ink').disabled=cmd('original').disabled=!source() || loading || exporting;
    cmd('original').hidden=!model.ink;
    cmd('save').hidden=!save;
    cmd('save').disabled=!!missing || loading || exporting;
    cmd('export').disabled=!!missing || loading || exporting;
    cmd('reset').disabled=loading || exporting;cmd('remove').disabled=loading || exporting;
    wrap.classList.toggle('bp-can-move',!!model.source && !missing);
    wrap.tabIndex=model.source && !missing?0:-1;
    wrap.title=model.source?'Drag the artwork. Arrow keys move it 1%.':'';
    wrap.setAttribute('aria-label',model.source?'Move booster artwork':'Booster pack artwork');
  }
  function clearProof() {
    const old=wrap.querySelector('canvas');
    if(old)releaseImage(old);
    wrap.replaceChildren();
  }
  function redraw() {
    const ticket=++renderTicket;
    if(frame!==null) cancelAnimationFrame(frame);
    frame=requestAnimationFrame(async()=>{
      frame=null;
      try {
        const canvas=await render.render({...model},cachedArt);
        if(ticket!==renderTicket || closed) {releaseImage(canvas);return;}
        canvas.setAttribute('aria-label','Booster pack print preview');clearProof();wrap.append(canvas);
      } catch(e) {
        if(ticket===renderTicket && !closed) {clearProof();status(e.message);}
      }
    });
  }
  function update(patch) {Object.assign(model,patch);notify();controls();redraw();}
  function dropCache() {if(cachedArt)releaseImage(cachedArt);cachedArt=null;}
  function forgetSource() {
    if(model.source && !deck.pages.some(p=>p.id===model.source.id))sources.delete(model.source.id);
  }
  async function choose(blob, restoring=false) {
    if(!blob)return;
    const ticket=++fileTicket;
    loading=true;controls();status('Opening artwork…');
    try {
      const path=blob.webkitRelativePath || blob.name;
      const matches=rec=>rec?.size===blob.size && (rec.path===path || rec.path.split('/').at(-1)===path) &&
        (!rec.modified || !blob.lastModified || rec.modified===blob.lastModified);
      const same=restoring || matches(model.source);
      if(!same && model.source && !source())throw Error('Choose the original '+model.source.path+', or use Remove art to replace it.');
      const preview=await previewImage(blob,same?model.ink:null);
      if(closed || ticket!==fileTicket) {releaseImage(preview);return;}
      if(!restoring) {
        const matchingPages=deck.pages.filter(matches);
        const existing=same?model.source:matchingPages.length===1?matchingPages[0]:null;
        const rec=existing || {id:crypto.randomUUID(),path,size:blob.size,mime:blob.type,modified:blob.lastModified};
        if(!same) {forgetSource();Object.assign(model,{...initialPlacement,ink:null});if(!model.source)model.backdrop='paper';}
        model.source=rec;sources.set(rec.id,blob);notify();
      }
      dropCache();cachedArt=preview;redraw();status('Drag the artwork or use the placement fields.');
    } catch(e) {
      if(!closed && ticket===fileTicket)status(e.message);
    } finally {
      if(ticket===fileTicket && !closed) {loading=false;controls();}
    }
  }
  async function changeInk(useOriginal) {
    const blob=source();
    if(!blob || loading || exporting)return;
    loading=true;controls();
    try {
      const ink=useOriginal?null:await editDrawing({source:blob,...model.ink,title:model.source.path});
      if(closed || (!useOriginal && !ink))return;
      const preview=await previewImage(blob,ink);
      if(closed) {releaseImage(preview);return;}
      dropCache();cachedArt=preview;update({ink});status(useOriginal?'Original artwork restored.':'Ink edits applied.');
    } catch(e) {if(!closed)status(e.message);}
    finally {if(!closed) {loading=false;controls();}}
  }
  for(const el of inputs){
    const key=el.dataset.bpField;
    el.oninput=()=>{
      if(el.type==='number' && (el.value==='' || !el.validity.valid))return;
      update({[key]:el.type==='number'?el.valueAsNumber:el.value});
    };
    el.onblur=()=>{el.value=model[key];};
  }
  const constrain=n=>Math.min(200,Math.max(-100,Math.round(n)));
  wrap.onpointerdown=e=>{
    if(!source() || !cachedArt || loading || exporting || e.button!==0)return;
    drag={id:e.pointerId,sx:e.clientX,sy:e.clientY,x:model.x,y:model.y};
    wrap.setPointerCapture(e.pointerId);wrap.focus({preventScroll:true});e.preventDefault();
  };
  wrap.onpointermove=e=>{
    if(!drag || drag.id!==e.pointerId)return;
    const bounds=wrap.getBoundingClientRect();
    update({x:constrain(drag.x+(e.clientX-drag.sx)*100/bounds.width),y:constrain(drag.y+(e.clientY-drag.sy)*100/bounds.height)});
  };
  wrap.onlostpointercapture=()=>{drag=null;};
  wrap.onpointerup=e=>{if(wrap.hasPointerCapture(e.pointerId))wrap.releasePointerCapture(e.pointerId);};
  wrap.onkeydown=e=>{
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(!delta || !source())return;
    e.preventDefault();const d=e.shiftKey?10:1;update({x:constrain(model.x+d*delta[0]),y:constrain(model.y+d*delta[1])});
  };
  cmd('choose').onclick=()=>file.click();
  file.onchange=()=>{const upload=file.files[0];file.value='';void choose(upload);};
  cmd('reset').onclick=()=>update(initialPlacement);
  cmd('ink').onclick=()=>changeInk(false);
  cmd('original').onclick=()=>changeInk(true);
  cmd('remove').onclick=()=>{forgetSource();dropCache();update({source:null,ink:null,...initialPlacement});status('Uploaded artwork removed.');};
  cmd('close').onclick=()=>dialog.close();
  cmd('save').onclick=async()=>{try{if(!deck.booster)notify();await save();status('Project download started.');}catch(e){status(e.message);}};
  dialog.addEventListener('keydown',e=>{
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s' && save) {
      e.preventDefault();e.stopPropagation();if(!cmd('save').disabled)cmd('save').click();
    }
  });
  cmd('export').onclick=async()=>{
    let image;
    const snapshot=structuredClone(model), blob=source();
    exporting=true;controls();status('Rendering print artwork…');
    try {
      if(blob)image=snapshot.ink?await renderDrawing(blob,snapshot.ink.region,snapshot.ink.edits,{trim:false}):await (await openScan(blob)).read(0);
      const png=await render.png(snapshot,image);
      if(!closed) {send(png,exportName(snapshot.name || deck.title)+'-booster.png');status('Exported '+PACK_WIDTH+' × '+PACK_HEIGHT+' pixels at '+PACK_PPI+' ppi.');}
    } catch(e) {if(!closed)status(e.message);}
    finally {if(image)releaseImage(image);exporting=false;if(!closed)controls();}
  };
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{
      closed=true;fileTicket++;renderTicket++;if(frame!==null)cancelAnimationFrame(frame);
      clearProof();dropCache();dialog.remove();resolve();
      // Card Maker releases its command bar after this dialog promise resolves.
      requestAnimationFrame(()=>{if(opener?.isConnected && !root.hidden && document.activeElement===document.body)opener.focus({preventScroll:true});});
    },{once:true});
    root.append(dialog);controls();dialog.showModal();
    if(source()) void choose(source(),true);
    else if(model.source)status('Reconnect '+model.source.path+' to resume editing.');
    else redraw();
  });
}
