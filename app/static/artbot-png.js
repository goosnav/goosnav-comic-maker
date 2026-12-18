// Luna returns a composite. Recover editable fills locally, leaving the
// original linework in the scan and transparency to Card Maker.
import {productionPatch, roles} from '/art-bot/production-core.js';
import {surface} from '/art-bot/raster.js';

const swatches = Object.entries(roles).filter(([role]) => role !== 'paper')
  .map(([role, hex]) => ({role, rgb:hex.slice(1).match(/../g).map(v => parseInt(v, 16))}));
const distance = (a, b) => 2*(a[0]-b[0])**2 + 4*(a[1]-b[1])**2 + 3*(a[2]-b[2])**2;
const nearest = (list, rgb) => list.reduce((a, b) => distance(a.rgb, rgb) <= distance(b.rgb, rgb) ? a : b);

function recoverLayers(gray, rgba) {
  // Four bits per channel keep the histogram small. Use actual mean RGB
  // values for swatches so a solid, single-color region stays exact.
  const bins = [], labels = new Uint16Array(gray.length);
  for (let i=0; i<gray.length; i++) {
    const p=i*4, r=rgba[p], g=rgba[p+1], b=rgba[p+2];
    if (gray[i]<160 || rgba[p+3]<128 || Math.min(r,g,b)>=248 || Math.max(r,g,b)<24) continue;
    const key=1+((r>>4)*256+(g>>4)*16+(b>>4));
    const bin=bins[key] ??= {r:0,g:0,b:0,count:0};
    bin.r+=r; bin.g+=g; bin.b+=b; bin.count++;
    labels[i]=key;
  }
  const colors=[];
  for (const bin of bins.filter(Boolean).sort((a,b)=>b.count-a.count)) {
    const rgb=[bin.r,bin.g,bin.b].map(value=>Math.round(value/bin.count));
    let match=colors.length && nearest(colors,rgb);
    if (!match || (colors.length<24 && distance(match.rgb,rgb)>9*20**2)) {
      const {role}=nearest(swatches,rgb);
      const color='#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('');
      match={rgb,layer:{role,color,runs:[]}};
      colors.push(match);
    }
    bin.layer=match.layer;
  }
  let spans=0;
  for (let start=0, end; start<labels.length; start=end) {
    const layer=bins[labels[start]]?.layer;
    end=start+1;
    while (end<labels.length && bins[labels[end]]?.layer===layer) end++;
    if (!layer) continue;
    // Leave room in Art Bot's 256k span budget for row breaks and edits.
    if (++spans>250000) throw Error('Too many small color changes. Use Paint artwork or Regenerate.');
    layer.runs.push(start,end-start);
  }
  if (!colors.length) throw Error('No flat colors found. Use Paint artwork or Regenerate.');
  return colors.map(c=>c.layer);
}

async function readPNG(file) {
  const header=new DataView(await file.slice(0,24).arrayBuffer());
  if (header.byteLength<24 || header.getUint32(0)!==0x89504e47 ||
      Math.max(header.getUint32(16),header.getUint32(20))>2400) {
    throw Error('Choose a PNG up to 2,400 pixels per side.');
  }
  return createImageBitmap(file);
}

export async function importFlatCard(s, {original,image,name}) {
  if (!original) throw Error('Reconnect the original drawing in Sources to edit Luna colors.');
  const source=await readPNG(original);
  const {width,height}=source, canvas=surface(source);
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white';
  ctx.fillRect(0,0,width,height);
  ctx.drawImage(source,0,0);
  source.close();
  const scan=ctx.getImageData(0,0,width,height), gray=new Uint8Array(width*height);
  for (let i=0; i<gray.length; i++) {
    const p=i*4, d=scan.data;
    gray[i]=Math.round(.299*d[p]+.587*d[p+1]+.114*d[p+2]);
    d[p]=d[p+1]=d[p+2]=gray[i];
  }
  ctx.putImageData(scan,0,0);
  const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if (!png) throw Error('Could not prepare the original drawing.');
  const flat=await readPNG(image);
  try {
    if (flat.width!==width || flat.height!==height) throw Error('Luna colors do not match this drawing.');
    ctx.clearRect(0,0,width,height);
    ctx.drawImage(flat,0,0);
  } finally { flat.close(); }
  const pixels=ctx.getImageData(0,0,width,height).data;
  canvas.width=canvas.height=1;
  const layers=recoverLayers(gray,pixels);
  const file=new File([png],(name||'Card')+'.png',{type:'image/png'});
  const project=await s.newScan(file);
  const panels=[[0,0,width,height]];
  const result={hash:project.hash,revision:'luna-png',layers,panels,clip:[0,width*height],
    summary:{regions:layers.length}};
  const palette={...roles};
  for (const layer of [...layers].reverse()) palette[layer.role]=layer.color;
  const patch=productionPatch({...project,manualPanels:panels},result,palette,'geometry');
  return {...project,...patch,manualPanels:panels};
}
