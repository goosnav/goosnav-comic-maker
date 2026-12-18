// The editable sample uses the complete 6,600 × 5,096 archived scan.
// This rectangle surrounds the apple's ink, including its long feet.
const sheetWidth=6600, sheetHeight=5096;
export const appleSample={
  asset:'apple-source.webp',
  path:'Sample/Scan 02.07.2025 7.webp',
  builtin:'apple-sheet',
  region:{x:3158/sheetWidth,y:2334/sheetHeight,w:1250/sheetWidth,h:2250/sheetHeight},
  edits:{operations:[{type:'bucket',at:[3329/sheetWidth,2635/sheetHeight],color:'#c33025',pattern:'solid'}]},
};

// Earlier projects stored a rotated, tightly cropped apple. Register its
// source-space coordinates to the complete scan when the user edits that source.
function originalPoint([x,y]) {
  const dx=x*1224, dy=y*1908;
  return [(2957.811+1.157421*dx+.010880*dy)/sheetWidth,
    (2351.263-.010999*dx+1.157626*dy)/sheetHeight];
}

function originalRect(r) {
  const points=[[r.x,r.y],[r.x+r.w,r.y],[r.x+r.w,r.y+r.h],[r.x,r.y+r.h]].map(originalPoint);
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  const x=Math.min(...xs), y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}

export function legacyAppleSelection({region,edits}) {
  const full=region.x===0 && region.y===0 && region.w===1 && region.h===1 && !region.polygon && !region.exclude;
  const area=full?{...appleSample.region}:originalRect(region);
  if (region.polygon) area.polygon=region.polygon.map(originalPoint);
  if (region.exclude) area.exclude=region.exclude.map(originalRect);
  const operations=(edits.operations || []).map(op=>op.type==='bucket'?
    {...op,at:originalPoint(op.at)}:
    {...op,points:op.points.map(originalPoint),size:op.size*1908*1.15758/sheetWidth});
  return {region:area,edits:{...edits,operations}};
}
