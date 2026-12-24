// A PDF drawing uses inch coordinates from the upper left. Large streams remain
// Blob slices so assembling the book never joins the entire PDF into a byte array.
import {Zlib,zlibSync} from '../../lib/fflate.js';

const ascii = new TextEncoder();
export const n = value => {
  if (!Number.isFinite(value)) throw Error('Invalid print coordinate.');
  return String(Math.round(value*100000)/100000);
};
export const rgb = hex => [1,3,5].map(i=>n(parseInt(hex.slice(i,i+2),16)/255)).join(' ');
const hex16=value=>value.toString(16).toUpperCase().padStart(4,'0');
export const utf16=value=>Array.from({length:value.length},(_,i)=>hex16(value.charCodeAt(i))).join('');
const pause = () => new Promise(resolve=>setTimeout(resolve,0));

export class PrintPDF {
  constructor() {
    this.parts=[];
    this.offsets=[0];
    this.bytes=0;
    this.fonts=new Map();
    this.pages=[];
    this.append(new Uint8Array([37,80,68,70,45,49,46,55,10,37,228,240,237,248,10]));
    this.catalog=this.reserve();
    this.tree=this.reserve();
  }
  append(part) {
    if (typeof part==='string') part=ascii.encode(part);
    this.parts.push(part);
    this.bytes+=part instanceof Blob ? part.size : part.byteLength;
  }
  reserve() {this.offsets.push(null);return this.offsets.length-1;}
  object(body,id=this.reserve()) {
    this.offsets[id]=this.bytes;
    this.append(id+' 0 obj\n');
    for (const part of Array.isArray(body)?body:[body]) this.append(part);
    this.append('\nendobj\n');
    return id;
  }
  stream(dict,parts) {
    const blob=new Blob(parts);
    return this.object(['<< '+dict+' /Length '+blob.size+' >>\nstream\n',blob,'\nendstream']);
  }
  text(face,line,measuredGlyphs=false) {
    const ttf=face.ttf;
    // Complex shaping and fallback glyphs use the browser's own printed lettering.
    if (!ttf || !measuredGlyphs && /[^\u0020-\u024f\u2000-\u206f\u20ac]/u.test(line)) return null;
    const glyphs=Array.from(line,c=>[ttf.glyph(c.codePointAt(0)),c]);
    if (glyphs.some(([id])=>!id || id>65535)) return null;
    let entry=this.fonts.get(face);
    if (!entry) {
      entry={id:this.reserve(),name:'F'+(this.fonts.size+1),used:new Map()};
      this.fonts.set(face,entry);
    }
    for (const [id,c] of glyphs) entry.used.set(id,c);
    return {hex:glyphs.map(([id])=>hex16(id)).join(''),name:entry.name,id:entry.id};
  }
  embedFonts() {
    for (const [{ttf},font] of this.fonts) {
      const name='GoosnavBook'+font.name;
      const file=this.stream('/Filter /FlateDecode /Length1 '+ttf.bytes.length,[zlibSync(ttf.bytes)]);
      const descriptor=this.object('<< /Type /FontDescriptor /FontName /'+name+' /Flags 32 /FontBBox ['+ttf.bbox.join(' ')+'] /ItalicAngle 0 /Ascent '+ttf.ascent+' /Descent '+ttf.descent+' /CapHeight '+ttf.cap+' /StemV 80 /FontFile2 '+file+' 0 R >>');
      const used=[...font.used].sort(([a],[b])=>a-b);
      const widths=used.map(([id])=>id+' ['+ttf.width(id)+']').join(' ');
      const descendant=this.object('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /'+name+' /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor '+descriptor+' 0 R /CIDToGIDMap /Identity /W ['+widths+'] >>');
      const mapping=[];
      for (let i=0;i<used.length;i+=100) {
        const group=used.slice(i,i+100);
        mapping.push(group.length+' beginbfchar',...group.map(([id,c])=>'<'+hex16(id)+'> <'+utf16(c)+'>'),'endbfchar');
      }
      const cmap=this.stream('',[[
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
        '/CMapName /GoosnavUnicode def /CMapType 2 def',
        '1 begincodespacerange <0000> <FFFF> endcodespacerange',...mapping,
        'endcmap CMapName currentdict /CMap defineresource pop end end',
      ].join('\n')]);
      this.object('<< /Type /Font /Subtype /Type0 /BaseFont /'+name+' /Encoding /Identity-H /DescendantFonts ['+descendant+' 0 R] /ToUnicode '+cmap+' 0 R >>',font.id);
    }
  }
  addPage({width,height,bleed=0},commands,images,fonts) {
    const stream=this.stream('/Filter /FlateDecode',[zlibSync(ascii.encode(commands.join('\n')))]);
    const full=[0,0,width*72,height*72].map(n).join(' '), trim=[bleed,bleed,width-bleed,height-bleed].map(v=>n(v*72)).join(' ');
    const resources=entries=>Object.entries(entries).map(([name,id])=>'/'+name+' '+id+' 0 R').join(' ');
    this.pages.push(this.object('<< /Type /Page /Parent '+this.tree+' 0 R /MediaBox ['+full+'] /BleedBox ['+full+'] /TrimBox ['+trim+'] /Resources << /XObject << '+resources(images)+' >> /Font << '+resources(fonts)+' >> >> /Contents '+stream+' 0 R >>'));
  }
  finish(title) {
    this.embedFonts();
    this.object('<< /Type /Pages /Count '+this.pages.length+' /Kids ['+this.pages.map(id=>id+' 0 R').join(' ')+'] >>',this.tree);
    this.object('<< /Type /Catalog /Pages '+this.tree+' 0 R >>',this.catalog);
    const info=this.object('<< /Title <FEFF'+utf16(title)+'> /Creator (Goosnav Book Maker) >>');
    const start=this.bytes;
    if (start>=1e10) throw Error('This book exceeds the PDF writer’s 10 GB capacity. Export a smaller volume.');
    this.append('xref\n0 '+this.offsets.length+'\n0000000000 65535 f \n');
    for (const offset of this.offsets.slice(1)) this.append(String(offset).padStart(10,'0')+' 00000 n \n');
    this.append('trailer\n<< /Size '+this.offsets.length+' /Root '+this.catalog+' 0 R /Info '+info+' 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
    return new Blob(this.parts,{type:'application/pdf'});
  }
}

// Reuse the browser's PNG-compressed scanlines directly when its opaque encoder
// emits gray, indexed, or RGB output. Some browsers always encode RGBA.
async function pngStream(canvas) {
  const png=await new Promise((ok,fail)=>canvas.toBlob(b=>b?ok(b):fail(Error('The browser could not encode this print image.')),'image/png'));
  const head=new Uint8Array(await png.slice(0,33).arrayBuffer());
  const type=head[25],bits=head[24],colors=type===2?3:1;
  if (head[28] || ![0,2,3].includes(type)) return null;
  let space=type===2?'/DeviceRGB':'/DeviceGray';
  const parts=[];
  for (let pos=8;pos+12<=png.size;) {
    const header=new Uint8Array(await png.slice(pos,pos+8).arrayBuffer());
    const size=new DataView(header.buffer).getUint32(0),kind=String.fromCharCode(...header.slice(4));
    if (pos+size+12>png.size) throw Error('Invalid encoded print image.');
    if (kind==='IDAT') parts.push(png.slice(pos+8,pos+8+size));
    if (kind==='PLTE' && type===3) {
      const palette=new Uint8Array(await png.slice(pos+8,pos+8+size).arrayBuffer());
      space='[/Indexed /DeviceRGB '+(size/3-1)+' <'+Array.from(palette,b=>b.toString(16).padStart(2,'0')).join('')+'>]';
    }
    pos+=size+12;
  }
  return {parts,space,bits,colors};
}
async function scanlineStream(canvas,signal,colors) {
  const {width,height}=canvas,ctx=canvas.getContext('2d');
  const parts=[],z=new Zlib({level:4},buf=>parts.push(new Blob([buf])));
  const rows=Math.max(1,Math.min(64,Math.floor(262144/width)));
  for (let y=0;y<height;y+=rows) {
    signal?.throwIfAborted();
    const h=Math.min(rows,height-y), src=ctx.getImageData(0,y,width,h).data;
    const data=new Uint8Array((width*colors+1)*h);
    let dest=0,p=0;
    for (let row=0;row<h;row++) {
      data[dest++]=1;
      for (let x=0;x<width;x++,p+=4) {
        // Only use DeviceGray if every pixel is neutral. A single colored
        // brush mark or a tinted cover needs the original RGB channels.
        if(colors===1 && (src[p]!==src[p+1] || src[p]!==src[p+2]))return null;
        for (let channel=0;channel<colors;channel++) data[dest++]=src[p+channel]-(x?src[p+channel-4]:0);
      }
    }
    z.push(data,y+h===height);
    if (y%(rows*8)===0) await pause();
  }
  return {parts,space:colors===1?'/DeviceGray':'/DeviceRGB',bits:8,colors};
}

export async function embedCanvas(pdf,source,background,signal) {
  const canvas=document.createElement('canvas');
  canvas.width=source.width;canvas.height=source.height;
  try {
    const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
    if (!ctx) throw Error('This print image exceeds the available canvas memory.');
    ctx.fillStyle=background;ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(source,0,0);
    const data=await scanlineStream(canvas,signal,1) || await pngStream(canvas) || await scanlineStream(canvas,signal,3);
    return pdf.stream('/Type /XObject /Subtype /Image /Width '+canvas.width+' /Height '+canvas.height+' /ColorSpace '+data.space+' /BitsPerComponent '+data.bits+' /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors '+data.colors+' /BitsPerComponent '+data.bits+' /Columns '+canvas.width+' >>',data.parts);
  } finally {canvas.width=canvas.height=1;}
}
