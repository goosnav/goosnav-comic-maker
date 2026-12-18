// Find the printable collection inside each Comic Maker run. An explicitly selected
// subfolder is itself the input and never depends on any unseen sibling folders.
const formats = /\.(?:png|jpe?g|tiff?|gif|bmp|webp|avif)$/i;
const collator = new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const relative = file => (file.webkitRelativePath || file.name || '').replaceAll('\\','/');
const printFolders = ['all-book-prints','all-full-size-pages','all-processed-pages'];
const derived = new Set([...printFolders,'all-social','all-social-carousels','all-social-summaries']);
const stem = name => name.toLowerCase().replace(/\.[^.]+$/,'');
export function bookImageFiles(files,kind='comic') {
  let images = Array.from(files).filter(file=>{
    const path=relative(file);
    return formats.test(path) && path.split('/').every(part=>part && !part.startsWith('.') && part!=='__MACOSX');
  });
  if (kind === 'comic') {
    const runs=new Map();
    for (const file of images) {
      const parts=relative(file).split('/');
      for (let i=0;i<parts.length-1;i++) {
        const rank=printFolders.indexOf(parts[i].toLowerCase());
        if (rank<0) continue;
        const root=parts.slice(0,i).join('/')+(i?'/':'');
        const run=runs.get(root) || {rank:Infinity,originals:new Set()};
        run.rank=Math.min(run.rank,rank);
        run.originals.add(stem(parts.at(-1)).replace(/--(?:comic|full-page|processed-page)$/,''));
        runs.set(root,run);
      }
    }
    const chosen = new Map();
    images = images.filter(file => {
      const path=relative(file);
      for (const [root,run] of runs) {
        if (!path.startsWith(root)) continue;
        const [folder,...rest]=path.slice(root.length).split('/');
        if (rest.length && (derived.has(folder.toLowerCase()) || run.originals.has(folder.toLowerCase()))) {
          if (folder.toLowerCase() !== printFolders[run.rank]) return false;
          const key=path.slice(0,path.lastIndexOf('/'))+'/'+stem(rest.at(-1));
          if (!chosen.has(key) || /\.png$/i.test(path)) chosen.set(key,file);
        }
      }
      return true;
    }).filter(file=>{
      const path=relative(file),key=path.slice(0,path.lastIndexOf('/'))+'/'+stem(path.split('/').at(-1));
      return !chosen.has(key) || chosen.get(key)===file;
    });
  }
  return images.sort((a,b)=>collator.compare(relative(a),relative(b)) || relative(a).localeCompare(relative(b)));
}

const ascii = (view, start, n) => String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset+start,n));
async function bytes(blob,offset,length) {
  return new DataView(await blob.slice(offset,offset+length).arrayBuffer());
}
async function tiffDensity(blob,page) {
  const header=await bytes(blob,0,8);
  if(header.byteLength<8)return null;
  const little=header.getUint16(0)===0x4949;
  if(header.getUint16(2,little)!==42)return null;
  let offset=header.getUint32(4,little);
  const visited=new Set();
  for(let i=0;offset>0 && offset+2<=blob.size && !visited.has(offset);i++){
    visited.add(offset);
    const count=(await bytes(blob,offset,2)).getUint16(0,little);
    if(count>8192 || offset+count*12+6>blob.size)return null;
    const dir=await bytes(blob,offset+2,count*12+4);
    let unit=2,x,y,subfile=0;
    for(let j=0;j<count;j++){
      const at=j*12, tag=dir.getUint16(at,little),type=dir.getUint16(at+2,little);
      if(tag===254)subfile=dir.getUint32(at+8,little);
      if(tag===296 && type===3)unit=dir.getUint16(at+8,little);
      if((tag===282 || tag===283) && type===5){
        const loc=dir.getUint32(at+8,little);
        if(loc+8>blob.size)continue;
        const r=await bytes(blob,loc,8),val=r.getUint32(0,little)/r.getUint32(4,little);
        if(tag===282)x=val;else y=val;
      }
    }
    if(!(subfile&1) && page--===0)return (unit===2||unit===3) && x && y ? (x+y)/2*(unit===3?2.54:1) : null;
    offset=dir.getUint32(count*12,little);
  }
  return null;
}

export async function sourceDensity(blob,page=0) {
  const head=await bytes(blob,0,65536);
  if(head.byteLength<12)return null;
  const magic=head.getUint16(0);
  if(magic===0x4949 || magic===0x4d4d)return tiffDensity(blob,page);
  if(magic===0x8950){
    for(let p=8;p+12<=head.byteLength;){
      const n=head.getUint32(p),name=ascii(head,p+4,4);
      if(name==='IDAT' || p+n+12>head.byteLength)break;
      if(name==='pHYs' && n===9 && head.getUint8(p+16)===1)return (head.getUint32(p+8)+head.getUint32(p+12))*.0127;
      p+=n+12;
    }
  }
  if(magic===0xffd8){
    for(let p=2;p+4<head.byteLength && head.getUint8(p)===255;){
      const code=head.getUint8(p+1),size=head.getUint16(p+2);
      if(code===218 || size<2 || p+size+2>head.byteLength)break;
      if(code===224 && size>=16 && ascii(head,p+4,5)==='JFIF\0'){
        const unit=head.getUint8(p+11);
        if(unit===1||unit===2)return (head.getUint16(p+12)+head.getUint16(p+14))/2*(unit===2?2.54:1);
      }
      if(code===225 && size>=14 && ascii(head,p+4,6)==='Exif\0\0'){
        const dpi=await tiffDensity(blob.slice(p+10,p+2+size),0);
        if(dpi)return dpi;
      }
      p+=size+2;
    }
  }
  return null;
}

export function letterDensity(w,h,reported) {
  const letter=Math.max(Math.max(w,h)/11,Math.min(w,h)/8.5);
  return Number.isFinite(reported) && reported>=72 && reported<=9600 ? Math.max(letter,reported) : letter;
}
