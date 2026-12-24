import { createCanvas } from "../paint/raster-surfaces.mjs";
import { validateDrawingEdits } from "./drawing-edits.js";
import { drawInk, drawStroke, rotatedPoint, sourceColorMode, sourceEditSize } from "./drawing-ink.js";
import { normalizedRegion, unit, wholePage, sourceRect } from "./drawing-regions.js";
import { closestDrawing, contains, corners, dragRegion, handleAt, matchingFrame, sameBox } from "./drawing-selection.js";
import { detectInImage, openScan, releaseImage } from "./drawing-source.js";

const template = `
  <header><h2 id="drawing-title">Edit drawing</h2><span data-name></span></header>
  <div class="drawing-controls">
    <div class="drawing-tabs" aria-label="Drawing view">
      <button type="button" data-view="ink">Drawing</button>
      <button type="button" data-view="scan">Source sheet</button>
    </div>
    <div class="drawing-tools" data-scan>
      <div class="drawing-choices" aria-label="Selection tool">
        <button type="button" data-tool="box">Box</button>
        <button type="button" data-tool="lasso">Lasso</button>
        <button type="button" data-tool="find">Find ink</button>
        <button type="button" data-auto-select hidden>Auto-select</button>
      </div>
      <div class="drawing-choices" data-frame-tools hidden>
        <button type="button" data-frame="outer" title="Include the complete box and everything inside it">Keep frame</button>
        <button type="button" data-frame="inside" title="Crop just inside the drawn border">Inside frame</button>
      </div>
      <label>Loupe <select data-magnify><option value="2">2×</option><option value="4" selected>4×</option><option value="8">8×</option></select></label>
      <details class="drawing-coordinates"><summary>Crop coordinates</summary>
        <div><label>Left % <input type="number" min="0" max="99.99" step="any" data-coordinate="x"></label>
        <label>Top % <input type="number" min="0" max="99.99" step="any" data-coordinate="y"></label>
        <label>Width % <input type="number" min=".01" max="100" step="any" data-coordinate="w"></label>
        <label>Height % <input type="number" min=".01" max="100" step="any" data-coordinate="h"></label>
        <button data-set-area type="button">Set crop</button></div>
      </details>
    </div>
    <div class="drawing-tools" data-ink>
      <div class="drawing-choices" aria-label="Ink tool">
        <button type="button" data-tool="erase">Erase</button>
        <button type="button" data-tool="brush">Brush</button>
        <button type="button" data-tool="bucket">Bucket</button>
      </div>
      <label data-size-label>Size <input type="number" data-size value="14" min="1" max="160" step="1" aria-label="Brush diameter as pixels on the preview"></label>
      <label data-color-label>Ink <input type="color" data-color value="#000000"></label>
      <label data-pattern-label>Fill <select data-pattern><option value="solid">Solid</option><option value="dots">Dots</option><option value="hatch">Hatching</option></select></label>
      <details class="drawing-cleanup"><summary>Paper &amp; rotation</summary><div>
        <label>Paper cutoff <input data-paper type="range" min="100" max="250" step="1" value="226"><output data-cutoff>226</output></label>
        <label><input data-dither type="checkbox"> Dither ink</label>
        <button type="button" data-turn="-1">Rotate left</button><button type="button" data-turn="1">Rotate right</button>
      </div></details>
    </div>
  </div>
  <div class="drawing-stage"><canvas data-surface tabindex="0" aria-label="Drawing surface. Use arrow keys to move the cursor. Space applies the active tool." aria-describedby="drawing-instruction"></canvas>
    <canvas data-loupe width="144" height="112" aria-hidden="true" hidden></canvas>
  </div>
  <div class="drawing-footer"><p id="drawing-instruction" data-status role="status"></p>
    <div class="drawing-commands"><button type="button" data-undo>Undo</button><button type="button" data-redo>Redo</button></div>
    <div class="drawing-commands"><button type="button" data-cancel>Cancel</button><button type="button" class="drawing-apply" data-apply>Apply drawing</button></div>
  </div>`;

const help = {
  select: "Click a drawing to select it. Drag inside the selection to move it, or drag a corner to resize.",
  box: "Drag a box around the drawing. You can also enter crop coordinates.",
  lasso: "Trace the outline to keep. With the keyboard, place points with Space and close with Enter.",
  find: "Drag around one drawing to find its ink. Narrow the box to exclude neighboring drawings.",
  erase: "Erase marks at the edges or inside the drawing.",
  brush: "Draw with the selected ink.",
  bucket: "Fill a connected area with the selected ink or pattern.",
};

function bounds(points) {
  let left=1,top=1,right=0,bottom=0;
  for (const [x,y] of points) {
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  return {x:left,y:top,w:right-left,h:bottom-top};
}

export function editSource(options) {
  const edits=options.add?{colorMode:"auto",...options.edits}:options.edits;
  return editDrawing({...options,edits,sourceOnly:true});
}

export async function editDrawing({source, region=wholePage, edits={}, add=false, title="", sourceOnly=false, renderInk=drawInk}) {
  const initial = normalizedRegion(region);
  validateDrawingEdits(edits);
  const scan=await openScan(source);
  let image=await scan.read(initial.page ?? 0);
  const dialog = document.createElement("dialog");
  dialog.className="book-art-dialog book-drawing-dialog";
  dialog.setAttribute("aria-labelledby","drawing-title");
  dialog.innerHTML=template;
  const find=selector=>dialog.querySelector(selector), all=selector=>[...dialog.querySelectorAll(selector)];
  const header=find("header"), close=document.createElement("button");
  header.className="titlebar";
  close.type="button";close.className="fw-close";close.setAttribute("aria-label","Close drawing editor");
  close.textContent="×";close.onclick=()=>dialog.close();header.append(close);
  find("[data-name]").title=title;
  find("[data-apply]").classList.add("primary");
  find("[data-name]").textContent=scan.count>1?title+" · page "+((initial.page ?? 0)+1)+" of "+scan.count:title;
  if (add) { find("h2").textContent="Add a drawing"; find("[data-apply]").textContent="Add drawing"; }
  const stage=find("[data-surface]"), ctx=stage.getContext("2d"), loupe=find("[data-loupe]");
  const status=find("[data-status]"), paper=find("[data-paper]"), undo=[],redo=[];
  let pageTag=initial.page===undefined?{}:{page:initial.page};
  let state={region:add?{...wholePage,...pageTag}:initial, edits:{...edits,operations:edits.operations || []}};
  let view=add||sourceOnly?"scan":"ink", sourceTool=sourceOnly?"select":"box", inkTool="erase", preview, active, pointerId=null;
  let dragMode=null;
  let choices=[],frames=[],parts=[],marks=[],loading=false;
  const detected=document.createElement("select"), treatment=document.createElement("select");
  const autoSelect=find("[data-auto-select]");
  function loadChoices() {
    frames=[];parts=[];marks=[];
    choices=detectInImage(image,wholePage,{
      onFrame:(outer,inside)=>frames.push({outer,inside}),
      onPart:part=>parts.push(part),
      onMark:mark=>marks.push(mark),
    });
    const currentOption=new Option("Current selection","");currentOption.disabled=true;
    detected.replaceChildren(currentOption,new Option("Full sheet","full"));
    choices.forEach((_,i)=>detected.add(new Option("Drawing "+(i+1)+" of "+choices.length,String(i))));
    marks.forEach((_,i)=>detected.add(new Option("Small mark "+(i+1),String(choices.length+i))));
  }
  if (sourceOnly) {
    dialog.classList.add("card-source-dialog");
    find("h2").textContent=add?"Select a source drawing":"Edit source";
    close.setAttribute("aria-label","Close source editor");
    find("[data-apply]").textContent=add?"Use drawing":"Apply selection";
    find("[data-view=ink]").textContent="Selection preview";
    const treatmentLabel=document.createElement("label"); treatmentLabel.textContent="Source colors ";
    for (const [value,name] of [["auto","Automatic"],["original","Original pixels"],["color-paper","Color artwork on paper"],["ink","Extract black ink"]]) {
      treatment.add(new Option(name,value));
    }
    treatmentLabel.append(treatment);
    find(".drawing-tabs").append(treatmentLabel);
    treatment.onchange=()=>setEdits({colorMode:treatment.value});
    const scanTab=find("[data-view=scan]");
    scanTab.parentNode.prepend(scanTab);
    const selectTool=document.createElement("button");
    selectTool.type="button"; selectTool.dataset.tool="select"; selectTool.textContent="Select";
    find("[data-scan] .drawing-choices").prepend(selectTool);
    find("[data-tool=box]").textContent="Manual crop";
    find("[data-tool=find]").hidden=true;
    autoSelect.hidden=false;
    autoSelect.title="Find the drawing inside the current crop";
    const label=document.createElement("label");label.textContent="Selection ";
    loadChoices();
    detected.setAttribute("aria-label","Select drawing from sheet");
    label.append(detected); find("[data-scan]").prepend(label);
    detected.onchange=()=>{
      const next=detected.value==="full"?wholePage:choices.concat(marks)[Number(detected.value)];
      if (next) selectRegion(next);
    };
    if(add && scan.count>1) {
      const pages=document.createElement("select"), sheet=document.createElement("label");
      pages.setAttribute("aria-label","Sheet");
      sheet.textContent="Sheet ";sheet.append(pages);find("[data-scan]").prepend(sheet);
      for(let i=0;i<scan.count;i++)pages.add(new Option(String(i+1)+" of "+scan.count,String(i)));
      pages.value=String(initial.page??0);
      pages.onchange=async()=>{
        const index=Number(pages.value);
        loading=true;
        find(".drawing-controls").inert=stage.inert=find("[data-apply]").disabled=true;
        status.textContent="Reading sheet "+(index+1)+"…";
        try {
          const next=await scan.read(index);
          if(!dialog.open){releaseImage(next);return;}
          releaseImage(image);image=next;
          releaseImage(preview);preview=null;
          pageTag={page:index};
          state={...state,region:{...wholePage,...pageTag}};
          undo.length=redo.length=0;active=null;dragMode=null;sourceTool="select";
          find("[data-name]").textContent=title+" · page "+(index+1)+" of "+scan.count;
          loadChoices();rebuild();
        } catch(error) {pages.value=String(pageTag.page??0);status.textContent=error.message;}
        finally {loading=false;find(".drawing-controls").inert=stage.inert=find("[data-apply]").disabled=false;}
      };
    }
    find("[data-surface]").setAttribute("aria-label","Source selection. Arrow keys move the crop. Use the drawing selector or crop coordinates for precise placement.");
    find("[data-ink] .drawing-choices").hidden=true;
    find("[data-dither]").closest("label").hidden=true;
  }
  let cursor=[0.5,0.5], keyboard=false, result=null;
  const tool=()=>view==="scan"?sourceTool:inkTool;
  const turns=()=>((state.edits.turns || 0)%4+4)%4;
  const size=()=>Math.max(1,Math.min(160,Number(find("[data-size]").value) || 14));
  const diameter=()=>size()*stage.width/Math.max(1,stage.getBoundingClientRect().width);
  const coordinates=all("[data-coordinate]");
  function pagePoint(p) {
    if (view==="scan") return p;
    const [x,y]=rotatedPoint(p,turns(),true);
    const r=sourceRect(state.region,image.width,image.height);
    return [(r.x+x*r.w)/image.width,(r.y+y*r.h)/image.height];
  }
  function paint() {
    ctx.clearRect(0,0,stage.width,stage.height);
    ctx.drawImage(preview,0,0);
    if (view==="scan") {
      const r=state.region;
      let display=r;
      if (active?.length && dragMode!==null) display=dragRegion(r,active[0],active.at(-1),dragMode,image.width,image.height);
      let pts=display.polygon || corners(display);
      if (active?.length && dragMode===null) {
        if (sourceTool==="lasso") pts=active;
        else {
          const [[x,y],[xx,yy]]=[active[0],active.at(-1)];
          pts=[[x,y],[xx,y],[xx,yy],[x,yy]];
        }
      }
      ctx.save();
      ctx.beginPath();ctx.rect(0,0,stage.width,stage.height);
      ctx.moveTo(pts[0][0]*stage.width,pts[0][1]*stage.height);
      for (const [x,y] of pts.slice(1)) ctx.lineTo(x*stage.width,y*stage.height);
      ctx.closePath();ctx.fillStyle="#162a4170";ctx.fill("evenodd");
      if(sourceOnly && !active) {
        const scale=stage.width/Math.max(1,stage.getBoundingClientRect().width || stage.width);
        ctx.save();
        ctx.lineWidth=scale;ctx.strokeStyle="#124b43b0";ctx.setLineDash([4*scale,3*scale]);
        for(const crop of choices) {
          if(sameBox(crop,display))continue;
          ctx.strokeRect(crop.x*stage.width,crop.y*stage.height,crop.w*stage.width,crop.h*stage.height);
        }
        ctx.restore();
      }
      ctx.beginPath();
      ctx.moveTo(pts[0][0]*stage.width,pts[0][1]*stage.height);
      for (const [x,y] of pts.slice(1)) ctx.lineTo(x*stage.width,y*stage.height);
      ctx.closePath();ctx.lineWidth=3;ctx.strokeStyle="#123f73";ctx.stroke();
      ctx.setLineDash([6,5]);ctx.lineWidth=1.5;ctx.strokeStyle="white";ctx.stroke();
      if (sourceOnly && sourceTool==="select") {
        const scale=stage.width/Math.max(1,stage.getBoundingClientRect().width || stage.width);
        const half=3.5*scale;
        ctx.setLineDash([]);ctx.strokeStyle="#153e59";ctx.fillStyle="white";ctx.lineWidth=1.5*scale;
        for (const [x,y] of corners(display)) {
          ctx.fillRect(x*stage.width-half,y*stage.height-half,half*2,half*2);
          ctx.strokeRect(x*stage.width-half,y*stage.height-half,half*2,half*2);
        }
      }
      ctx.restore();
    } else if (active?.length && inkTool!=="bucket") {
      drawStroke(ctx,active.map(([x,y])=>[x*stage.width,y*stage.height]),diameter(),find("[data-color]").value,inkTool==="erase");
    }
    if (keyboard) {
      const x=cursor[0]*stage.width,y=cursor[1]*stage.height;
      ctx.save();ctx.beginPath();ctx.moveTo(x-7,y);ctx.lineTo(x+7,y);ctx.moveTo(x,y-7);ctx.lineTo(x,y+7);
      ctx.lineWidth=3;ctx.strokeStyle="white";ctx.stroke();ctx.lineWidth=1;ctx.strokeStyle="#003b83";ctx.stroke();ctx.restore();
    }
  }
  function updateControls() {
    find("[data-ink]").hidden=view!=="ink";
    find("[data-scan]").hidden=view!=="scan";
    all("[data-view]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.view===view)));
    all("[data-tool]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tool===tool())));
    let mode=state.edits.colorMode;
    if (sourceOnly) {
      treatment.value=mode || "ink";
      if (view==="ink") mode=sourceColorMode(image,sourceRect(state.region,image.width,image.height),mode);
      paper.closest("label").hidden=mode==="original";
      const same=r=>sameBox(r,state.region);
      const i=choices.concat(marks).findIndex(same);
      detected.value=same(wholePage)?"full":i<0?"":String(i);
      const frame=matchingFrame(state.region,frames);
      find("[data-frame-tools]").hidden=!frame;
      for(const b of all("[data-frame]"))b.disabled=!frame || same(frame[b.dataset.frame]);
    }
    find("[data-color-label]").hidden=sourceOnly || inkTool==="erase";
    find("[data-size-label]").hidden=sourceOnly || inkTool==="bucket";
    find("[data-pattern-label]").hidden=sourceOnly || inkTool!=="bucket";
    find("[data-undo]").disabled=!undo.length;
    find("[data-redo]").disabled=!redo.length;
    paper.value=state.edits.paper ?? (mode==="color-paper"?245:226);
    find("[data-cutoff]").value=paper.value;
    find("[data-dither]").checked=!!state.edits.dither;
    coordinates.forEach(input=>input.value=+(state.region[input.dataset.coordinate]*100).toFixed(5));
    if (sourceOnly && view==="ink") {
      const r=sourceRect(state.region,image.width,image.height);
      status.textContent="Selected source area · "+r.w+" × "+r.h+" px";
    } else if(sourceOnly && sourceTool==="box") {
      status.textContent="Drag a box to crop exactly. Choose Auto-select to fit the drawing inside it.";
    } else if(sourceOnly && sourceTool==="select") {
      const count=choices.length+" found"+(marks.length?" · "+marks.length+" small marks under Selection":"");
      status.textContent=count+". Click a drawing or drag a corner. Auto-select fits the current box to the art.";
    } else status.textContent=help[tool()];
    loupe.hidden=true;
  }
  function rebuild() {
    if (view==="scan" && preview && stage.dataset.view==="scan") {updateControls();paint();return;}
    if (preview) releaseImage(preview);
    if (view==="scan") {
      const s=Math.min(1,1250/Math.max(image.width,image.height));
      preview=createCanvas(Math.max(1,Math.round(image.width*s)),Math.max(1,Math.round(image.height*s)));
      const p=preview.getContext("2d");
      p.fillStyle="#fff";p.fillRect(0,0,preview.width,preview.height);p.drawImage(image,0,0,preview.width,preview.height);
    } else preview=renderInk(image,state.region,state.edits,{maxSide:sourceEditSize,trim:false});
    stage.width=preview.width;stage.height=preview.height;
    stage.dataset.view=view;
    updateControls();paint();
  }
  function commit(next) {
    undo.push(state);redo.length=0;state=next;
    rebuild();
  }
  function selectRegion(region) {
    if(sourceOnly)sourceTool="select";
    active=null;dragMode=null;stage.style.cursor="";
    commit({...state,region:{...region,...pageTag}});
  }
  autoSelect.onclick=()=>{
    const area=state.region;
    const proposals=sameBox(area,wholePage)?choices:detectInImage(image,area);
    const selected=closestDrawing(area,proposals);
    if(!selected){status.textContent="No drawing found in this box. Widen it or keep the manual crop.";return;}
    selectRegion(selected);
    status.textContent=proposals.length>1?"Several drawings found. Selected the closest match. Narrow the crop to choose another.":"Drawing selected. Drag a corner to refine it, or check Selection preview.";
  };
  for(const button of all("[data-frame]"))button.onclick=()=>{
    const frame=matchingFrame(state.region,frames);
    if(frame)selectRegion(frame[button.dataset.frame]);
  };
  const setEdits=patch=>commit({...state,edits:{...state.edits,...patch}});
  function history(from,to) {
    if (loading || !from.length) return;
    active=null;to.push(state);state=from.pop();rebuild();
  }
  function showLoupe(p) {
    if (view!=="scan") {loupe.hidden=true;return;}
    const l=loupe.getContext("2d"), zoom=Number(find("[data-magnify]").value);
    const factor=image.width/Math.max(1,stage.getBoundingClientRect().width*zoom);
    l.fillStyle="#fff";l.fillRect(0,0,loupe.width,loupe.height);
    l.drawImage(image,p[0]*image.width-loupe.width*factor/2,p[1]*image.height-loupe.height*factor/2,
      loupe.width*factor,loupe.height*factor,0,0,loupe.width,loupe.height);
    l.strokeStyle="#24528d";l.lineWidth=1;
    l.strokeRect(loupe.width/2-3.5,loupe.height/2-3.5,7,7);
    loupe.classList.toggle("drawing-loupe-left",p[0]>.55);
    loupe.hidden=false;
  }
  function finishGesture() {
    const mode=dragMode;dragMode=null;
    const path=active;active=null;
    if (!path?.length) return;
    if (view==="scan") {
      if (sourceTool==="select") {
        const first=path[0],last=path.at(-1),b=stage.getBoundingClientRect();
        if (Math.hypot((last[0]-first[0])*b.width,(last[1]-first[1])*b.height)<3) {
          const found=parts.concat(choices).filter(r=>contains(r,last)).sort((a,b)=>a.w*a.h-b.w*b.h)[0];
          if (found) commit({...state,region:{...found,...pageTag}});
          else paint();
          return;
        }
        if (mode!==null) {
          commit({...state,region:dragRegion(state.region,first,last,mode,image.width,image.height)});return;
        }
      }
      let r=bounds(path);
      if (r.w*image.width < 2 || r.h*image.height < 2 || (sourceTool==="lasso" && path.length<3)) {
        paint();status.textContent="Select a larger drawing area.";return;
      }
      if (sourceTool==="lasso") r.polygon=path;
      if (sourceTool==="find") {
        const proposals=detectInImage(image,r);
        if (!proposals.length) {paint();status.textContent="No ink found here. Try a wider box or use Lasso.";return;}
        r=proposals.reduce((a,b)=>a.w*a.h>=b.w*b.h?a:b);
      }
      selectRegion(r);
      return;
    }
    let op;
    const color=find("[data-color]").value;
    if (inkTool==="bucket") op={type:"bucket",at:pagePoint(path[0]),color,pattern:find("[data-pattern]").value};
    else {
      const r=sourceRect(state.region,image.width,image.height);
      const imageToStage=(turns()%2 ? r.h : r.w)/stage.width;
      op={type:inkTool,points:path.map(pagePoint),color,size:diameter()*imageToStage/Math.max(image.width,image.height)};
    }
    setEdits({operations:[...state.edits.operations,op]});
  }
  function point(e) {
    const b=stage.getBoundingClientRect();
    return [unit((e.clientX-b.left)/b.width),unit((e.clientY-b.top)/b.height)];
  }
  stage.onpointerdown=e=>{
    if (e.button!==0 || pointerId!==null || sourceOnly && view==="ink") return;
    keyboard=false;stage.focus();pointerId=e.pointerId;stage.setPointerCapture(pointerId);
    cursor=point(e);active=[cursor];dragMode=null;
    if (view==="scan" && sourceTool==="select") {
      const b=stage.getBoundingClientRect(),r=state.region;
      const corner=handleAt(r,cursor,b.width,b.height,e.pointerType==="touch"?22:11);
      if (corner>=0) dragMode=corner;
      else if (contains(r,cursor) && (r.w<.99999 || r.h<.99999)) dragMode="move";
    }
    paint();showLoupe(cursor);e.preventDefault();
  };
  stage.onpointermove=e=>{
    if (pointerId!==null && e.pointerId!==pointerId) return;
    keyboard=false;cursor=point(e);
    if (sourceOnly && sourceTool==="select" && view==="scan") {
      const b=stage.getBoundingClientRect(),corner=handleAt(state.region,cursor,b.width,b.height,11);
      stage.style.cursor=corner>=0?(corner%2?"nesw-resize":"nwse-resize"):contains(state.region,cursor)?"move":"crosshair";
    }
    if (!sourceOnly || active) showLoupe(cursor);
    if (!active || pointerId===null) return;
    if (view==="scan" && sourceTool!=="lasso") active=[active[0],cursor];
    else if (tool()!=="bucket") {
      const prev=active.at(-1);
      if (Math.hypot((prev[0]-cursor[0])*stage.width,(prev[1]-cursor[1])*stage.height)>1) active.push(cursor);
    }
    paint();
  };
  stage.onpointerup=e=>{
    if (e.pointerId!==pointerId) return;
    if (active && tool()!=="bucket") {
      cursor=point(e);
      if (active.at(-1)[0]!==cursor[0] || active.at(-1)[1]!==cursor[1]) active.push(cursor);
    }
    pointerId=null;finishGesture();loupe.hidden=true;
  };
  stage.onpointercancel=()=>{active=null;dragMode=null;pointerId=null;loupe.hidden=true;paint();};
  stage.onpointerleave=()=>{if (pointerId===null) loupe.hidden=true;};
  stage.onblur=()=>{keyboard=false;loupe.hidden=true;};
  stage.onkeydown=e=>{
    const step=e.shiftKey ? 0.04 : 0.005, delta={ArrowUp:[0,-step],ArrowDown:[0,step],ArrowLeft:[-step,0],ArrowRight:[step,0]}[e.key];
    if (sourceOnly && view==="ink") return;
    if (sourceOnly && sourceTool==="select" && delta) {
      e.preventDefault();
      const d=delta.map((v,i)=>Math.sign(v)*(e.shiftKey?10:1)/(i?image.height:image.width));
      commit({...state,region:dragRegion(state.region,[0,0],d,"move",image.width,image.height)});return;
    }
    if (delta) {
      e.preventDefault();keyboard=true;cursor=cursor.map((v,i)=>unit(v+delta[i]));
      if (active && view==="scan" && sourceTool!=="lasso") active=[active[0],cursor];
      paint();showLoupe(cursor);
    } else if (e.key===" " || e.key==="Enter") {
      e.preventDefault();keyboard=true;
      if (view==="ink") {active=[cursor];finishGesture();return;}
      if (!active) {active=[cursor];paint();return;}
      active.push(cursor);
      if (sourceTool!=="lasso" || e.key==="Enter") finishGesture(); else paint();
    }
  };
  dialog.onkeydown=e=>{
    if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="z" && !["INPUT","SELECT"].includes(e.target.tagName)) {
      e.preventDefault();history(...(e.shiftKey?[redo,undo]:[undo,redo]));
    }
  };
  all("[data-view]").forEach(b=>b.onclick=()=>{active=null;dragMode=null;stage.style.cursor="";view=b.dataset.view;rebuild();});
  all("[data-tool]").forEach(b=>b.onclick=()=>{
    active=null;
    if (view==="scan") sourceTool=b.dataset.tool; else inkTool=b.dataset.tool;
    stage.style.cursor="";
    updateControls();paint();
  });
  find("[data-set-area]").onclick=()=>{
    const r=Object.fromEntries(coordinates.map(input=>[input.dataset.coordinate,input.valueAsNumber/100]));
    try {selectRegion(normalizedRegion({...r,...pageTag}));}
    catch (error) {status.textContent=error.message;}
  };
  find("[data-undo]").onclick=()=>history(undo,redo);
  find("[data-redo]").onclick=()=>history(redo,undo);
  all("[data-turn]").forEach(b=>b.onclick=()=>setEdits({turns:(turns()+Number(b.dataset.turn)+4)%4}));
  paper.oninput=()=>{find("[data-cutoff]").value=paper.value;};
  paper.onchange=()=>setEdits({paper:Number(paper.value)});
  find("[data-dither]").onchange=e=>setEdits({dither:e.target.checked});
  find("[data-cancel]").onclick=()=>dialog.close();
  find("[data-apply]").onclick=()=>{result=state;dialog.close();};

  return new Promise((resolve,reject)=>{
    dialog.addEventListener("close",()=>{
      if (preview) releaseImage(preview);
      releaseImage(image);dialog.remove();resolve(result);
    },{once:true});
    try {
      document.body.append(dialog);
      dialog.showModal();rebuild();
      find(`[data-view="${view}"]`).focus();
    } catch (error) {
      releaseImage(image);dialog.remove();reject(error);
    }
  });
}
