import {essayGroupId, essayStyle, layoutEssay} from './essay-layout.js';
import {measureEssayText} from './press-fonts.js';
import {groupRows} from '../comic/layout.mjs';
import {unionRects} from './source-analysis.js';
import {MIN_FRAME_PT,MAX_FRAME_PT} from './frame-target.js';
import {spacingMethods,stripSpacing} from './panel-spacing.js';

// The layout works in trim inches. Crops stay in deskewed sheet coordinates all
// the way to preview and PDF, so print size is independent of preview pixels.
export const BOOK_DEFAULTS = Object.freeze({
  width: 9, height: 6,
  marginInner: 0.55, marginOuter: 0.42, marginTop: 0.52, marginBottom: 0.60,
  gap: 0.26, panelGap: 0.14, panelSpacing:'natural', artScale: 0.94,
  titlePage: true, creditsPage: true, numbers: true, includeScanMargins: false,
  normalizeFrames: false, frameMode: 'fixed', frameWidth: 1.5, processInk: true,
});

const full = Object.freeze({x: 0, y: 0, w: 1, h: 1});
const epsilon = 1e-7;
// Packing two comics must not cost each a large fraction of its attainable print size.
const packingFloor = 0.93;
// Narrow, faithful gutters make a full-width newspaper strip a little
// taller. Allow up to 10% reduction for two complete strips sharing a page.
const stripFloor = 0.90;
const isStrip = form=>form.rows.length===1 && form.rows[0].parts.length>1 && form.rows[0].parts.every(p=>p.crop.edges);
const fitFloor = forms=>forms.length===2 && forms.every(isStrip)?stripFloor:packingFloor;
const sum = (values, fn) => values.reduce((total, value) => total + fn(value), 0);
const positive = n => Number.isFinite(n) && n > 0;
const encoded = id => encodeURIComponent(id);

export function contentBottomMargin(settings) {
  return settings.numbers === false ? settings.marginBottom : Math.max(settings.marginBottom,0.25);
}

export function bookSettings(input = {}) {
  const s = {...BOOK_DEFAULTS, ...input};
  if (!positive(s.width) || !positive(s.height)) throw Error('Enter positive page width and height in inches.');
  for (const key of ['marginInner','marginOuter','marginTop','marginBottom','gap','panelGap']) {
    if (!Number.isFinite(s[key]) || s[key] < 0) throw Error('Margins and spacing must be nonnegative inches.');
  }
  if (s.width <= s.marginInner + s.marginOuter || s.height <= s.marginTop + contentBottomMargin(s))
    throw Error('The margins leave no room for artwork. Reduce them or increase the page size.');
  if (!positive(s.artScale) || s.artScale > 1) throw Error('Art scale must be greater than zero and at most 100%.');
  if (!Object.hasOwn(spacingMethods,s.panelSpacing)) throw Error('Choose a panel spacing method.');
  if (typeof s.normalizeFrames !== 'boolean' || typeof s.processInk !== 'boolean')
    throw Error('Choose whether to process ink and normalize frames.');
  if (!['minimum','fixed','median','mean'].includes(s.frameMode))
    throw Error('Choose a frame mode of minimum, fixed, median or mean.');
  if (!Number.isFinite(s.frameWidth) || s.frameWidth < MIN_FRAME_PT || s.frameWidth > MAX_FRAME_PT)
    throw Error('Frame width must be between 0.1 and 6 points.');
  return s;
}

// A positive density or user-supplied physical sheet size is authoritative.
// Without one, preserve pixel aspect and fit the entire scan inside Letter.
export function sourceInches(item) {
  if (!positive(item.width) || !positive(item.height)) throw Error('Missing source dimensions for ' + (item.name || item.id) + '.');
  const ratio = item.width / item.height;
  if (item.sourceWidthIn != null && !positive(item.sourceWidthIn) || item.sourceHeightIn != null && !positive(item.sourceHeightIn))
    throw Error('Source dimensions must be positive inches.');
  const landscape = item.width > item.height;
  const w = item.sourceWidthIn || (item.sourceHeightIn ? item.sourceHeightIn * ratio : landscape ? 11 : 8.5);
  const h = item.sourceHeightIn || (item.sourceWidthIn ? item.sourceWidthIn / ratio : landscape ? 8.5 : 11);
  const inchPerPixel = Math.min(w / item.width, h / item.height);
  return {width: inchPerPixel * item.width, height: inchPerPixel * item.height};
}

function checkCrop(crop) {
  if (!crop || ![crop.x,crop.y,crop.w,crop.h].every(Number.isFinite) || crop.x < 0 || crop.y < 0 ||
      !positive(crop.w) || !positive(crop.h) || crop.x + crop.w > 1.00001 || crop.y + crop.h > 1.00001)
    throw Error('A panel or crop is outside its source sheet.');
  return crop;
}

function captureMode(item, settings = {}) {
  if (item.kind === 'drawing') return 'crop';
  if (item.coverOnly) return item.capture ?? 'panels';
  return item.capture ?? (settings.includeScanMargins === true ? 'scan' : 'panels');
}

export function usesFullScan(item, settings) {
  return captureMode(item,settings) === 'scan';
}

export function usesPanels(item, settings) {
  return captureMode(item,settings) === 'panels' && !!item.panels?.length;
}

export function frameTarget(settings = {}) {
  if (settings.frameMode!=='median' && settings.frameMode!=='mean')
    return settings.frameWidth ?? BOOK_DEFAULTS.frameWidth;
  // Null means the measurement pass found no frames. Undefined is the
  // provisional pass and must not depend on an earlier manual width.
  if (settings.frameTarget===null) return 0;
  if (!positive(settings.frameTarget)) return BOOK_DEFAULTS.frameWidth;
  return Math.min(MAX_FRAME_PT,Math.max(MIN_FRAME_PT,settings.frameTarget));
}

// Reserve the full target line width outside each frame. Ink processing may
// use less room for a heavy original, but it must never eat into the drawing.
export function framePadding(item, settings = {}) {
  if (!settings.normalizeFrames || item.kind !== 'comic' || !usesPanels(item,settings)) return 0;
  const framed = item.detection === 'frames' || item.panelsEdited ||
    (item.detection === 'review' && item.panels.length > 1);
  return framed ? frameTarget(settings)/72 : 0;
}

// The cover and source view need the outer bounds for sizing. Render their
// panels separately inside those bounds, just like interior pages.
export function sourceBounds(item, settings = {}) {
  if (usesFullScan(item,settings)) return full;
  if (usesPanels(item,settings)) return unionRects(item.panels);
  return checkCrop(item.crop ?? full);
}

function orderedPanels(item) {
  return (item.panels || []).map((crop,panelIndex) => ({crop:checkCrop(crop),panelIndex}));
}

function sourceRows(panels) {
  // Comic Maker determines each row's length. Fill those rows in the stored
  // reading order so a manual panel swap survives both reflow and resizing.
  let offset = 0;
  return groupRows(panels.map(p=>p.crop)).map(row => {
    const start = offset;
    offset += row.length;
    return panels.slice(start,offset);
  });
}

function gridRows(panels, columns) {
  const rows=[];
  for (let i=0; i<panels.length; i+=columns) rows.push(panels.slice(i,i+columns));
  return rows;
}

function arrangement(item, sheet, panelRows, s, layout, box, spacing, column) {
  // A normalized line has a fixed physical width, even when a comic shrinks
  // to share a page. Allow for its clearance before scaling the source.
  const framePad = framePadding(item,s);
  const fixedSpace = count => count*2*framePad + (count-1)*spacing.fixedGap;
  const rows = panelRows.map(row => {
    const across=spacing.across(row);
    const parts = row.map(({crop,panelIndex},i) => ({
      crop, panelIndex, w: crop.w * sheet.width, h: crop.h * sheet.height,
      after:across[i]??0,
    }));
    return {parts, w:sum(parts, p => p.w+p.after)-2*spacing.included,
      h:Math.max(...parts.map(p=>p.h)), fixed:fixedSpace(parts.length)};
  });
  const down=spacing.down(rows);
  for(const [i,row] of rows.entries())row.after=down[i]??0;
  // A notes column beside a four-panel grid spans both rows. Reserve its
  // width once and give it its own placement for selection and removal.
  const side = column && {...column,w:column.crop.w*sheet.width,h:column.crop.h*sheet.height};
  if (side) for (const row of rows) {
    const sideGap=spacing.across([row.parts.at(-1),side])[0] ?? 0;
    row.w+=side.w+Math.max(0,sideGap);
    row.fixed+=2*framePad+spacing.fixedGap;
  }
  const h = Math.max(side?.h || 0,sum(rows, row => row.h+row.after))-2*spacing.included;
  const fixed = fixedSpace(rows.length);
  const scale = Math.max(0,Math.min(s.artScale,(box.h-fixed)/h,...rows.map(row=>(box.w-row.fixed)/row.w)));
  return {item, layout, scale, rows, side, h, fixed, framePad, included:spacing.included, fixedGap:spacing.fixedGap,
    fillX:spacing.fill && rows.some(r=>r.parts.length>1),fillY:spacing.fill && rows.length>1};
}

function footprint(form, scale=form.scale) {
  const w = Math.max(...form.rows.map(row=>row.w*scale+row.fixed));
  const h = form.h*scale+form.fixed;
  return {form,scale,w,h,area:w*h};
}

function sourceForm(item, s, box, subset) {
  const sheet = sourceInches(item);
  const mode = item.layout || 'auto';
  const spacing=stripSpacing(item,sheet,s,framePadding(item,s));
  function form(rows, layout) {
    return arrangement(item,sheet,rows,s,layout,box,spacing);
  }
  if (!usesPanels(item,s)) return form([[{crop:sourceBounds(item,s),panelIndex:null}]],'intact');
  const panels = subset || orderedPanels(item);
  if (mode === 'stack' || mode === 'grid') return form(gridRows(panels,mode==='stack'?1:2),mode);
  if (!subset && panels.length===5 && panels[4].crop.sideColumn) {
    return arrangement(item,sheet,gridRows(panels.slice(0,4),2),s,'intact',box,spacing,panels[4]);
  }

  // Even an intact strip is rebuilt from the individual frames. The union
  // rectangle can contain notes in gutters, missing corners and margins.
  const intact = form(sourceRows(panels),'intact');
  if (mode === 'intact' || panels.length === 1 || intact.scale >= s.artScale*0.9) return intact;
  // Prefer two-up rows in a tie, but allow any row length when it makes
  // the type larger (e.g. a long, narrow book with many upright panels).
  let best = form(gridRows(panels,2),'grid');
  for (let columns=1;columns<=panels.length && best.scale<s.artScale;columns++) {
    if (columns===2) continue;
    const shape = form(gridRows(panels,columns),columns===1?'stack':'grid');
    if (shape.scale > best.scale*1.015) best = shape;
  }
  return intact.scale < best.scale*0.90 ? best : intact;
}

function shelfPlan(footprints, box, gap, width) {
  const rows = [];
  for (const f of footprints) {
    const {w,h} = f;
    if (w > width + epsilon) return null;
    let r = rows.at(-1);
    if (!r || r.w + gap + w > width + epsilon) {
      r = {items:[],w:0,h:0}; rows.push(r);
    }
    r.w += (r.items.length ? gap : 0) + w;
    r.h = Math.max(r.h,h);
    r.items.push(f);
  }
  const h = sum(rows, r=>r.h) + (rows.length-1)*gap;
  if (h > box.h + epsilon) return null;
  const w = Math.max(...rows.map(r=>r.w));
  // Prefer a grouping shaped like the live page over an extremely long shelf.
  const shape = Math.abs(Math.log((w/h)/(box.w/box.h)));
  const ragged = sum(rows,r=>(w-r.w)/w)/rows.length;
  return {rows,w,h,score:shape + 0.45*ragged};
}

function bestPlan(forms, box, gap, factor, justFit = false) {
  if (forms.some(f=>!positive(f.scale))) throw Error('No room for panel frames. Reduce frame width, spacing or margins.');
  const footprints = forms.map(f=>footprint(f,f.scale*factor));
  const widest = Math.max(...footprints.map(f=>f.w));
  const area = sum(footprints,f=>f.area);
  if (area > box.w*box.h + epsilon) return null;
  let best = null;
  for (const width of new Set([box.w,0.84*box.w,0.68*box.w,0.5*box.w,widest].map(n=>Math.max(n,widest)))) {
    if (width > box.w + epsilon) continue;
    const plan = shelfPlan(footprints,box,gap,width);
    if (plan && (best === null || plan.score < best.score)) best = plan;
    if (best && justFit) break;
  }
  return best;
}

function finalPlan(forms, box, gap) {
  const native = bestPlan(forms,box,gap,1);
  if (native) return native;
  let lo = fitFloor(forms), hi = 1;
  let plan = bestPlan(forms,box,gap,lo);
  for (let i=0;i<10;i++) {
    const mid = (lo+hi)/2;
    const trial = bestPlan(forms,box,gap,mid);
    if (trial) { plan=trial; lo=mid; } else hi=mid;
  }
  return plan;
}

function positions(plan, box, gap) {
  const places = [];
  // A small optical lift suits a lone drawing. Keep full-page and multi-row work centered.
  const loneDrawing = plan.rows.length === 1 && plan.rows[0].items.length === 1 && plan.rows[0].items[0].form.item.kind === 'drawing';
  // Distribute only spare room after packing. A fill choice must never
  // stretch a drawing, change the page count or push a neighbor off the page.
  const tall=plan.rows.filter(row=>row.items.some(f=>f.form.fillY)).length;
  let y = tall?0:(box.h-plan.h)*(loneDrawing ? 0.46 : 0.5);
  for (const row of plan.rows) {
    const wide=row.items.filter(f=>f.form.fillX).length;
    const extraHeight=row.items.some(f=>f.form.fillY)?(box.h-plan.h)/tall:0;
    const height=row.h+extraHeight;
    let x = wide?0:(box.w-row.w)/2;
    for (const {form,scale,w,h} of row.items) {
      const {framePad,fixedGap,layout,item,fillX,fillY,side}=form;
      const spacing=2*framePad+fixedGap;
      const rim=Math.max(0,framePad-form.included*scale);
      const width=fillX?w+(box.w-row.w)/wide:w;
      const extraY=fillY?(height-h)/(form.rows.length-1):0;
      let top = y + (fillY?0:(height-h)/2) + rim;
      for (const line of form.rows) {
        const spare=width-(line.w*scale+line.fixed);
        const spread=fillX && line.parts.length>1;
        const extraX=spread?spare/(line.parts.length-1+(side?1:0)):0;
        let left = x + (spread?0:spare/2) + rim;
        for (const c of line.parts) {
          places.push({itemId:item.id, panelIndex:c.panelIndex, crop:c.crop, layout,
            framePad:rim,
            x:left,y:top+(line.h-c.h)*scale/2,w:c.w*scale,h:c.h*scale,scale});
          left += (c.w+c.after)*scale + spacing + extraX;
        }
        top += (line.h+line.after)*scale + spacing + extraY;
      }
      if(side)places.push({itemId:item.id,panelIndex:side.panelIndex,crop:side.crop,layout,framePad:rim,
        x:x+width-rim-side.w*scale,y:y+(height-side.h*scale)/2,w:side.w*scale,h:side.h*scale,scale});
      x += width + gap;
    }
    y += height + gap;
  }
  return places;
}

// Ordered pagination minimizes the page count at a readable scale. Among
// equal counts it favors balanced pages, e.g. two pairs instead of three and one.
function pack(forms, box, gap) {
  const n=forms.length, cost = new Float64Array(n+1), next = new Uint32Array(n);
  for (let i=n-1;i>=0;i--) {
    let best = Infinity, area=0;
    for (let end=i+1;end<=n;end++) {
      const f=forms[end-1]; area += footprint(f,f.scale*(isStrip(f)?stripFloor:packingFloor)).area / (box.w*box.h);
      const candidate=forms.slice(i,end);
      if (area > 1 + epsilon || !bestPlan(candidate,box,gap,fitFloor(candidate),true)) break;
      const score=1 + 0.20*(1-area)**2 + cost[end];
      if (score < best) {best=score; next[i]=end;}
    }
    if (!next[i]) throw Error('Could not fit artwork on the page. Check the trim and margins.');
    cost[i]=best;
  }
  const groups=[];
  for (let i=0;i<n;i=next[i]) groups.push(forms.slice(i,next[i]));
  return groups;
}

// Trailing drawing imports are a separate pool. Seat small drawings beside
// comics when they fit at nearly their own best scale, without changing comic
// order or reserving an entire page for a thumbnail.
function packWithDrawings(forms, box, gap) {
  let tail=forms.length;
  while (tail && forms[tail-1].item.kind === 'drawing') tail--;
  if (!tail || tail === forms.length) return pack(forms,box,gap);
  const pages=pack(forms.slice(0,tail),box,gap), spare=[];
  let firstEligible=0;
  for (const f of forms.slice(tail)) {
    const relativeArea=footprint(f).area/(box.w*box.h);
    let placed=false;
    if (relativeArea <= 0.33) {
      for (let i=firstEligible;i<pages.length;i++) {
        if (!bestPlan([...pages[i],f],box,gap,packingFloor,true)) continue;
        pages[i].push(f); firstEligible=i; placed=true; break;
      }
    }
    if (!placed) spare.push(f);
  }
  return [...pages,...pack(spare,box,gap)];
}

function regularPage(forms, box, gap) {
  const id='art/'+forms.map(f=>encoded(f.item.id)).join('/');
  return {id, kind:'art', groupId:id, placements:positions(finalPlan(forms,box,gap),box,gap)};
}

function spreadForms(item, parts, s, box) {
  let choice=null;
  for (let split=1;split<parts.length;split++) {
    const left=sourceForm(item,s,box,parts.slice(0,split));
    const right=sourceForm(item,s,box,parts.slice(split));
    const scale=Math.min(left.scale,right.scale);
    const a=footprint(left,scale).area,b=footprint(right,scale).area;
    const balance=Math.min(a,b)/Math.max(a,b);
    const score=scale*(0.95 + 0.05*balance);
    if (!choice || score > choice.score) choice={left,right,score};
  }
  return [choice.left,choice.right];
}

function sequenceForms(item, parts, s, box) {
  // After removing a panel, retain the exact page breaks of its siblings.
  // A new placement choice or a manual panel edit clears these counts.
  if (item.pagePanelCounts) {
    let offset=0;
    return item.pagePanelCounts.map(count=>{
      const start=offset;
      offset+=count;
      return sourceForm(item,s,box,parts.slice(start,offset));
    });
  }
  // Zine Maker's consecutive, balanced slices never cut a panel or add
  // blank pages if fewer panels are available than the requested count.
  const count=Math.min(parts.length,item.layout==='two-pages'?2:item.layout==='four-pages'?4:parts.length);
  const boundary=i=>Math.floor(i*parts.length/count);
  return Array.from({length:count},(_,i)=>sourceForm(item,s,box,parts.slice(boundary(i),boundary(i+1))));
}

// On a small trim a whole scanned book page can make the type illegible.
// Try one page per original row when this grows all panels by at least
// a quarter. Single strips stay whole.
function readableRows(item, form, s, box) {
  if(form.side || (item.layout ?? 'auto')!=='auto' || form.scale>=s.artScale*.75 ||
    item.panels?.length<4 || !usesPanels(item,s))return null;
  const rows=sourceRows(orderedPanels(item));
  if(rows.length<2 || rows.length>4)return null;
  const forms=rows.map(row=>sourceForm(item,s,box,row));
  return Math.min(...forms.map(f=>f.scale))>=form.scale*1.25?forms:null;
}

function comicGroup(item, s, box, rows) {
  const parts=orderedPanels(item);
  if (parts.length < 2) {
    const page=regularPage([sourceForm(item,s,box)],box,s.gap);
    if (item.layout==='spread') page.note='Mark at least two comic panels to make a facing spread.';
    else if (item.layout!=='per-panel') page.note='Mark at least two comic panels to split this comic over pages.';
    return {id:page.id, pages:[page]};
  }
  const spread=item.layout==='spread';
  const id=(spread?'spread/':'sequence/')+encoded(item.id);
  const forms=rows ?? (spread && !item.pagePanelCounts?spreadForms(item,parts,s,box):sequenceForms(item,parts,s,box));
  // Keep lettering the same size throughout the group.
  const scale=Math.min(...forms.map(f=>f.scale));
  return {id,spread,pages:forms.map((f,i)=>({
    id:id+'/'+(spread?(i?'right':'left'):i+1),kind:'art',groupId:id,
    placements:positions(finalPlan([{...f,scale}],box,s.gap),box,s.gap),
    ...(rows?{note:'Row '+(i+1)+' of '+forms.length+' for larger lettering.'}:{}),
  }))};
}

function artGroups(items, s, box) {
  const groups=[]; let pool=[];
  function flush() {
    if (pool.length) for (const forms of packWithDrawings(pool,box,s.gap)) {
      const page=regularPage(forms,box,s.gap);
      groups.push({id:page.id,pages:[page]});
    }
    pool=[];
  }
  for (const item of items) {
    if (item.included === false) continue;
    if (item.breakBefore || item.shuffleBreakBefore) flush();
    const split=captureMode(item,s)==='panels' && ['spread','two-pages','four-pages','per-panel'].includes(item.layout);
    const form=split?null:sourceForm(item,s,box);
    const rows=form && readableRows(item,form,s,box);
    if (split || rows) {
      flush();
      groups.push(comicGroup(item,s,box,rows));
    } else {
      if (item.layout === 'solo') flush();
      pool.push(form);
      if (item.layout === 'solo' || item.breakAfter) flush();
    }
  }
  flush();
  return groups;
}

function sourceKeys(token) {
  if (typeof token !== 'string') return [];
  const parts=token.split('/');
  if (parts[0] === 'spread' || parts[0] === 'sequence') return parts.slice(1,2);
  return parts[0] === 'art' ? parts.slice(1) : [];
}

function reorderAfterReflow(items, groups, order, settings, box) {
  if (!order?.length) return groups;
  const previous=new Map();
  order.forEach((token,index)=>{
    for (const [j,key] of sourceKeys(token).entries()) {
      if (!previous.has(key)) previous.set(key,{token,index,j});
    }
  });
  if (!previous.size) return groups;
  // A drag reorders finished sheets without rebuilding them. If a later trim
  // change merges/splits those sheets, feed their saved reading order back
  // into the layout engine before choosing the new page breaks.
  const changed=groups.some(group=>sourceKeys(group.id).some(key=>{
    const prior=previous.get(key)?.token;
    return prior && prior !== group.id && !(group.pages.length>1 && prior.startsWith(group.id+'/'));
  }));
  if (!changed) return groups;
  const sequence=items.map((item,i)=>({item,i,rank:previous.get(encoded(item.id))})).sort((a,b)=>
    (a.rank?.index ?? Infinity)-(b.rank?.index ?? Infinity) ||
    (a.rank?.j ?? Infinity)-(b.rank?.j ?? Infinity) || a.i-b.i);
  return artGroups(sequence.map(row=>row.item),settings,box);
}

function orderedGroups(groups, order) {
  if (!order?.length) return groups;
  // Old tokens retain their source identities when a new trim repaginates
  // only part of the book. Exact surviving page IDs take priority.
  const exact=new Map(), bySource=new Map();
  order.forEach((token,i)=>{
    if (typeof token !== 'string') return;
    if (!exact.has(token)) exact.set(token,i);
    for (const key of sourceKeys(token)) if (!bySource.has(key)) bySource.set(key,i);
  });
  const rank = group => {
    if (exact.has(group.id)) return exact.get(group.id);
    const keys=sourceKeys(group.id).filter(k=>bySource.has(k));
    if (keys.length) return Math.min(...keys.map(k=>bySource.get(k)));
    if (group.id==='title') return -2;
    if (group.id==='credits') return -1;
    return Infinity;
  };
  return groups.map((group,i)=>({group,i,rank:rank(group)}))
    .sort((a,b)=>a.rank-b.rank || a.i-b.i).map(x=>x.group);
}

// Art may be packed together when the trim grows. Once a writer inserts an
// essay between two sheets, partition their source IDs at that boundary so a
// newly roomy sheet cannot pull the following illustration across the prose.
function interiorArtGroups(items,settings,box,order,essays) {
  const pack=rows=>reorderAfterReflow(rows,artGroups(rows,settings,box),order,settings,box);
  if (!essays.length || !order.length) return pack(items);
  const essayIds=new Set(essays.map(e=>essayGroupId(e.id)));
  const bandFor=new Map();
  let band=0;
  for (const token of order) {
    if (essayIds.has(token)) band++;
    else for (const key of sourceKeys(token)) bandFor.set(key,band);
  }
  if (!band) return pack(items);
  const bands=new Map();
  for (const item of items) {
    const index=bandFor.get(encoded(item.id))??band;
    if (!bands.has(index)) bands.set(index,[]);
    bands.get(index).push(item);
  }
  return [...bands.values()].flatMap(pack);
}

export function paginate(items, settings={}, pageOrder=[], essays=[], measure=measureEssayText) {
  const s=bookSettings(settings);
  const box={w:s.width-s.marginInner-s.marginOuter,h:s.height-s.marginTop-contentBottomMargin(s)};
  const groups=[];
  for (const [id,enabled] of [['title',s.titlePage],['credits',s.creditsPage]]) {
    if (enabled) groups.push({id,pages:[{id,groupId:id,kind:id,placements:[]}]});
  }
  const ids=new Set();
  for (const item of items) {
    if (!item?.id || typeof item.id !== 'string' || ids.has(item.id)) throw Error('Each artwork source needs a distinct ID.');
    ids.add(item.id);
  }
  groups.push(...interiorArtGroups(items,s,box,pageOrder,essays));
  const sectionIds=new Set();
  for (const essay of essays) {
    if (!essay?.id || sectionIds.has(essay.id)) throw Error('Each essay needs a distinct ID.');
    sectionIds.add(essay.id);
    groups.push({id:essayGroupId(essay.id),essay,startSide:essayStyle(essay.style).startSide});
  }
  const pages=[];
  function emit(page) {
    const number=pages.length+1, side=number%2 ? 'right' : 'left';
    const margin=side === 'right' ? s.marginInner : s.marginOuter;
    pages.push({...page,number,side,placements:page.placements.map(p=>({...p,x:margin+p.x,y:s.marginTop+p.y}))});
  }
  for (const group of orderedGroups(groups,pageOrder)) {
    const nextSide=pages.length%2?'left':'right';
    const side=group.spread?'left':group.startSide;
    if (side && side!=='any' && nextSide!==side) {
      emit({id:'blank/before/'+group.id,groupId:group.id,kind:'blank',placements:[]});
    }
    const sheets=group.essay?layoutEssay(group.essay,s,pages.length+1,measure):group.pages;
    for (const page of sheets) emit(page);
  }
  return pages;
}

// Move to the target's current position, like dragging a thumbnail in a page
// sorter. Whole comics move together. Paginate recomputes spread parity blanks.
export function movePage(pages, fromId, toId) {
  const movable=pages.filter(p=>p.kind!=='blank');
  const order=[...new Set(movable.map(p=>p.groupId))];
  const lookup=id=>movable.find(p=>p.id===id || p.groupId===id)?.groupId;
  const from=order.indexOf(lookup(fromId)), to=order.indexOf(lookup(toId));
  if (from>=0 && to>=0 && from!==to) order.splice(to,0,order.splice(from,1)[0]);
  return order;
}
