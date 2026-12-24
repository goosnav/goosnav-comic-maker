import {paginate} from './layout.js';
import {unionRects} from './source-analysis.js';

// A page is derived from the manuscript. Locate each line in the editable
// source, preserving original whitespace, accent composition and headings.
// Match from the preceding line so repeated text cannot select the wrong page.
function removeEssayText(essay,leaves,page) {
  const sections=essay.body.split('\f');
  const run=leaves.filter(p=>p.section===page.section);
  if(run.length===1)sections.splice(page.section,1);
  else {
    const body=sections[page.section];
    let pos=0;
    const ranges=run.map(leaf=>{
      const start=pos;
      for(const line of leaf.lines) {
        if(line.role==='title' || line.role==='author')continue;
        while(/\s/u.test(body[pos]??''))pos++;
        if(line.role==='heading')pos+=body.slice(pos).match(/^#{1,2}\s+/u)?.[0].length || 0;
        const content=line.text.replace(/\s/gu,'').normalize('NFD');
        let index=0;
        while(index<content.length) {
          if(pos>=body.length)throw Error('The essay changed. Select the page again.');
          const char=String.fromCodePoint(body.codePointAt(pos));
          pos+=char.length;
          if(/\s/u.test(char))continue;
          const decomposed=char.normalize('NFD');
          if(!content.startsWith(decomposed,index))throw Error('The essay changed. Select the page again.');
          index+=decomposed.length;
        }
      }
      return {start,end:pos};
    });
    const {start,end}=ranges[run.indexOf(page)];
    const after=body.slice(end);
    sections[page.section]=start?body.slice(0,start)+after:after.trimStart();
  }
  return {...essay,...(page.part===1?{title:'',author:''}:{}),body:sections.join('\f')};
}

function printedPages(book) {
  return paginate(book.items.filter(i=>!i.excluded && !i.coverOnly),book.settings,book.order,book.essays);
}

function removeArt(book,remaining,removed,split) {
  const affected=new Set(removed.map(p=>p.itemId));
  let cover;
  book.items=book.items.map(item=>{
    if(!affected.has(item.id))return item;
    const rows=remaining.map(row=>row.filter(p=>p.itemId===item.id)).filter(row=>row.length);
    if(!rows.length)return {...item,excluded:true};
    // The cover may still use the entire strip. Keep that selection separate
    // from its edited interior copy, sharing the same single original file.
    if(item.id===book.settings.coverArtId) {
      const id=crypto.randomUUID();
      book.settings.coverArtId=id;
      cover={...item,id,coverOnly:true,name:item.name+' · Cover'};
    }
    const keep=new Set(rows.flat().map(p=>p.panelIndex));
    const panels=item.panels.filter((_,index)=>keep.has(index));
    if(!panels.length || panels.length!==keep.size)throw Error('Select a panel on this page.');
    const next={...item,panels,panelsEdited:true,capture:'panels',crop:unionRects(panels),warning:''};
    if(rows.length>1) {
      next.pagePanelCounts=rows.map(row=>row.length);
      if(item.layout!=='spread' && item.layout!=='per-panel')next.layout=rows.length===2?'two-pages':'four-pages';
    } else {
      delete next.pagePanelCounts;
      if(split)next.layout='solo';
      else if(item.panels[4]?.sideColumn && !keep.has(4) && item.layout==='auto')next.layout='grid';
    }
    return next;
  });
  if(cover)book.items.push(cover);
}

// If removing art or an intervening essay would redistribute other sheets,
// keep their pairings with the same reversible breaks used by Reshuffle.
function preservePairings(book,remaining) {
  const pages=printedPages(book);
  const packed=pages.filter(p=>p.kind==='art');
  if(packed.length===remaining.length && packed.every((p,i)=>p.placements.length===remaining[i].length &&
    p.placements.every((place,j)=>place.itemId===remaining[i][j].itemId)))return pages;
  const ids=new Set(remaining.flat().map(p=>p.itemId));
  const starts=new Set(remaining.map(row=>row[0].itemId));
  const items=new Map(book.items.map(i=>[i.id,i]));
  const ordered=Array.from(ids,id=>({...items.get(id),shuffleBreakBefore:starts.has(id)}));
  let index=0;
  book.items=book.items.map(item=>ids.has(item.id)?ordered[index++]:item);
  return printedPages(book);
}

function removeAlignment(book,pages,page) {
  const following=pages[pages.indexOf(page)+1];
  if(following?.kind==='essay') {
    book.essays=book.essays.map(e=>e.id===following.essayId?{...e,style:{...e.style,startSide:'any'}}:e);
  } else {
    const counts=pages.filter(p=>p.kind==='art' && p.groupId===page.groupId).map(p=>p.placements.length);
    const id=following.placements[0].itemId;
    book.items=book.items.map(i=>i.id===id?{...i,layout:'two-pages',panelsEdited:true,pagePanelCounts:counts}:i);
  }
}

// Never mutate the previous book. Its scans, order, page paint and edits
// are also the Undo snapshot. All numbers and sides come from paginate().
export function removeFromBook(book,pages,pageId,placement=null) {
  const page=pages.find(p=>p.id===pageId);
  if(!page || (placement!==null && !page.placements.includes(placement)))throw Error('Select a current page or artwork.');
  const next={...book,settings:{...book.settings},pageInk:{...book.pageInk},
    order:[...new Set(pages.filter(p=>p.kind!=='blank').map(p=>p.groupId))]};
  const removed=placement?[placement]:page.placements;
  const remaining=pages.map(p=>p.placements.filter(art=>!removed.includes(art))).filter(row=>row.length);
  const whole=!placement || page.placements.length===1;
  if(whole)delete next.pageInk[page.id];
  if(page.kind==='art')removeArt(next,remaining,removed,!page.groupId.startsWith('art/'));
  else if(page.kind==='title')next.settings.titlePage=false;
  else if(page.kind==='credits')next.settings.creditsPage=false;
  else if(page.kind==='blank')removeAlignment(next,pages,page);
  else if(page.kind==='essay') {
    const leaves=pages.filter(p=>p.essayId===page.essayId);
    next.essays=book.essays.flatMap(essay=>essay.id!==page.essayId?[essay]:
      leaves.length===1?[]:[removeEssayText(essay,leaves,page)]);
  } else throw Error('Unknown page type.');

  const after=preservePairings(next,remaining);
  next.order=[...new Set(after.filter(p=>p.kind!=='blank').map(p=>p.groupId))];
  // Page paint is keyed by panel group and leaf, not by printed number.
  // A removed leaf can rename later leaves and turn a spread into a solo.
  const related=p=>page.kind==='essay'?p.essayId===page.essayId:p.kind==='art';
  const from=pages.filter(p=>related(p) && !(whole && p===page));
  const to=after.filter(related);
  if(from.length===to.length) {
    for(const p of from)delete next.pageInk[p.id];
    from.forEach((p,i)=>{
      if(book.pageInk[p.id])next.pageInk[to[i].id]=book.pageInk[p.id];
    });
  }
  return next;
}
