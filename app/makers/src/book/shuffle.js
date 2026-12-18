import {paginate} from './layout.js';

function shuffled(items, random) {
  const result = items.slice();
  for (let i=result.length-1; i>0; i--) {
    const j=Math.floor(random()*(i+1));
    [result[i],result[j]]=[result[j],result[i]];
  }
  return result;
}

// Spreads and multi-page comics each occupy one slot. Every source travels
// through the shuffle as a single piece, regardless of panel count.
function artSlots(pages) {
  const groups=new Map();
  for(const page of pages) {
    if(page.kind!=='art') continue;
    if(!groups.has(page.groupId)) groups.set(page.groupId,new Set());
    for(const p of page.placements) groups.get(page.groupId).add(p.itemId);
  }
  return [...groups.values()].map(ids=>[...ids]);
}

function sheetIndex(slots) {
  const index=new Map();
  slots.forEach((slot,i)=>slot.forEach(id=>index.set(id,i)));
  return index;
}

function withBreak(item, enabled) {
  if(!!item.shuffleBreakBefore===enabled) return item;
  const copy={...item};
  if(enabled) copy.shuffleBreakBefore=true;
  else delete copy.shuffleBreakBefore;
  return copy;
}

function rankArrangement(slots, oldSlots, oldIndex, byId) {
  const index=sheetIndex(slots);
  let separated=0, newPairs=0, moved=0, changedSheet=0;
  for(const [id, oldPage] of oldIndex) {
    const page=index.get(id), sheet=slots[page], prior=oldSlots[oldPage];
    if(page!==oldPage) moved++;
    if(prior.length!==sheet.length || sheet.some(other=>oldIndex.get(other)!==oldPage)) changedSheet++;
    if(byId.get(id).kind!=='drawing') continue;
    const comics=sheet.filter(k=>byId.get(k).kind==='comic');
    if(prior.some(k=>byId.get(k).kind==='comic') && comics.every(k=>oldIndex.get(k)!==oldPage)) separated++;
    if(comics.some(k=>oldIndex.get(k)!==oldPage)) newPairs++;
  }
  return [separated, newPairs, moved, changedSheet, -Math.abs(slots.length-oldSlots.length)];
}

function better(a,b) {
  for(let i=0;i<a.length;i++) if(a[i]!==b[i]) return a[i]>b[i];
  return false;
}

function keepNonArtGroups(pages, artOrder) {
  const slots=new Map();
  const seen=new Set(), placed=new Set();
  for(const page of pages) {
    if(page.kind==='art') seen.add(page.groupId);
    else if(page.kind!=='blank' && !placed.has(page.groupId)) {
      placed.add(page.groupId);
      const i=Math.min(artOrder.length,seen.size);
      if(!slots.has(i)) slots.set(i,[]);
      slots.get(i).push(page.groupId);
    }
  }
  return Array.from({length:artOrder.length+1},(_,i)=>[...(slots.get(i)||[]),...(i<artOrder.length?[artOrder[i]]:[])]).flat();
}

// Once pieces have new partners, move any group still occupying a member's
// former slot when another group can trade places without increasing repeats.
function moveOffOldPages(pages, oldIndex, random) {
  const ids=[...new Set(pages.filter(p=>p.kind==='art').map(p=>p.groupId))];
  const slots=artSlots(pages);
  const groups=ids.map((id,i)=>({id,items:slots[i]}));
  const stayed=(group,position)=>group.items.reduce((n,id)=>n+Number(oldIndex.get(id)===position),0);
  for(let i=0;i<groups.length;i++) {
    const here=stayed(groups[i],i);
    if(!here)continue;
    const start=Math.floor(random()*groups.length);
    for(let step=0;step<groups.length;step++) {
      const j=(start+step)%groups.length;
      if(stayed(groups[j],i)+stayed(groups[i],j)>=here+stayed(groups[j],j))continue;
      [groups[i],groups[j]]=[groups[j],groups[i]];
      break;
    }
  }
  return groups.map(g=>g.id);
}

// Try both free packing and alternative comic/drawing pairs, using the same
// scale and fit rules as print. Page breaks keep an old pairing apart even
// when every source would physically fit on one oversized page.
export function shuffleArt(items, settings, pages, random=Math.random) {
  const slots=artSlots(pages), ids=slots.flat();
  if(ids.length<2) return null;
  const oldIndex=sheetIndex(slots), byId=new Map(items.map(i=>[i.id,i]));
  const natural=ids.map(id=>withBreak(byId.get(id),false));
  let best=null;
  function consider(sequence) {
    const layout=paginate(sequence,settings), nextSlots=artSlots(layout);
    const rank=rankArrangement(nextSlots,slots,oldIndex,byId);
    if(!best || better(rank,best.rank)) best={sequence,layout,rank};
  }
  const rounds=ids.length>100?3:6;
  for(let n=0;n<rounds;n++) {
    const comics=shuffled(natural.filter(i=>i.kind==='comic'),random);
    const drawings=shuffled(natural.filter(i=>i.kind==='drawing'),random);
    const groupOrder=shuffled(slots,random);
    const mixed=[];
    for(const slot of groupOrder) {
      const hosts=slot.filter(id=>byId.get(id).kind==='comic').map(()=>comics.pop());
      const oldHostPages=new Set(hosts.map(i=>oldIndex.get(i.id)));
      const group=hosts.slice();
      for(let j=hosts.length;j<slot.length;j++) {
        const other=drawings.findIndex(i=>!oldHostPages.has(oldIndex.get(i.id)));
        group.push(drawings.splice(other<0?0:other,1)[0]);
      }
      group.forEach((item,i)=>mixed.push(withBreak(item,!!mixed.length && i===0)));
    }
    consider(mixed);
    const loose=shuffled(natural,random);
    consider(loose);
    // Split a run at a repeat pairing. This also handles a book that has
    // just one comic and one drawing and needs a separate page for each.
    const group=[];
    consider(loose.map((item,i)=>{
      const repeat=group.some(other=>other.kind!==item.kind && oldIndex.get(other.id)===oldIndex.get(item.id));
      const split=repeat || (slots.length===1 && i===Math.ceil(loose.length/2));
      if(split) group.length=0;
      group.push(item);
      return withBreak(item,split);
    }));
  }
  // A deterministic alternative also works with a single kind of artwork or
  // a random draw that happens to repeat the previous order.
  consider([...natural.slice(1),natural[0]]);
  const newItems=best.sequence.slice();
  let cursor=0;
  return {
    items:items.map(item=>oldIndex.has(item.id)?newItems[cursor++]:item),
    order:keepNonArtGroups(pages,moveOffOldPages(best.layout,oldIndex,random)),
    newPairs:best.rank[1],
  };
}
