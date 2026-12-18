import {validateDrawingEdits} from './drawing-edits.js';
import {normalizedRegion} from './drawing-regions.js';

export const PACK_WIDTH = 4367;
export const PACK_HEIGHT = 3000;
export const PACK_PPI = 600;
export const initialPlacement = {x:50, y:50, scale:100, angle:0, fit:'contain'};

export function newBooster() {
  return {name:'Poseidon Pack', count:12, credit:'', backdrop:'poseidon', source:null, ink:null, ...initialPlacement};
}

export function validateBooster(value) {
  if (value == null) return null;
  function check(ok) { if (!ok) throw Error('Invalid Goosklerf project. Invalid booster pack settings or artwork.'); }
  const range = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
  check(typeof value === 'object' && !Array.isArray(value));
  check(typeof value.name === 'string' && value.name.length <= 100 &&
    typeof value.credit === 'string' && value.credit.length <= 120 &&
    Number.isInteger(value.count) && range(value.count,1,999));
  check(['poseidon','paper'].includes(value.backdrop) && ['contain','cover'].includes(value.fit));
  check(range(value.x,-100,200) && range(value.y,-100,200) && range(value.angle,-180,180) && range(value.scale,5,500));
  if (value.source !== null) {
    const src=value.source;
    check(src && typeof src.id === 'string' && src.id && typeof src.path === 'string' && src.path &&
      Number.isSafeInteger(src.size) && src.size > 0 && typeof src.mime === 'string');
  }
  if(value.ink!=null) {
    check(value.source && value.ink.region && value.ink.edits);
    normalizedRegion(value.ink.region);
    validateDrawingEdits(value.ink.edits);
  }
  return value;
}
