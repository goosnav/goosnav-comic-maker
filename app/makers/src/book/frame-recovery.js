import {detectInkPanels} from '../comic/detection.mjs';

// Find the long strokes of panels missed by the connected frame pass.
// As in Comic Maker's directional openings, keep horizontal and vertical
// lines separately. A one-pixel wobble or a short pen lift is harmless.
function longStrokes(ink,lines,w,h,vertical) {
  const across=vertical?w:h, length=vertical?h:w;
  const step=vertical?w:1, stride=vertical?1:w;
  const minimum=Math.max(18,Math.round(length*.075));
  let longest=0;
  for(let a=0;a<across;a++){
    let start=-1, end=-1;
    for(let t=0;t<=length;t++) {
      const i=a*stride+t*step;
      if(t<length && (ink[i] || (a>0 && ink[i-stride]) || (a+1<across && ink[i+stride]))){
        if(start<0)start=t;
        end=t;
      } else if(start>=0 && (t===length || t-end>2)) {
        const span=end-start+1;
        if(span>=minimum){
          longest=Math.max(longest,span);
          for(let k=start;k<=end;k++)lines[a*stride+k*step]=1;
        }
        start=-1;
      }
    }
  }
  return longest;
}

function outsideLines(ink,w,h,boxes) {
  const remainder=ink.slice(), lines=new Uint8Array(ink.length);
  for(const {x,y,w:width,h:height} of boxes) {
    for(let row=y;row<y+height;row++)remainder.fill(0,row*w+x,row*w+x+width);
  }
  const horizontal=longStrokes(remainder,lines,w,h,false);
  const vertical=longStrokes(remainder,lines,w,h,true);
  if(!horizontal || !vertical)return null;
  // Crosshairs and the rule beside a page number survive the line mask.
  // Only warn when both directions have the scale of a missing panel.
  return {lines,suspicious:horizontal>=w*.12 && vertical>=h*.12};
}

// The line mask grows each side by one pixel. Trim that extra row/column
// when it reaches into the neighboring crop (common on slanted pen lines).
function fitInGap(box,others){
  let {x,y,w,h}=box;
  for(const b of others){
    if(x>=b.x+b.w || b.x>=x+w || y>=b.y+b.h || b.y>=y+h)continue;
    if(x+w===b.x+1)w--;
    else if(y+h===b.y+1)h--;
    else if(b.x+b.w===x+1){x++; w--;}
    else if(b.y+b.h===y+1){y++; h--;}
    else return null;
  }
  return {x,y,w,h};
}

// The four edges of a solid black area are not evidence of a comic frame.
function hasPaper(ink,w,box){
  const dx=Math.ceil(box.w*.05),dy=Math.ceil(box.h*.05);
  for(let y=box.y+dy;y<box.y+box.h-dy;y++){
    for(let x=box.x+dx;x<box.x+box.w-dx;x++)if(!ink[y*w+x])return true;
  }
  return false;
}

export function findFrames(ink,w,h){
  const detect=(mask,bleed)=>{
    const result=detectInkPanels(mask,w,h,{allowMarginNotes:true,bleed});
    return result.method==='whole image'?[]:result.boxes;
  };
  // Leave a small safety rim on raw contours. Recovered boxes already
  // include the directional mask's expansion. Stop once no more are found.
  const boxes=detect(ink,2);
  let outside=outsideLines(ink,w,h,boxes);
  for(let pass=0;outside && pass<2;pass++){
    const count=boxes.length;
    for(const box of detect(outside.lines,0)){
      const fitted=fitInGap(box,boxes);
      if(fitted)boxes.push(fitted);
    }
    if(count===boxes.length)break;
    outside=outsideLines(ink,w,h,boxes);
  }
  const framed=boxes.filter(b=>hasPaper(ink,w,b));
  // A small label surrounded by much larger drawings is likely a detail.
  const area=framed.reduce((n,box)=>n+box.w*box.h,0);
  if(outside?.suspicious && area<w*h*.1)return {boxes:[],partial:true};
  return {boxes:framed,partial:!!outside?.suspicious || framed.length!==boxes.length};
}
