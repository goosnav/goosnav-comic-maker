function median(values) {
  values.sort((a,b)=>a-b);
  const mid=values.length>>1;
  return values.length%2 ? values[mid] : (values[mid-1]+values[mid])/2;
}

// Sample inward across the middle of an edge. A corner or a balloon touching
// the border can produce a long black run. Its start still locates the edge,
// but the run must not set the estimated line width.
function side(ink,origin,along,inward,length,depth) {
  const trim=Math.ceil(length*.12), span=length-2*trim;
  const count=Math.min(61,span);
  const reach=Math.min(Math.floor(depth/4),Math.max(4,Math.ceil(depth*.10)));
  const cap=Math.min(Math.floor(depth/4),Math.max(4,Math.ceil(Math.min(length,depth)*.08)));
  const rays=[];
  for(let i=0;i<count;i++) {
    const p=origin+(trim+Math.floor((i+.5)*span/count))*along;
    let inset=0;
    while(inset<=reach && !ink[p+inset*inward])inset++;
    if(inset>reach)continue;
    let width=1;
    while(width<=cap && ink[p+(inset+width)*inward])width++;
    rays.push({inset,width});
  }
  if(rays.length<count*.65)return;
  const center=median(rays.map(r=>r.inset));
  const tolerance=Math.max(2,Math.ceil(depth*.03));
  const aligned=rays.filter(r=>Math.abs(r.inset-center)<=tolerance);
  const widths=aligned.filter(r=>r.width<=cap).map(r=>r.width);
  if(aligned.length<count*.65 || widths.length<count*.35)return;
  return {inset:median(aligned.map(r=>r.inset)),width:median(widths)};
}

// Fractions of the crop's long side survive preview downsampling and changes
// to print scale. Both arrays run clockwise from the top.
export function measurePanelEdges(ink,sheetWidth,box) {
  const {x,y,w,h}=box ?? {};
  if(!ink?.length || ![sheetWidth,x,y,w,h].every(Number.isInteger) || sheetWidth<1 ||
    ink.length%sheetWidth || x<0 || y<0 || Math.min(w,h)<12 ||
    x+w>sheetWidth || y+h>ink.length/sheetWidth)return;
  const start=y*sheetWidth+x, size=Math.max(w,h);
  const sides=[
    side(ink,start,1,sheetWidth,w,h),
    side(ink,start+w-1,sheetWidth,-1,h,w),
    side(ink,start+(h-1)*sheetWidth,1,-sheetWidth,w,h),
    side(ink,start,sheetWidth,1,h,w),
  ];
  if(sides.some(s=>!s))return;
  return {insets:sides.map(s=>s.inset/size),widths:sides.map(s=>s.width/size)};
}
