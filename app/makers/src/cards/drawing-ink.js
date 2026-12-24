import { createCanvas } from "../paint/raster-surfaces.mjs";
import { normalizedRegion, sourceRect, wholePage } from "./drawing-regions.js";
import { validateDrawingEdits } from "./drawing-edits.js";
import { releaseImage } from "./drawing-source.js";

const bayer = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
const validColor = value => /^#[a-f0-9]{6}$/i.test(value);

// Measure the original crop once at a fixed scale. Preview and print choose
// the same treatment even when the two output canvases have different sizes.
export function sourceColorMode(image, rect, requested) {
  if (requested!=="auto") return requested ?? "ink";
  const factor=Math.min(1,192/Math.max(rect.w,rect.h));
  const sample=createCanvas(Math.max(1,Math.round(rect.w*factor)),Math.max(1,Math.round(rect.h*factor)));
  const ctx=sample.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(image,rect.x,rect.y,rect.w,rect.h,0,0,sample.width,sample.height);
  const pixels=ctx.getImageData(0,0,sample.width,sample.height).data;
  const minimum=Math.max(1,Math.round(sample.width*sample.height*.001));
  let transparent=0,colored=0;
  for (let i=0;i<pixels.length;i+=4) {
    if (pixels[i+3]<249) transparent++;
    const light=Math.max(pixels[i],pixels[i+1],pixels[i+2]), dark=Math.min(pixels[i],pixels[i+1],pixels[i+2]);
    if (light-dark>=22 && dark<233 && pixels[i+3]>48) colored++;
  }
  releaseImage(sample);
  if (transparent>=minimum) return "original";
  return colored>=minimum?"color-paper":"ink";
}

function cleanInk(canvas, edits, mode) {
  const ctx = canvas.getContext("2d", { willReadFrequently:true });
  const {width,height} = canvas;
  const threshold = Number.isFinite(edits.paper) ? Math.min(250,Math.max(100,edits.paper)) : mode==="color-paper"?245:226;
  // Estimate the paper from bright samples around each tile. A dark solid
  // silhouette must stay dark even where the thumbnail contains no paper.
  const small = createCanvas(Math.min(width,96),Math.min(height,96));
  const sample = small.getContext("2d");
  sample.fillStyle="white";
  sample.fillRect(0,0,small.width,small.height);
  sample.drawImage(canvas,0,0,small.width,small.height);
  const pix=sample.getImageData(0,0,small.width,small.height).data;
  const papers=new Uint8Array(small.width*small.height);
  for (let y=0;y<small.height;y++) for(let x=0;x<small.width;x++) {
    let paper=215;
    for (let sy=Math.max(0,y-2);sy<=Math.min(small.height-1,y+2);sy++)
      for (let sx=Math.max(0,x-2);sx<=Math.min(small.width-1,x+2);sx++) {
        const p=(sy*small.width+sx)*4;
        paper=Math.max(paper,(pix[p]*54+pix[p+1]*183+pix[p+2]*19)/256);
      }
    papers[y*small.width+x]=paper;
  }
  const strip = Math.max(1, Math.floor(524288/width));
  for (let top=0; top<height; top+=strip) {
    const band=ctx.getImageData(0,top,width,Math.min(strip,height-top)), d=band.data;
    for (let y=0; y<band.height; y++) {
      const row=Math.floor((top+y)*small.height/height)*small.width;
      for (let x=0; x<width; x++) {
        const p=(y*width+x)*4;
        const gray=(d[p]*54 + d[p+1]*183 + d[p+2]*19)/256;
        const paper=papers[row+Math.floor(x*small.width/width)], cut=threshold*paper/255;
        if (mode==="color-paper") {
          // Unmix the estimated paper from antialiased and pale color edges.
          const dark=Math.min(d[p],d[p+1],d[p+2]);
          const coverage=Math.max(0,Math.min(1,(cut-dark)/44));
          if (coverage>0 && coverage<1) {
            for (let c=0;c<3;c++) d[p+c]=(d[p+c]-paper*(1-coverage))/coverage;
          }
          d[p+3]*=coverage;
          continue;
        }
        let alpha = Math.max(0,Math.min(1,(cut-gray)/Math.max(48,cut-95))) * d[p+3];
        if (edits.dither) alpha = alpha > (bayer[((top+y)%4)*4+x%4]+0.5)*255/16 ? 255 : 0;
        d[p]=d[p+1]=d[p+2]=0;
        d[p+3]=alpha;
      }
    }
    ctx.putImageData(band,0,top);
  }
  releaseImage(small);
}

export function drawStroke(ctx,points,width,color,erase=false) {
  if (!points.length) return;
  ctx.save();
  ctx.globalCompositeOperation=erase?"destination-out":"source-over";
  ctx.strokeStyle=ctx.fillStyle=validColor(color)?color:"#000000";
  ctx.lineWidth=Math.max(0.5,width);
  ctx.lineJoin=ctx.lineCap="round";
  ctx.beginPath();
  if (points.length===1) {
    ctx.arc(...points[0],ctx.lineWidth/2,0,2*Math.PI);
    ctx.fill();
  } else {
    ctx.moveTo(...points[0]);
    for (let i=1;i<points.length;i++) ctx.lineTo(...points[i]);
    ctx.stroke();
  }
  ctx.restore();
}

// Bucket seeds in stored projects were picked on this normalized source preview.
// A thin outline can occupy the same point as a neighboring fill at print resolution.
export const sourceEditSize = 1200;

function sameMaterial(data, offset, target) {
  if (target[3]<64) return data[offset+3]<64;
  return Math.abs(data[offset+3]-target[3])<=32 && Math.abs(data[offset]-target[0])<=32 &&
    Math.abs(data[offset+1]-target[1])<=32 && Math.abs(data[offset+2]-target[2])<=32;
}

function patterned(x,y,pattern,pitch) {
  if (pattern==="hatch") return (x+y)%pitch<Math.max(1,pitch/4);
  if (pattern!=="dots") return true;
  const dx=x%pitch-pitch/2, dy=y%pitch-pitch/2;
  return dx*dx+dy*dy<=pitch*pitch*0.085;
}

function paintPixel(data, i, rgb) {
  data[i]=rgb[0]; data[i+1]=rgb[1]; data[i+2]=rgb[2]; data[i+3]=255;
}

// Replay on the editor grid, remembering the connected region including the
// spaces between pattern marks. Later fills see the result of earlier edits.
function bucket(ctx,point,color,pattern,pitch) {
  const {width,height}=ctx.canvas, x=Math.floor(point[0]), y=Math.floor(point[1]);
  if (x<0 || y<0 || x>=width || y>=height || !validColor(color)) return;
  const image=ctx.getImageData(0,0,width,height), data=image.data;
  const seed=y*width+x, target=Array.from(data.subarray(seed*4,seed*4+4));
  const rgb=[1,3,5].map(n=>parseInt(color.slice(n,n+2),16));
  if (target[3]===255 && rgb.every((value,i)=>value===target[i])) return;
  const seen=new Uint8Array(Math.ceil(width*height/8));
  const matches = i => !(seen[i>>3] & (1<<(i&7))) && sameMaterial(data,i*4,target);
  let minX=x,maxX=x,minY=y,maxY=y;
  const seeds=[seed];
  while (seeds.length) {
    const start=seeds.pop();
    if (!matches(start)) continue;
    const row=Math.floor(start/width), left=row*width, right=left+width;
    let p=start;
    while (p>left && matches(p-1)) p--;
    minX=Math.min(minX,p-left);
    minY=Math.min(minY,row);maxY=Math.max(maxY,row);
    let above=false, below=false;
    while (p<right && matches(p)) {
      seen[p>>3]|=1<<(p&7);
      if (patterned(p-left,row,pattern,pitch)) paintPixel(data,p*4,rgb);
      const up=row>0 && matches(p-width), down=row+1<height && matches(p+width);
      if (up && !above) seeds.push(p-width);
      if (down && !below) seeds.push(p+width);
      above=up; below=down; p++;
    }
    maxX=Math.max(maxX,p-left-1);
  }
  ctx.putImageData(image,0,0,minX,minY,maxX-minX+1,maxY-minY+1);
  return {seen,width,height,minX,maxX,minY,maxY,target,rgb};
}

// Project the editor's chosen region, never seed a second flood at print size.
// Preserve native pixels of the other material, such as a fine pen line within
// colored paper. Pattern marks also follow their original editor cells.
function applyBucketRegion(ctx,fill,pattern,pitch) {
  const {width,height}=ctx.canvas;
  const sx=fill.width/width,sy=fill.height/height;
  const left=Math.floor(fill.minX/sx),right=Math.min(width,Math.ceil((fill.maxX+1)/sx));
  const top=Math.floor(fill.minY/sy),bottom=Math.min(height,Math.ceil((fill.maxY+1)/sy));
  const w=right-left,strip=Math.max(1,Math.floor(524288/w));
  for (let start=top;start<bottom;start+=strip) {
    const band=ctx.getImageData(left,start,w,Math.min(strip,bottom-start)),d=band.data;
    for(let y=0;y<band.height;y++) {
      const fy=Math.floor((start+y+.5)*sy), row=fy*fill.width;
      for(let x=0;x<w;x++) {
        const fx=Math.floor((left+x+.5)*sx),cell=row+fx,i=(y*w+x)*4;
        if ((fill.seen[cell>>3] & (1<<(cell&7))) && sameMaterial(d,i,fill.target) &&
          patterned(fx,fy,pattern,pitch)) paintPixel(d,i,fill.rgb);
      }
    }
    ctx.putImageData(band,left,start);
  }
}

function inkBounds(canvas) {
  const {width,height}=canvas, ctx=canvas.getContext("2d");
  let left=width, top=height, right=-1, bottom=-1;
  const strip=Math.max(1,Math.floor(524288/width));
  for (let y=0;y<height;y+=strip) {
    const image=ctx.getImageData(0,y,width,Math.min(height-y,strip));
    for (let i=3;i<image.data.length;i+=4) {
      if (image.data[i]<4) continue;
      const p=(i-3)/4, x=p%width, yy=y+Math.floor(p/width);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,yy);bottom=Math.max(bottom,yy);
    }
  }
  return right<0?null:{x:left/width,y:top/height,w:(right-left+1)/width,h:(bottom-top+1)/height};
}

function cropOutput(canvas,bounds,scale) {
  if (!bounds) {releaseImage(canvas);return canvas;}
  const x=Math.round(bounds.x*canvas.width),y=Math.round(bounds.y*canvas.height);
  const right=Math.round((bounds.x+bounds.w)*canvas.width),bottom=Math.round((bounds.y+bounds.h)*canvas.height);
  const w=right-x,h=bottom-y;
  if (scale===1 && w===canvas.width && h===canvas.height) return canvas;
  const out=createCanvas(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)));
  const ctx=out.getContext("2d");ctx.imageSmoothingQuality="high";
  ctx.drawImage(canvas,x,y,w,h,0,0,out.width,out.height);
  releaseImage(canvas);
  return out;
}

export function rotatedPoint([x,y],turns,reverse=false) {
  const t=reverse?(4-turns)%4:turns;
  if (t===1) return [1-y,x];
  if (t===2) return [1-x,1-y];
  if (t===3) return [y,1-x];
  return [x,y];
}

function cropSurface(image,region,rect,edits,mode,scale,prepareSource) {
  const canvas=createCanvas(Math.max(1,Math.round(rect.w*scale)),Math.max(1,Math.round(rect.h*scale)));
  const {width,height}=canvas,ctx=canvas.getContext("2d",{willReadFrequently:true});
  const map=([x,y])=>[(x*image.width-rect.x)*width/rect.w,(y*image.height-rect.y)*height/rect.h];
  ctx.drawImage(image,rect.x,rect.y,rect.w,rect.h,0,0,width,height);
  if (prepareSource) prepareSource(ctx);
  else if (mode!=="original") cleanInk(canvas,edits,mode);
  for (const box of region.exclude || []) {
    const [x,y]=map([box.x,box.y]), [right,bottom]=map([box.x+box.w,box.y+box.h]);
    ctx.clearRect(x,y,right-x,bottom-y);
  }
  return {ctx,canvas,map,scale};
}

function clipPolygon({ctx,map},polygon) {
  ctx.save();
  ctx.globalCompositeOperation="destination-in";
  ctx.fillStyle="black";
  ctx.beginPath();
  ctx.moveTo(...map(polygon[0]));
  for (const p of polygon.slice(1)) ctx.lineTo(...map(p));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawInk(image,rawRegion,edits={},options={}) {
  validateDrawingEdits(edits);
  const region=normalizedRegion(rawRegion), rect=sourceRect(region,image.width,image.height);
  const turns=Number.isInteger(edits.turns)?((edits.turns%4)+4)%4:0;
  const max=Math.max(rect.w,rect.h), scale=Math.min(1,(options.maxSide || Infinity)/max);
  const ops=edits.operations || [], hasBucket=ops.some(op=>op.type==="bucket");
  const guideNeeded=hasBucket || options.trim!==false;
  const referenceScale=guideNeeded?Math.min(1,sourceEditSize/max):scale;
  const mode=sourceColorMode(image,rect,edits.colorMode);
  options.onSource?.(mode,max);
  const work=cropSurface(image,region,rect,edits,mode,Math.max(scale,referenceScale),options.prepareSource);
  const guide=work.scale===referenceScale?work:cropSurface(image,region,rect,edits,mode,referenceScale,options.prepareSource);
  const {ctx,map}=work;
  let canvas;
  const pitch=Math.max(2,Math.round(Math.min(rect.w,rect.h)*referenceScale/80));
  try {
    for (const op of ops) {
      if (op.type==="bucket") {
        const fill=bucket(guide.ctx,guide.map(op.at),op.color,op.pattern,pitch);
        if (fill && guide!==work) applyBucketRegion(ctx,fill,op.pattern,pitch);
      } else {
        const size=op.size*Math.max(image.width,image.height);
        drawStroke(ctx,op.points.map(map),size*work.scale,op.color,op.type==="erase");
        if (guide!==work) drawStroke(guide.ctx,op.points.map(guide.map),size*guide.scale,op.color,op.type==="erase");
      }
    }
    if (region.polygon) {
      clipPolygon(work,region.polygon);
      if (guide!==work) clipPolygon(guide,region.polygon);
    }
    // Sparse scan marks can disappear during downsampling. Use the editor's
    // visible ink bounds to place the drawing at the same spot in every proof.
    let bounds=options.trim===false?wholePage:inkBounds(guide.canvas);
    if (!bounds && work!==guide) bounds=inkBounds(work.canvas);
    canvas=cropOutput(work.canvas,bounds,scale/work.scale);
  } catch (error) {
    releaseImage(work.canvas);
    throw error;
  } finally { if (guide!==work) releaseImage(guide.canvas); }
  if (!turns) return canvas;
  const out=createCanvas(turns%2?canvas.height:canvas.width,turns%2?canvas.width:canvas.height);
  const result=out.getContext("2d");
  if (turns===1) result.setTransform(0,1,-1,0,out.width,0);
  else if (turns===2) result.setTransform(-1,0,0,-1,out.width,out.height);
  else result.setTransform(0,-1,1,0,0,out.height);
  result.drawImage(canvas,0,0);
  releaseImage(canvas);
  return out;
}
