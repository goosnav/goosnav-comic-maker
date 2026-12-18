// Selection handles use screen distances so a crop stays usable on small previews.
export function corners({x,y,w,h}) {
  return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
}

export function handleAt(region, point, width, height, reach) {
  let selected=-1, best=reach;
  corners(region).forEach(([x,y],i)=>{
    const distance=Math.hypot((x-point[0])*width,(y-point[1])*height);
    if (distance<=best) {selected=i;best=distance;}
  });
  return selected;
}

export function contains(r,[x,y]) {
  return x>=r.x && y>=r.y && x<=r.x+r.w && y<=r.y+r.h;
}

const center=r=>[r.x+r.w/2,r.y+r.h/2];
export function sameBox(a,b) {
  return !a.polygon && !b.polygon && ["x","y","w","h"].every(k=>Math.abs(a[k]-b[k])<1e-6);
}

// A rough crop may catch a sliver of a larger neighbor. Prefer a whole
// drawing near the center of the box over an island at its edge.
export function closestDrawing(area,proposals) {
  const [cx,cy]=center(area);
  let match, best=-Infinity;
  for(const r of proposals) {
    const [x,y]=center(r), distance=Math.hypot((x-cx)/area.w,(y-cy)/area.h);
    const score=Math.sqrt(r.w*r.h)/(1+6*distance)*(contains(r,[cx,cy])?2:1);
    if(score>best){match=r;best=score;}
  }
  return match;
}

export function matchingFrame(area,frames) {
  const candidates=frames.filter(({outer})=>contains(outer,center(area)) || contains(area,center(outer)));
  return candidates.length===1?candidates[0]:null;
}

const clamp=(n,low,high)=>Math.max(low,Math.min(n,high));

export function dragRegion(region, start, end, mode, imageWidth, imageHeight) {
  let {x,y,w,h}=region;
  const dx=end[0]-start[0], dy=end[1]-start[1];
  if (mode==='move') {
    x=clamp(x+dx,0,1-w);
    y=clamp(y+dy,0,1-h);
  } else {
    let right=x+w, bottom=y+h;
    const minWidth=Math.min(w,2/imageWidth),minHeight=Math.min(h,2/imageHeight);
    if (mode===0 || mode===3) x=clamp(x+dx,0,right-minWidth);
    else right=clamp(right+dx,x+minWidth,1);
    if (mode===0 || mode===1) y=clamp(y+dy,0,bottom-minHeight);
    else bottom=clamp(bottom+dy,y+minHeight,1);
    w=right-x; h=bottom-y;
  }
  const next={...region,x,y,w,h};
  if (region.polygon) {
    next.polygon=region.polygon.map(([px,py])=>[
      clamp(x+(px-region.x)*w/region.w,0,1), clamp(y+(py-region.y)*h/region.h,0,1)
    ]);
  }
  return next;
}
