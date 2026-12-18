// Measure one already-cropped panel, at the resolution used to render it.
// All offsets below are in pixels. The four edges run left-to-right or
// top-to-bottom, with "inward" pointing from the paper toward the drawing.
function light(data,p) {
  const i=4*p;
  return 255-(255-(data[i]*.299+data[i+1]*.587+data[i+2]*.114))*data[i+3]/255;
}
const median=values=>values.sort((a,b)=>a-b)[values.length>>1];

function trace(data,origin,along,inward,length,cross) {
  // Only the outer rim is eligible. Estimate paper locally so a pencil line
  // on aged paper and a black line on white can both be measured.
  const rim=Math.min(Math.floor(cross/4),Math.max(6,Math.ceil(cross*.14)));
  const samples=[];
  for(let a=0;a<length;a+=Math.ceil(length/64)){
    for(let d=0;d<rim*2;d+=Math.ceil(rim/12)){
      const p=origin+a*along+d*inward;
      samples.push({p,shade:light(data,p)});
    }
  }
  const {shade:paper,p}=samples.sort((a,b)=>a.shade-b.shade)[Math.floor(samples.length*.9)];
  const stock=data.slice(p*4,p*4+4);
  const rays=[];
  for(let a=0;a<length;a++){
    const base=origin+a*along;
    let d=0;
    while(d<rim && light(data,base+d*inward)>paper-18)d++;
    if(d===rim){rays.push(null);continue;}
    const edge=d;
    let end=d,shade=paper,ink;
    while(end<d+rim){
      const p=base+end*inward,v=light(data,p);
      if(v>paper-18)break;
      if(v<shade){shade=v;ink=p;}
      end++;
    }
    // Measure at half contrast. The gray fringe of an antialiased black
    // stroke is not an extra full pixel on each edge.
    const halfway=(shade+paper)/2;
    while(light(data,base+d*inward)>halfway)d++;
    while(light(data,base+(end-1)*inward)>halfway)end--;
    rays.push({edge,d,width:end-d,ink});
  }

  // A valid side has a consistent exterior contour across its middle,
  // even where a balloon or part of the drawing meets the border.
  const inset=Math.ceil(length*.16),middle=rays.slice(inset,-inset);
  const center=median(middle.filter(Boolean).map(r=>r.d));
  const tolerance=Math.max(2,Math.ceil(cross*.035));
  const aligned=ray=>ray && Math.abs(ray.d-center)<=tolerance;
  const supported=middle.filter(aligned);
  const strokes=supported.filter(r=>r.width<rim);
  if(supported.length<middle.length*.84 || strokes.length<middle.length*.45)return null;
  const width=median(strokes.map(r=>r.width));
  const first=rays.findIndex(aligned),last=rays.findLastIndex(aligned);
  if(first>inset || last<length-1-inset)return null;
  // A consistent tone for the added ink avoids striping on grainy scans.
  const ink=medianTone(data,strokes);
  return {origin,along,inward,length,rays,width,first,last,aligned,rim,paper,stock,ink,center};
}

function medianTone(data,rays) {
  const strokes=rays.map(r=>r.ink);
  return strokes.sort((a,b)=>light(data,a)-light(data,b))[strokes.length>>1];
}

// Use the neighboring contour to reject scanner specks, bridge short paper
// gaps in the added stroke and disambiguate artwork touching the border.
// Retain the observed stroke as well. Inferred points can extend a border
// but are never permission to remove any pixels.
function stabilize(side) {
  const {rays,length,width,aligned,rim,ink}=side;
  const step=Math.max(1,Math.round(length*.004));
  const samples=[];
  for(let a=0;a<length;a++){
    const local=[];
    for(let i=-5;i<=5;i++){
      const r=rays[a+i*step];
      if(aligned(r))local.push(r);
    }
    if(local.length<3 && !aligned(rays[a])){samples.push(null);continue;}
    const d=median(local.map(r=>r.d));
    const r=rays[a];
    const consistent=aligned(r) && Math.abs(r.d-d)<=Math.max(2,step);
    const usual=median(local.map(r=>r.width));
    const junction=usual>=rim || (usual>width*2 &&
      local.filter(s=>Math.abs(s.width-usual)<=1).length<local.length*.45);
    const measured=junction?width:usual;
    samples.push({d:consistent?r.d:d,width:measured,ink,observed:consistent?r:null});
  }
  side.rays=samples;
}

// Locate a corner from both approaching contours. The ink often runs a
// few pixels past the crossing, so its extreme tip is not a safe join.
function join(h,v,right,bottom) {
  let x=right?h.length-1-v.center:v.center,y=bottom?v.length-1-h.center:h.center;
  for(let pass=0;pass<2;pass++){
    const row=h.rays[x],col=v.rays[y];
    if(!row || !col)return;
    x=right?h.length-1-col.d:col.d;
    y=bottom?v.length-1-row.d:row.d;
  }
  const row=h.rays[x],col=v.rays[y];
  if(!row || !col)return;
  h[right?'last':'first']=x;
  v[bottom?'last':'first']=y;
  row.d=bottom?v.length-1-y:y;
  col.d=right?h.length-1-x:x;
  return {h,v,x,y};
}

// Keep the original ink color. Blend the final fraction of a pixel on the
// paper side only, without lightening an existing mark.
function extend(data,p,ink,coverage,paper) {
  if(coverage<=0 || light(data,p)<=light(data,ink)*coverage+paper*(1-coverage)+.5)return 0;
  const i=p*4,k=ink*4;
  for(let c=0;c<3;c++)data[i+c]=data[k+c]*coverage+paper*(1-coverage);
  data[i+3]=data[k+3]*coverage+255*(1-coverage);
  return 1;
}

function growSide(data,side,target,padding) {
  const {origin,along,inward,rays,first,last,paper,trimStart=0,trimEnd=0}=side;
  let changed=0;
  for(let a=first;a<=last;a++){
    const r=rays[a];
    if(!r)continue;
    // When the adjoining side is getting narrower, stop the new ink at
    // its new outer edge instead of leaving a projecting tab.
    const coverage=Math.min(1,a-first+1-trimStart,last-a+1-trimEnd);
    if(coverage<=0)continue;
    r.extra=Math.min(r.d+padding,Math.max(0,target-r.width));
    const p=origin+a*along+r.d*inward;
    for(let n=0;n<r.extra;n++){
      changed+=extend(data,p-(n+1)*inward,r.ink,coverage*Math.min(1,r.extra-n),paper);
    }
  }
  return changed;
}

function growCorner(data,{h,v,x,y}) {
  const row=h.rays[x],col=v.rays[y];
  if(!row.extra || !col.extra)return 0;
  const p=h.origin+x*h.along+row.d*h.inward;
  let changed=0;
  for(let dy=0;dy<row.extra;dy++)for(let dx=0;dx<col.extra;dx++){
    const coverage=Math.min(1,col.extra-dx)*Math.min(1,row.extra-dy);
    changed+=extend(data,p-(dy+1)*h.inward-(dx+1)*v.inward,row.ink,coverage,h.paper);
  }
  return changed;
}

// A black sky or a banner can touch more than half a border. Look for
// independent stretches of exposed outline near the ends as well as the
// middle, rejecting isolated pinholes in a heavier pen line.
function exposedWidth(side,sides) {
  const {width,length,rays,aligned}=side;
  const span=Math.max(3,Math.ceil(length*.02));
  const peers=sides.filter(s=>s!==side);
  const agree=peers.every(s=>s.width===width-1);
  let run=0,widest=0,exposed=width;
  for(const r of rays){
    if(!aligned(r) || r.width>width-(agree?1:2)){
      run=0;widest=0;continue;
    }
    widest=Math.max(widest,r.width);
    if(++run>=span)exposed=Math.min(exposed,widest);
  }
  return exposed;
}

function planTrim(sides,corners,target) {
  for(const side of sides){
    // Without an exposed section a single exceptionally thick side may
    // actually be a solid fill. Don't remove pixels past its neighbors'
    // common depth. Opposing wide strokes still corroborate one another.
    const others=sides.filter(s=>s!==side).map(s=>s.width);
    const largest=Math.max(...others);
    const limit=side.width>=largest*1.5 && side.width>=largest+2?median(others):side.width;
    for(const r of side.rays){
      const raw=r?.observed;
      if(!raw || raw.d-raw.edge>1 || Math.abs(raw.d-r.d)>1)continue;
      // A ray may hit a letter, a balloon or a perpendicular line after
      // the frame. Cap removal by both the observed stroke and the side's
      // typical thickness, even when a slanted border meets the drawing.
      const safe=Math.min(raw.width,r.width,limit);
      r.trim=Math.max(0,safe-target);
    }
  }
  for(const corner of corners){
    if(!corner)continue;
    const {h,v,x,y}=corner;
    h[x===h.first?'trimStart':'trimEnd']=v.rays[y].trim||0;
    v[y===v.first?'trimStart':'trimEnd']=h.rays[x].trim||0;
  }
}

function trimSide(data,side,partial) {
  const {origin,along,inward,rays,first,last,paper,stock}=side;
  let changed=0;
  for(let a=first;a<=last;a++){
    const r=rays[a];
    if(!r?.trim)continue;
    const end=r.observed.d+r.trim;
    for(let d=r.observed.edge;d<end;d++){
      const p=origin+a*along+d*inward;
      if(light(data,p)>=paper-.5)continue;
      const fraction=Math.min(1,end-d);
      const i=p*4;
      for(let c=0;c<4;c++)data[i+c]+=fraction*(stock[c]-data[i+c]);
      // At fractional corners both axes blend the same pixel. Count it once.
      if(!partial.has(p))changed++;
      if(fraction<1)partial.add(p);
    }
  }
  return changed;
}

// The caller can supply ceil(targetPx) white pixels on all sides to allow
// outward growth of a tightly clipped frame. Never change the raster size.
export function normalizeFrame(raster,targetPx,paddingPx=0,{thin=false,measureOnly=false}={}) {
  const {data,width,height}=raster;
  const w=width-2*paddingPx,h=height-2*paddingPx;
  const skipped={matched:false,changed:0,pixelsAdded:0,pixelsRemoved:0,widths:[]};
  if((!measureOnly && (!Number.isFinite(targetPx) || targetPx<=0)) || !Number.isInteger(paddingPx) ||
    paddingPx<0 || Math.min(w,h)<12)return skipped;
  const start=paddingPx*(width+1);
  const top=trace(data,start,1,width,w,h);
  const right=trace(data,start+w-1,width,-1,h,w);
  const bottom=trace(data,start+(h-1)*width,1,-width,w,h);
  const left=trace(data,start,width,1,h,w);
  const sides=[top,right,bottom,left];
  if(!sides.every(Boolean))return skipped;
  if(thin || measureOnly){
    const exposed=sides.map(side=>exposedWidth(side,sides));
    sides.forEach((side,i)=>{side.width=exposed[i];});
  }
  for(const side of sides)stabilize(side);
  const corners=[join(top,left,false,false),join(top,right,true,false),
    join(bottom,left,false,true),join(bottom,right,true,true)];
  if(corners.filter(Boolean).length<3)return skipped;
  const widths=sides.map(s=>s.width);
  if(measureOnly)return {...skipped,matched:true,widths};
  if(thin)planTrim(sides,corners,targetPx);
  let pixelsAdded=0,pixelsRemoved=0;
  for(const side of sides)pixelsAdded+=growSide(data,side,targetPx,paddingPx);
  for(const corner of corners)if(corner)pixelsAdded+=growCorner(data,corner);
  // Finish sampling the original ink before replacing any of it with paper.
  if(thin){
    const partial=new Set();
    for(const side of sides)pixelsRemoved+=trimSide(data,side,partial);
  }
  return {matched:true,changed:pixelsAdded+pixelsRemoved,pixelsAdded,pixelsRemoved,widths};
}
