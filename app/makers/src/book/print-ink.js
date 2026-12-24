// Native-size print cleanup. Like Comic Maker, separate broad changes in
// paper brightness from the narrower pencil strokes. Use continuous coverage
// at the edges so angled strokes and small lettering stay smooth.
const gray = (r,g,b) => (77*r + 150*g + 29*b + 128) >> 8;
const chroma = (r,g,b) => Math.max(r,g,b) - Math.min(r,g,b);

function percentile(histogram,count,share,start=0) {
  let rank = count*share;
  for (let i=start; i<256; i++) {
    rank -= histogram[i];
    if (rank<0) return i;
  }
  return 255;
}

// Bounded sampling, even for full 600 dpi scans. Pale, neutral stock is
// measured independently in each tile. Dark fills and fully transparent
// pixels cannot bias the paper estimate.
function measure({width,height,data},monochrome) {
  const step = Math.max(12,Math.ceil(Math.max(width,height)/96));
  const cols = Math.ceil(width/step), rows = Math.ceil(height/step);
  const stride = Math.max(1,Math.floor(step/16));
  const paper = new Uint8Array(cols*rows);
  const page = new Uint32Array(256), tile = new Uint32Array(256), ink = new Uint32Array(256);
  let lights = 0, strokes = 0;
  for (let row=0; row<rows; row++) for (let col=0; col<cols; col++) {
    tile.fill(0);
    let count = 0;
    const endX = Math.min(width,(col+1)*step), endY = Math.min(height,(row+1)*step);
    for (let y=row*step; y<endY; y+=stride) for (let x=col*step; x<endX; x+=stride) {
      const i = (y*width+x)*4, r = data[i], g = data[i+1], b = data[i+2];
      if (data[i+3]<224 || (!monochrome && chroma(r,g,b)>20)) continue;
      const value = gray(r,g,b);
      tile[value]++;
      if (value>=170) { count++; page[value]++; lights++; }
    }
    if (!count) continue;
    const level = percentile(tile,count,.83,170);
    paper[row*cols+col] = level;
    // Do not let solid black panel borders set the exposure for pale writing.
    for (let v=36; v<level-20; v++) {
      const darkness = Math.round((level-v)*255/level);
      ink[darkness] += tile[v];
      strokes += tile[v];
    }
  }
  const white = percentile(page,lights,.75);
  for (let i=0; i<paper.length; i++) paper[i] = Math.max(white-25,paper[i] || white);
  const black = Math.max(55,Math.min(170,percentile(ink,strokes,.72)));
  return {step,cols,rows,paper,black};
}

export function processPrintInk(raster,{transparentPaper=false,monochrome=false}={}) {
  const {width,height,data} = raster;
  const {step,cols,rows,paper,black} = measure(raster,monochrome);
  const line = new Float32Array(cols);
  // Three scanlines hold the horizontal pass of a separable 3x3 Gaussian.
  // Read the next untouched row before writing over the current one.
  function blurRow(y,row) {
    let i = y*width*4;
    let center = 0, left = 0;
    for (let x=0; x<width; x++,i+=4) {
      const value = gray(data[i],data[i+1],data[i+2]);
      const right = 255 - (255-value)*data[i+3]/255;
      if (x===0) left = right;
      else { row[x-1] = (left + center*2 + right)*.25; left = center; }
      center = right;
    }
    row[width-1] = (left + center*3)*.25;
  }
  let above = new Float32Array(width), current = new Float32Array(width), below = new Float32Array(width);
  blurRow(0,current);
  above.set(current);
  for (let y=0; y<height; y++) {
    if (y+1<height) blurRow(y+1,below);
    else below.set(current);
    const gy = Math.max(0,(y+.5)/step-.5), top = Math.floor(gy), bottom = Math.min(rows-1,top+1);
    for (let x=0; x<cols; x++) {
      const a = paper[top*cols+x], b = paper[bottom*cols+x];
      line[x] = a + (b-a)*(gy-top);
    }
    for (let x=0,i=y*width*4; x<width; x++,i+=4) {
      const r = data[i], g = data[i+1], b = data[i+2], alpha = data[i+3];
      if (!alpha || (!monochrome && chroma(r,g,b)>20)) continue;
      const gx = Math.max(0,(x+.5)/step-.5), col = Math.floor(gx);
      const white = line[col] + (line[Math.min(cols-1,col+1)]-line[col])*(gx-col);
      const value = gray(r,g,b);
      const blurred = (above[x]+2*current[x]+below[x])*.25;
      const detail = blurred-value;
      const sharpen = Math.sign(detail)*Math.max(0,Math.abs(detail)-3)*.85;
      const darkness = (white-value+sharpen)*255/white;
      const t = Math.max(0,Math.min(1,(darkness-9)/(black-9)));
      const coverage = Math.round(255*t*t*(3-2*t));
      const level = transparentPaper ? 0 : 255-coverage;
      data[i] = data[i+1] = data[i+2] = level;
      if (transparentPaper) data[i+3] = Math.round(alpha*coverage/255);
    }
    const spare = above;
    above = current; current = below; below = spare;
  }
  return raster;
}
