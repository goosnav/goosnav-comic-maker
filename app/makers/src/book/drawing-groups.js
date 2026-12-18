import {findRegions, sourceRect} from '../cards/drawing-regions.js';
import {grayPixels} from '../comic/imaging.mjs';
import {groupRows} from '../comic/layout.mjs';
import {unionRects} from './strip-gaps.js';

const area = box => box.w * box.h;
const right = box => box.x + box.w;
const bottom = box => box.y + box.h;

// Hand-lettered titles are often a separate island of ink. Require several
// distinct glyph-sized marks occupying most of the ink before joining one to
// an illustration. Proximity alone would combine unrelated drawings.
function lettering(box, gray, width, height) {
  if (box.h > .3 || box.w < .05) return false;
  const {x,y,w,h} = sourceRect(box,width,height);
  const stride = w + 2, bits = new Uint8Array(stride * (h + 2));
  let total = 0;
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      if (gray[(y+row)*width+x+col] >= 205) continue;
      bits[(row+1)*stride+col+1] = 1;
      total++;
    }
  }
  const queue = new Int32Array(total);
  const offsets = [-stride-1,-stride,-stride+1,-1,1,stride-1,stride,stride+1];
  const letters = [];
  let tallest = 0;
  for (let seed = 0; seed < bits.length; seed++) {
    if (!bits[seed]) continue;
    let top = h, left = w, low = 0, end = 0, n = 1;
    bits[seed] = 0;
    queue[0] = seed;
    for (let i = 0; i < n; i++) {
      const p = queue[i], col = p % stride, row = Math.floor(p / stride);
      left = Math.min(left,col); end = Math.max(end,col);
      top = Math.min(top,row); low = Math.max(low,row);
      for (const d of offsets) {
        if (!bits[p+d]) continue;
        bits[p+d] = 0;
        queue[n++] = p+d;
      }
    }
    const cw = end-left+1, ch = low-top+1;
    tallest = Math.max(tallest,ch);
    if (ch >= 4 && cw < w*.48 && cw <= ch*3 && ch <= cw*8) letters.push({height:ch,ink:n});
  }
  if (letters.length < 3) return false;
  letters.sort((a,b) => a.height-b.height);
  const typical = letters[Math.floor(letters.length/2)].height;
  if (tallest > typical*2.4) return false;
  const similar = letters.filter(l => l.height >= typical*.5 && l.height <= typical*1.85);
  return similar.length >= 3 && similar.reduce((sum,l) => sum+l.ink,0) >= total*.72;
}

function overlap(a,b) {
  return [Math.min(right(a),right(b)) - Math.max(a.x,b.x),
    Math.min(bottom(a),bottom(b)) - Math.max(a.y,b.y)];
}

function join(parts) {
  if (parts.length === 1) return parts[0];
  const region = unionRects(parts);
  // Retain the Card Maker masks for neighbouring figures. Occupied cells
  // belonging to our own title must become visible again.
  const exclude = parts.flatMap(p => (p.exclude || []).filter(mask => !parts.some(other =>
    other !== p && mask.x + mask.w/2 >= other.x && mask.x + mask.w/2 <= right(other) &&
    mask.y + mask.h/2 >= other.y && mask.y + mask.h/2 <= bottom(other))));
  if (exclude.length) region.exclude = exclude;
  return region;
}

// A speaker can stand underneath another character's speech bubble.
// Only keep them together when the figures also stand on the same baseline.
function sharedScene(a,b) {
  const [dx,dy] = overlap(a,b);
  const smaller = Math.min(area(a),area(b));
  return smaller > .02 && dx > 0 && dy > 0 && dx*dy >= .3*smaller &&
    Math.abs(bottom(a)-bottom(b)) < .016;
}

function groupIllustrations(art,titles) {
  const groups = [];
  for (const r of art) {
    const scene = groups.find(parts => parts.some(p => sharedScene(r,p)));
    if (scene) scene.push(r);
    else groups.push([r]);
  }
  const anchors = groups.map(unionRects);
  const lines = [];
  for (const title of titles) {
    const line = lines.find(parts => parts.some(part => {
      const [dx,dy] = overlap(title,part);
      return (dx >= -.02 && dy >= .6*Math.min(part.h,title.h)) ||
        (dy >= -.02 && dx >= .6*Math.min(part.w,title.w));
    }));
    if (line) line.push(title);
    else lines.push([title]);
  }
  for (const line of lines) {
    const title = unionRects(line);
    let nearest, best = Infinity;
    for (const [i, box] of anchors.entries()) {
      if (area(box) < Math.max(.003,area(title)*.12)) continue;
      const [dx,dy] = overlap(title,box);
      const above = dx >= .6*Math.min(title.w,box.w) && dy >= -.035;
      const beside = dy >= .6*Math.min(title.h,box.h) && dx >= -.018;
      if (!above && !beside) continue;
      const distance = Math.max(-dx,-dy) + (!above && title.h<.1 ? .055 : 0);
      if (distance < best) { nearest = groups[i]; best = distance; }
    }
    if (nearest) nearest.push(...line);
    else groups.push(line);
  }
  return groups.map(join);
}

function inkStats(box,{width,height,data}) {
  const rect = sourceRect(box,width,height);
  let total = 0, colored = 0, red = 0;
  for (let y=rect.y; y<rect.y+rect.h; y++) for (let x=rect.x; x<rect.x+rect.w; x++) {
    const i = (y*width+x)*4;
    const low = Math.min(data[i],data[i+1],data[i+2]);
    if (low > 180 || data[i+3] < 80) continue;
    total++;
    if (Math.max(data[i],data[i+1],data[i+2])-low > 45) colored++;
    if (data[i] > Math.max(data[i+1],data[i+2])+45) red++;
  }
  return {color:colored/(total||1), red:red/(total||1), density:total/(rect.w*rect.h)};
}

// Both editors keep captions with their illustration. Only the book editor
// applies the margin and relative-size exclusions below.
export function groupDrawingParts(regions,raster) {
  if (regions.length < 2) return regions;
  const gray = grayPixels(raster);
  const titles = [], art = [];
  for (const r of regions) {
    if (lettering(r,gray,raster.width,raster.height)) titles.push(r);
    else art.push(r);
  }
  return groupIllustrations(art,titles);
}

// Preserve very small subjects. A detached date already inside the corner
// of a larger drawing belongs with it. Only sparse red marks in the margin
// of an otherwise black-ink scan qualify as production notes. These can be
// selected separately in Edit source, even when skipped in the queue.
export function cardDrawingRegions(regions,raster,onMark) {
  const drawings=groupDrawingParts(regions,raster).map(r=>({...r}));
  if(drawings.length<2)return drawings;
  const main=drawings.reduce((a,b)=>area(a)>=area(b)?a:b);
  const selected=[];
  let mainColor;
  for(const mark of drawings) {
    if(area(mark)<area(main)*.04 && mark.w<.1 && mark.h<.09) {
      const owner=drawings.find(r=>{
        if(area(r)<area(mark)*25)return false;
        const [dx,dy]=overlap(r,mark);
        return dx>0 && dy>0 && dx*dy>area(mark)*.5 &&
          Math.min(Math.abs(mark.x-r.x),Math.abs(right(mark)-right(r)))<.04 &&
          Math.min(Math.abs(mark.y-r.y),Math.abs(bottom(mark)-bottom(r)))<.04;
      });
      if(owner) {
        const combined=join([owner,mark]);
        delete owner.exclude;
        Object.assign(owner,combined);
        onMark?.(mark);
        continue;
      }
    }
    const margin=Math.min(mark.x,mark.y,1-right(mark),1-bottom(mark))<.1;
    if(margin && mark.w<.22 && mark.h<.13 && area(mark)<area(main)*.18) {
      const stats=inkStats(mark,raster);
      // Scanned black strokes often have a narrow coloured fringe.
      if(stats.red>.9 && stats.density<.22 && (mainColor??=inkStats(main,raster).color)<.10) {
        onMark?.(mark);
        continue;
      }
    }
    selected.push(mark);
  }
  return selected;
}

export function bookDrawingRegions(raster) {
  const regions = findRegions(raster);
  if (regions.length < 2) return regions;
  const drawings = groupDrawingParts(regions,raster);
  const main = drawings.reduce((a,b) => area(a) >= area(b) ? a : b);
  const largest = area(main);
  let mainColor;
  const selected = drawings.filter(r => {
    const margin = Math.min(r.x,r.y,1-right(r),1-bottom(r)) < .1;
    // Scans sometimes have red/blue production notes in the margins of an
    // otherwise black-ink sheet. Preserve real color work and large pieces.
    if (margin && r.w<.25 && r.h<.16 && area(r)<largest*.25 && inkStats(r,raster).color>.85) {
      mainColor ??= inkStats(main,raster).color;
      if (mainColor<.05) return false;
    }
    return area(r) >= Math.min(margin ? .008 : .0018, largest*.055);
  });
  // Joining a scene can bring a previously detached signature into a
  // corner of its crop. Keep it whole instead of printing part of a date.
  let skipped = false;
  for (const mark of drawings) {
    if (selected.includes(mark)) continue;
    const owner = selected.find(r => {
      const [dx,dy] = overlap(r,mark);
      return dx > 0 && dy > 0 && dx*dy > .4*area(mark);
    });
    if (owner) Object.assign(owner,unionRects([owner,mark]));
    else skipped = true;
  }
  const ordered = groupRows(selected).flat().map(i => selected[i]);
  if (skipped) ordered[0].warning = 'Small marks skipped. Check the source sheet for missed drawings.';
  return ordered;
}
