'use strict';
class PanelEditor {
  constructor(options){
    Object.assign(this,options);this.dialog=document.getElementById('editor-dialog');this.svg=document.getElementById('editor-overlay');this.viewport=document.getElementById('editor-viewport');this.stage=document.getElementById('editor-stage');this.image=document.getElementById('editor-image');this.serial=0;this.openSerial=0;this.drag=null;
    const bind=(id,fn)=>document.getElementById(id).onclick=()=>this.action(fn);
    bind('enlarge-stylized',()=>{
      this.$('large-slide').src=this.$('stylized-preview').src;
      this.$('slide-preview').showModal();
    });
    bind('editor-close',()=>this.close());bind('editor-cancel',()=>this.close());
    bind('select-tool',()=>this.setTool('select'));bind('add-tool',()=>this.setTool('add'));bind('pan-tool',()=>this.setTool('pan'));
    bind('zoom-in',()=>this.zoomTo(this.zoom*1.3));bind('zoom-out',()=>this.zoomTo(this.zoom/1.3));bind('fit-page',()=>this.fit());bind('native-size',()=>this.zoomTo(1));bind('fit-panel',()=>this.fitSelected());
    bind('undo',()=>this.undo());bind('redo',()=>this.redo());bind('delete-panel',()=>this.remove());bind('restore-panels',()=>this.change(()=>{this.boxes=structuredClone(this.meta.auto_boxes);this.selected=0;}));
    bind('save-boundaries',()=>this.save(false));bind('save-regenerate',()=>this.save(true));
    this.dialog.addEventListener('cancel',event=>{event.preventDefault();this.close();});
    document.getElementById('editor-view').onchange=()=>{this.image.src=this.url(this.meta.id,document.getElementById('editor-view').value);};
    document.getElementById('editor-layout').onchange=()=>{this.settings.layout=document.getElementById('editor-layout').value;this.previewSoon();};
    document.getElementById('panel-list').addEventListener('click',event=>{const b=event.target.closest('button');if(!b)return;const i=Number(b.dataset.index);if(b.dataset.part==='select'){this.selected=i;this.draw();this.previewSoon();}else this.change(()=>{const j=i+Number(b.dataset.delta);if(j<0||j>=this.boxes.length)return;[this.boxes[i],this.boxes[j]]=[this.boxes[j],this.boxes[i]];this.selected=j;});});
    for(const key of ['x','y','w','h'])document.getElementById('box-'+key).onchange=()=>this.change(()=>{const b=this.boxes[this.selected];if(!b)return;const value=Number(document.getElementById('box-'+key).value);if(!Number.isFinite(value))return;b[key]=Math.round(value);b.x=this.clamp(b.x,0,this.width-8);b.y=this.clamp(b.y,0,this.height-8);b.w=this.clamp(b.w,8,this.width-b.x);b.h=this.clamp(b.h,8,this.height-b.y);});
    for(const key of ['x','y','w','h'])this.$('box-'+key).onblur=()=>this.commitCoordinates();
    this.svg.addEventListener('pointerdown',event=>this.down(event));this.svg.addEventListener('pointermove',event=>this.move(event));this.svg.addEventListener('pointerup',event=>this.up(event));this.svg.addEventListener('pointercancel',event=>{if(event.pointerId===this.drag?.pointerId)this.cancelDrag();});
    this.svg.addEventListener('lostpointercapture',event=>{if(event.pointerId===this.drag?.pointerId)this.cancelDrag();});
    this.viewport.addEventListener('wheel',event=>{if(event.ctrlKey||event.metaKey){event.preventDefault();this.zoomTo(this.zoom*Math.exp(-event.deltaY*.003),event.clientX,event.clientY);}},{passive:false});
    this.dialog.addEventListener('keydown',event=>this.key(event));this.dialog.addEventListener('keyup',event=>{if(event.code==='Space'){this.space=false;this.drawOverlay();}});
    window.addEventListener('blur',()=>{this.space=false;if(this.drag)this.cancelDrag();});
    this.resizeObserver=new ResizeObserver(()=>{if(this.dialog.open&&this.fitMode)this.fit();});this.resizeObserver.observe(this.viewport);
  }
  $(id){return document.getElementById(id);}
  clamp(v,min,max){return Math.max(min,Math.min(max,v));}
  url(id,name){return `/api/preview/${id}/${name}`;}
  async action(fn){try{await fn();}catch(error){this.$('editor-message').textContent=error.message;}}
  async open(source,settings,job=null,item=null){
    const serial=++this.openSerial;this.source=source;this.settings={...settings};this.job=job;this.item=item;this.$('editor-name').textContent=source.name;this.$('editor-status').textContent='Loading scan…';this.$('editor-message').textContent='';this.$('save-boundaries').disabled=true;this.$('save-regenerate').disabled=true;this.dialog.showModal();
    this.$('enlarge-stylized').disabled=true;
    this.stage.hidden=true;this.boxes=[];this.meta=null;this.svg.replaceChildren();this.$('panel-list').replaceChildren();for(const id of ['crop-preview','regular-preview','stylized-preview','summary-preview'])this.$(id).removeAttribute('src');
    try{const meta=await this.api('/api/preview',{id:source.id,settings});if(serial!==this.openSerial||!this.dialog.open)return;this.meta=meta;this.width=meta.size[0];this.height=meta.size[1];this.boxes=structuredClone(meta.boxes);this.selected=0;this.history=[];this.future=[];this.dirty=false;this.setTool('select');this.settings.layout=item?.layout||settings.layout||'auto';this.$('editor-layout').value=this.settings.layout;this.$('editor-view').value='page.png';this.image.src=this.url(meta.id,'page.png');this.svg.setAttribute('viewBox',`0 0 ${this.width} ${this.height}`);this.stage.hidden=false;this.$('editor-status').textContent=meta.warnings.join(' ')||'Drag a panel to move it. Drag a handle to resize.';this.$('save-regenerate').textContent=job?.schema_version===2?'Save & regenerate':'Save & process';this.zoom=1;this.fit();this.draw();this.previewSoon();}catch(error){if(serial===this.openSerial)this.$('editor-status').textContent=error.message;}
  }
  close(){if(this.saving)return;this.openSerial++;this.serial++;clearTimeout(this.timer);this.cancelDrag();this.dialog.close();this.meta=null;}
  snapshot(){return {boxes:structuredClone(this.boxes),selected:this.selected};}
  restore(value){this.boxes=structuredClone(value.boxes);this.selected=value.selected;this.dirty=true;this.draw();this.previewSoon();}
  change(fn){if(!this.meta||this.saving)return;const before=this.snapshot();fn();if(JSON.stringify(before.boxes)!==JSON.stringify(this.boxes)){this.history.push(before);this.future=[];this.dirty=true;}this.draw();this.previewSoon();}
  undo(){if(!this.history.length||this.saving)return;this.future.push(this.snapshot());this.restore(this.history.pop());}
  redo(){if(!this.future.length||this.saving)return;this.history.push(this.snapshot());this.restore(this.future.pop());}
  remove(){if(this.selected<0)return;this.change(()=>{this.boxes.splice(this.selected,1);this.selected=Math.min(this.selected,this.boxes.length-1);});}
  setTool(tool){this.tool=tool;for(const name of ['select','add','pan'])this.$(name+'-tool').setAttribute('aria-pressed',String(name===tool));if(this.meta)this.drawOverlay();}
  fit(){if(!this.meta)return;this.fitMode=true;this.zoomTo(Math.min((this.viewport.clientWidth-2)/this.width,(this.viewport.clientHeight-2)/this.height),null,null,true);this.viewport.scrollLeft=0;this.viewport.scrollTop=0;}
  fitSelected(){const b=this.boxes[this.selected];if(!b)return;this.zoomTo(Math.min(this.viewport.clientWidth/(b.w*1.15),this.viewport.clientHeight/(b.h*1.15)));this.viewport.scrollLeft=(b.x+b.w/2)*this.zoom-this.viewport.clientWidth/2;this.viewport.scrollTop=(b.y+b.h/2)*this.zoom-this.viewport.clientHeight/2;}
  zoomTo(value,clientX=null,clientY=null,keepFit=false){if(!this.meta)return;const rect=this.viewport.getBoundingClientRect(),x=clientX===null?this.viewport.clientWidth/2:clientX-rect.left,y=clientY===null?this.viewport.clientHeight/2:clientY-rect.top;const px=(this.viewport.scrollLeft+x)/this.zoom,py=(this.viewport.scrollTop+y)/this.zoom;this.zoom=this.clamp(value,.025,8);if(!keepFit)this.fitMode=false;this.stage.style.width=this.width*this.zoom+'px';this.stage.style.height=this.height*this.zoom+'px';this.viewport.scrollLeft=px*this.zoom-x;this.viewport.scrollTop=py*this.zoom-y;this.$('zoom-label').textContent=Math.round(this.zoom*100)+'%';this.drawOverlay();}
  point(event){const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(this.svg.getScreenCTM().inverse());return {x:this.clamp(Math.round(p.x),0,this.width),y:this.clamp(Math.round(p.y),0,this.height)};}
  el(name,attrs){const el=document.createElementNS('http://www.w3.org/2000/svg',name);for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);return el;}
  drawOverlay(){if(!this.meta)return;this.svg.replaceChildren();this.svg.style.cursor=this.tool==='pan'||this.space?'grab':this.tool==='add'?'crosshair':'default';const handle=12/this.zoom;
    // Put handles above both neighboring panel bodies at a shared border.
    const handles=this.el('g',{});
    this.boxes.forEach((b,i)=>{const active=i===this.selected;this.svg.append(this.el('rect',{x:b.x,y:b.y,width:b.w,height:b.h,fill:active?'#245eb015':'transparent',stroke:active?'#245eb0':'#708293','stroke-width':active?2:1,'data-index':i,'data-part':'body',style:'cursor:move'}));const label=this.el('text',{x:b.x+4/this.zoom,y:b.y+18/this.zoom,fill:'#245eb0','font-size':14/this.zoom,'font-weight':700,'paint-order':'stroke',stroke:'white','stroke-width':3/this.zoom});label.textContent=i+1;this.svg.append(label);if(active){for(const [part,x,y] of [['nw',b.x,b.y],['n',b.x+b.w/2,b.y],['ne',b.x+b.w,b.y],['e',b.x+b.w,b.y+b.h/2],['se',b.x+b.w,b.y+b.h],['s',b.x+b.w/2,b.y+b.h],['sw',b.x,b.y+b.h],['w',b.x,b.y+b.h/2]])handles.append(this.el('rect',{x:x-handle/2,y:y-handle/2,width:handle,height:handle,fill:'white',stroke:'#245eb0','stroke-width':1.5,'data-index':i,'data-part':part,style:`cursor:${part}-resize`}));}});
    this.svg.append(handles);
    if(this.draft)this.svg.append(this.el('rect',{...this.draft,fill:'#245eb015',stroke:'#245eb0','stroke-width':2,'stroke-dasharray':'5 3'}));
  }
  draw(){this.selected=this.clamp(this.selected,-1,this.boxes.length-1);this.drawOverlay();const list=this.$('panel-list');list.replaceChildren();this.boxes.forEach((b,i)=>{const li=document.createElement('li');li.className='panel-entry'+(i===this.selected?' active':'');const pick=document.createElement('button');pick.className='panel-select';pick.textContent='Panel '+(i+1);pick.dataset.index=i;pick.dataset.part='select';li.append(pick);for(const [text,delta] of [['↑',-1],['↓',1]]){const button=document.createElement('button');button.textContent=text;button.dataset.index=i;button.dataset.delta=delta;button.setAttribute('aria-label',`Move panel ${i+1} ${delta===-1?'earlier':'later'}`);button.disabled=i+delta<0||i+delta>=this.boxes.length;li.append(button);}list.append(li);});const b=this.boxes[this.selected];for(const key of ['x','y','w','h']){this.$('box-'+key).value=b?b[key]:'';this.$('box-'+key).disabled=!b||this.saving;}this.$('delete-panel').disabled=!b||this.saving;this.$('fit-panel').disabled=!b;this.$('undo').disabled=!this.history?.length||this.saving;this.$('redo').disabled=!this.future?.length||this.saving;this.$('save-boundaries').disabled=!this.boxes.length||this.saving;this.$('save-regenerate').disabled=!this.boxes.length||this.saving;this.$('editor-message').textContent=this.boxes.length?`${this.boxes.length} panel${this.boxes.length===1?'':'s'}${this.dirty?' · Unsaved changes':''}`:'Add at least one panel.';}
  showLoupe(box, x, y){
    if(!this.image.complete || !this.image.naturalWidth) return;
    const loupe=this.$('edge-loupe'), canvas=this.$('edge-loupe-canvas');
    loupe.hidden=false;
    this.$('edge-loupe-point').textContent=`(${x}, ${y})`;
    const width=canvas.clientWidth, height=canvas.clientHeight;
    if(!width || !height) return;
    const dpr=window.devicePixelRatio || 1;
    if(canvas.width!==Math.round(width*dpr)) canvas.width=Math.round(width*dpr);
    if(canvas.height!==Math.round(height*dpr)) canvas.height=Math.round(height*dpr);
    const ctx=canvas.getContext('2d');
    ctx.setTransform(canvas.width/width,0,0,canvas.height/height,0,0);
    ctx.fillStyle='#e8e7e0';
    ctx.fillRect(0,0,width,height);
    // Always sample the loaded full-size scan; the main view may be at 10% zoom.
    const scale=Math.max(2,this.zoom*3), left=x-width/(2*scale), top=y-height/(2*scale);
    const sx=this.image.naturalWidth/this.width, sy=this.image.naturalHeight/this.height;
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(this.image,left*sx,top*sy,width*sx/scale,height*sy/scale,0,0,width,height);
    ctx.lineWidth=1.5;
    ctx.strokeStyle='#245eb0';
    ctx.setLineDash([5,3]);
    ctx.strokeRect((box.x-left)*scale,(box.y-top)*scale,box.w*scale,box.h*scale);
  }
  showResizeLoupe(box, part, point){
    if(part==='body') return;
    const x=part.includes('w') ? box.x : part.includes('e') ? box.x+box.w : this.clamp(point.x,box.x,box.x+box.w);
    const y=part.includes('n') ? box.y : part.includes('s') ? box.y+box.h : this.clamp(point.y,box.y,box.y+box.h);
    this.showLoupe(box,x,y);
  }
  down(event){
    if(!this.meta || this.saving || this.drag || event.button!==0) return;
    event.preventDefault();
    this.viewport.focus();
    if(this.tool==='pan' || this.space){
      this.drag={kind:'pan',clientX:event.clientX,clientY:event.clientY,left:this.viewport.scrollLeft,top:this.viewport.scrollTop};
    }else{
      const start=this.point(event);
      if(this.tool==='add'){
        this.drag={kind:'add',start,before:this.snapshot()};
      }else{
        const target=event.target.closest('[data-index]');
        if(!target){ this.selected=-1; this.draw(); return; }
        this.selected=Number(target.dataset.index);
        this.drag={kind:'edit',part:target.dataset.part,start,box:{...this.boxes[this.selected]},before:this.snapshot()};
        this.draw();
        this.showResizeLoupe(this.drag.box,this.drag.part,start);
      }
    }
    this.drag.pointerId=event.pointerId;
    this.svg.setPointerCapture(event.pointerId);
  }
  move(event){
    const d=this.drag;
    if(!d || d.pointerId!==event.pointerId) return;
    event.preventDefault();
    if(d.kind==='pan'){
      this.viewport.scrollLeft=d.left-(event.clientX-d.clientX);
      this.viewport.scrollTop=d.top-(event.clientY-d.clientY);
      return;
    }
    const p=this.point(event), dx=p.x-d.start.x, dy=p.y-d.start.y;
    if(d.kind==='add'){
      const box={x:Math.min(p.x,d.start.x),y:Math.min(p.y,d.start.y),w:Math.abs(dx),h:Math.abs(dy)};
      this.draft={x:box.x,y:box.y,width:box.w,height:box.h};
      this.drawOverlay();
      this.showLoupe(box,p.x,p.y);
      return;
    }
    const b=d.box, current=this.boxes[this.selected];
    if(d.part==='body'){
      current.x=this.clamp(b.x+dx,0,this.width-b.w);
      current.y=this.clamp(b.y+dy,0,this.height-b.h);
    }else{
      let x0=b.x,y0=b.y,x1=b.x+b.w,y1=b.y+b.h;
      if(d.part.includes('w')) x0=this.clamp(b.x+dx,0,x1-8);
      if(d.part.includes('e')) x1=this.clamp(b.x+b.w+dx,x0+8,this.width);
      if(d.part.includes('n')) y0=this.clamp(b.y+dy,0,y1-8);
      if(d.part.includes('s')) y1=this.clamp(b.y+b.h+dy,y0+8,this.height);
      Object.assign(current,{x:x0,y:y0,w:x1-x0,h:y1-y0});
      this.showResizeLoupe(current,d.part,p);
    }
    this.drawOverlay();
    for(const key of ['x','y','w','h']) this.$('box-'+key).value=current[key];
  }
  up(event){
    if(!this.drag || this.drag.pointerId!==event.pointerId) return;
    this.move(event);
    const d=this.drag;
    this.drag=null;
    this.$('edge-loupe').hidden=true;
    if(d.kind==='add' && this.draft?.width>=8 && this.draft?.height>=8){
      this.boxes.push({x:this.draft.x,y:this.draft.y,w:this.draft.width,h:this.draft.height});
      this.selected=this.boxes.length-1;
      this.setTool('select');
    }
    this.draft=null;
    if(d.before && JSON.stringify(d.before.boxes)!==JSON.stringify(this.boxes)){
      this.history.push(d.before);
      this.future=[];
      this.dirty=true;
    }
    if(this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
    this.draw();
    this.previewSoon();
  }
  cancelDrag(){
    const d=this.drag;
    this.drag=null;
    this.draft=null;
    this.$('edge-loupe').hidden=true;
    if(d?.before){
      this.boxes=structuredClone(d.before.boxes);
      this.selected=d.before.selected;
    }
    if(d && this.svg.hasPointerCapture(d.pointerId)) this.svg.releasePointerCapture(d.pointerId);
    if(this.meta) this.draw();
  }
  key(event){if(!this.meta||this.saving)return;if(this.drag){if(event.key==='Escape'){event.preventDefault();this.cancelDrag();}return;}const editable=['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName);if(editable)return;if(event.code==='Space'){event.preventDefault();this.space=true;this.drawOverlay();return;}const mod=event.ctrlKey||event.metaKey;if(mod&&event.key.toLowerCase()==='z'){event.preventDefault();event.shiftKey?this.redo():this.undo();return;}if(mod&&event.key.toLowerCase()==='y'){event.preventDefault();this.redo();return;}if(['Delete','Backspace'].includes(event.key)){event.preventDefault();this.remove();return;}const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];if(delta&&this.selected>=0){event.preventDefault();this.change(()=>{const b=this.boxes[this.selected],step=event.shiftKey?10:1;b.x=this.clamp(b.x+delta[0]*step,0,this.width-b.w);b.y=this.clamp(b.y+delta[1]*step,0,this.height-b.h);});}}
  previewSoon(){this.$('enlarge-stylized').disabled=true;clearTimeout(this.timer);const serial=++this.serial;if(!this.meta)return;if(!this.boxes.length){for(const id of ['crop-preview','regular-preview','stylized-preview','summary-preview'])this.$(id).removeAttribute('src');return;}this.timer=setTimeout(()=>this.renderPreview(serial),180);}
  async renderPreview(serial){const meta=this.meta;if(!meta)return;
    const peers = this.settings.normalize_borders && !this.job && state.selected.has(this.source.id)
      ? [...state.selected].filter(id => id !== this.source.id) : undefined;
    try{const value=await this.api('/api/preview/render',{preview:meta.id,job:this.job?.id,peers,boxes:this.boxes,selected:Math.max(0,this.selected),settings:this.settings});if(serial!==this.serial||this.meta!==meta||!this.dialog.open)return;for(const [id,name] of [['crop-preview','crop.png'],['regular-preview','regular.png'],['stylized-preview','stylized.png'],['summary-preview','summary.png']])this.$(id).src=this.url(value.id,name);this.$('enlarge-stylized').disabled=false;
    if(value.color_preview==='pending')this.$('editor-message').textContent='Preview without color. OpenAI runs only after confirmation.';
    if(value.color_preview==='error')this.$('editor-message').textContent='Color preview unavailable. Showing filters only.';}catch(error){if(serial===this.serial)this.$('editor-message').textContent=error.message;}}
  commitCoordinates(){const b=this.boxes[this.selected];if(!b)return;const values=Object.fromEntries(['x','y','w','h'].map(key=>[key,Number(this.$('box-'+key).value)]));if(!Object.values(values).every(Number.isFinite))return;this.change(()=>{Object.assign(b,values);b.x=this.clamp(Math.round(b.x),0,this.width-8);b.y=this.clamp(Math.round(b.y),0,this.height-8);b.w=this.clamp(Math.round(b.w),8,this.width-b.x);b.h=this.clamp(Math.round(b.h),8,this.height-b.y);});}
  async save(regenerate){if(!this.meta||!this.boxes.length||this.saving)return;this.commitCoordinates();this.saving=true;this.draw();try{await this.api('/api/corrections/'+this.source.id,{preview:this.meta.id,boxes:this.boxes});this.dirty=false;if(regenerate){const job=this.job?.schema_version===2?await this.api(`/api/jobs/${this.job.id}/regenerate`,{source:this.source.id,layout:this.settings.layout}):await requestColorRun('/api/jobs',{ids:[this.source.id],settings:this.settings,output:this.destination()},this.settings,1);
    if(!job){this.$('editor-status').textContent='Boundaries saved. Processing canceled.';return;}
    await this.onJob(job);this.saving=false;this.close();this.notice('Comic queued with the updated boundaries.');}else{this.$('editor-status').textContent='Boundaries saved.';this.draw();}}finally{this.saving=false;if(this.dialog.open&&this.meta)this.draw();}}
}
