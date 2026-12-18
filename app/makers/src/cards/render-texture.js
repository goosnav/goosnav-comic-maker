import {drawSurfaceInk} from '../paint/surface-ink.js';
import {defaultArtPlacement,normalizeArtPlacement,sameArtPlacement} from './art-placement.js';

export function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export const artBox = {x:413,y:884,w:3841,h:2145};
const screen = [
  0,32,8,40,2,34,10,42, 48,16,56,24,50,18,58,26,
  12,44,4,36,14,46,6,38, 60,28,52,20,62,30,54,22,
  3,35,11,43,1,33,9,41, 51,19,59,27,49,17,57,25,
  15,47,7,39,13,45,5,37, 63,31,55,23,61,29,53,21,
];
const pitch = 10; // 60 screen cells per inch in the 600 ppi press file.
const gridWidth = Math.round(artBox.w / pitch), gridHeight = Math.round(artBox.h / pitch);
const release = canvas => {if (canvas) canvas.width = canvas.height = 1;};

// The material finish belongs to the colored paper. Its repeat is registered
// in print coordinates even when the editor displays a much smaller proof.
const tiles = new Map();
function finishTile(style,color,border) {
  const key = [style,color,border].join('/');
  if (tiles.has(key)) return tiles.get(key);
  const size = style === 'dither' ? 8*pitch : 64;
  const tile = surface(size,size), g = tile.getContext('2d');
  const rgb = Number.parseInt(color.slice(1),16);
  const light = ((rgb>>16)*54 + (rgb>>8&255)*183 + (rgb&255)*19) / 256 > 105;
  const ink = light ? '23,19,25' : '249,241,231';
  g.fillStyle = g.strokeStyle = 'rgba('+ink+','+(border?.20:.24)+')';
  if (style === 'dither') {
    for (let y=0;y<8;y++) for (let x=0;x<8;x++) {
      if (screen[y*8+x]<19) g.fillRect(x*pitch,y*pitch,pitch,pitch);
    }
  } else if (style === 'dots') {
    for (const [x,y] of [[16,16],[48,48]]) {
      g.beginPath();g.arc(x,y,border?5:6,0,2*Math.PI);g.fill();
    }
  } else if (style === 'hatch') {
    g.lineWidth=border?3:4;
    for (const x of [-64,0,64]) {g.beginPath();g.moveTo(x,64);g.lineTo(x+64,0);g.stroke();}
  }
  if (tiles.size>=32) {
    const oldest=tiles.keys().next().value;release(tiles.get(oldest));tiles.delete(oldest);
  }
  tiles.set(key,tile);
  return tile;
}

function finish(ctx,style,color,w,h,border=false) {
  if (!style || style==='none') return;
  ctx.fillStyle=ctx.createPattern(finishTile(style,color,border),'repeat');
  ctx.fillRect(0,0,w,h);
}
export function drawBorder(ctx,card,width,height) {
  ctx.save();
  ctx.fillStyle=card.borderColor;ctx.fillRect(0,0,width,height);
  finish(ctx,card.borderFinish,card.borderColor,width,height,true);
  ctx.restore();
}

function sourceGeometry(art,starsLeft) {
  if (!art?.width || !art?.height)return null;
  let ratio=Math.min(3650/art.width,1980/art.height), centerY=1956;
  if (2335+art.width*ratio/2>starsLeft-32 && centerY-art.height*ratio/2<1230) {
    ratio=Math.min(ratio,1720/art.height);centerY=2080;
  }
  return {x:2335-artBox.x,y:centerY-artBox.y,dw:art.width*ratio,dh:art.height*ratio};
}

function drawSource(ctx,art,starsLeft,w,h) {
  const box=sourceGeometry(art,starsLeft);
  if(!box)return;
  const {x,y,dw,dh}=box;
  ctx.drawImage(art,(x-dw/2)*w/artBox.w,(y-dh/2)*h/artBox.h,dw*w/artBox.w,dh*h/artBox.h);
}

// The template can lower a wide drawing to leave room for stars. Center
// the actual rotated image, not the nominal origin of that placement.
export function centerSubject(art,starsLeft,placement,fit=false) {
  const box=sourceGeometry(art,starsLeft);
  if(!box)return {...placement,x:0,y:0};
  const angle=placement.angle*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  const {x,y,dw,dh}=box;
  const dx=x-artBox.w/2,dy=y-artBox.h/2;
  const width=Math.abs(c)*dw+Math.abs(s)*dh,height=Math.abs(s)*dw+Math.abs(c)*dh;
  let scale=placement.scale,offset=0;
  if(fit){
    scale=Math.min(5,3650/width,1980/height);
    if(artBox.x+artBox.w/2+width*scale/2>starsLeft-32 && artBox.y+artBox.h/2-height*scale/2<1230) {
      scale=Math.min(scale,1720/height);offset=2080-artBox.y-artBox.h/2;
    }
  }
  return {...placement,scale,x:-scale*(dx*c-dy*s)/artBox.w,y:(offset-scale*(dx*s+dy*c))/artBox.h};
}

// Rotation is measured on the physical field, independent of rounding on the
// proof, print and dither canvases. The inverse maps a painted stroke back to
// its position on the artwork before the placement at the time it was painted.
function applyPlacement(ctx,placement,w,h,inverse=false) {
  if (sameArtPlacement(placement,defaultArtPlacement)) return;
  const {x,y,scale,angle}=placement, radians=angle*Math.PI/180;
  const zoom=inverse?1/scale:scale;
  const cos=Math.cos(radians)*zoom, sin=Math.sin(inverse?-radians:radians)*zoom;
  const aspect=(h/artBox.h)/(w/artBox.w), b=sin*aspect,c=-sin/aspect;
  const cx=w/2,cy=h/2,movedX=cx+x*w,movedY=cy+y*h;
  const fromX=inverse?movedX:cx,fromY=inverse?movedY:cy;
  const toX=inverse?cx:movedX,toY=inverse?cy:movedY;
  ctx.transform(cos,b,c,cos,toX-cos*fromX-c*fromY,toY-b*fromX-cos*fromY);
}

function composeArtwork(ctx,art,starsLeft,ops,w,h,placement) {
  ctx.clearRect(0,0,w,h);
  ctx.imageSmoothingQuality='high';
  ctx.save();
  applyPlacement(ctx,placement,w,h);
  drawSource(ctx,art,starsLeft,w,h);
  for (let i=0;i<ops.length;) {
    const captured=ops[i].artPlacement ?? defaultArtPlacement;
    let end=i+1;
    while (end<ops.length && sameArtPlacement(captured,ops[end].artPlacement ?? defaultArtPlacement)) end++;
    ctx.save();
    applyPlacement(ctx,captured,w,h,true);
    drawSurfaceInk(ctx,i===0 && end===ops.length?ops:ops.slice(i,end),w,h);
    ctx.restore();
    i=end;
  }
  ctx.restore();
}

// Quantize into 64 RGB printing colors plus uncovered paper. Floyd–Steinberg
// carries each channel's residual to its four neighbors. Alpha has its own
// error plane so a pencil scan stored as black + variable opacity also screens.
const quantum=[85,85,85,255];
function quantized(value,bias,step) {
  if (value===0 || value===255) return value;
  return Math.max(0,Math.min(255,Math.round((value+bias)/step)*step));
}
function diffusionBias({data,width,height}) {
  const bias=new Float32Array(data.length);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const i=(y*width+x)*4,alpha=data[i+3];
    if (!alpha) continue;
    const covered=quantized(alpha,bias[i+3],255)!==0;
    for (let c=0;c<4;c++) {
      const value=data[i+c],out=quantized(value,bias[i+c],quantum[c]);
      // Only printed dots spend a color error. Carry the residual through
      // unprinted coverage cells so a translucent wash keeps its original hue.
      const error=c<3 && !covered ? bias[i+c] : Math.max(0,Math.min(255,value+bias[i+c]))-out;
      const unit=error/16;
      if (x+1<width) bias[i+4+c]+=7*unit;
      if (y+1<height) {
        const below=i+width*4+c;
        if (x) bias[below-4]+=3*unit;
        bias[below]+=5*unit;
        if (x+1<width) bias[below+4]+=unit;
      }
    }
  }
  return bias;
}
const thresholds=Array.from(screen,rank=>(rank+.5)/64);

// Take decisions on a single physical screen, then apply them to the drawing's
// own high-resolution samples. Lines, erased holes and the print silhouette
// retain their native geometry rather than becoming a magnified thumbnail.
export function screenArtwork(ctx,w,h,mode,samples) {
  const sw=samples.width,sh=samples.height;
  const bias=mode==='diffusion'?diffusionBias(samples):null;
  const columns=Int32Array.from({length:w},(_,x)=>Math.min(sw-1,Math.floor((x+.5)*sw/w)));
  const rowsPerBand=Math.max(1,Math.floor(300000/w));
  for (let top=0;top<h;top+=rowsPerBand) {
    const band=ctx.getImageData(0,top,w,Math.min(rowsPerBand,h-top)),pixels=band.data;
    for (let y=0;y<band.height;y++) {
      const gy=Math.min(sh-1,Math.floor((top+y+.5)*sh/h));
      for (let x=0;x<w;x++) {
        const i=(y*w+x)*4;
        if (!pixels[i+3]) continue;
        const gx=columns[x],cell=(gy*sw+gx)*4,rank=thresholds[(gy&7)*8+(gx&7)];
        const coverage=pixels[i+3];
        pixels[i+3]=quantized(coverage,bias?bias[cell+3]:(.5-rank)*255,255);
        // An ordered screen prints only the ranks below its coverage level.
        // Renormalize that interval to retain the color mix inside the dots.
        const colorBias=(.5-rank*255/coverage)*85;
        for (let c=0;c<3;c++) pixels[i+c]=quantized(pixels[i+c],bias?bias[cell+c]:colorBias,85);
      }
    }
    ctx.putImageData(band,0,top);
  }
}

function drawBackgroundImage(g,image,fit,w,h) {
  const iw=image?.naturalWidth||image?.width,ih=image?.naturalHeight||image?.height;
  if (!iw || !ih) return;
  const scale=(fit==='contain'?Math.min:Math.max)(w/iw,h/ih);
  const dw=iw*scale,dh=ih*scale;
  g.drawImage(image,(w-dw)/2,(h-dh)/2,dw,dh);
}

// The editor retains both plates between brush events. Only the edited plate
// is recomposed, and no canvas ever punches a hole in the other plate.
export function createFieldPlates(art,w,h) {
  let front,back,grid,backInk,frontKey,backKey;
  function artwork(card,starsLeft) {
    const ops=card.artInk,dither=card.artDither;
    const placement=normalizeArtPlacement(card.artPlacement);
    if (frontKey && frontKey.ops===ops && frontKey.dither===dither && frontKey.starsLeft===starsLeft &&
        sameArtPlacement(frontKey.placement,placement)) return front;
    const screened=dither==='diffusion'||dither==='ordered';
    // Several samples per physical dot keep low-resolution proofs from
    // aliasing the screen into disappearing rows or coarser, false patterns.
    const oversample=screened && w<gridWidth*4;
    const pw=oversample?gridWidth*4:w,ph=oversample?gridHeight*4:h;
    if (front && front.width!==pw) {release(front);front=null;}
    front??=surface(pw,ph);
    const ctx=front.getContext('2d',{willReadFrequently:true});
    composeArtwork(ctx,art,starsLeft,ops,pw,ph,placement);
    if (screened) {
      grid??=surface(gridWidth,gridHeight);
      const sample=grid.getContext('2d',{willReadFrequently:true});
      composeArtwork(sample,art,starsLeft,ops,gridWidth,gridHeight,placement);
      screenArtwork(ctx,pw,ph,dither,sample.getImageData(0,0,gridWidth,gridHeight));
    }
    frontKey={ops,dither,starsLeft,placement};return front;
  }
  function background(card,image,color) {
    const ops=card.backgroundInk,fit=card.backgroundFit,style=card.backgroundTexture;
    if (backKey && backKey.ops===ops && backKey.image===image && backKey.color===color &&
        backKey.fit===fit && backKey.style===style) return back;
    back??=surface(w,h);
    const g=back.getContext('2d',{alpha:false});
    g.fillStyle=color;g.fillRect(0,0,w,h);
    if (image || ops?.length) {
      backInk??=surface(w,h);
      const ink=backInk.getContext('2d');
      ink.clearRect(0,0,w,h);ink.imageSmoothingQuality='high';
      drawBackgroundImage(ink,image,fit,w,h);
      drawSurfaceInk(ink,ops||[],w,h);g.drawImage(backInk,0,0);
    }
    g.save();g.scale(w/artBox.w,h/artBox.h);
    finish(g,style,color,artBox.w,artBox.h);
    g.restore();backKey={ops,image,color,fit,style};return back;
  }
  return {
    draw(ctx,card,base,starsLeft,image,layer) {
      ctx.save();ctx.globalCompositeOperation='source-over';ctx.imageSmoothingQuality='high';
      if (layer==='artwork') ctx.clearRect(0,0,w,h);
      else ctx.drawImage(background(card,image,base),0,0);
      if (layer!=='background') ctx.drawImage(artwork(card,starsLeft),0,0,w,h);
      ctx.restore();
    },
    dispose() {for(const c of [front,back,backInk,grid])release(c);front=back=backInk=grid=frontKey=backKey=null;},
  };
}
