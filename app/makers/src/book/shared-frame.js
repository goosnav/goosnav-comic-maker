// Two neighboring frames sometimes share a stroke, or a stray pen stroke
// bridges the white gutter. Treat these separately: the first needs the ink
// in both crops, the second needs a clean cut between the two outlines.
function projection(ink,w,b,vertical) {
  const length=vertical?b.w:b.h, across=vertical?b.h:b.w;
  const dark=vertical
    ? (axis,t)=>ink[(b.y+t)*w+b.x+axis]
    : (axis,t)=>ink[(b.y+axis)*w+b.x+t];
  const counts=new Int32Array(length);
  for(let a=0;a<length;a++)for(let t=0;t<across;t++)counts[a]+=dark(a,t);
  return {length,across,dark,counts};
}

// Zine Maker's narrow gutter rule. Require strong parallel rails and actual
// paper all the way through both ends so white areas within a scene stay put.
function gutter({length,across,dark,counts}) {
  if(Math.min(length,across)<24)return;
  const inset=Math.max(2,Math.round(across*.05));
  const reach=Math.max(4,Math.round(across*.055));
  const minimum=Math.max(across*.22,length*.12);
  let start=-1;
  for(let a=0;a<=length;a++){
    let clear=a<length && counts[a]<across*.025;
    for(let t=0;clear && t<inset;t++)if(dark(a,t)||dark(a,across-1-t))clear=false;
    if(clear){if(start<0)start=a;continue;}
    if(start<0)continue;
    if(a-start>=2 && Math.min(start,length-a)>=minimum &&
      Math.max(...counts.subarray(Math.max(0,start-reach),start))>=across*.84 &&
      Math.max(...counts.subarray(a,a+reach))>=across*.84)return Math.floor((start+a)/2);
    start=-1;
  }
}

// Follow Comic Maker's shared-border grid detector. Wide areas of dark
// lettering don't constitute borders, but needn't veto other real dividers.
function rails({length,across,dark,counts}) {
  const result=[];
  let start=-1;
  for(let a=0;a<=length;a++){
    if(a<length && counts[a]>=across*.34){if(start<0)start=a;continue;}
    if(start<0)continue;
    const end=a-1;
    if(end-start+1<=Math.max(7,length*.026)){
      let continuous=0;
      for(let t=0;t<across;t++){
        for(let pos=Math.max(0,start-1);pos<=Math.min(length-1,end+1);pos++)if(dark(pos,t)){continuous++;break;}
      }
      if(continuous>=across*.92)result.push({start,end});
    }
    start=-1;
  }
  if(result.length<2 || result.length>5 || result[0].start>length*.06 || result.at(-1).end<length*.94)return null;
  for(let i=1;i<result.length;i++)if(result[i].start-result[i-1].end<length*.16)return null;
  return result;
}

export function sharedPanels(ink,width,box) {
  const horizontal=projection(ink,width,box,true),vertical=projection(ink,width,box,false);
  const xcut=gutter(horizontal),ycut=gutter(vertical);
  if(xcut || ycut){
    const parts=xcut ? [{...box,w:xcut},{...box,x:box.x+xcut,w:box.w-xcut}]
      : [{...box,h:ycut},{...box,y:box.y+ycut,h:box.h-ycut}];
    return parts.flatMap(part=>sharedPanels(ink,width,part));
  }
  const xs=rails(horizontal),ys=rails(vertical);
  if(!xs || !ys || (xs.length===2 && ys.length===2))return [box];
  if((xs.length===2 && box.h<box.w*1.5) || (ys.length===2 && box.w<box.h*1.5))return [box];
  const boxes=[];
  for(let y=0;y<ys.length-1;y++)for(let x=0;x<xs.length-1;x++){
    const left=x===0?0:xs[x].start,right=x===xs.length-2?box.w:xs[x+1].end+1;
    const top=y===0?0:ys[y].start,bottom=y===ys.length-2?box.h:ys[y+1].end+1;
    boxes.push({x:box.x+left,y:box.y+top,w:right-left,h:bottom-top});
  }
  return boxes;
}
