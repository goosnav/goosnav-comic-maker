import {resolvedFinishes} from './appearance.js';
import {editSurface} from '../paint/surface-editor.js';
import {openScan,releaseImage} from './drawing-source.js';
import {createArtPainter} from './render.js';
import {createCard,resolveCard} from './domain.js';
import {finishLabels,finishOptions} from './view.js';
import {defaultArtPlacement,normalizeArtPlacement,sameArtPlacement} from './art-placement.js';

const previews = new WeakMap();
export async function loadBackground(blob, preview = true) {
  if (!blob) return null;
  const decode = async () => {
    const image = await (await openScan(blob)).read();
    if (!preview || Math.max(image.width,image.height)<=1400) return image;
    try {
      const scale = 1400/Math.max(image.width,image.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1,Math.round(image.width*scale));
      canvas.height = Math.max(1,Math.round(image.height*scale));
      const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      return canvas;
    } finally {releaseImage(image);}
  };
  if (!preview) return decode();
  if (!previews.has(blob)) previews.set(blob,decode().catch(error=>{previews.delete(blob);throw error;}));
  return previews.get(blob);
}

export function backgroundFile(entry,sources) {
  if (!entry.backgroundSource) return null;
  const file = sources.get(entry.backgroundSource.id);
  if (!file) throw Error('Reconnect the background image '+entry.backgroundSource.path+' in Paint background, or open the saved project.');
  return file;
}

export async function paintCard(entry, art, sources, defaults, active) {
  const card=entry.card;
  let dither=card.artDither, fit=card.backgroundFit, pending=false, closed=false;
  let placement=normalizeArtPlacement(card.artPlacement),updatePlacementControls;
  const placementTool={
    get:()=>placement,
    set(value) {
      const next=normalizeArtPlacement(value);
      if (!sameArtPlacement(next,placement)) placement=next;
      updatePlacementControls?.();
    },
    forStroke:()=>sameArtPlacement(placement,defaultArtPlacement)?undefined:{...placement},
  };
  let picture={
    source:entry.backgroundSource ?? null, file:sources.get(entry.backgroundSource?.id),
    image:await loadBackground(sources.get(entry.backgroundSource?.id)),
  };
  const resolved=resolveCard(card,defaults), painter=createArtPainter(resolved,art,{width:1200});
  function controls(host,{refresh,recordChange}) {
    host.innerHTML=`<div class="ck-layer-controls" data-for-layer="artwork">
      <button type="button" data-tool="move" aria-pressed="false" title="Drag, scale or rotate artwork (V)">Transform artwork</button>
      <div class="sp-placement-options" role="group" aria-label="Artwork placement" hidden>
        <div class="sp-art-scale"><label>Scale <input type="number" data-art-scale min="5" max="500" step="1" aria-label="Artwork scale in percent">%</label>
          <input type="range" data-art-scale-slider min="5" max="500" step="1" aria-label="Artwork scale slider"></div>
        <div class="sp-art-turn">
          <label>Rotate <input type="number" data-art-angle min="-180" max="180" step="1" aria-label="Artwork rotation in degrees">°</label>
          <button type="button" data-art-turn="-90" aria-label="Rotate artwork left 90 degrees" title="Rotate left 90°">↶</button>
          <button type="button" data-art-turn="90" aria-label="Rotate artwork right 90 degrees" title="Rotate right 90°">↷</button>
        </div>
        <div class="sp-art-actions">
          <button type="button" data-art-center title="Keep current size and rotation">Center artwork</button>
          <button type="button" data-art-fit title="Fit the rotated subject below the stars">Fit artwork</button>
          <button type="button" data-placement-reset title="Restore the template's original position, size and angle">Reset</button>
        </div>
      </div>
      <label class="sp-art-dither">Drawing dither <select data-art-dither>${finishOptions(['none','ordered','diffusion'],true)}</select></label></div>
      <div class="ck-layer-controls" data-for-layer="background">
      <button type="button" data-bg-load>Import image…</button><button type="button" data-bg-remove>Remove image</button>
      <label>Fit <select data-bg-fit><option value="cover">Fill background</option><option value="contain">Show entire image</option></select></label>
      <output data-bg-name aria-live="polite"></output>
      <input type="file" data-bg-file accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp,.tif,.tiff" hidden></div>`;
    const q=sel=>host.querySelector(sel);
    const d=q('[data-art-dither]'), f=q('[data-bg-fit]'), file=q('[data-bg-file]'), info=q('[data-bg-name]');
    const show=()=>{
      d.value=dither;f.value=fit;
      const effective=resolvedFinishes({...card,artDither:'inherit'},defaults).artDither;
      d.options[0].textContent='Project default · '+finishLabels[effective];
      q('[data-bg-remove]').hidden=!picture.source;
      f.parentElement.hidden=!picture.source;
      q('[data-bg-load]').textContent=picture.source ? picture.file ? 'Replace image…' : 'Reconnect image…' : 'Import image…';
      info.textContent=picture.source?.path || '';
    };
    function change(apply,revert) {
      const run=fn=>{fn();show();refresh();};
      run(apply);recordChange(()=>run(revert),()=>run(apply));
    }
    const scale=q('[data-art-scale]'), slider=q('[data-art-scale-slider]'), angle=q('[data-art-angle]'), reset=q('[data-placement-reset]');
    updatePlacementControls=()=>{
      const percent=Number((placement.scale*100).toFixed(4));
      if(scale.valueAsNumber!==percent) scale.value=String(percent);
      slider.value=String(percent);
      if(angle.valueAsNumber!==placement.angle) angle.value=String(placement.angle);
      reset.disabled=sameArtPlacement(placement,defaultArtPlacement);
    };
    function changePlacement(next) {
      const before=placement,after=normalizeArtPlacement(next);
      if(sameArtPlacement(before,after)){updatePlacementControls();return;}
      change(()=>placementTool.set(after),()=>placementTool.set(before));
    }
    function bindPlacementInput(input,key,units) {
      let before=null;
      input.oninput=()=>{
        before??=placement;
        if (!Number.isFinite(input.valueAsNumber) || input.validity.rangeUnderflow || input.validity.rangeOverflow) return;
        placementTool.set({...placement,[key]:input.valueAsNumber/units});
        refresh();
      };
      input.onchange=()=>{
        const previous=before??placement;
        const number=input.valueAsNumber;
        if(Number.isFinite(number)) {
          const bounded=Math.min(Number(input.max),Math.max(Number(input.min),number));
          placementTool.set({...placement,[key]:bounded/units});
        } else updatePlacementControls();
        const after=placement;
        before=null;
        if(!sameArtPlacement(previous,after)) recordChange(()=>placementTool.set(previous),()=>placementTool.set(after));
        refresh();
      };
    }
    bindPlacementInput(scale,'scale',100);
    bindPlacementInput(slider,'scale',100);
    bindPlacementInput(angle,'angle',1);
    q('[data-art-center]').onclick=()=>changePlacement(painter.center(placement));
    q('[data-art-fit]').disabled=!art;
    q('[data-art-fit]').onclick=()=>changePlacement(painter.center(placement,true));
    for(const button of host.querySelectorAll('[data-art-turn]')) {
      button.onclick=()=>changePlacement({...placement,angle:placement.angle+Number(button.dataset.artTurn)});
    }
    reset.onclick=()=>changePlacement(defaultArtPlacement);
    updatePlacementControls();
    d.onchange=()=>{const next=d.value,old=dither;change(()=>{dither=next;},()=>{dither=old;});};
    f.onchange=()=>{const next=f.value,old=fit;change(()=>{fit=next;},()=>{fit=old;});};
    q('[data-bg-remove]').onclick=()=>{
      const before=picture;change(()=>{picture={source:null,file:null,image:null};},()=>{picture=before;});
    };
    q('[data-bg-load]').onclick=()=>file.click();
    file.onchange=async()=>{
      const blob=file.files[0];file.value='';if(!blob || pending)return;
      const dialog=host.closest('dialog'),apply=dialog.querySelector('[data-apply]');
      pending=true;apply.disabled=true;q('[data-bg-load]').disabled=true;info.textContent='Opening '+blob.name+'…';
      try {
        const image=await loadBackground(blob);
        if(closed || !host.isConnected)return;
        const before=picture,next={image,file:blob,source:{id:crypto.randomUUID(),path:blob.name,mime:blob.type,size:blob.size}};
        change(()=>{picture=next;},()=>{picture=before;});
      } catch(error) {if(!closed)info.textContent=error.message;}
      finally {pending=false;apply.disabled=false;q('[data-bg-load]').disabled=false;}
    };
    show();
  }
  try {
    const ink=await editSurface(painter,{
      title:(active==='transform'?'Transform artwork':'Paint artwork')+' · '+card.name,
      layers:{active,artwork:card.artInk,background:card.backgroundInk,controls,placement:placementTool,
        render(ctx,{artwork,background,active,isolate,guide}) {
          const draft={...resolved,artPlacement:placement,backgroundFit:fit,artDither:guide?'none':resolvedFinishes({...card,artDither:dither},defaults).artDither,
            backgroundTexture:guide?'none':resolved.backgroundTexture,artInk:artwork,backgroundInk:background};
          painter.draw(ctx,draft,picture.image,isolate ? active : 'composite');
        }},
    });
    if (!ink) return null;
    if(picture.source && !picture.file) throw Error('Reconnect or remove the missing background image before applying paint.');
    if(picture.source) sources.set(picture.source.id,picture.file);
    return {card:createCard({...card,artPlacement:placement,artDither:dither,backgroundFit:fit,artInk:ink.artwork,backgroundInk:ink.background}),backgroundSource:picture.source};
  } finally {closed=true;painter.dispose();}
}
