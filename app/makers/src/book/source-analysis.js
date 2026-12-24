import {sharedPanels} from './shared-frame.js';
import {findFrames} from './frame-recovery.js';
import {analyseGaps,unionRects} from './strip-gaps.js';
import {frameInk} from './frame-ink.js';
import {measurePanelEdges} from './panel-edges.js';
import {groupRows} from '../comic/layout.mjs';
export {unionRects};

const radians = angle=>angle*Math.PI/180;
export function rotatedSize(w,h,angle) {
  const a=radians(angle), c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
  return {width:Math.ceil(w*c+h*s-1e-7),height:Math.ceil(h*c+w*s-1e-7)};
}
const median = seq => { const a=seq.sort((a,b)=>a-b), n=a.length; return n%2?a[n>>1]:(a[n/2-1]+a[n/2])/2; };

function componentMap(raster) {
  const {width:w,height:h}=raster,ink=frameInk(raster);
  const visited=new Uint8Array(ink.length),queue=new Int32Array(ink.length), frames=[];
  for(let seed=0;seed<ink.length;seed++){
    if(!ink[seed]||visited[seed])continue;
    visited[seed]=1;queue[0]=seed;
    let head=0,n=1,left=w,right=0,top=h,bottom=0;
    while(head<n){
      const i=queue[head++],x=i%w,y=Math.floor(i/w);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      for(let yy=Math.max(0,y-1);yy<=Math.min(h-1,y+1);yy++){
        for(let xx=Math.max(0,x-1);xx<=Math.min(w-1,x+1);xx++){
          const q=yy*w+xx;
          if(ink[q]&&!visited[q]){visited[q]=1;queue[n++]=q;}
        }
      }
    }
    const bw=right-left+1,bh=bottom-top+1;
    if(bw*bh<ink.length*.013 || bw<20 || bh<14 || bw/bh<.22 || bw/bh>12)continue;
    const upper=new Int32Array(bw).fill(h),lower=new Int32Array(bw).fill(-1);
    for(let k=0;k<n;k++){
      const p=queue[k],col=(p%w)-left,y=Math.floor(p/w);
      upper[col]=Math.min(upper[col],y);lower[col]=Math.max(lower[col],y);
    }
    const high=fitEdge(upper,bh),low=fitEdge(lower,bh);
    if(!high || !low || Math.abs(high.angle-low.angle)>2 || low.mid-high.mid<bh*.63)continue;
    frames.push({x:left,y:top,w:bw,h:bh,angle:(high.angle+low.angle)/2});
  }
  return {w,h,ink,frames};
}

// Comic Maker's frame-skew method measures the upper and lower envelopes of
// connected frames, throwing away the corners and lettering inside each panel.
function fitEdge(values,height) {
  const start=Math.ceil(values.length*.18), stop=Math.floor(values.length*.82);
  if(stop-start<8)return null;
  const delta=Math.max(4,Math.floor((stop-start)/2)), slopes=[];
  for(let x=start;x+delta<stop;x++)slopes.push((values[x+delta]-values[x])/delta);
  const slope=median(slopes),angle=Math.atan(slope)*180/Math.PI;
  if(Math.abs(angle)>12)return null;
  const offsets=[];
  for(let x=start;x<stop;x++)offsets.push(values[x]-slope*x);
  const b=median(offsets), res=offsets.map(v=>Math.abs(v-b));
  if(median(res)>Math.max(1.8,height*.011))return null;
  // Median pair slopes are quantized on small panels. Refit just the
  // inliers to measure sub-degree tilts across the complete border.
  let xx=0,xy=0,n=0,sx=0,sy=0;
  for(let x=start;x<stop;x++) {
    const y=values[x];
    if(Math.abs(y-(b+x*slope))>Math.max(2.5,height*.014))continue;
    n++; xx+=x*x;xy+=x*y;sx+=x;sy+=y;
  }
  if(n<(stop-start)*.5)return null;
  const fitted=(n*xy-sx*sy)/(n*xx-sx*sx);
  return {angle:Math.atan(fitted)*180/Math.PI,mid:b+slope*values.length/2};
}

// For open frames, align long near-horizontal/vertical ink edges. Votes must
// concentrate into a longer line than the unrotated image before correcting it.
function projectionTilt({w,h,ink}) {
  const horizontal=[],vertical=[];
  for(let y=2;y<h-2;y+=2)for(let x=2;x<w-2;x+=2){
    const i=y*w+x;
    if(!ink[i])continue;
    if(!ink[i-2*w] && (ink[i-1]||ink[i+1]))horizontal.push(x,y);
    if(!ink[i-2] && (ink[i-w]||ink[i+w]))vertical.push(x,y);
  }
  const radius=Math.ceil(Math.hypot(w,h))+3, bins=new Uint32Array(2*radius+1);
  const score=(angle,coords,across)=>{
    bins.fill(0);const slope=Math.tan(radians(angle));
    for(let i=0;i<coords.length;i+=2){
      const x=coords[i],y=coords[i+1];
      bins[radius+Math.round(across?y-x*slope:x+y*slope)]++;
    }
    let result=0;
    for(const v of bins){if(v > (across?w:h)*.05)result+=v*v*v;}
    return result;
  };
  const vote=a=>score(a,horizontal,true)+score(a,vertical,false);
  const flat=vote(0); let best=flat,angle=0;
  for(let a=-12;a<=12;a+=.5){const s=vote(a);if(s>best){best=s;angle=a;}}
  if(best<Math.max(2500,flat*1.25))return 0;
  const coarse=angle;
  for(let i=-4;i<=4;i++){const a=coarse+i*.1,s=vote(a);if(s>best){best=s;angle=a;}}
  return angle;
}
export function estimateCorrection(raster) {
  const info=componentMap(raster);
  const angle=info.frames.length?median(info.frames.map(b=>b.angle)):projectionTilt(info);
  return Math.abs(angle)<.25?0:-Math.round(angle*10)/10;
}

// Graph-paper comic sheets can have a full-height column for rough notes.
// The middle rule ends at that column, so the ordinary full-width shared
// border test sees a single frame. Locate a candidate square grid, then
// require all four frames before offering the column as a fifth selection.
function gridWithSideColumn(ink,{width,data},box) {
  const {x,y,w,h}=box;
  if(w<120 || w<h*1.15 || w>h*1.8)return;
  const peak=(origin,step,stride,length,from,to,minimum)=>{
    let best,score=minimum*length;
    for(let i=Math.floor(from);i<to;i++) {
      let count=0;
      for(let j=0,p=origin+i*step;j<length;j++,p+=stride)count+=ink[p];
      if(count>score){score=count;best=i;}
    }
    return best;
  };
  const origin=y*width+x;
  const divider=peak(origin,1,width,h,w*.60,w*.73,.32);
  if(divider==null || peak(origin,1,width,h,w*.94,w,.3)==null)return;
  const top=peak(origin,width,1,divider,0,h*.18,.7);
  const bottom=peak(origin,width,1,divider,h*.82,h,.7);
  if(top==null || bottom==null || Math.abs(bottom-top-divider)>divider*.10)return;
  const pad=Math.max(2,Math.ceil(w*.005));
  const first=Math.max(0,top-2*pad),last=Math.min(h,bottom+2*pad+1);
  const grid={x,y:y+first,w:divider+pad+1,h:last-first};
  const frames=sharedPanels(ink,width,grid);
  if(frames.length!==4 || frames.some(b=>Math.abs(b.w-b.h)>b.w*.14 ||
    !measurePanelEdges(ink,width,b)))return;
  // An uninterrupted center rule means the last column is two panels.
  const middle=frames[2].y-y;
  if(peak(origin+divider,width,1,w-divider,middle-pad,middle+2*pad,.4)!=null)return;
  // A notebook edge or punched margin can join the frame. Keep the old
  // selection if tightening it would cut through lettering or other art.
  let dark=0;
  for(let row=0;row<h;row++) {
    if(row>=first && row<last)continue;
    for(let col=pad*3;col<w-pad*3;col++) {
      const i=origin+row*width+col;
      if(ink[i] && Math.min(data[4*i],data[4*i+1],data[4*i+2])<130 && ++dark>w*.05)return;
    }
  }
  return [...frames,{x:x+divider-pad,y:grid.y,w:w-divider+pad,h:grid.h}];
}

export function analyseStraightSheet(raster) {
  const {width:w,height:h}=raster,ink=frameInk(raster);
  const result=findFrames(ink,w,h);
  if(!result.boxes.length)return analyseGaps(raster,ink);
  const boxes=result.boxes.flatMap(box=>sharedPanels(ink,w,box));
  if(boxes.length>40)return analyseGaps(raster,ink);
  const grid=boxes.length===1 && gridWithSideColumn(ink,raster,boxes[0]);
  const ordered=grid || groupRows(boxes).flat().map(i=>boxes[i]);
  const panels=ordered.map(b=>({x:b.x/w,y:b.y/h,w:b.w/w,h:b.h/h}));
  if(grid)panels[4].sideColumn=true;
  const warning=grid?'Panel 5 contains the right column. Check it for notes before printing.':
    result.partial?'Check for missed panels. Some long outlines remain outside the selection.':'';
  return {panels,crop:unionRects(panels),warning,detection:warning?'review':'frames'};
}

// A saved or manually adjusted crop has its own geometry. Measure it in
// place so reconnecting a project never replaces a hand-picked selection.
export function measureSelectedEdges(raster,panels) {
  const {width:w,height:h}=raster,ink=frameInk(raster);
  return panels.map(crop=>{
    if(crop.edges!==undefined)return crop;
    const x=Math.round(crop.x*w),y=Math.round(crop.y*h);
    const box={x,y,w:Math.round((crop.x+crop.w)*w)-x,h:Math.round((crop.y+crop.h)*h)-y};
    return {...crop,edges:measurePanelEdges(ink,w,box)??null};
  });
}
