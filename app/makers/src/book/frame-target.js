// Point widths on the printed page, independent of the scan's resolution.
export const MIN_FRAME_PT=0.1, MAX_FRAME_PT=6;

function median(sorted) {
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}

// Each complete frame gets one vote. A dark corner or a single side shared
// with another panel should not dominate the book's typical pen width.
export function summarizeFrames(samples, method) {
  if (method!=='median' && method!=='mean') throw Error('Choose median or mean for frame measurements.');
  const widths=[];
  for (const sides of samples) {
    if (!Array.isArray(sides) || sides.length!==4) continue;
    const values=[...sides];
    if (values.every(v=>Number.isFinite(v) && v>0)) widths.push(median(values.sort((a,b)=>a-b)));
  }
  const count=widths.length;
  if (!count) return {count,raw:null,target:null};
  // Also sort for the mean so reshuffling a book cannot change rounding.
  widths.sort((a,b)=>a-b);
  const raw=method==='median' ? median(widths) : widths.reduce((sum,width)=>sum+width,0)/count;
  return {count,raw,target:Math.min(MAX_FRAME_PT,Math.max(MIN_FRAME_PT,raw))};
}
