import {groupRows} from '../comic/layout.mjs';

export const spacingMethods={natural:'Match original',fixed:'Fixed gap',fill:'Fill available space'};

// In the original strip a little blank paper lies INSIDE each crop. Estimate
// the distance between the actual pen lines, using the original geometry
// before any changes in reading order, wrapping or facing-page splits.
function edge(crop,side,sheet,inside=false) {
  if(!crop.edges)return 0;
  const size=Math.max(crop.w*sheet.width,crop.h*sheet.height);
  // A black fill merging with one line can look like a very thick border.
  const widths=crop.edges.widths;
  const stroke=inside?Math.min(widths[side],[...widths].sort((a,b)=>a-b)[2]):0;
  return size*(crop.edges.insets[side]+stroke);
}
function naturalGap(item,sheet) {
  const panels=item.panels;
  const horizontal=[],vertical=[];
  const rows=groupRows(panels);
  for(const row of rows)for(let i=1;i<row.length;i++) {
    const a=panels[row[i-1]],b=panels[row[i]];
    const gap=(b.x-a.x-a.w)*sheet.width+edge(a,1,sheet)+edge(b,3,sheet);
    if(gap>0 && gap<=.35)horizontal.push(gap);
  }
  // For a vertical original use its row breaks. Prefer the horizontal
  // evidence when both exist, so breaks between strips never set the gap.
  if(!horizontal.length)for(let i=1;i<rows.length;i++) {
    const bottom=Math.max(...rows[i-1].map(j=>(panels[j].y+panels[j].h)*sheet.height-edge(panels[j],2,sheet)));
    const top=Math.min(...rows[i].map(j=>panels[j].y*sheet.height+edge(panels[j],0,sheet)));
    if(top>bottom && top-bottom<=.35)vertical.push(top-bottom);
  }
  const gaps=(horizontal.length?horizontal:vertical).sort((a,b)=>a-b);
  // Shared frames, missing panels and large empty areas are poor references.
  // Six points at drawn size is typical of the original newspaper sheets.
  if(!gaps.length)return 6/72;
  const mid=gaps.length>>1;
  return gaps.length%2?gaps[mid]:(gaps[mid-1]+gaps[mid])/2;
}

export function stripSpacing(item,sheet,s,framePad) {
  const mode=item.panelSpacing??s.panelSpacing;
  const fixed=mode==='fixed';
  const natural=!fixed && item.panels?.length>1 && item.detection!=='gaps';
  const gap=natural?naturalGap(item,sheet):s.panelGap;
  // The original stroke and paper inside a crop already supply some of
  // the room needed for a normalized frame. Count only what all four
  // sides can supply, leaving a quarter in reserve for wavy pen lines.
  const inset=(crop,side)=>natural?edge(crop,side,sheet,framePad>0):0;
  const included=natural && framePad?Math.min(framePad/s.artScale,
    ...item.panels.map(p=>.75*Math.min(...[0,1,2,3].map(side=>inset(p,side))))):0;
  // A wide paper inset can limit how close two frames can come. Use one
  // attainable gap for the whole row instead of opening just that pair.
  function gaps(items,offset) {
    if(fixed || items.length<2)return [];
    const paper=items.slice(1).map((b,i)=>offset(items[i],b));
    const visible=Math.max(gap,Math.max(...paper)-2*included);
    return paper.map(space=>visible-space);
  }
  return {fill:mode==='fill',fixedGap:fixed?s.panelGap:0,included,
    across:row=>gaps(row,(a,b)=>inset(a.crop,1)+inset(b.crop,3)),
    down:rows=>gaps(rows,(above,below)=>{
      const offset=(row,side)=>Math.min(...row.parts.map(p=>(row.h-p.h)/2+inset(p.crop,side)));
      return offset(above,2)+offset(below,0);
    })};
}
