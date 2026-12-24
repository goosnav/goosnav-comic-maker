// Work on a small grid. Nearby islands of ink belong to one proposed drawing.
// Boxes use source-relative coordinates so opening a thumbnail never changes the crop.
import { groupRows } from "../comic/layout.mjs";
import { sharedPanels } from "../book/shared-frame.js";
import { measurePanelEdges } from "../book/panel-edges.js";

export const wholePage = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
export const unit = value => Math.max(0, Math.min(1, value));

export function normalizedRegion(value = wholePage) {
  if (!value || ![value.x, value.y, value.w, value.h].every(Number.isFinite) ||
      value.w <= 0 || value.h <= 0 || value.x < 0 || value.y < 0 ||
      value.x >= 1 || value.y >= 1 || value.x + value.w > 1.000001 || value.y + value.h > 1.000001) {
    throw Error("The drawing area falls outside its scan.");
  }
  const region = { x:value.x, y:value.y, w:Math.min(value.w, 1-value.x), h:Math.min(value.h, 1-value.y) };
  if (value.page !== undefined) {
    if (!Number.isSafeInteger(value.page) || value.page < 0) throw Error("Invalid scan page.");
    region.page = value.page;
  }
  if (value.polygon !== undefined) {
    if (!Array.isArray(value.polygon) || value.polygon.length < 3 ||
        !value.polygon.every(p => Array.isArray(p) && p.length===2 && p.every(n=>Number.isFinite(n) && n>=0 && n<=1))) {
      throw Error("The lasso must surround a drawing.");
    }
    region.polygon = value.polygon;
  }
  if (value.exclude !== undefined) {
    if (!Array.isArray(value.exclude)) throw Error("Invalid scan mask.");
    region.exclude = value.exclude.map(box => normalizedRegion({x:box.x,y:box.y,w:box.w,h:box.h}));
  }
  return region;
}

export function sourceRect(region, width, height) {
  const x = Math.floor(region.x * width);
  const y = Math.floor(region.y * height);
  return { x, y, w:Math.min(width, Math.ceil((region.x + region.w) * width)) - x,
    h:Math.min(height, Math.ceil((region.y + region.h) * height)) - y };
}

const luma = (data,i) => (data[i]*54 + data[i+1]*183 + data[i+2]*19)/256;

export function findRegions({data, width, height}, ink, groupDetails) {
  // One occupied cell bridges small gaps between the limbs, head and body.
  // Keep the original ink bounds inside each component so the card stays tight.
  const step = Math.max(2, Math.round(Math.min(width,height) / 160));
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
  const cells = new Uint32Array(cols * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (ink ? ink[y*width+x] : (255 - luma(data,i)) * data[i+3]/255 > 40)
        cells[Math.floor(y / step) * cols + Math.floor(x / step)]++;
    }
  }
  const owned = new Map();
  const regions = [], faint = [], queue = new Int32Array(cells.length);
  const minInk = Math.max(4, width * height * 0.000085);
  const cutoff = groupDetails ? minInk/2 : minInk;
  for (let seed = 0; seed < cells.length; seed++) {
    if (!cells[seed]) continue;
    let left=cols, right=0, top=rows, bottom=0, head=0, tail=1, count=cells[seed];
    queue[0]=seed;
    cells[seed]=0;
    while (head < tail) {
      const p = queue[head++], col=p%cols, row=Math.floor(p/cols);
      left=Math.min(left,col); right=Math.max(right,col);
      top=Math.min(top,row); bottom=Math.max(bottom,row);
      for (let yy = Math.max(0,row-2); yy <= Math.min(rows-1,row+2); yy++) {
        for (let xx = Math.max(0,col-2); xx <= Math.min(cols-1,col+2); xx++) {
          const next=yy*cols+xx;
          if (cells[next]) {
            count+=cells[next];
            cells[next]=0;
            queue[tail++]=next;
          }
        }
      }
    }
    if (count < cutoff || (right-left + bottom-top < 2 && count < 2*minInk)) continue;
    const padding = Math.max(2, Math.round(step/2));
    const x=Math.max(0, left*step-padding), y=Math.max(0,top*step-padding);
    const region = { x:x/width, y:y/height,
      w:(Math.min(width,(right+1)*step+padding)-x)/width,
      h:(Math.min(height,(bottom+1)*step+padding)-y)/height };
    (count < minInk ? faint : regions).push(region);
    owned.set(region,queue.slice(0,tail));
  }
  // Attach details before building neighboring masks. Faint marks can add
  // to a drawing's ink, but never become drawings by themselves.
  if (groupDetails) {
    for (const [owner,parts] of groupDetails(regions,faint)) {
      const occupied = [owner,...parts].flatMap(r => Array.from(owned.get(r)));
      owned.set(owner,Int32Array.from(occupied));
      for (const part of parts) {
        owned.delete(part);
        const x = Math.min(owner.x,part.x), y = Math.min(owner.y,part.y);
        owner.w = Math.max(owner.x+owner.w,part.x+part.w)-x;
        owner.h = Math.max(owner.y+owner.h,part.y+part.h)-y;
        owner.x = x; owner.y = y;
      }
    }
  }
  // A disconnected eye, label, or ornament fully inside a drawing occupies the same card.
  const candidates = groupDetails ? regions.filter(a => owned.has(a)) : regions;
  const outer = candidates.filter((a,i) => !candidates.some((b,j) =>
    i !== j && a.x >= b.x && a.y >= b.y && a.x+a.w <= b.x+b.w && a.y+a.h <= b.y+b.h &&
    (a.w*a.h < b.w*b.h || i > j)));
  // A rectangular crop can overlap another character even when their ink
  // never touches. Exclude only that character's occupied cells from the crop.
  for (const a of outer) {
    const exclusions=[];
    for (const b of outer) {
      if (a===b || a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y) continue;
      const occupied=owned.get(b).slice().sort();
      for (let i=0;i<occupied.length;i++) {
        const first=occupied[i],row=Math.floor(first/cols);
        while (i+1<occupied.length && occupied[i+1]===occupied[i]+1 && Math.floor(occupied[i+1]/cols)===row) i++;
        const padding=Math.ceil(step/2), x=Math.max(0,(first%cols)*step-padding)/width;
        const y=Math.max(0,row*step-padding)/height;
        const right=Math.min(width,(1+occupied[i]%cols)*step+padding)/width;
        const bottom=Math.min(height,(row+1)*step+padding)/height;
        if (x<a.x+a.w && right>a.x && y<a.y+a.h && bottom>a.y)
          exclusions.push({x,y,w:right-x,h:bottom-y});
      }
    }
    if (exclusions.length) a.exclude=exclusions;
  }
  return groupRows(outer).flat().map(i => outer[i]);
}

// A fixed cutoff turns a grey scanner bed into one enormous "drawing".
// Compare against the actual stock. Also retain bright pigments (especially
// yellow) and light marks on an otherwise transparent illustration sheet.
function cardInk({data,width,height}) {
  const ink=new Uint8Array(width*height), bins=new Uint32Array(256);
  let opaque=0;
  for(let p=0;p<ink.length;p+=3) {
    if(data[4*p+3]<240)continue;
    bins[Math.round(luma(data,4*p))]++;opaque++;
  }
  const transparent=opaque<ink.length*.27;
  let paper=255, remaining=opaque*.12;
  while(paper>0 && (remaining-=bins[paper])>0)paper--;
  const cutoff=Math.max(55,Math.min(230,paper-24));
  for(let p=0;p<ink.length;p++) {
    const i=p*4;
    if(data[i+3]<40)continue;
    const light=Math.max(data[i],data[i+1],data[i+2]);
    const dark=Math.min(data[i],data[i+1],data[i+2]);
    ink[p]=transparent || luma(data,i)<cutoff || (light-dark>35 && dark<cutoff);
  }
  return ink;
}

// Match both sides of a border to a real stroke before offering a frame
// crop. The inside version never erases pixels from the original drawing.
function innerBox(edges,box,width,height) {
  const size=Math.max(box.w,box.h);
  const [top,right,bottom,left]=edges.widths.map((line,i)=>Math.ceil(size*(edges.insets[i]+line))+1);
  const w=box.w-left-right,h=box.h-top-bottom;
  if(Math.min(w,h)<3)return;
  return {x:(box.x+left)/width,y:(box.y+top)/height,w:w/width,h:h/height};
}

export function cardComponents(raster) {
  const ink=cardInk(raster), {width,height}=raster;
  const frames=[],loose=[];
  for(const crop of findRegions(raster,ink)) {
    const bounds=sourceRect(crop,width,height);
    // Close or touching boxes can form a single connected component. Keep
    // the divider on each drawing when all four sides can be confirmed.
    const parts=sharedPanels(ink,width,bounds).map(box=>{
      const edges=measurePanelEdges(ink,width,box);
      const inside=edges && innerBox(edges,box,width,height);
      if(!inside)return;
      const outer={x:box.x/width,y:box.y/height,w:box.w/width,h:box.h/height};
      if(crop.exclude)outer.exclude=crop.exclude;
      return {outer,inside};
    });
    if(parts.every(Boolean))frames.push(...parts);
    else loose.push(crop);
  }
  return {frames,loose};
}
