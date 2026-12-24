import {openScan,releaseImage} from '../cards/drawing-source.js';
import {drawInk} from '../cards/drawing-ink.js';
import {editDrawing} from '../cards/drawing-editor.js';
import {wholePage,normalizedRegion,unit} from '../cards/drawing-regions.js';
import {createCanvas} from '../paint/raster-surfaces.mjs';
import {preparePrintSurface} from './print-surface.js';
import {normalizeFrame} from './frame-width.js';
import {processPrintInk} from './print-ink.js';
import {sourceDensity,letterDensity} from './source-files.js';
import {estimateCorrection,analyseStraightSheet,measureSelectedEdges,rotatedSize} from './source-analysis.js';
import {analyseGaps} from './strip-gaps.js';
import {bookDrawingRegions} from './drawing-groups.js';
import {sourceBounds,usesPanels,usesFullScan} from './layout.js';
import {editPanelSheet} from './source-editor.js';
export {bookImageFiles} from './source-files.js';

// A preview rail can request several pages in one animation frame. Serializing
// access keeps the image decoder bounded to one native-resolution page even
// when a PDF export is sharing the source cache with thumbnails.
let latest, queue=Promise.resolve(), busy=false, releaseAfter=false;
export function clearBookImageCache() {
  if(busy){releaseAfter=true;return;}
  if(latest)releaseImage(latest.image);
  latest=null;
}
function withImage(blob,page,use) {
  const result=queue.then(async()=>{
    if(!(blob instanceof Blob))throw Error('Reconnect the original scan before rendering.');
    if(latest?.blob!==blob || latest.page!==page){
      clearBookImageCache();
      busy=true;
      try{latest={blob,page,image:await (await openScan(blob)).read(page)};}
      finally{busy=false;}
    }
    busy=true;
    try{return await use(latest.image);}
    finally{
      busy=false;
      if(releaseAfter){releaseAfter=false;clearBookImageCache();}
    }
  });
  queue=result.then(()=>{},()=>{});
  return result;
}

function sheetCanvas(image,angle=0,rect=wholePage,maxSide=Infinity,readback=false,panels) {
  const size=rotatedSize(image.width,image.height,angle), r=normalizedRegion(rect);
  // A crop found on a smaller analysis grid can end at a fractional source
  // pixel. Snap both edges before rendering so a straight native scan does
  // not get interpolated across its entire width just to trim the paper.
  const left=Math.round(size.width*r.x),top=Math.round(size.height*r.y);
  const rw=Math.max(1,Math.round(size.width*(r.x+r.w))-left);
  const rh=Math.max(1,Math.round(size.height*(r.y+r.h))-top);
  const scale=Math.min(1,maxSide/Math.max(rw,rh));
  const out=createCanvas(Math.max(1,Math.round(rw*scale)),Math.max(1,Math.round(rh*scale)));
  const ctx=out.getContext('2d',readback?{willReadFrequently:true}:undefined);
  if(!ctx)throw Error('This image exceeds the available canvas memory.');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,out.width,out.height);
  ctx.scale(out.width/rw,out.height/rh);
  // A cover or an isolated proof can show an entire comic. Mask the gutters
  // in deskewed coordinates before sampling the original, just as the
  // individual interior placements do. Overlapping shared borders draw once.
  if(panels?.length){
    ctx.beginPath();
    for(const p of panels){
      const x=Math.round(p.x*size.width),y=Math.round(p.y*size.height);
      ctx.rect(x-left,y-top,Math.round((p.x+p.w)*size.width)-x,Math.round((p.y+p.h)*size.height)-y);
    }
    ctx.clip();
  }
  ctx.translate(size.width*.5-left,size.height*.5-top);
  ctx.rotate(angle*Math.PI/180);
  ctx.imageSmoothingEnabled=true;
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,-image.width/2,-image.height/2);
  return out;
}
function pixels(canvas){return canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);}

function drawingRecord(base,region,edits={}) {
  const r=normalizedRegion(region),t=edits.turns??0,odd=Boolean(t%2);
  const {x,y,w,h}=r;
  const crops=[{x,y,w,h},{x:1-y-h,y:x,w:h,h:w},{x:1-x-w,y:1-y-h,w,h},{x:y,y:1-x-w,w:h,h:w}];
  const crop=crops[t];
  crop.x=Math.max(0,crop.x);crop.y=Math.max(0,crop.y);
  const width=odd?base.rawHeight:base.rawWidth,height=odd?base.rawWidth:base.rawHeight;
  return {...base,kind:'drawing',angle:0,width,height,sourceWidthIn:width/base.dpi,sourceHeightIn:height/base.dpi,
    region:r,edits,crop,panels:[],warning:''};
}

function comicRecord(image,base,angle,method='auto') {
  const {width,height}=rotatedSize(image.width,image.height,angle);
  const source={...base,width,height,angle,sourceWidthIn:width/base.dpi,sourceHeightIn:height/base.dpi};
  if(method==='cover')return {...source,panels:[],crop:{...wholePage},layout:'intact',warning:''};
  const small=sheetCanvas(image,angle,wholePage,960);
  const analyse=method==='gaps'?analyseGaps:analyseStraightSheet;
  let result;
  try{result={...source,...analyse(pixels(small))};}
  finally{releaseImage(small);}
  return withPanelEdges(image,result);
}
function correction(image) {
  const small=sheetCanvas(image,0,wholePage,850);
  try{return estimateCorrection(pixels(small));}finally{releaseImage(small);}
}
function withPanelEdges(image,item) {
  if(!item || item.panels.length<2 || item.detection==='gaps' || item.panels.every(p=>p.edges!==undefined))return item;
  // Gutter measurements need finer detail than panel detection. Use the
  // same mask resolution for new, reconnected and hand-adjusted crops.
  const small=sheetCanvas(image,item.angle,wholePage,2048);
  try{return {...item,panels:measureSelectedEdges(pixels(small),item.panels)};}
  finally{releaseImage(small);}
}
export function refreshBookPanels(blob,item,measureOnly=false) {
  return withImage(blob,item.page??0,image=>{
    if(measureOnly)return withPanelEdges(image,item);
    // Preserve quarter turns on scans that were manually oriented.
    const angle=Math.abs(item.angle)>12?item.angle:correction(image);
    return comicRecord(image,item,angle);
  });
}

// A slightly crooked grid can look like a single connected drawing. Retry
// only that case. Map confirmed frames back to source-sheet lassos so the
// brush, saved crops and neighboring panel edges stay in scan coordinates.
function drawingRegions(sample) {
  const raster=pixels(sample),found=bookDrawingRegions(raster);
  if(found.length!==1 || found[0].w*found[0].h<.12)return found;
  const angle=estimateCorrection(raster);
  if(!angle)return found;
  const aligned=sheetCanvas(sample,angle);
  try {
    const regions=bookDrawingRegions(pixels(aligned));
    const frames=regions.filter(region=>region.framed);
    if(frames.length<2)return found;
    const t=angle*Math.PI/180,c=Math.cos(t),s=Math.sin(t);
    const original=(x,y)=>{
      const dx=(x-.5)*aligned.width,dy=(y-.5)*aligned.height;
      return [unit(.5+(dx*c+dy*s)/sample.width),unit(.5+(dy*c-dx*s)/sample.height)];
    };
    // A streak outside the original crop may reappear after rotation.
    // Keep the old selection if splitting would lose any loose art inside.
    const box=found[0];
    for(const r of regions)if(!r.framed) {
      const [x,y]=original(r.x+r.w/2,r.y+r.h/2);
      if(x>=box.x && x<=box.x+box.w && y>=box.y && y<=box.y+box.h)return found;
    }
    return frames.map(({x,y,w,h})=>{
      const polygon=[original(x,y),original(x+w,y),original(x+w,y+h),original(x,y+h)];
      const xs=polygon.map(p=>p[0]),ys=polygon.map(p=>p[1]);
      const left=Math.min(...xs),top=Math.min(...ys);
      return {polygon,x:left,y:top,w:Math.max(...xs)-left,h:Math.max(...ys)-top};
    });
  } finally {releaseImage(aligned);}
}

export async function inspectBookFile(blob,{kind='comic',name=blob.name||'Scan',signal,onProgress,onSkip,onlyPage}={}) {
  if(!['comic','drawing','cover'].includes(kind))throw Error('Unknown book source type.');
  signal?.throwIfAborted();
  const scan=await openScan(blob), records=[];
  for(let page=0;page<scan.count;page++){
    if(onlyPage!=null && page!==onlyPage)continue;
    signal?.throwIfAborted();
    const image=await scan.read(page);
    try {
      const dpi=letterDensity(image.width,image.height,await sourceDensity(blob,page));
      const suffix=scan.count>1?' · sheet '+(page+1):'';
      const base={id:crypto.randomUUID(),kind:'comic',name:name+suffix,page,rawWidth:image.width,rawHeight:image.height,dpi,layout:'auto',finish:kind==='comic'?'book':'original'};
      if(kind==='drawing'){
        const sample=sheetCanvas(image,0,wholePage,1100);
        let found;
        try{found=drawingRegions(sample);}finally{releaseImage(sample);}
        if(!found.length)onSkip?.(name+suffix+' · No drawings found. Skipped this sheet.');
        for(const [i,region] of found.entries()){
          const drawing=drawingRecord({...base,id:crypto.randomUUID(),name:name+suffix+(found.length>1?' · drawing '+(i+1):'')},{...region,page},{colorMode:'auto'});
          if(region.warning)drawing.warning=region.warning;
          records.push(drawing);
        }
      }else if(kind==='cover'){
        records.push(comicRecord(image,base,0,'cover'));
      }else {
        records.push(comicRecord(image,base,correction(image)));
      }
      onProgress?.(page+1,scan.count);
    }finally{releaseImage(image);}
    signal?.throwIfAborted();
    if(page+1<scan.count)await new Promise(r=>setTimeout(r,0));
  }
  return records;
}

export function bookArtwork(item,settings) {
  return {crop:sourceBounds(item,settings),panels:usesPanels(item,settings)?item.panels:undefined};
}
export function comicInk(item,settings) {
  return item.finish==='ink' || (item.finish!=='original' && settings?.processInk!==false);
}
// Keep relative pen widths, never a copy of the panel. A change in trim
// or page arrangement can then be calculated without reloading every TIFF.
export function measureBookPanel(blob,item,panelIndex,settings) {
  return withImage(blob,item.page??0,image=>{
    const art=sheetCanvas(image,item.angle,item.panels[panelIndex],4096,true);
    try {
      const raster=pixels(art);
      if(comicInk(item,settings))processPrintInk(raster);
      const {widths}=normalizeFrame(raster,0,0,{measureOnly:true});
      return widths.map(px=>px/Math.max(art.width,art.height));
    } finally {releaseImage(art);}
  });
}
function drawingInk(edits,settings) {
  const mode=edits.colorMode ?? 'auto';
  return mode==='ink' || (mode==='auto' && settings?.processInk!==false);
}

function prepareDrawing(ctx) {
  const raster=ctx.getImageData(0,0,ctx.canvas.width,ctx.canvas.height);
  processPrintInk(raster,{transparentPaper:true});
  ctx.putImageData(raster,0,0);
}

// Process the scanned lines before replaying edits. This keeps a blue pen
// black in print without recoloring the artist's brush or bucket fills.
function drawingRenderer(settings) {
  return (image,region,edits,options)=>{
    const ink=drawingInk(edits,settings);
    if(edits.paper!=null || edits.dither || edits.colorMode==='color-paper') {
      return drawInk(image,region,ink?{...edits,colorMode:'ink'}:edits,options);
    }
    return drawInk(image,region,{...edits,colorMode:'original'},
      {...options,prepareSource:ink?prepareDrawing:null});
  };
}

export async function renderBookRegion(blob,item,rect,{maxSide=Infinity,printSide=maxSide,panels,settings,paddingRatio=0,targetRatio=paddingRatio,onProcessed}={}) {
  if(!(maxSide>0))throw Error('Invalid output size.');
  if(!rect)({crop:rect,panels}=bookArtwork(item,settings));
  return withImage(blob,item.page??0,image=>{
    const drawing=item.kind==='drawing',edits=item.edits ?? {};
    const ink=drawing ? drawingInk(edits,settings) : comicInk(item,settings);
    const limit=ink || targetRatio || maxSide===Infinity?printSide:maxSide;
    const finish=art=>preparePrintSurface(art,{ink:ink && !drawing,paddingRatio,targetRatio,settings,maxSide,
      onProcessed:result=>onProcessed?.({...result,ink})});
    if(drawing) {
      const render=drawingRenderer(settings);
      const full = rect.x===item.crop.x && rect.y===item.crop.y && rect.w===item.crop.w && rect.h===item.crop.h;
      if(full)return finish(render(image,item.region,edits,{maxSide:limit,trim:false}));
      const sub={x:(rect.x-item.crop.x)/item.crop.w,y:(rect.y-item.crop.y)/item.crop.h,w:rect.w/item.crop.w,h:rect.h/item.crop.h};
      normalizedRegion(sub);
      const art=render(image,item.region,edits,{maxSide:limit/Math.max(sub.w,sub.h),trim:false});
      try{return finish(sheetCanvas(art,0,sub,limit));}finally{releaseImage(art);}
    }
    return finish(sheetCanvas(image,item.angle,rect,limit,ink || !!targetRatio,panels));
  });
}
export async function editBookSource(blob,item,settings,selectedPanel) {
  if(item.kind==='drawing'){
    const changed=await editDrawing({source:blob,region:item.region,edits:item.edits,title:item.name,renderInk:drawingRenderer(settings)});
    return changed?drawingRecord(item,changed.region,changed.edits):null;
  }
  return withImage(blob,item.page??0,async image=>withPanelEdges(image,await editPanelSheet(item,{
    fullScan:usesFullScan(item,settings),selectedPanel,
    preview: angle=>sheetCanvas(image,angle,wholePage,1150),
    detect: (angle,method)=>comicRecord(image,item,angle,method),
    dimensions: angle=>rotatedSize(image.width,image.height,angle),
  })));
}
export async function addBookDrawing(blob,item,settings,name) {
  const changed=await editDrawing({source:blob,region:{...wholePage,page:item.page??0},edits:{colorMode:'auto'},
    add:true,title:name,renderInk:drawingRenderer(settings)});
  return changed?drawingRecord({...item,id:crypto.randomUUID(),layout:'auto',coverOnly:false,excluded:false,panelsEdited:false,name},changed.region,changed.edits):null;
}
