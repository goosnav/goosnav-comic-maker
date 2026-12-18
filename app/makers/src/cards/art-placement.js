export const defaultArtPlacement = Object.freeze({x:0,y:0,scale:1,angle:0});

function number(value,fallback) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return fallback;
  const n=Number(value);
  return Number.isFinite(n)?n:fallback;
}

export function normalizeArtPlacement(value) {
  const x=Math.max(-2,Math.min(2,number(value?.x,0)));
  const y=Math.max(-2,Math.min(2,number(value?.y,0)));
  const scale=Math.max(.05,Math.min(5,number(value?.scale,1)));
  let angle=number(value?.angle,0)%360;
  if (angle>180) angle-=360;
  if (angle< -180) angle+=360;
  return {x,y,scale,angle:angle || 0};
}

export function sameArtPlacement(a,b) {
  return a.x===b.x && a.y===b.y && a.scale===b.scale && a.angle===b.angle;
}

// Strokes are recorded in the visible field at the placement used to paint them.
// Keep existing array references so unchanged artwork can reuse its paint plate.
export function normalizeStrokePlacements(strokes) {
  let result=strokes;
  for (const [i,op] of strokes.entries()) {
    if (op.artPlacement===undefined) continue;
    const placement=normalizeArtPlacement(op.artPlacement);
    if (op.artPlacement && sameArtPlacement(op.artPlacement,placement)) continue;
    if (result===strokes) result=strokes.slice();
    result[i]={...op,artPlacement:placement};
  }
  return result;
}
