// Capture the connected region on the undithered, isolated layer. A deck
// stores runs of selected cells, never a screenshot or a second flood seed.
// The same region therefore follows the subject through a transform and
// cannot leak into another shape when the print resolution changes.
const maxEdge=2000;

export function validFill({width,height,runs,under}) {
  if(!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 ||
    width>maxEdge || height>maxEdge || typeof under!=='boolean' ||
    !Array.isArray(runs) || !runs.length || runs.length%2 || runs.length>width*height+1)return false;
  let last=-1;
  for(let i=0;i<runs.length;i+=2) {
    const start=runs[i],length=runs[i+1];
    if(!Number.isInteger(start) || !Number.isInteger(length) || length<1 || start<=last ||
      start+length>width*height)return false;
    last=start+length;
  }
  return true;
}

export function captureFill({width,height,data},point,color,{tolerance=24,closeGaps=false}={}) {
  const x=Math.min(width-1,Math.floor(point[0]*width)),y=Math.min(height-1,Math.floor(point[1]*height));
  const seed=y*width+x,at=seed*4,alpha=data[at+3];
  if(alpha===255 && [0,1,2].every(c=>parseInt(color.slice(c*2+1,c*2+3),16)===data[at+c]))return null;
  const count=width*height,match=new Uint8Array(count),mask=new Uint8Array(count);
  const limit=Math.max(0,Math.min(100,tolerance)),under=alpha<=limit;
  for(let i=0;i<count;i++) {
    const p=i*4;
    // Fully transparent samples may retain arbitrary hidden RGB values.
    if(under)match[i]=Number(data[p+3]<=limit);
    else if(Math.abs(data[p+3]-alpha)<=limit && Math.abs(data[p]-data[at])<=limit &&
      Math.abs(data[p+1]-data[at+1])<=limit && Math.abs(data[p+2]-data[at+2])<=limit)match[i]=1;
  }

  // Reserve a cell beside the outlines during the search, then restore that
  // fringe afterwards. A tiny break in a pen stroke needn't flood the sheet.
  const open=i=>match[i] && (!closeGaps || ((i%width===0 || match[i-1]) &&
    (i%width===width-1 || match[i+1]) && (i<width || match[i-width]) && (i>=count-width || match[i+width])));
  if(!open(seed))return null;
  const queue=new Int32Array(count);
  let head=0,tail=0;
  function visit(i) {
    if(!mask[i] && open(i)){mask[i]=1;queue[tail++]=i;}
  }
  visit(seed);
  while(head<tail) {
    const i=queue[head++];
    if(i%width)visit(i-1);
    if(i%width!==width-1)visit(i+1);
    if(i>=width)visit(i-width);
    if(i<count-width)visit(i+width);
  }
  if(closeGaps || under) {
    // On transparent paper extend behind antialiased pen pixels only.
    // Opaque outlines and disconnected transparent holes stay untouched.
    function fringe(p) {
      const a=data[p*4+3];
      if((closeGaps && match[p]) || (under && a>limit && a<255))mask[p]=1;
    }
    for(let j=0;j<tail;j++) {
      const i=queue[j];
      if(i%width)fringe(i-1);
      if(i%width!==width-1)fringe(i+1);
      if(i>=width)fringe(i-width);
      if(i<count-width)fringe(i+width);
    }
  }
  const runs=[];
  for(let i=0;i<count;) {
    if(!mask[i]){i++;continue;}
    const start=i;
    while(mask[i])i++;
    runs.push(start,i-start);
  }
  return {mode:'fill',color,width,height,runs,under};
}

export function drawFill(ctx,fill,w,h) {
  const {width,height,runs,under,color}=fill;
  // A single path keeps adjacent scanlines seamless even after rotation.
  // Fuse complete rows so a whole-field fill is just one rectangle.
  ctx.save();
  ctx.globalCompositeOperation=under?'destination-over':'source-over';
  ctx.fillStyle=color;
  ctx.scale(w/width,h/height);
  ctx.beginPath();
  for(let i=0;i<runs.length;i+=2) {
    let start=runs[i],remaining=runs[i+1];
    while(remaining>0) {
      const x=start%width,y=Math.floor(start/width);
      const rows=!x?Math.floor(remaining/width):0;
      const n=rows?rows*width:Math.min(width-x,remaining);
      ctx.rect(x,y,rows?width:n,rows||1);
      start+=n;remaining-=n;
    }
  }
  ctx.fill();ctx.restore();
}
