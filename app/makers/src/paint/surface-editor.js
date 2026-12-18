import {drawSurfaceInk, eraseSurfaceInk, validateSurfaceInk} from './surface-ink.js';
import {paintTools, surfaceMarkup, surfaceViewport} from './surface-view.js';
import {captureFill} from './surface-fill.js';

const clamp = n => Math.max(0,Math.min(1,n));
const hints = {
  brush:'Drag to paint.', line:'Drag between the ends of a line.', pan:'Drag anywhere on the mat to pan.',
  pick:'Click the color to use as ink.', eraser:'Drag to erase.',
  move:'Drag the artwork or nudge with arrows. Hold Shift for 10 px.',
  fill:'Click a connected area on the active layer. Undo to retry.',
};

// Book pages keep printable vector paths. Card callers supply isolated layer
// compositing so an eraser can remove original pixels as well as painted ink.
export function editSurface(base, {title='Paint',strokes=[],layers}={}) {
  if (!(base?.width>0 && base?.height>0)) throw Error('Choose an image to paint.');
  const ink = layers ? {
    artwork:validateSurfaceInk(layers.artwork || [],{allowErase:true,allowFill:true}),
    background:validateSurfaceInk(layers.background || [],{allowErase:true,allowFill:true}),
  } : {page:validateSurfaceInk(strokes)};
  const dialog=document.createElement('dialog');
  dialog.className='surface-paint';dialog.innerHTML=surfaceMarkup;dialog.setAttribute('aria-label',title);
  const el=s=>dialog.querySelector(s),all=s=>dialog.querySelectorAll(s);
  const canvas=el('canvas'),stage=el('.sp-stage'),sheet=el('.sp-sheet'),cursor=el('.sp-sheet i');
  const color=el('[data-color]'),size=el('[data-size]'),slider=el('[data-size-slider]'),zoom=el('[data-zoom]');
  const options=el('.sp-layer-options'),notice=el('[data-help]'),other=el('[data-show-other]');
  el('h2').textContent=title;
  el('.sp-layerbar').hidden=options.hidden=!layers;
  const tolerance=el('[data-tolerance]');
  if(!layers)el('[data-tool=fill]').remove();
  else {
    if(layers.active==='transform')el('[data-apply]').textContent='Apply changes';
    el('[data-center] span').textContent='Reset view';
    el('[data-center]').setAttribute('aria-label','Reset view');
    el('[data-tool=pan]').title='Pan view (H) · does not move the artwork';
  }
  const ratio=Math.min(1,2000/Math.max(base.width,base.height));
  canvas.width=Math.max(1,Math.round(base.width*ratio));canvas.height=Math.max(1,Math.round(base.height*ratio));
  const {width,height}=canvas,shortEdge=Math.min(base.width,base.height);
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const placement=layers?.placement;
  size.max=slider.max=String(Math.min(500,shortEdge));
  const viewport=surfaceViewport(stage,sheet,zoom,width,height);
  const diameters={brush:Math.min(8,shortEdge),eraser:Math.min(24,shortEdge)};
  const undo=[],redo=[];
  let layer=layers?(layers.active==='background'?'background':'artwork'):'page';
  let tool='brush',lastPen='brush',active=null,frame=0,disposed=false,result=null,releaseControls;
  let keyPoint=[.5,.5],lineStart=null,spaceHeld=false,spaceDragged=false;

  function paint(guide=false) {
    ctx.clearRect(0,0,width,height);
    const preview=active?.stroke?[...ink[layer],active.stroke]:ink[layer];
    if(layers) {
      ctx.save();
      try {layers.render(ctx,{...ink,[layer]:preview,active:layer,isolate:guide || !other.checked,guide});}
      finally {ctx.restore();}
    } else {
      ctx.drawImage(base,0,0,width,height);
      drawSurfaceInk(ctx,preview,width,height);
    }
    el('[data-undo]').disabled=!undo.length || !!active;el('[data-redo]').disabled=!redo.length || !!active;
  }
  function refresh() {
    if(!disposed && !frame) frame=requestAnimationFrame(()=>{frame=0;paint();});
  }
  function chooseLayer(id) {
    layer=id;lineStart=null;
    if(tool==='move' && id!=='artwork') chooseTool(lastPen);
    for(const b of all('button[data-layer]')) b.setAttribute('aria-pressed',String(b.dataset.layer===id));
    for(const box of all('[data-for-layer]')) box.hidden=box.dataset.forLayer!==id;
    options.dataset.activeLayer=layer;
    refresh();
  }
  function recordChange(back,forward) {
    undo.push({back,forward,layer});
    if(undo.length>100) undo.shift();
    redo.length=0;refresh();
  }
  function rememberInk(before) {
    if(before===ink[layer]) return;
    const after=ink[layer],id=layer;
    recordChange(()=>{ink[id]=before;},()=>{ink[id]=after;});
  }
  function history(reverse) {
    if(active)return;
    const from=reverse?undo:redo,to=reverse?redo:undo,step=from.pop();
    if(!step)return;
    chooseLayer(step.layer);(reverse?step.back:step.forward)();to.push(step);refresh();
  }
  function swatches() {
    for(const b of all('[data-swatch]')) b.setAttribute('aria-pressed',String(b.dataset.swatch===color.value));
  }
  function sizeKey(){return tool==='eraser'?'eraser':'brush';}
  function diameter(){return diameters[sizeKey()]/shortEdge;}
  function cursorAt(p,show=true) {
    keyPoint=p;cursor.hidden=!show || tool==='pan' || tool==='move';
    cursor.style.left=p[0]*100+'%';cursor.style.top=p[1]*100+'%';
    const d=tool==='pick'||tool==='fill'?9:Math.max(1,diameter()*Math.min(sheet.clientWidth,sheet.clientHeight));
    cursor.style.width=cursor.style.height=d+'px';
  }
  function changeSize(value) {
    if(!Number.isFinite(value))return;
    diameters[sizeKey()]=Math.max(1,Math.min(Number(size.max),Math.round(value)));
    slider.value=size.value=String(diameters[sizeKey()]);cursorAt(keyPoint,!cursor.hidden);
  }
  function chooseTool(id) {
    if(active || (id==='move' && (!placement || layer!=='artwork')) || (id==='fill' && !layers))return;
    const resizing=tool==='move' || id==='move';
    tool=id;stage.dataset.activeTool=dialog.dataset.activeTool=id;lineStart=null;
    const placementOptions=options.querySelector('.sp-placement-options');
    if(placementOptions) placementOptions.hidden=id!=='move';
    canvas.setAttribute('aria-label',id==='move'?hints.move:'Paint surface. Use arrows to move the cursor and Space to draw.');
    if(id==='brush'||id==='line'||id==='fill')lastPen=id;
    el('.sp-fill-options').hidden=id!=='fill';
    size.disabled=slider.disabled=id==='pick'||id==='pan'||id==='move'||id==='fill';changeSize(diameters[sizeKey()]);
    const sizeLabel=id==='eraser'?'Eraser size':'Brush size';
    el('[data-size-name]').textContent=sizeLabel;
    size.setAttribute('aria-label',sizeLabel+' in pixels');slider.setAttribute('aria-label',sizeLabel+' slider');
    for(const b of all('button[data-tool]')) b.setAttribute('aria-pressed',String(b.dataset.tool===id));
    notice.textContent=id==='eraser'&&!layers?'Drag to erase page paint.':hints[id];
    if(resizing)viewport.fit();
  }
  function coords(e) {
    const r=canvas.getBoundingClientRect();
    return [clamp((e.clientX-r.left)/r.width),clamp((e.clientY-r.top)/r.height)];
  }
  function pick(p) {
    paint();
    const [r,g,b,a]=ctx.getImageData(Math.min(width-1,Math.floor(p[0]*width)),Math.min(height-1,Math.floor(p[1]*height)),1,1).data;
    if(!a) {notice.textContent='This pixel is transparent. Choose a painted pixel.';return;}
    color.value='#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('');swatches();chooseTool(lastPen);
  }
  function fill(p) {
    // The other layer, paper textures and dithering must never become
    // boundaries for the bucket, even when they're visible in the editor.
    const before=ink[layer];
    try {
      paint(true);
      const op=captureFill(ctx.getImageData(0,0,width,height),p,color.value,{
        tolerance:tolerance.valueAsNumber,closeGaps:el('[data-close-gaps]').checked,
      });
      if(!op){notice.textContent='No fill added. Try another color or click farther from the outline.';return;}
      const at=layer==='artwork'?placement?.forStroke():undefined;
      if(at)op.artPlacement=at;
      ink[layer]=[...before,op];
      rememberInk(before);
      notice.textContent=layer==='artwork'?'Artwork filled. Undo to retry.':'Background filled. Undo to retry.';
    } finally {paint();}
  }
  function erasePage(from,to) {
    const distance=Math.hypot((from[0]-to[0])*width,(from[1]-to[1])*height);
    const steps=Math.max(1,Math.ceil(distance/Math.max(.5,diameter()*Math.min(width,height)*.4)));
    for(let i=1;i<=steps;i++) {
      const t=i/steps,p=[from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t];
      ink.page=eraseSurfaceInk(ink.page,p,diameter(),width,height);
    }
  }
  function stroke(points) {
    const at=layer==='artwork'?placement?.forStroke():undefined;
    return {color:tool==='eraser'?'#000000':color.value,size:diameter(),points,...(tool==='eraser'?{mode:'erase'}:{}),...(at?{artPlacement:at}:{})};
  }
  function moveArtwork(before,dx,dy,bounds) {
    placement.set({...before,x:before.x+dx/bounds.width,y:before.y+dy/bounds.height});
    refresh();
  }
  function rememberMove(before) {
    const after=placement.get();
    if(before.x===after.x && before.y===after.y)return;
    recordChange(()=>placement.set(before),()=>placement.set(after));
  }
  function append(p) {
    if(active.last[0]===p[0] && active.last[1]===p[1])return;
    if(!active.stroke) erasePage(active.last,p);
    else if(tool==='line')active.stroke.points=[active.stroke.points[0],p];
    else active.stroke.points.push(p);
    active.last=p;
  }
  function end(e,cancel=false) {
    if(!active || e.pointerId!==active.id)return;
    if(active.move) {
      if(cancel) placement.set(active.before);
      else {
        moveArtwork(active.before,e.clientX-active.move[0],e.clientY-active.move[1],active.bounds);
        rememberMove(active.before);
      }
    } else if(!active.pan) {
      if(cancel) ink[layer]=active.before;
      else {
        append(coords(e));
        if(active.stroke) ink[layer]=[...ink[layer],active.stroke];
        rememberInk(active.before);
      }
    }
    active=null;delete stage.dataset.panning;
    if(stage.hasPointerCapture(e.pointerId))stage.releasePointerCapture(e.pointerId);
    if(e.pointerType==='touch')cursor.hidden=true;refresh();
  }
  stage.onpointerdown=e=>{
    if(active || e.button!==0 && e.button!==1)return;
    const pan=tool==='pan'||e.button===1||spaceHeld;
    if(!pan && e.target!==canvas)return;
    e.preventDefault();canvas.focus({preventScroll:true});lineStart=null;
    if(pan) {
      spaceDragged=spaceHeld;cursor.hidden=true;stage.dataset.panning='true';
      active={id:e.pointerId,pan:[e.clientX,e.clientY]};
    } else if(tool==='move') {
      active={id:e.pointerId,move:[e.clientX,e.clientY],bounds:canvas.getBoundingClientRect(),before:placement.get()};
    } else {
      const p=coords(e);cursorAt(p,e.pointerType!=='touch');
      if(tool==='pick'){pick(p);return;}
      if(tool==='fill'){fill(p);return;}
      active={id:e.pointerId,last:p,before:ink[layer]};
      if(!layers && tool==='eraser') erasePage(p,p);
      else active.stroke=stroke([p]);
    }
    stage.setPointerCapture(e.pointerId);refresh();
  };
  // Chromium on Linux can treat a fast canvas drag as a fling and consume
  // the next toolbar tap. The editor already handles this drag via pointers.
  stage.addEventListener('touchmove', event=>{
    if(active && event.cancelable) event.preventDefault();
  }, {passive:false});
  stage.onpointermove=e=>{
    if(!active) {
      if(e.target===canvas && e.pointerType!=='touch')cursorAt(coords(e));
      else cursor.hidden=true;return;
    }
    if(e.pointerId!==active.id)return;
    if(active.pan) {
      viewport.pan(e.clientX-active.pan[0],e.clientY-active.pan[1]);active.pan=[e.clientX,e.clientY];return;
    }
    if(active.move) {
      moveArtwork(active.before,e.clientX-active.move[0],e.clientY-active.move[1],active.bounds);return;
    }
    for(const sample of e.getCoalescedEvents?.()||[])append(coords(sample));
    const p=coords(e);append(p);cursorAt(p,e.pointerType!=='touch');refresh();
  };
  stage.onpointerleave=()=>{if(!active)cursor.hidden=true;};
  stage.onpointerup=e=>end(e);
  stage.onpointercancel=stage.onlostpointercapture=e=>end(e,true);
  stage.addEventListener('wheel',e=>{if(!active && e.deltaY){viewport.wheel(e);cursorAt(keyPoint,!cursor.hidden);}},{passive:false});
  function keyboardMark() {
    if(tool==='pan'||tool==='move')return;
    cursorAt(keyPoint);
    if(tool==='pick')return pick(keyPoint);
    if(tool==='fill')return fill(keyPoint);
    if(tool==='line'&&!lineStart){lineStart=keyPoint;notice.textContent='Move to the other end and press Space.';return;}
    const before=ink[layer];
    if(tool==='eraser'&&!layers)erasePage(keyPoint,keyPoint);
    else ink[layer]=[...before,stroke(lineStart?[lineStart,keyPoint]:[keyPoint])];
    rememberInk(before);lineStart=null;notice.textContent=hints[tool];refresh();
  }
  canvas.onblur=()=>{spaceHeld=spaceDragged=false;cursor.hidden=true;lineStart=null;};
  canvas.onkeyup=e=>{
    if(e.key!==' '||!spaceHeld)return;
    e.preventDefault();spaceHeld=false;if(!spaceDragged&&!active)keyboardMark();spaceDragged=false;
  };
  function apply(){if(!active && !el('[data-apply]').disabled){result=layers?ink:ink.page;dialog.close();}}
  dialog.onkeydown=e=>{
    if(e.ctrlKey||e.metaKey) {
      const k=e.key.toLowerCase();
      if(!['z','y','s'].includes(k) || (k!=='s' && e.target.matches('input[type=text],input[type=number],textarea')))return;
      e.preventDefault();e.stopPropagation();if(k==='s')apply();else history(k==='z'&&!e.shiftKey);return;
    }
    if(e.altKey||e.target.matches('input,select,textarea')||active)return;
    const next=paintTools.find(([, ,k])=>k.toLowerCase()===e.key.toLowerCase());
    if(next && (next[0]!=='move' || (placement && layer==='artwork')) && (next[0]!=='fill'||layers)){
      e.preventDefault();chooseTool(next[0]);if(next[0]==='move')canvas.focus({preventScroll:true});return;
    }
    if(e.key==='['||e.key===']'){e.preventDefault();changeSize(diameters[sizeKey()]+(e.key==='['?-1:1));return;}
    if(e.target!==canvas)return;
    const step=e.shiftKey?10:1,arrows={ArrowUp:[0,-step],ArrowDown:[0,step],ArrowLeft:[-step,0],ArrowRight:[step,0]};
    if(arrows[e.key]){
      e.preventDefault();const [x,y]=arrows[e.key];
      if(tool==='pan')viewport.pan(x*8,y*8);
      else if(tool==='move'){
        const before=placement.get();
        moveArtwork(before,x,y,canvas.getBoundingClientRect());rememberMove(before);
      }
      else cursorAt([clamp(keyPoint[0]+x/base.width),clamp(keyPoint[1]+y/base.height)]);
    }
    if(e.key===' '){e.preventDefault();if(!e.repeat){spaceHeld=true;spaceDragged=false;}}
    if(e.key==='Enter'&&!e.repeat){e.preventDefault();keyboardMark();}
  };
  dialog.onclick=e=>{
    const b=e.target.closest('button');if(!b || active)return;
    if(b.dataset.tool){
      chooseTool(b.dataset.tool);
      if(b.dataset.tool==='move')canvas.focus({preventScroll:true});
    }
    else if(b.dataset.layer)chooseLayer(b.dataset.layer);
    else if(b.dataset.swatch){color.value=b.dataset.swatch;swatches();if(tool==='pick')chooseTool(lastPen);}
    else if(b.hasAttribute('data-center')){viewport.reset();cursorAt(keyPoint,!cursor.hidden);}
    else if(b.hasAttribute('data-close'))dialog.close();
    else if(b.hasAttribute('data-undo'))history(true);
    else if(b.hasAttribute('data-redo'))history(false);
    else if(b.hasAttribute('data-apply'))apply();
  };
  function previewSize(value) {
    changeSize(value);cursorAt(keyPoint);
  }
  size.oninput=()=>{if(size.validity.valid)previewSize(size.valueAsNumber);};
  size.onchange=()=>changeSize(Number.isFinite(size.valueAsNumber)?size.valueAsNumber:diameters[sizeKey()]);
  slider.oninput=()=>previewSize(slider.valueAsNumber);color.oninput=swatches;
  tolerance.onchange=()=>{tolerance.value=String(Math.min(100,Math.max(0,Math.round(Number(tolerance.value)||0))));};
  zoom.onchange=()=>{viewport.zoomTo(Number(zoom.value));cursorAt(keyPoint,!cursor.hidden);};
  other.onchange=refresh;
  const resize=new ResizeObserver(()=>{viewport.fit();cursorAt(keyPoint,!cursor.hidden);});
  const opener=document.activeElement;
  return new Promise((resolve,reject)=>{
    const dispose=()=>{
      disposed=true;resize.disconnect();cancelAnimationFrame(frame);releaseControls?.();dialog.remove();canvas.width=canvas.height=1;
      if(opener instanceof HTMLElement&&opener.isConnected)opener.focus({preventScroll:true});
    };
    dialog.addEventListener('close',()=>{dispose();resolve(result);},{once:true});
    try {
      document.body.append(dialog);dialog.showModal();
      releaseControls=layers?.controls?.(options,{getActive:()=>layer,recordChange,refresh});
      chooseLayer(layer);chooseTool(layers?.active==='transform'?'move':'brush');swatches();resize.observe(stage);
      viewport.fit();paint();(tool==='move'?canvas:el('[data-tool=brush]')).focus({preventScroll:true});
    }catch(error){dispose();reject(error);}
  });
}
