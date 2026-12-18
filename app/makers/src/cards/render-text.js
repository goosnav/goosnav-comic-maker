// All geometry is expressed in the coordinates of the 600 ppi Photoshop master.
const face = 'GoosklerfCard, sans-serif';

function wrap(ctx, text, width, lineLimit) {
  const lines = [];
  for (const block of text.split(/\r\n?|\n/)) {
    let line = '';
    for (const word of block.trim().split(/\s+/)) {
      const joined = line ? line + ' ' + word : word;
      if (ctx.measureText(joined).width <= width) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      if (lines.length > lineLimit) return null;
      line = word;
      if (ctx.measureText(word).width <= width) continue;
      line = '';
      for (const char of word) {
        if (line && ctx.measureText(line + char).width > width) {
          lines.push(line);
          if (lines.length > lineLimit) return null;
          line = '';
        }
        line += char;
      }
    }
    lines.push(line);
    if (lines.length > lineLimit) return null;
  }
  return lines;
}

export function fitText(ctx, value, box, {size = 235, align = 'left', center = false, single = false, tracking = 0, heavy = false} = {}) {
  const text = String(value ?? '').trim().toUpperCase();
  const applyFont = px => {
    ctx.font = px + 'px ' + (heavy ? 'GoosklerfHeading, sans-serif' : face);
    ctx.letterSpacing = (px * tracking) + 'px';
  };
  if (!text) return;
  const [x, y, w, h] = box;
  const layout = px => {
    applyFont(px);
    const metrics = ctx.measureText('ÁGJ');
    const ascent = metrics.actualBoundingBoxAscent || px * .75;
    const descent = metrics.actualBoundingBoxDescent || px * .1;
    const leading = Math.max(px * .91, ascent + descent + px * .045);
    const capacity = Math.max(0, Math.floor((h - ascent - descent) / leading) + 1);
    if (!capacity) return null;
    const flat = single ? text.replace(/\s+/g, ' ') : text;
    const lines = single ? [flat] : wrap(ctx, flat, w, capacity);
    if (!lines || lines.length > capacity || (single && ctx.measureText(flat).width > w)) return null;
    return {lines, ascent, leading, height: ascent + descent + (lines.length - 1) * leading};
  };
  let lo = 1, hi = size, best = null, chosen = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const result = layout(mid);
    if (result) {
      best = result; chosen = mid; lo = mid + 1;
    } else hi = mid - 1;
  }
  if (!best) throw Error('The text is too long for this card. Shorten the field before exporting.');
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#171515';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = align;
  applyFont(chosen);
  const left = align === 'center' ? x + w / 2 : x;
  let top = y + (center ? (h - best.height) / 2 : 0) + best.ascent;
  if (center && best.lines.length === 1) {
    const ink = ctx.measureText(best.lines[0]);
    top = y + (h + ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2;
  }
  best.lines.forEach((line, i) => ctx.fillText(line, left, top + i * best.leading));
  ctx.restore();
}

// The native Entity masters use a left-aligned point-text layer for this
// heading. Preserve its baseline and inset at every length. Finished cards
// tighten tracking before reducing type to fit a long heading like OCCUPATION.
export function drawMiscHeading(ctx,value,x,baseline,width,tracking,tightOrigin) {
  const line=String(value??'').trim().replace(/\s+/g,' ').toUpperCase();
  if (!line) return;
  ctx.save();
  ctx.textAlign='left';ctx.textBaseline='alphabetic';ctx.fillStyle='#050707';
  let size=1000/6;
  const font=()=>{ctx.font=size+'px GoosklerfHeading, sans-serif';};
  font();ctx.letterSpacing='0px';
  const measure=ctx.measureText(line).width;
  if (tightOrigin && measure+line.length*size*tracking>width) [x,baseline]=tightOrigin;
  if (measure>width) {
    size*=width/measure;font();
  } else if (line.length>1) {
    ctx.letterSpacing=Math.min(size*tracking,(width-measure)/line.length)+'px';
  }
  ctx.fillText(line,x,baseline);ctx.restore();
}
