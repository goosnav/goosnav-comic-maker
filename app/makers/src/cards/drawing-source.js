import { createCanvas } from "../paint/raster-surfaces.mjs";

import { cardComponents, wholePage } from "./drawing-regions.js";
import { cardDrawingRegions, groupDrawingParts } from "../book/drawing-groups.js";
import { groupRows } from "../comic/layout.mjs";

const tiffSignature = async blob => {
  const bytes = new Uint8Array(await blob.slice(0,4).arrayBuffer());
  return (bytes[0]===73 && bytes[1]===73 && bytes[2]===42 && bytes[3]===0) ||
    (bytes[0]===77 && bytes[1]===77 && bytes[2]===0 && bytes[3]===42);
};

async function decodeBrowserImage(blob) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(blob); } catch { /* Try the browser image element too. */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw Error("This scan could not be decoded. Choose a readable PNG, JPEG, TIFF, BMP or WebP image.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function releaseImage(image) {
  if (image instanceof HTMLCanvasElement) image.width = image.height = 1;
  else if (typeof image.close === "function") image.close();
}

export async function openScan(blob) {
  if (!(blob instanceof Blob)) throw Error("The original scan is missing.");
  if (!(await tiffSignature(blob))) {
    return { count:1, async read(page=0) {
      if (page !== 0) throw Error("The original scan has only one page.");
      return decodeBrowserImage(blob);
    } };
  }
  const {default:UTIF} = await import("../../lib/utif.module.js");
  const bytes = await blob.arrayBuffer(), directories = UTIF.decode(bytes);
  const pages = directories.filter(d => d.t256?.[0] && d.t257?.[0] && !(d.t254?.[0] & 1));
  if (!pages.length) throw Error("This TIFF has no readable image pages.");
  return { count:pages.length, async read(index=0) {
    const page = pages[index];
    if (!page) throw Error("The TIFF page is missing.");
    const width = page.t256[0], height = page.t257[0];
    if (width*height > 100_000_000 || Math.max(width,height)>32767)
      throw Error("This TIFF exceeds the 100 megapixel or 32,767 pixel browser decoding limit.");
    const compression = page.t259?.[0] ?? 1;
    if (![1,2,3,4,5,6,7,8,32773,32946,34892].includes(compression) || page.t284?.[0]===2)
      throw Error("This TIFF encoding is unsupported. Save a PNG or LZW TIFF copy.");
    let rgba;
    try {
      UTIF.decodeImage(bytes,page,directories);
      rgba = UTIF.toRGBA8(page);
    } finally {
      delete page.data;
    }
    const pixels = new ImageData(new Uint8ClampedArray(rgba.buffer,rgba.byteOffset,rgba.length),width,height);
    const orientation = page.t274?.[0] ?? 1;
    let raw;
    if (typeof createImageBitmap === "function") raw = await createImageBitmap(pixels);
    else {
      raw = createCanvas(width,height);
      raw.getContext("2d").putImageData(pixels,0,0);
    }
    if (orientation <=1 || orientation >8) return raw;
    const turned = orientation>=5;
    const result = createCanvas(turned?height:width,turned?width:height);
    const transforms = [null,null,[-1,0,0,1,width,0],[-1,0,0,-1,width,height],[1,0,0,-1,0,height],
      [0,1,1,0,0,0],[0,1,-1,0,height,0],[0,-1,-1,0,height,width],[0,-1,1,0,0,width]];
    const ctx=result.getContext("2d");
    ctx.setTransform(...transforms[orientation]);
    ctx.drawImage(raw,0,0);
    releaseImage(raw);
    return result;
  } };
}

export function detectInImage(image, area=wholePage, {onFrame,onPart,onMark}={}) {
  const width=image.width*area.w, height=image.height*area.h;
  const scale=Math.min(1,1100/Math.max(width,height));
  const sample=createCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
  const ctx=sample.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(image,image.width*area.x,image.height*area.y,width,height,0,0,sample.width,sample.height);
  try {
    const remap=r=>({
      x:area.x+r.x*area.w,y:area.y+r.y*area.h,w:r.w*area.w,h:r.h*area.h,
    });
    const raster=ctx.getImageData(0,0,sample.width,sample.height);
    const {frames,loose}=cardComponents(raster);
    const mapRegion=r=>{
      const region=remap(r);
      if (r.exclude) region.exclude=r.exclude.map(remap);
      return region;
    };
    const full=area.w===1 && area.h===1;
    const groups=full?cardDrawingRegions(loose,raster,r=>onMark?.(mapRegion(r))):groupDrawingParts(loose,raster);
    const drawings=groups.map(mapRegion);
    // Keep the figure by itself selectable even when an adjacent caption
    // was grouped with it for the card queue.
    if(onPart)for(const part of loose)onPart(mapRegion(part));
    for(const {outer,inside} of frames) {
      const frame=mapRegion(outer);
      drawings.push(frame);
      onFrame?.(frame,mapRegion(inside));
    }
    return groupRows(drawings).flat().map(i=>drawings[i]);
  } finally {
    releaseImage(sample);
  }
}
