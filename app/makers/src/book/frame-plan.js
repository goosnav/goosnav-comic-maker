import {BOOK_DEFAULTS, framePadding, paginate} from './layout.js';
import {summarizeFrames, MIN_FRAME_PT, MAX_FRAME_PT} from './frame-target.js';

export function isAutoFrame(settings = {}) {
  return settings.normalizeFrames===true && (settings.frameMode==='median' || settings.frameMode==='mean');
}

function printedWidths(pages, ratios) {
  const samples=[];
  for (const page of pages) for (const cell of page.placements) {
    const sides=ratios.get(cell.itemId)?.[cell.panelIndex];
    if (!Array.isArray(sides) || sides.length!==4 || !sides.every(Number.isFinite)) continue;
    // Each ratio is measured against the long side of the original crop,
    // excluding the white rim reserved outside the artwork.
    const points=Math.max(cell.w,cell.h)*72;
    samples.push(sides.map(value=>value*points));
  }
  return samples;
}

export function automaticFramePlan(items, settings={}, order=[], getSample=()=>undefined, essays=[]) {
  const interior=items.filter(item=>!item.coverOnly && !item.excluded && item.included!==false);
  const missing=[], ratios=new Map();
  const layout=frameTarget=>paginate(interior,{...settings,frameTarget},order,essays);
  const empty=()=>({pages:layout(null),target:null,count:0,missing});
  if (!isAutoFrame(settings)) return empty();

  // Read each source measurement once, even when changing the target
  // changes a page break or moves a panel into a different row.
  const provisional={...settings,frameTarget:undefined};
  for (const item of interior) {
    if (!framePadding(item,provisional)) continue;
    const samples=item.panels.map((_,panelIndex)=>{
      const sides=getSample(item,panelIndex);
      if (sides===undefined) missing.push({item,panelIndex});
      return sides;
    });
    if (samples.some(sides=>sides?.length)) ratios.set(item.id,samples);
  }
  if (!ratios.size) return empty();

  // Padding affects print size, which affects the target in points. Try the
  // measured value first. If a reflow crosses an earlier trial, bisect the
  // remaining interval. Keep the closest self-consistent layout at a jump.
  let low=MIN_FRAME_PT*100, high=MAX_FRAME_PT*100, trial=BOOK_DEFAULTS.frameWidth*100;
  let best, error=Infinity;
  for (let pass=0;pass<12 && low<=high;pass++) {
    const target=trial/100;
    const pages=layout(target);
    const measured=summarizeFrames(printedWidths(pages,ratios),settings.frameMode);
    if (!measured.count) return empty();
    const plan={pages,target,count:measured.count,missing};
    const next=Math.round(measured.target*100);
    if (next===trial) return plan;
    const difference=Math.abs(measured.target-target);
    if (difference<error) {best=plan;error=difference;}
    if (next>trial) low=trial+1;
    else high=trial-1;
    trial=next>=low && next<=high ? next : Math.round((low+high)/2);
  }
  return best;
}
