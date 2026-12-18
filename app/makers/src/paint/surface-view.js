import {COLORS, ICONS} from './view.mjs';

const toolbox = [
  ['brush','Brush','B'], ['line','Line','L'], ['eraser','Eraser','E'], ['fill','Paint bucket','F'], ['pan','Pan','H'],
];
const picker=['pick','Pick color','I'];
export const paintTools=[...toolbox,picker,['move','Transform artwork','V']];
const hand = '<path d="M7 13V6a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v9c0 4-2 6-6 6-3 0-4-1-6-4l-4-5a1.6 1.6 0 0 1 2.5-2Z"/>';
const toolButton = ([id,label,key]) => `<button type="button" data-tool="${id}" title="${label} (${key})" aria-label="${label}" aria-pressed="false">
  <svg viewBox="0 0 24 24" aria-hidden="true">${id==='pan'?hand:ICONS[id==='pick'?'eyedropper':id]}</svg></button>`;
const stops=[.5,1,1.5,2,3,4,8];

export const surfaceMarkup = `<header class="titlebar"><h2></h2><button type="button" class="fw-close" data-close aria-label="Close paint editor">×</button></header>
  <div class="sp-layerbar" hidden>
    <div class="sp-tabs" role="group" aria-label="Paint layer"><button type="button" data-layer="artwork">Artwork</button><button type="button" data-layer="background">Background</button></div>
    <label><input type="checkbox" data-show-other checked> Show other layer</label>
  </div>
  <div class="sp-layer-options" hidden></div>
  <div class="sp-tools">
    <div class="sp-toolbox" role="group" aria-label="Paint tools">${toolbox.map(toolButton).join('')}</div>
    <div class="sp-fill-options" hidden>
      <label title="How much nearby colors may differ from the selected pixel">Tolerance <input type="number" min="0" max="100" step="1" value="24" data-tolerance></label>
      <label title="Bridge tiny openings in the outline when filling"><input type="checkbox" data-close-gaps> Close small gaps</label>
    </div>
    <div class="sp-diameter"><label><span data-size-name>Brush size</span> <input type="number" min="1" step="1" value="8" data-size aria-label="Brush size in pixels"> px</label>
      <input type="range" min="1" step="1" value="8" data-size-slider aria-label="Brush size slider"></div>
    <div class="sp-zoom"><label>Zoom <select data-zoom>${stops.map(n=>`<option value="${n}" ${n===1?'selected':''}>${n===1?'Fit':n+'×'}</option>`).join('')}</select></label>
      <button type="button" data-center title="Recenter at fit zoom" aria-label="Recenter"><span>Recenter</span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 7V2h5m6 0h5v5m0 6v5h-5m-6 0H2v-5M6 10h8m-4-4v8"/></svg></button></div>
  </div>
  <div class="sp-stage"><div class="sp-sheet"><canvas tabindex="0" aria-label="Paint surface. Use arrows to move the cursor and Space to draw."></canvas><i hidden aria-hidden="true"></i></div></div>
  <div class="sp-palette"><div class="sp-ink"><label>Ink <input type="color" value="#000000" data-color></label>${toolButton(picker)}</div>
    <div class="sp-swatches" role="group" aria-label="Ink palette">${COLORS.map(c=>`<button type="button" data-swatch="${c}" style="--swatch:${c}" title="${c}" aria-label="Color ${c}" aria-pressed="false"></button>`).join('')}</div></div>
  <footer><div class="sp-history" role="group" aria-label="Paint history"><button type="button" data-undo>Undo</button><button type="button" data-redo>Redo</button></div>
    <span data-help role="status"></span><button type="button" data-close>Cancel</button><button type="button" class="primary" data-apply>Apply paint</button></footer>`;

// A view transform keeps pan independent of content overflow, including at Fit.
export function surfaceViewport(stage, sheet, zoom, width, height) {
  let dx=0,dy=0,scale=1;
  function position() {
    const limitX=Math.max(0,(stage.clientWidth+width*scale)/2-32);
    const limitY=Math.max(0,(stage.clientHeight+height*scale)/2-32);
    dx=Math.max(-limitX,Math.min(limitX,dx));dy=Math.max(-limitY,Math.min(limitY,dy));
    sheet.style.transform=`translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  }
  function fit() {
    scale=Math.max(.001,Math.min((stage.clientWidth-16)/width,(stage.clientHeight-16)/height))*Number(zoom.value);
    sheet.style.width=width*scale+'px';sheet.style.height=height*scale+'px';position();
  }
  function zoomTo(value,anchor) {
    const before=scale,bounds=stage.getBoundingClientRect();
    const x=anchor?anchor[0]-bounds.left-bounds.width/2:0,y=anchor?anchor[1]-bounds.top-bounds.height/2:0;
    const oldX=dx,oldY=dy;zoom.value=String(value);fit();
    dx=x+(oldX-x)*scale/before;dy=y+(oldY-y)*scale/before;position();
  }
  return {
    fit, zoomTo,
    pan(x,y){dx+=x;dy+=y;position();},
    reset(){dx=dy=0;zoom.value='1';fit();},
    wheel(event){
      event.preventDefault();
      const at=stops.indexOf(Number(zoom.value));
      const next=stops[Math.max(0,Math.min(stops.length-1,at+(event.deltaY<0?1:-1)))];
      if(next!==stops[at])zoomTo(next,[event.clientX,event.clientY]);
    },
  };
}
