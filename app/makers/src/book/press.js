import {bookSettings,contentBottomMargin,framePadding,paginate} from './layout.js';
import {bookArtwork,renderBookRegion,clearBookImageCache} from './sources.js';
import {selectBookFace} from './press-fonts.js';
import {PrintPDF,embedCanvas,n,rgb,utf16} from './press-pdf.js';
import {drawSurfaceInk} from '../paint/surface-ink.js';
export {BOOK_FONTS,loadBookFont,releaseBookFont} from './press-fonts.js';

export const PRESS_DEFAULTS=Object.freeze({
  title:'Untitled collection',subtitle:'',author:'Goosnav',font:'house',border:'none',numberStart:1,
  credits:'TM & Copyright © {author}. All rights reserved.\nFor use/reproduction, credit {author}.\n\nVisit www.goosnav.com for more.',
  spineTitle:'',spineOverride:null,paperCaliper:.0045,bleed:.125,
  coverColor:'#fff9e6',coverInk:'#201e19',coverBackTitle:'',coverBack:'',coverArtId:null,printPpi:600,
});
const finite=(v,min,max)=>typeof v==='number' && Number.isFinite(v) && v>=min && v<=max;
function settings(input) {
  const s=bookSettings({...PRESS_DEFAULTS,...input});
  if (!finite(s.printPpi,300,1200)) throw Error('Print resolution must be between 300 and 1,200 ppi.');
  if (!Number.isSafeInteger(s.numberStart) || s.numberStart<0) throw Error('Use a nonnegative whole starting page number.');
  for (const key of ['coverColor','coverInk']) if (!/^#[a-f\d]{6}$/i.test(s[key])) throw Error('Choose a valid cover color.');
  return s;
}
export function coverGeometry(input={},pageCount=0) {
  const s=settings(input);
  if (!Number.isSafeInteger(pageCount) || pageCount<0) throw Error('Invalid number of interior pages.');
  if (!finite(s.paperCaliper,0.00001,1)) throw Error('Enter the thickness of one sheet of paper in inches.');
  if (!finite(s.bleed,0,8)) throw Error('Cover bleed must be between 0 and 8 inches.');
  const estimatedSpine=Math.ceil(pageCount/2)*s.paperCaliper;
  const manual=s.spineOverride!==null && s.spineOverride!=='' && s.spineOverride!==undefined;
  if (manual && !finite(s.spineOverride,0,100)) throw Error('Enter a nonnegative publisher spine width in inches.');
  const spine=manual?s.spineOverride:estimatedSpine;
  return {width:2*s.width+spine+2*s.bleed,height:s.height+2*s.bleed,spine,estimatedSpine,bleed:s.bleed};
}
const white='#ffffff', black='#000000';
function pdfColor(color,stroke=false) {
  if(color===black || color===white)return (color===black?'0':'1')+(stroke?' G':' g');
  return rgb(color)+(stroke?' RG':' rg');
}
const rule=(x,y,w,h,color,weight=.009)=>({kind:'rule',x,y,w,h,color,weight});
const text=(value,box,style)=>({kind:'text',value:String(value??''),box,...style});
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
function matter(page,items,s) {
  const left=page.side==='left'?s.marginOuter:s.marginInner;
  const w=s.width-s.marginOuter-s.marginInner;
  const h=s.height-s.marginTop-(page.kind==='art'?contentBottomMargin(s):s.marginBottom);
  const y=s.marginTop;
  const ops=[];
  if (page.kind==='title') {
    const size=clamp(Math.min(w*7.2,h*9),14,62);
    ops.push(text(s.title,[left,y+.09*h,w,h*.36],{role:'display',size,align:'center',vertical:'bottom'}));
    ops.push(text(s.subtitle,[left,y+.49*h,w,.2*h],{size:size*.49,align:'center'}));
    ops.push(text(s.author,[left,y+.80*h,w,.18*h],{size:size*.56,align:'center',vertical:'center'}));
  } else if (page.kind==='credits') {
    const value=String(s.credits??'').replace(/\{(author|title)\}/g,(_,key)=>s[key]??'');
    const contentW=Math.min(w,6.7);
    ops.push(text(value,[left,y,contentW,h],{role:'imprint',size:15.5,leading:1.22,vertical:'bottom'}));
  } else if (page.kind==='essay') {
    for (const line of page.lines) ops.push({kind:'text',essayLine:line});
  } else if (page.kind==='art') {
    if (s.border!=='none') {
      // Keep the rule outside content, including at a deliberately narrow margin.
      const pad=Math.min(.12,left/2,(s.width-w-left)/2,y/2,s.marginBottom/2);
      if (pad>.012) {
        ops.push(rule(left-pad,y-pad,w+2*pad,h+2*pad,black));
        if (s.border==='double' && pad>.04) ops.push(rule(left-pad+.035,y-pad+.035,w+2*pad-.07,h+2*pad-.07,black,.005));
      } else {
        ops.push(rule(.006,.006,s.width-.012,s.height-.012,black));
        if (s.border==='double') ops.push(rule(.035,.035,s.width-.07,s.height-.07,black,.005));
      }
    }
    for (const placement of page.placements) {
      const item=items.get(placement.itemId);
      if (!item) throw Error('Reattach the artwork for this page.');
      ops.push(artOp(item,placement));
    }
  }
  if (s.numbers && (page.kind==='art' || page.kind==='essay')) {
    const margins=page.essayMargins || s;
    const footer=contentBottomMargin({...s,...margins});
    const folio=page.number+s.numberStart-1;
    const start=page.side==='left'?margins.marginOuter:margins.marginInner;
    const width=s.width-margins.marginOuter-margins.marginInner;
    ops.push(text(folio,[start,s.height-footer+.02,width,Math.max(.15,footer-.045)],{role:'imprint',size:11,align:page.side==='left'?'left':'right',vertical:'center'}));
  }
  return {id:page.id,width:s.width,height:s.height,bleed:0,background:white,ops};
}
function artOp(item,{crop,x,y,w,h,framePad=0,panelIndex},dx=0,dy=0) {
  return {kind:'art',item,crop,framePad,panelIndex,
    x:x+dx-framePad,y:y+dy-framePad,w:w+2*framePad,h:h+2*framePad};
}
function cover(pages,items,s) {
  const g=coverGeometry(s,pages.length);
  const trim=s.width, ht=s.height, back=g.bleed, front=back+trim+g.spine;
  const side=x=>({x,y:g.bleed,width:trim,height:ht,ops:[]});
  const frontPage=side(front),backPage=side(back),spineOps=[];
  const pad=Math.min(.58,trim*.11,ht*.11);
  const y=g.bleed+pad,w=trim-2*pad,h=ht-2*pad;
  const x=front+pad;
  const face={color:s.coverInk};
  const coverItem=items.get(s.coverArtId);
  if (s.coverArtId && !coverItem) throw Error('The selected cover artwork is missing.');
  const size=clamp(Math.min(w*9.8,h*10.5),16,82);
  if (s.border!=='none') {
    for (const {x:start,ops} of [backPage,frontPage]) {
      ops.push(rule(start+pad*.55,g.bleed+pad*.55,trim-pad*1.1,ht-pad*1.1,s.coverInk,.015));
      if (s.border==='double') ops.push(rule(start+pad*.70,g.bleed+pad*.70,trim-pad*1.4,ht-pad*1.4,s.coverInk,.006));
    }
  }
  const ops=frontPage.ops;
  const titleY=coverItem?0:.08;
  ops.push(text(s.title,[x,y+h*titleY,w,h*(coverItem ? .25 : .40)],{...face,size,role:'display',align:'center',vertical:'center'}));
  ops.push(text(s.subtitle,[x,y+h*(coverItem ? .26 : .52),w,h*.12],{...face,size:clamp(size*.37,8,24),align:'center',vertical:'center'}));
  if (coverItem) {
    const area={x,y:y+h*.42,w,h:h*.39};
    const {crop,panels}=bookArtwork(coverItem,s);
    if(framePadding(coverItem,s) || panels?.length>1) {
      // Use the same print-size frame measurements and gutter allowances
      // as the interior, even on a small front-cover reproduction.
      const [sheet]=paginate([{...coverItem,layout:'intact',included:true}],{...s,width:area.w,height:area.h,
        titlePage:false,creditsPage:false,numbers:false,artScale:1,marginInner:0,marginOuter:0,marginTop:0,marginBottom:0});
      for(const cell of sheet.placements)ops.push(artOp(coverItem,cell,area.x,area.y));
    } else {
      const aspect=Math.max(.000001,(coverItem.width*crop.w)/(coverItem.height*crop.h));
      const inchesPerPixel=Math.min(coverItem.sourceWidthIn/coverItem.width,coverItem.sourceHeightIn/coverItem.height);
      const original=Number.isFinite(inchesPerPixel)?coverItem.width*crop.w*inchesPerPixel:Infinity;
      const aw=Math.min(area.w,area.h*aspect,original), ah=aw/aspect;
      ops.push({kind:'art',item:coverItem,crop,panels,x:area.x+(area.w-aw)/2,y:area.y+(area.h-ah)/2,w:aw,h:ah});
    }
  }
  ops.push(text(s.author,[x,y+h*.84,w,h*.15],{...face,size:clamp(size*.43,8,28),align:'center',vertical:'center'}));
  backPage.ops.push(text(s.coverBackTitle,[back+pad,y+h*.17,w,h*.18],{...face,size:clamp(size*.6,12,36),role:'display',vertical:'bottom'}));
  backPage.ops.push(text(s.coverBack,[back+pad,y+h*(s.coverBackTitle ? .39 : .10),w,h*(s.coverBackTitle ? .49 : .78)],{...face,size:16,leading:1.24,vertical:s.coverBackTitle?'top':'center'}));
  if (g.spine>=.115 && (s.spineTitle || s.title)) {
    const spineX=back+trim+g.spine/2;
    spineOps.push(text(s.spineTitle || s.title,[-h/2,-g.spine*.36,h,g.spine*.72],{
      ...face,role:'display',size:Math.min(20,g.spine*48),minSize:4,align:'center',vertical:'center',
      rotate:{x:spineX,y:g.bleed+ht/2},
    }));
  }
  return {...g,id:'cover',background:s.coverColor,frontPage,backPage,ops:[...frontPage.ops,...backPage.ops,...spineOps]};
}

let measurer;
const metrics=()=>measurer??=(document.createElement('canvas').getContext('2d'));
function useFace(ctx,face,px) {
  ctx.font=px+'px "'+face.css+'"';
  ctx.fontKerning='none';
  ctx.textBaseline='alphabetic';
}
function wrapLines(ctx,value,width) {
  const lines=[];
  // An overlong word has to fit on a narrow spine or a tiny trim as well.
  for (const paragraph of value.replace(/\r/g,'').split('\n')) {
    let line='';
    for (const word of paragraph.trim().split(/\s+/)) {
      const next=line ? line+' '+word : word;
      if (ctx.measureText(next).width<=width) {line=next;continue;}
      if (line) {lines.push(line);line='';}
      if (ctx.measureText(word).width<=width) {line=word;continue;}
      for (const char of word) {
        if (line && ctx.measureText(line+char).width>width) {lines.push(line);line='';}
        line+=char;
      }
    }
    lines.push(line);
  }
  return lines;
}
async function typeset(op,s,options) {
  if (op.essayLine) {
    const {text:content,font,size,x,y,width}=op.essayLine;
    const face=await selectBookFace(font);
    return [{face,line:content.normalize('NFC'),size,x,y,width,color:black}];
  }
  if (!op.value.trim()) return [];
  const face=await selectBookFace(s.font,op.role,options.customFamily);
  const [x,y,w,h]=op.box;
  if (!(w>0 && h>0)) throw Error('The print area leaves no room for text.');
  const ctx=metrics();
  const maximum=Math.max(1,op.size),minimum=Math.min(maximum,op.minSize??6);
  function measure(size) {
    // Use a fixed high-resolution coordinate system, also for tiny thumbnail previews.
    useFace(ctx,face,size*4);
    const lines=wrapLines(ctx,op.value,w*288);
    const widths=lines.map(line=>ctx.measureText(line).width/288);
    const sample=ctx.measureText('HgÉgj');
    const ascent=Math.max(size*.66,sample.actualBoundingBoxAscent/4)/72;
    const descent=Math.max(size*.15,sample.actualBoundingBoxDescent/4)/72;
    const leading=Math.max(size*(op.leading??1.14)/72,ascent+descent);
    return {size,lines,widths,leading,ascent,descent,height:ascent+descent+(lines.length-1)*leading};
  }
  const fits=layout=>layout.height<=h+1e-7 && layout.widths.every(v=>v<=w+1e-7);
  let chosen=measure(maximum);
  if (!fits(chosen)) {
    let lo=minimum,hi=maximum;
    chosen=measure(lo);
    if (!fits(chosen)) throw Error('Text does not fit at a readable size. Shorten the text, increase trim size, or reduce the margins.');
    while (hi-lo>.12) {
      const mid=(lo+hi)/2,trial=measure(mid);
      if (fits(trial)) {lo=mid;chosen=trial;} else hi=mid;
    }
  }
  const first=y+chosen.ascent+(op.vertical==='bottom'?h-chosen.height:op.vertical==='center'?(h-chosen.height)/2:0);
  return chosen.lines.map((line,i)=>({
    face,line,size:chosen.size,x:x+(op.align==='center'?(w-chosen.widths[i])/2:op.align==='right'?w-chosen.widths[i]:0),
    y:first+i*chosen.leading,width:chosen.widths[i],ascent:chosen.ascent,descent:chosen.descent,
    color:op.color||black,rotate:op.rotate,
  }));
}

function itemMap(items) {return items instanceof Map?items:new Map(items.map(item=>[item.id,item]));}
async function artCanvas(op,ppi,options,settings) {
  const blob=await options.sourceFor?.(op.item);
  if (!(blob instanceof Blob)) throw Error('Reconnect '+(op.item.name||'this source')+' to render the book.');
  const pad=op.framePad || 0;
  const inches=Math.max(op.w,op.h)-2*pad;
  return renderBookRegion(blob,op.item,op.crop,{
    // At print size avoid a second resample when the two integer padding
    // bands round up to one extra pixel beyond the physical allocation.
    settings,panels:op.panels,maxSide:ppi===settings.printPpi?Infinity:Math.max(1,Math.ceil(Math.max(op.w,op.h)*ppi)),
    printSide:Math.max(1,Math.ceil(inches*settings.printPpi)),paddingRatio:pad/inches,
    targetRatio:op.panelIndex==null?0:framePadding(op.item,settings)/inches,
    onProcessed:result=>options.onProcessed?.({...result,item:op.item,panelIndex:op.panelIndex}),
  });
}

// Explicitly run the same image pass used for export. Read one crop at a
// time and retain measurements only. A second run always starts from source.
export async function processBookArtwork(pages,items,input,options) {
  const s=settings(input),all=itemMap(items);
  const specs=pages.filter(p=>p.kind==='art').map(page=>matter(page,all,s));
  if(s.coverArtId)specs.push(cover(pages,all,s));
  const tasks=specs.flatMap(spec=>spec.ops.filter(op=>op.kind==='art').map(op=>({op,id:spec.id})));
  for(const [i,{op,id}] of tasks.entries()){
    options.signal?.throwIfAborted();
    options.onProgress?.(i,tasks.length,op.item.name);
    await new Promise(resolve=>setTimeout(resolve,0));
    options.signal?.throwIfAborted();
    const image=await artCanvas(op,s.printPpi,{...options,onProcessed:r=>options.onProcessed?.({...r,id})},s);
    image.width=image.height=1;
  }
  options.signal?.throwIfAborted();
}
function drawLine(ctx,line,scale) {
  useFace(ctx,line.face,line.size*scale/72);
  ctx.fillStyle=line.color;
  ctx.fillText(line.line,line.x*scale,line.y*scale);
}
function rotate(ctx,r,scale) {
  if (r) {ctx.translate(r.x*scale,r.y*scale);ctx.rotate(Math.PI/2);}
}
async function proof(spec,s,options,coverGuides=false) {
  const previewWidth=options.maxWidth??850;
  const scale=Math.min(previewWidth/spec.width,2*previewWidth/spec.height);
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(spec.width*scale));
  canvas.height=Math.max(1,Math.round(spec.height*scale));
  const ctx=canvas.getContext('2d',{alpha:false});
  if (!ctx) throw Error('This page is too large to preview.');
  ctx.fillStyle=spec.background;ctx.fillRect(0,0,canvas.width,canvas.height);
  try {
    for (const op of spec.ops) {
      options.signal?.throwIfAborted();
      if (op.kind==='art') {
        const image=await artCanvas(op,scale,options,s);
        try {ctx.drawImage(image,op.x*scale,op.y*scale,op.w*scale,op.h*scale);}
        finally {image.width=image.height=1;}
      } else if (op.kind==='text') {
        for (const line of await typeset(op,s,options)) {
          ctx.save();rotate(ctx,line.rotate,scale);drawLine(ctx,line,scale);ctx.restore();
        }
      } else if (op.kind==='rule') {
        ctx.lineWidth=op.weight*scale;ctx.strokeStyle=op.color;
        ctx.strokeRect(op.x*scale,op.y*scale,op.w*scale,op.h*scale);
      }
    }
    const strokes=options.pageInk?.[spec.id];
    if(strokes?.length) drawSurfaceInk(ctx,strokes,canvas.width,canvas.height);
    if (coverGuides && options.guides!==false) {
      ctx.save();ctx.strokeStyle='#747474';ctx.lineWidth=1;ctx.setLineDash([4,4]);
      for (const x of [spec.bleed+s.width,spec.bleed+s.width+spec.spine]) {
        ctx.beginPath();ctx.moveTo(x*scale,0);ctx.lineTo(x*scale,canvas.height);ctx.stroke();
      }
      ctx.restore();
    }
    options.signal?.throwIfAborted();return canvas;
  } catch (e) {canvas.width=canvas.height=1;throw e;}
}
export async function renderBookPage(page,items,input,options={}) {
  const s=settings(input);return proof(matter(page,itemMap(items),s),s,options);
}
export async function renderBookCover(pages,items,input,options={}) {
  const s=settings(input);return proof(cover(pages,itemMap(items),s),s,options,true);
}

function rasterText(line) {
  const scale=Math.min(1200,14000/Math.max(1,line.width+.2));
  const ctx=metrics();
  useFace(ctx,line.face,line.size*scale/72);
  const m=ctx.measureText(line.line);
  const left=Math.ceil(Math.max(0,m.actualBoundingBoxLeft))+2;
  const right=Math.ceil(Math.max(m.width,m.actualBoundingBoxRight))+2;
  const above=Math.ceil(Math.max(line.ascent*scale,m.actualBoundingBoxAscent))+2;
  const below=Math.ceil(Math.max(line.descent*scale,m.actualBoundingBoxDescent))+2;
  const canvas=document.createElement('canvas');canvas.width=left+right;canvas.height=above+below;
  const ink=canvas.getContext('2d');
  drawLine(ink,{...line,x:left/scale,y:above/scale},scale);
  return {canvas,x:line.x-left/scale,y:line.y-above/scale,w:canvas.width/scale,h:canvas.height/scale};
}
async function printPage(pdf,spec,s,options,view=spec) {
  const images={},fonts={};
  // The full book uses a trim-size window on each side of the cover. Keep
  // artwork and paint in wrap coordinates, but emit only this side's text.
  const commands=['q 72 0 0 -72 '+n(-(view.x??0)*72)+' '+n((view.height+(view.y??0))*72)+' cm',
    pdfColor(spec.background)+' 0 0 '+n(spec.width)+' '+n(spec.height)+' re f'];
  async function drawImage(image,box) {
    const name='Im'+(Object.keys(images).length+1);
    images[name]=await embedCanvas(pdf,image,spec.background,options.signal);
    commands.push('q '+[box.w,0,0,-box.h,box.x,box.y+box.h].map(n).join(' ')+' cm /'+name+' Do Q');
  }
  for (const op of view.ops) {
    options.signal?.throwIfAborted();
    if (op.kind==='art') {
      const image=await artCanvas(op,s.printPpi,options,s);
      try {await drawImage(image,op);}
      finally {image.width=image.height=1;}
    } else if (op.kind==='rule') {
      commands.push(pdfColor(op.color,true)+' '+n(op.weight)+' w '+[op.x,op.y,op.w,op.h].map(n).join(' ')+' re S');
    } else if (op.kind==='text') {
      for (const line of await typeset(op,s,options)) {
        if (!line.line) continue;
        commands.push('q');
        if (line.rotate) commands.push('0 1 -1 0 '+n(line.rotate.x)+' '+n(line.rotate.y)+' cm');
        let font=pdf.text(line.face,line.line,!!op.essayLine);
        const fallback=!font;
        if (fallback) {
          const stamp=rasterText(line);
          try {await drawImage(stamp.canvas,stamp);}
          finally {stamp.canvas.width=stamp.canvas.height=1;}
          font=pdf.text(await selectBookFace('goosnav-sans','body'),'X');
        }
        fonts[font.name]=font.id;
        commands.push('/Span << /ActualText <FEFF'+utf16(line.line)+'> >> BDC',
          pdfColor(line.color)+' BT '+(fallback?'3 Tr ':'')+'/'+font.name+' '+n(line.size/72)+' Tf 1 0 0 -1 '+n(line.x)+' '+n(line.y)+' Tm <'+font.hex+'> Tj ET',
          'EMC Q');
      }
    }
  }
  // Retain round pen marks as PDF paths, at the same page-relative positions
  // as the proof. Existing type remains searchable and scans keep their density.
  for (const {color,size,points} of options.pageInk?.[spec.id] || []) {
    commands.push('1 J 1 j '+pdfColor(color,true)+' '+n(size*Math.min(spec.width,spec.height))+' w');
    const point=([x,y])=>n(x*spec.width)+' '+n(y*spec.height);
    commands.push(point(points[0])+' m');
    if(points.length===1)commands.push(point(points[0])+' l');
    for(let i=1;i<points.length;i++)commands.push(point(points[i])+' l');
    commands.push('S');
  }
  commands.push('Q');
  pdf.addPage(view,commands,images,fonts);
}
async function printBook(pages,items,input,options,includeCovers) {
  if (!pages.length) throw Error('Add artwork, an essay or a front-matter page to export the book.');
  const s=settings(input), all=itemMap(items), pdf=new PrintPDF();
  try {
    const wrap=includeCovers?cover(pages,all,s):null;
    const total=pages.length+(wrap?2:0);
    async function add(spec,view) {
      options.signal?.throwIfAborted();
      await printPage(pdf,spec,s,options,view);
      options.onProgress?.(pdf.pages.length,total);
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    if(wrap)await add(wrap,wrap.frontPage);
    for (const page of pages) await add(matter(page,all,s));
    if(wrap)await add(wrap,wrap.backPage);
    options.signal?.throwIfAborted();
    return pdf.finish(s.title || (wrap?'Book':'Book interior'));
  } finally {clearBookImageCache();}
}
export function exportBookPDF(pages,items,input,options={}) {
  return printBook(pages,items,input,options,false);
}
export function exportFullBookPDF(pages,items,input,options={}) {
  return printBook(pages,items,input,options,true);
}
export async function exportCoverPDF(pages,items,input,options={}) {
  const s=settings(input),pdf=new PrintPDF();
  try {
    options.signal?.throwIfAborted();
    await printPage(pdf,cover(pages,itemMap(items),s),s,options);
    options.signal?.throwIfAborted();
    options.onProgress?.(1,1);
    return pdf.finish((s.title || 'Book')+' — cover');
  } finally {clearBookImageCache();}
}
