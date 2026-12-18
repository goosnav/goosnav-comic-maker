import {PACK_WIDTH,PACK_HEIGHT,PACK_PPI} from './booster-model.js';
import {embedBoosterMetadata} from './metadata.js';
import {releaseImage} from './drawing-source.js';

const url = file => globalThis.GOOSKLERF_ASSETS?.[file] ?? './cards/'+file;
const marks = {
  logo:[0,0,1530,500,1400,45], credit:[0,500,1000,465,78,70],
  imprint:[0,500,1000,135,78,70], signature:[1530,0,270,1110,3532,1708],
  title:[0,965,1430,220,1465,2530], count:[0,1185,720,207,1807,2750],
};
let packFace;
async function font() {
  if (!packFace) {
    const face = new FontFace('GoosklerfPack', 'url("'+url('goosnav-card-bold.woff')+'")');
    packFace = face.load().then(f=>document.fonts.add(f)).catch(e=>{packFace=null;throw e;});
  }
  return packFace;
}
function lettering(ctx, string, box, fill, outline, maxSize, left=false) {
  if (!string.trim()) return;
  const [x,y,w,h]=box;
  const measure = size => {
    ctx.font=size+'px GoosklerfPack, sans-serif';
    return ctx.measureText(string);
  };
  ctx.textAlign='left';ctx.textBaseline='alphabetic';
  const bounds=measure(maxSize);
  const width=bounds.actualBoundingBoxLeft+bounds.actualBoundingBoxRight || bounds.width;
  const height=bounds.actualBoundingBoxAscent+bounds.actualBoundingBoxDescent || maxSize;
  const fitted=measure(maxSize * Math.min(1,(w-12)/Math.max(1,width),(h-12)/Math.max(1,height)));
  const midX = left ? x+fitted.actualBoundingBoxLeft+5 : x+(w+fitted.actualBoundingBoxLeft-fitted.actualBoundingBoxRight)/2;
  const midY = y+(h+fitted.actualBoundingBoxAscent-fitted.actualBoundingBoxDescent)/2;
  ctx.lineWidth=outline;ctx.strokeStyle=fill==='#203659'?'#fff':'#161a13';ctx.lineJoin='round';
  ctx.strokeText(string,midX,midY);ctx.fillStyle=fill;ctx.fillText(string,midX,midY);
}

export function boosterRenderer() {
  // The dialog owns the decoded layers. Closing it releases the original-size scene.
  const assets=new Map();
  function image(file) {
    if (!assets.has(file)) {
      const im=new Image();im.src=url(file+'.webp');
      assets.set(file, im.decode().then(()=>im).catch(()=>{assets.delete(file);throw Error('Could not open '+file+'.');}));
    }
    return assets.get(file);
  }
  async function render(pack, artwork, width=830) {
    if (pack.source && !artwork) throw Error('Reconnect '+pack.source.path+' to render this booster pack.');
    const [atlas,scene]=await Promise.all([
      image('booster-marks'),
      pack.backdrop==='poseidon' ? image(width>1000?'booster-poseidon':'booster-poseidon-preview') : null,
      font(),
    ]);
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=Math.round(width*PACK_HEIGHT/PACK_WIDTH);
    try {
      const ctx=canvas.getContext('2d',{alpha:false});
      if (!ctx) throw Error('Could not create the booster print canvas.');
      ctx.scale(canvas.width/PACK_WIDTH,canvas.height/PACK_HEIGHT);
      ctx.imageSmoothingQuality='high';
      ctx.fillStyle='#c5e8f9';ctx.fillRect(0,0,PACK_WIDTH,PACK_HEIGHT);
      if (scene) ctx.drawImage(scene,0,0,PACK_WIDTH,PACK_HEIGHT);
      if (artwork) {
        const fit=pack.fit==='cover'?Math.max:Math.min;
        const scale=fit(PACK_WIDTH/artwork.width,PACK_HEIGHT/artwork.height)*pack.scale/100;
        ctx.save();ctx.translate(pack.x/100*PACK_WIDTH,pack.y/100*PACK_HEIGHT);ctx.rotate(pack.angle*Math.PI/180);
        ctx.drawImage(artwork,-artwork.width*scale/2,-artwork.height*scale/2,artwork.width*scale,artwork.height*scale);
        ctx.restore();
      }
      const stamp=key=>{
        const [sx,sy,w,h,x,y]=marks[key];
        ctx.drawImage(atlas,sx,sy,w,h,x,y,w,h);
      };
      stamp('logo');stamp(scene?'credit':'imprint');stamp('signature');
      if (pack.name.trim().toLowerCase()==='poseidon pack') stamp('title');
      else lettering(ctx,pack.name.trim().toUpperCase(),[1050,2520,2267,230],'#339bb9',12,207);
      if (pack.count===12) stamp('count');
      else lettering(ctx,pack.count+' '+(pack.count===1?'CARD':'CARDS'),[1510,2750,1347,195],'#ffdd35',11,185);
      lettering(ctx,pack.credit,[88,scene?552:210,1220,110],'#203659',5,68,true);
      return canvas;
    } catch(e) {releaseImage(canvas);throw e;}
  }
  async function png(pack, artwork) {
    const canvas=await render(pack,artwork,PACK_WIDTH);
    try {
      const blob=await new Promise((ok,fail)=>canvas.toBlob(b=>b?ok(b):fail(Error('Could not encode the pack PNG.')),'image/png'));
      return await embedBoosterMetadata(blob,{name:pack.name,count:pack.count,credit:pack.credit},PACK_PPI);
    } finally {releaseImage(canvas);assets.delete('booster-poseidon');}
  }
  return {render,png};
}
