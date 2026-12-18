import {createCanvas} from '../paint/raster-surfaces.mjs';
import {releaseImage} from '../cards/drawing-source.js';
import {processPrintInk} from './print-ink.js';
import {normalizeFrame} from './frame-width.js';
import {frameTarget} from './layout.js';

// The detector needs a rim to grow into, even when a manually selected
// rectangle ends exactly at the pen line. It must contain no source pixels.
function whiteRim(ctx,w,h,pad) {
  const raster=ctx.getImageData(-pad,-pad,w+2*pad,h+2*pad);
  if(!pad)return raster;
  const stride=raster.width*4;
  raster.data.fill(255,0,pad*stride);
  for(let y=pad;y<h+pad;y++) {
    raster.data.fill(255,y*stride,y*stride+pad*4);
    raster.data.fill(255,(y+1)*stride-pad*4,(y+1)*stride);
  }
  raster.data.fill(255,(h+pad)*stride);
  return raster;
}

export function preparePrintSurface(art,{ink,transparentPaper,paddingRatio,targetRatio=paddingRatio,settings,maxSide,onProcessed}) {
  let frame;
  try {
    const longest=Math.max(art.width,art.height);
    const targetPx=longest*targetRatio;
    const pad=Math.ceil(longest*paddingRatio);
    if(ink || targetPx) {
      const ctx=art.getContext('2d',{willReadFrequently:true});
      const raster=whiteRim(ctx,art.width,art.height,pad);
      if(ink)processPrintInk(raster,{transparentPaper});
      if(targetPx){
        const {matched,pixelsAdded,pixelsRemoved,widths}=normalizeFrame(raster,targetPx,pad,{
          thin:settings.frameMode!=='minimum',
        });
        frame={matched,expanded:pixelsAdded>0,reduced:pixelsRemoved>0,
          widths:widths.map(px=>px*frameTarget(settings)/targetPx)};
        art.width=raster.width;art.height=raster.height;
      }
      ctx.putImageData(raster,0,0);
    }
    onProcessed?.({ink,frame});
    // Downsample only after the print pass. Use the same pencil threshold
    // and stroke measurement in a thumbnail, a full proof and the PDF.
    const scale=Math.min(1,maxSide/Math.max(art.width,art.height));
    if(scale===1)return art;
    const proof=createCanvas(Math.max(1,Math.round(art.width*scale)),Math.max(1,Math.round(art.height*scale)));
    const ctx=proof.getContext('2d');ctx.imageSmoothingQuality='high';
    ctx.drawImage(art,0,0,proof.width,proof.height);
    releaseImage(art);
    return proof;
  } catch(error){releaseImage(art);throw error;}
}
