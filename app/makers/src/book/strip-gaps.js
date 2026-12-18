import {findRegions, wholePage} from '../cards/drawing-regions.js';
import {groupRows} from '../comic/layout.mjs';
import {frameInk} from './frame-ink.js';

const area = box => box.w * box.h;
export function unionRects(boxes) {
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return {x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x,
    h: Math.max(...boxes.map(b => b.y + b.h)) - y};
}

// Zine Maker's gutter pass looks for islands of ink separated by paper.
// Reuse the drawing selector's grid to bridge small breaks and reject dust.
// A disconnected caption or hand belongs with its nearest panel, whereas
// isolated little marks in the margins should never seed a new panel.
export function analyseGaps(raster, ink = frameInk(raster)) {
  // Feed the frame detector's local paper mask to the same region finder,
  // expressed as black ink on transparent paper. Use it only for geometry.
  const {width,height} = raster, data = new Uint8ClampedArray(ink.length * 4);
  for (let i=0; i<ink.length; i++) if (ink[i]) data[i*4+3] = 255;
  const regions = findRegions({width,height,data}).map(({x,y,w,h}) => ({x,y,w,h}));
  if (!regions.length) return {panels: [], crop: {...wholePage}, detection: 'review',
    warning: 'No ink found. Check this source sheet.'};
  const largest = Math.max(...regions.map(area));
  const minimum = Math.min(.025, largest * .22);
  const main = regions.filter(r => area(r) >= minimum && r.w >= .05 && r.h >= .05);
  const review = crop => ({panels: [crop], crop, detection: 'review',
    warning: 'No clear gutters. Check the crop or mark panels to enable reflow.'});
  if (!main.length || main.length > 40) return review(unionRects(regions));

  const groups = main.map(r => [r]);
  for (const part of regions) {
    if (main.includes(part)) continue;
    let nearest, distance = Infinity;
    for (const [i, box] of main.entries()) {
      const dx = Math.max(box.x - part.x - part.w, part.x - box.x - box.w);
      const dy = Math.max(box.y - part.y - part.h, part.y - box.y - box.h);
      if (dx > 0 && dy > 0) continue;
      const gap = Math.max(dx, dy);
      if (gap < distance && gap < .045) {
        nearest = groups[i];
        distance = gap;
      }
    }
    nearest?.push(part);
  }

  // Never duplicate ink by placing overlapping rectangular crops separately.
  const boxes = groups.map(unionRects);
  for (let i = boxes.length - 1; i >= 0; i--) {
    const a = boxes[i];
    const j = boxes.findIndex(b => b !== a && a.x < b.x + b.w && b.x < a.x + a.w
      && a.y < b.y + b.h && b.y < a.y + a.h);
    if (j < 0) continue;
    boxes[j] = unionRects([a,boxes[j]]);
    boxes.splice(i, 1);
    i = boxes.length;
  }
  const crop = unionRects(boxes);
  if (boxes.length < 2) return review(crop);
  const panels = groupRows(boxes).flat().map(i => boxes[i]);
  return {panels, crop, detection: 'gaps', warning: 'Check the panels found from gaps in the artwork.'};
}
