import {unionRects} from './source-analysis.js';
import {releaseImage} from '../cards/drawing-source.js';

const template=`
  <header class="titlebar"><h2 id="book-source-heading" tabindex="-1" autofocus>Panel selection</h2>
    <span data-name></span><button type="button" class="fw-close" data-close aria-label="Close panel selection"></button></header>
  <details class="bs-settings"><summary>Sheet settings</summary><div class="bs-tools">
    <label>Angle (°) <input data-angle type="number" min="-180" max="180" step=".1"></label>
    <button data-turn="-90">Rotate left</button><button data-turn="90">Rotate right</button>
    <button data-detect>Detect panels</button><button data-gaps>Find gaps</button>
    <label>Sheet width (in) <input data-size type="number" min=".01" max="200" step=".01"></label>
    <label>Finish <select data-ink><option value="book">Book default</option><option value="original">Original colors</option><option value="ink">Black ink</option></select></label>
  </div></details>
  <div class="bs-main"><aside><label>Reading order<select data-list size="9" aria-label="Panel reading order"></select></label>
    <div class="bs-actions"><button data-up>Earlier</button><button data-down>Later</button></div>
    <button data-add>Add panel</button><button data-remove>Remove panel</button>
  </aside><div class="bs-stage"><canvas data-sheet aria-label="Source sheet with numbered panel boundaries"></canvas></div></div>
  <div class="bs-coordinates" aria-label="Selected rectangle as percentages">
    <span>Bounds (%)</span>
    ${['x','y','w','h'].map((k,i)=>'<label>'+['Left','Top','Width','Height'][i]+' <input data-bound="'+k+'" type="number" min="0" max="100" step=".1"></label>').join('')}
  </div>
  <footer><p data-status aria-live="polite"></p><button data-cancel>Cancel</button><button class="primary" data-apply>Apply selection</button></footer>`;
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
function remap(r,before,after,degrees) {
  const angle=degrees*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  const pts=[[r.x,r.y],[r.x+r.w,r.y],[r.x,r.y+r.h],[r.x+r.w,r.y+r.h]].map(([x,y])=>{
    const u=(x-.5)*before.width,v=(y-.5)*before.height;
    return [clamp((c*u-s*v)/after.width+.5,0,1),clamp((s*u+c*v)/after.height+.5,0,1)];
  });
  const x=Math.min(...pts.map(p=>p[0])),y=Math.min(...pts.map(p=>p[1]));
  return {x,y,w:Math.max(...pts.map(p=>p[0]))-x,h:Math.max(...pts.map(p=>p[1]))-y};
}
export function editPanelSheet(item,adapter) {
  const dialog=document.createElement('dialog');dialog.className='book-art-dialog book-source-dialog';
  dialog.setAttribute('aria-labelledby','book-source-heading');dialog.innerHTML=template;
  const q=key=>dialog.querySelector('[data-'+key+']');
  const bounds=Array.from(dialog.querySelectorAll('[data-bound]'));
  const state=structuredClone(item);
  let selected=state.panels.length && state.capture!=='crop'?0:-1,adding=false,gesture=null,result=null;
  if(selected>=0 && state.panels[adapter.selectedPanel])selected=adapter.selectedPanel;
  let image=adapter.preview(state.angle);
  const canvas=q('sheet'),ctx=canvas.getContext('2d'),list=q('list'),status=q('status');
  const compact=window.matchMedia('(max-width: 650px), (max-width: 1000px) and (max-height: 500px) and (pointer: coarse)');
  function fitList(){
    if(compact.matches)list.removeAttribute('size');
    else list.size=9;
  }
  fitList();dialog.querySelector('.bs-settings').open=!compact.matches;
  q('name').textContent=item.name;q('name').title=item.name;
  q('size').value=Number((item.rawWidth/item.dpi).toFixed(3));q('ink').value=state.finish ?? 'book';
  const get=()=>selected===-1?state.crop:state.panels[selected];
  const set=r=>{
    if(selected===-1)state.crop=r;
    else {
      // Moving a crop invalidates its ink insets. Changing the reading
      // order alone keeps the exact original edge measurements.
      const {x,y,w,h}=r;
      state.panels[selected]={x,y,w,h};
    }
  };
  function useSelection(edited=true) {
    if(selected===-1)state.capture='crop';
    else {
      if(state.capture==='crop' || adapter.fullScan)state.capture='panels';
      if(!state.customCrop)state.crop=unionRects(state.panels);
    }
    if(edited){
      if(selected===-1)state.customCrop=true;
      state.panelsEdited=true;
    }
  }
  const fieldSync=()=>{for(const input of bounds)input.value=Number((get()[input.dataset.bound]*100).toFixed(3));};
  function paint() {
    canvas.width=image.width;canvas.height=image.height;ctx.drawImage(image,0,0);
    const {width:w,height:h}=canvas;
    const scale=Math.max(1,w/Math.max(1,canvas.getBoundingClientRect().width));
    const boxes=selected===-1?[[-1,state.crop]]:[...state.panels.entries()];
    // Keep the entire sheet visible. Bright regions are the only pixels
    // that will print, including when the strip keeps its original shape.
    ctx.fillStyle='rgba(19,24,31,.39)';ctx.fillRect(0,0,w,h);
    ctx.save();ctx.beginPath();
    for(const [,r] of boxes)ctx.rect(r.x*w,r.y*h,r.w*w,r.h*h);
    ctx.clip();ctx.drawImage(image,0,0);ctx.restore();
    for(const [index,b] of boxes.sort(([a],[b])=>Number(a===selected)-Number(b===selected))){
      const current=index===selected, x=b.x*w,y=b.y*h,bw=b.w*w,bh=b.h*h;
      ctx.lineWidth=(current?2:1)*scale;ctx.setLineDash(index===-1?[5*scale,4*scale]:[]);
      ctx.strokeStyle=current?'#9d392c':'#414141';ctx.strokeRect(x,y,bw,bh);ctx.setLineDash([]);
      if(index>=0 && !gesture){
        const room=y>=20*scale && !state.panels.some(p=>p!==b && p.x*w<x+20*scale && (p.x+p.w)*w>x && (p.y+p.h)*h>y-20*scale && p.y*h<y);
        const labelY=room?y-19*scale:y;
        ctx.fillStyle=current?'#8a3227':'#414141';ctx.fillRect(x,labelY,20*scale,17*scale);
        ctx.fillStyle='white';ctx.font='bold '+12*scale+'px sans-serif';ctx.fillText(String(index+1),x+3*scale,labelY+13*scale);
      }
      if(current)for(const px of [x,x+bw])for(const py of [y,y+bh]){
        ctx.fillStyle='white';ctx.fillRect(px-3*scale,py-3*scale,6*scale,6*scale);ctx.strokeRect(px-3*scale,py-3*scale,6*scale,6*scale);
      }
    }
  }
  function refresh() {
    list.replaceChildren(new Option('Single crop', '-1'), ...state.panels.map((_,i)=>new Option('Panel '+(i+1),String(i))));
    list.value=String(selected);q('remove').disabled=selected<0||state.panels.length===1;q('up').disabled=selected<=0;q('down').disabled=selected<0||selected===state.panels.length-1;
    q('add').setAttribute('aria-pressed',String(adding));q('angle').value=state.angle;
    fieldSync();paint();status.textContent=adding?'Drag a rectangle around the new panel.':
      selected===-1?'One crop includes everything inside the box.':'Only the bright areas print. Drag inside to move or drag a corner to resize.';
  }
  function angle(value) {
    if(!Number.isFinite(value))return;
    const correction=(((Math.round(value*10)/10+180)%360)+360)%360-180;
    const before=adapter.dimensions(state.angle),after=adapter.dimensions(correction);
    state.panels=state.panels.map(r=>remap(r,before,after,correction-state.angle));
    state.crop=remap(state.crop,before,after,correction-state.angle);
    state.angle=correction;Object.assign(state,after);
    useSelection();
    releaseImage(image);image=adapter.preview(correction);refresh();
    status.textContent='Check the adjusted boxes, or use Detect panels.';
  }
  q('angle').onchange=e=>{if(e.target.value==='')return refresh();angle(e.target.valueAsNumber);};
  for(const button of dialog.querySelectorAll('[data-turn]'))button.onclick=()=>angle(state.angle+Number(button.dataset.turn));
  function detect(method) {
    const detected=adapter.detect(state.angle,method);
    if(!detected.panels.length){status.textContent=detected.warning;return;}
    if(!state.customCrop)state.crop=detected.crop;
    state.panels=detected.panels;state.detection=detected.detection;
    selected=0;adding=false;useSelection(false);
    state.panelsEdited=method==='gaps' || !!state.customCrop;
    refresh();status.textContent=detected.warning||'Detected '+state.panels.length+' panels.';
  }
  q('detect').onclick=()=>detect('auto');
  q('gaps').onclick=()=>detect('gaps');
  q('add').onclick=event=>{
    if(event.detail===0){
      const b=state.crop;
      state.panels.push({x:b.x+b.w*.25,y:b.y+b.h*.25,w:b.w*.5,h:b.h*.5});
      selected=state.panels.length-1;useSelection();adding=false;refresh();bounds[0].focus();
    }else{adding=!adding;refresh();}
  };
  q('remove').onclick=()=>{state.panels.splice(selected,1);selected=Math.min(selected,state.panels.length-1);useSelection();adding=false;refresh();};
  function move(by){const [p]=state.panels.splice(selected,1);selected+=by;state.panels.splice(selected,0,p);useSelection();refresh();}
  q('up').onclick=()=>move(-1);q('down').onclick=()=>move(1);
  list.onchange=()=>{selected=Number(list.value);adding=false;useSelection(false);refresh();};
  bounds.forEach(input=>input.onchange=()=>{
    const r={...get()},key=input.dataset.bound,val=input.valueAsNumber/100,min=.0001;
    if(!Number.isFinite(val))return refresh();
    if(key==='x')r.x=clamp(val,0,1-r.w);if(key==='y')r.y=clamp(val,0,1-r.h);
    if(key==='w')r.w=clamp(val,min,1-r.x);if(key==='h')r.h=clamp(val,min,1-r.y);
    set(r);useSelection();refresh();
  });
  const point=e=>{const b=canvas.getBoundingClientRect();return [clamp((e.clientX-b.left)/b.width,0,1),clamp((e.clientY-b.top)/b.height,0,1)];};
  canvas.onpointerdown=e=>{
    if(gesture || e.button!==0)return;
    const [x,y]=point(e),b=canvas.getBoundingClientRect(),tx=9/b.width,ty=9/b.height;
    let r={...get()},left=Math.abs(r.x-x)<tx,right=Math.abs(r.x+r.w-x)<tx,top=Math.abs(r.y-y)<ty,bottom=Math.abs(r.y+r.h-y)<ty;
    if(!adding && !((left||right)&&(top||bottom))){
      const inside=b=>x>=b.x && y>=b.y && x<=b.x+b.w && y<=b.y+b.h;
      if(!inside(r)){
        if(selected===-1)return;
        const hit=state.panels.findIndex(inside);
        if(hit!==-1){selected=hit;r={...get()};}
        else if(!inside(r))return;
      }
      left=right=top=bottom=false;
    }
    if(adding){state.panels.push({x:clamp(x,0,.9999),y:clamp(y,0,.9999),w:.0001,h:.0001});selected=state.panels.length-1;}
    gesture={id:e.pointerId,x,y,r,left,right,top,bottom,new:adding,priorCrop:state.crop};
    canvas.setPointerCapture(e.pointerId);refresh();e.preventDefault();
  };
  canvas.onpointermove=e=>{
    if(gesture?.id!==e.pointerId)return;
    const [x,y]=point(e),g=gesture;let r={...g.r};
    if(g.new){r={x:Math.min(g.x,x),y:Math.min(g.y,y),w:Math.abs(g.x-x),h:Math.abs(g.y-y)};}
    else if((g.left||g.right)&&(g.top||g.bottom)){
      const ax=g.left?r.x+r.w:r.x,ay=g.top?r.y+r.h:r.y;
      r={x:Math.min(ax,x),y:Math.min(ay,y),w:Math.abs(ax-x),h:Math.abs(ay-y)};
    }else{r.x=clamp(g.r.x+x-g.x,0,1-r.w);r.y=clamp(g.r.y+y-g.y,0,1-r.h);}
    if(r.w<.0001||r.h<.0001)return;
    state.crop=g.priorCrop;set(r);paint();fieldSync();
  };
  function end(e,cancel=false) {
    if(gesture?.id!==e.pointerId)return;
    if(cancel || gesture.new && (get().w*canvas.width<3 || get().h*canvas.height<3)){
      if(gesture.new){state.panels.splice(selected,1);selected=Math.min(selected,state.panels.length-1);}
      else if(selected===-1)state.crop=gesture.r;
      else state.panels[selected]=gesture.r;
      state.crop=gesture.priorCrop;
    }
    else if(gesture.new || ['x','y','w','h'].some(key=>gesture.r[key]!==get()[key]))useSelection();
    gesture=null;adding=false;refresh();
  }
  canvas.onpointerup=e=>end(e);canvas.onpointercancel=e=>end(e,true);
  q('cancel').onclick=q('close').onclick=()=>dialog.close();
  q('apply').onclick=()=>{
    const width=q('size').valueAsNumber;
    // Original size is bounded by the physical Letter sheet, including when
    // correcting an unreliable density tag from a pre-cropped print strip.
    const landscape=state.rawWidth>=state.rawHeight;
    const limit=Math.min(landscape?11:8.5,state.rawWidth/state.rawHeight*(landscape?8.5:11));
    if(!Number.isFinite(width)||width<=0||width>limit+.001){status.textContent='Enter a drawn sheet width up to '+Number(limit.toFixed(3))+' inches.';dialog.querySelector('.bs-settings').open=true;q('size').focus();return;}
    if(width!==Number((item.rawWidth/item.dpi).toFixed(3)))state.dpi=state.rawWidth/Math.min(width,limit);
    state.sourceWidthIn=state.width/state.dpi;state.sourceHeightIn=state.height/state.dpi;
    state.finish=q('ink').value;
    if(state.warning || adapter.fullScan)useSelection();
    state.warning='';
    result=state;dialog.close();
  };
  return new Promise((resolve,reject)=>{
    dialog.addEventListener('close',()=>{compact.removeEventListener('change',fitList);releaseImage(image);dialog.remove();resolve(result);},{once:true});
    document.body.append(dialog);
    try{
      dialog.showModal();refresh();compact.addEventListener('change',fitList);
      if(adapter.fullScan)status.textContent='Applying this selection overrides the full scan for this comic.';
      else if(item.warning)status.textContent=item.warning;
    }catch(error){dialog.remove();releaseImage(image);reject(error);}
  });
}
