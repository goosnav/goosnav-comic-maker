import {drawFill,validFill} from './surface-fill.js';

// Ink points are relative to the full sheet. Pen widths use its shorter edge.
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;

export function validateSurfaceInk(strokes, {allowErase=false,allowFill=false}={}) {
  if (!Array.isArray(strokes) || strokes.some(stroke => {
    if(!stroke || typeof stroke.color !== 'string' || !/^#[a-f\d]{6}$/i.test(stroke.color))return true;
    if(stroke.mode==='fill')return !allowFill || !validFill(stroke);
    return (stroke.mode !== undefined && !(allowErase && stroke.mode === 'erase')) ||
      !unit(stroke.size) || !stroke.size || !Array.isArray(stroke.points) || !stroke.points.length ||
      stroke.points.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(unit));
  })) throw Error('Invalid paint strokes.');
  return strokes;
}

export function drawSurfaceInk(ctx, strokes, width, height) {
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const stroke of strokes) {
    if(stroke.mode==='fill'){drawFill(ctx,stroke,width,height);continue;}
    const {color, size, points, mode}=stroke;
    ctx.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = size * Math.min(width, height);
    const [x, y] = points[0];
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(x * width, y * height, ctx.lineWidth / 2, 0, 2 * Math.PI);
      ctx.fill();
    } else {
      ctx.moveTo(x * width, y * height);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0] * width, points[i][1] * height);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Clip the centerline against the round eraser. Unaffected strokes retain their
// references so a history step stores only the changed pieces, even on a long page.
export function eraseSurfaceInk(strokes, center, size, width, height) {
  const result = [];
  let changed = false;
  for (const stroke of strokes) {
    const radius = (size + stroke.size) * Math.min(width, height) / 2;
    const radius2 = radius * radius;
    const local = ([x, y]) => [(x - center[0]) * width, (y - center[1]) * height];
    const {points} = stroke;
    if (points.length === 1) {
      const [dx, dy] = local(points[0]);
      if (dx * dx + dy * dy <= radius2) changed = true;
      else result.push(stroke);
      continue;
    }
    const pieces = [];
    let path = [], clipped = false;
    for (let i = 1; i < points.length; i++) {
      const a = points[i-1], b = points[i];
      const [x,y] = local(a), dx = (b[0]-a[0])*width, dy = (b[1]-a[1])*height;
      const length2 = dx*dx+dy*dy, projection = x*dx+y*dy;
      const disc = projection*projection-length2*(x*x+y*y-radius2);
      const enter = length2 && disc>0 ? Math.max(0,(-projection-Math.sqrt(disc))/length2) : 1;
      const leave = length2 && disc>0 ? Math.min(1,(-projection+Math.sqrt(disc))/length2) : 0;
      if (enter >= leave) {
        if (!path.length) path.push(a);
        path.push(b);
        continue;
      }
      clipped = true;
      const at = t => [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
      if (enter > 0) {
        if (!path.length) path.push(a);
        path.push(at(enter));
      }
      if (path.length) pieces.push({...stroke,points:path});
      path = leave < 1 ? [at(leave),b] : [];
    }
    if (clipped) {
      changed = true;
      for (const piece of pieces) result.push(piece);
      if (path.length) result.push({...stroke,points:path});
    } else result.push(stroke);
  }
  return changed ? result : strokes;
}
