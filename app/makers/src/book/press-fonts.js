import {advances, characters} from './essay-font-metrics.js';

const glyphIndex = new Map(Array.from(characters, (character, index) => [character, index]));

// Page order, folios and project validation all need the print-face advances
// synchronously, including before a browser has loaded its first FontFace.
export function measureEssayText(text,font,size) {
  if (!Object.hasOwn(advances,font)) throw Error('Choose a bundled essay typeface.');
  const widths=advances[font];
  let total=0;
  for (const character of text.normalize('NFC')) {
    const index=glyphIndex.get(character);
    if (index===undefined) {
      throw Error('The essay typefaces cannot print “'+character+'” (U+'+
        character.codePointAt(0).toString(16).toUpperCase()+'). Replace this character to continue.');
    }
    total+=widths[index];
  }
  return total*size/1000;
}
export const BOOK_FONTS = [
  {id:'house', label:'Goosnav book pairing'},
  {id:'goosnav-serif', label:'Goosnav Serif'},
  {id:'goosnav-sans', label:'Goosnav Sans'},
  {id:'goosnav-sans-bold', label:'Goosnav Sans Bold'},
  {id:'custom', label:'Custom font'},
];
const loaded = new Map();
const uploaded = new Map();
let nextFont = 0;

function asTrueType(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || view.getUint32(0) !== 0x00010000) return null;
  const tables = new Map();
  for (let i=0; i<view.getUint16(4); i++) {
    const p = 12 + i*16;
    if (p+16>bytes.length) return null;
    const offset = view.getUint32(p+8), size = view.getUint32(p+12);
    if (offset+size>bytes.length) return null;
    tables.set(String.fromCharCode(...bytes.subarray(p,p+4)),new DataView(bytes.buffer,bytes.byteOffset+offset,size));
  }
  const head=tables.get('head'), hhea=tables.get('hhea'), hmtx=tables.get('hmtx'), cmap=tables.get('cmap');
  if (!head || !hhea || !hmtx || !cmap || !tables.has('glyf')) return null;
  // A restricted or bitmap-only face can still paint its high-resolution browser proof.
  if ((tables.get('OS/2')?.getUint16(8) || 0) & 0x0202) return null;
  let subtable, format=0;
  for (let i=0; i<cmap.getUint16(2); i++) {
    const p=4+i*8, platform=cmap.getUint16(p), encoding=cmap.getUint16(p+2);
    if (platform!==0 && !(platform===3 && (encoding===1 || encoding===10))) continue;
    const off=cmap.getUint32(p+4), fmt=cmap.getUint16(off);
    if (fmt===12 || fmt===4 && !format) {
      format=fmt;
      subtable=new DataView(cmap.buffer,cmap.byteOffset+off,cmap.byteLength-off);
    }
  }
  if (!subtable) return null;
  const u = subtable;
  function glyph(code) {
    if (format===12) {
      let a=0,b=u.getUint32(12);
      while (a<b) {
        const mid=(a+b)>>>1, p=16+mid*12;
        if (code<u.getUint32(p)) b=mid;
        else if (code>u.getUint32(p+4)) a=mid+1;
        else return u.getUint32(p+8)+code-u.getUint32(p);
      }
    } else if (code<=0xffff) {
      const count=u.getUint16(6)/2;
      for (let i=0;i<count;i++) {
        const end=u.getUint16(14+2*i);
        if (code>end) continue;
        const start=u.getUint16(16+2*count+2*i);
        if (code<start) break;
        const delta=u.getInt16(16+4*count+2*i), rp=16+6*count+2*i;
        const offset=u.getUint16(rp);
        if (!offset) return (code+delta)&0xffff;
        const id=u.getUint16(rp+offset+(code-start)*2);
        return id?(id+delta)&0xffff:0;
      }
    }
    return 0;
  }
  const em=head.getUint16(18), normalized=value=>Math.round(1000*value/em);
  return {bytes,glyph,
    width:g=>normalized(hmtx.getUint16(Math.min(g,hhea.getUint16(34)-1)*4)),
    bbox:[36,38,40,42].map(p=>normalized(head.getInt16(p))),
    ascent:normalized(hhea.getInt16(4)),descent:normalized(hhea.getInt16(6)),cap:normalized(head.getInt16(42))};
}

async function register(css,bytes,descriptors={}) {
  const face=new FontFace(css,bytes,descriptors);
  await face.load();
  document.fonts.add(face);
  let ttf;
  try {ttf=asTrueType(new Uint8Array(bytes));} catch {ttf=null;}
  return {css,face,ttf};
}

export async function loadBookFont(file) {
  if (!(file instanceof Blob)) throw Error('Select a TTF, OTF, WOFF or WOFF2 font.');
  const css='GoosnavBookUpload'+(++nextFont);
  let asset;
  try {asset=await register(css,await file.arrayBuffer());}
  catch {throw Error('The browser could not read this font. Choose a TTF, OTF, WOFF or WOFF2 file.');}
  uploaded.set(css,asset);
  return css;
}
export function releaseBookFont(css) {
  const asset=uploaded.get(css);
  if (asset) document.fonts.delete(asset.face);
  uploaded.delete(css);
}
export async function selectBookFace(id, role, customFamily) {
  if (id==='custom') {
    const asset=uploaded.get(customFamily);
    if (!asset) throw Error('Reconnect the custom font before exporting.');
    return asset;
  }
  const key=id==='house' || !id ? (role==='display'?'goosnav-serif':role==='imprint'?'goosnav-sans-bold':'goosnav-sans') : id;
  const families={'goosnav-serif':'GoosnavBookSerif','goosnav-sans':'GoosnavBookSans',
    'goosnav-sans-bold':'GoosnavBookSansBold','liberation-serif':'LiberationBookSerif'};
  if (!Object.hasOwn(families,key)) throw Error('Select a supported book font.');
  if (!loaded.has(key)) loaded.set(key,(async()=>{
    const filename=key+'.ttf';
    const url=globalThis.GOOSNAV_BOOK_ASSETS?.[filename] ?? './book/'+filename;
    const response=await fetch(url);
    if (!response.ok) throw Error('Could not open '+filename+'.');
    // The PDF uses individual glyph advances; suppress automatic substitutions
    // in the proof so letter pairs such as "fi" occupy identical positions.
    const descriptors=key==='liberation-serif'?{featureSettings:'"liga" 0, "clig" 0, "kern" 0'}:{};
    return register(families[key],await response.arrayBuffer(),descriptors);
  })().catch(error=>{loaded.delete(key);throw error;}));
  return loaded.get(key);
}
