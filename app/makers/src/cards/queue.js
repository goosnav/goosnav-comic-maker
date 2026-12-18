// A scan is committed as a group. Review state belongs to a single card.
// Keep these two lifecycles separate so reviewing never drives discovery.
import {fullPage,newEntry} from './project.js';

const baseName = path => path.split('/').at(-1).replace(/\.[^.]+$/,'');
export function orderByScan(deck) {
  const order=new Map(deck.pages.map((page,i)=>[page.id,i]));
  deck.entries.sort((a,b)=>(order.get(a.pageId)??-1)-(order.get(b.pageId)??-1));
}

export function registerScans(deck,sources,files,{restoreDeleted=false}={}) {
  const existing=new Map(deck.pages.map(p=>[p.path,p]));
  const removed=new Map(deck.removedScans?.map(p=>[p.path,p]));
  const ids=new Set(deck.entries.map(e=>e.card.id));
  const added=[],pending=[],warnings=[];
  let linked=0,duplicates=0,excluded=0;
  for(const {path,file,card} of files) {
    const deleted=removed.get(path);
    if(deleted && !restoreDeleted && deleted.size===file.size && deleted.modified===file.lastModified) {
      excluded++;
      continue;
    }
    removed.delete(path);
    const prev=existing.get(path);
    if(prev) {
      if(prev.size!==file.size || (prev.modified && file.lastModified && prev.modified!==file.lastModified)) {
        warnings.push('Source changed at '+path+'. Use the original scan to retain its drawing coordinates.');
        continue;
      }
      if(!sources.has(prev.id)) {sources.set(prev.id,file);linked++;}
      else duplicates++;
      if(prev.state!=='ready')pending.push(prev);
      continue;
    }
    const page={id:crypto.randomUUID(),path,size:file.size,mime:file.type,modified:file.lastModified,state:card?'ready':'pending'};
    deck.pages.push(page);existing.set(path,page);sources.set(page.id,file);added.push(page);
    if(card) {
      const fields={...card};
      if(ids.has(fields.id))fields.id=crypto.randomUUID();
      const entry=newEntry(page.id,fullPage(),fields,'ready');
      ids.add(entry.card.id);deck.entries.push(entry);
    } else pending.push(page);
  }
  if(removed.size)deck.removedScans=[...removed.values()];
  else delete deck.removedScans;
  if(excluded)warnings.push('Left out '+excluded+' previously deleted '+(excluded===1?'scan':'scans')+'. To scan again, turn on Include deleted scans in Sources.');
  if(added.length && deck.title==='Untitled deck')
    deck.title=added[0].path.includes('/')?added[0].path.split('/')[0]:'Goosklerf deck';
  return {added,pending:[...new Set(pending)],warnings,linked,duplicates};
}

export async function scanFiles(deck,sources,pages,{detect,signal,progress,commit}) {
  let count=0,failed=0;
  const warnings=[];
  for(const [index,page] of pages.entries()){
    signal.throwIfAborted();
    if(page.state==='ready')continue;
    const file=sources.get(page.id);
    if(!file)throw Error('Reconnect '+page.path+' in Sources to scan it.');
    const report=(sheet=0,total=1)=>progress({index,total:pages.length,page,sheet,sheets:total,count});
    report();
    // Give the browser a chance to show progress and deliver Cancel even
    // with hundreds of small files cached locally.
    await new Promise(resolve=>setTimeout(resolve,0));
    signal.throwIfAborted();
    const issues=[];
    let entries=[];
    try {
      const regions=await detect(file,{signal,onPage:report,onIssue:message=>issues.push(message)});
      signal.throwIfAborted();
      if(!regions.length)throw Error('No readable image pages.');
      const name=baseName(page.path);
      entries=regions.map((r,i)=>newEntry(page.id,r,{type:deck.defaults.type,
        name:regions.length>1?name+' '+(i+1):name}));
    } catch(error) {
      if(signal.aborted || error.name==='AbortError')throw error;
      failed++;page.state='error';page.error=error.message;
      issues.push(error.message);
    }
    if(entries.length) {
      for(const entry of entries)deck.entries.push(entry);
      page.state='ready';delete page.error;
      count+=entries.length;
    }
    if(issues.length)page.issues=issues;
    else delete page.issues;
    warnings.push(...issues.map(message=>page.path+' · '+message));
    commit(page,entries);
  }
  return {count,failed,warnings};
}

// Never discard a shared scan, background or booster illustration. Retain
// references for one Undo only. No duplicate image bytes or file writes.
export function deleteCard(deck,sources,entry) {
  const index=deck.entries.indexOf(entry);
  if(index<0)throw Error('This card is no longer in the deck.');
  const current=deck.current;
  deck.entries.splice(index,1);
  if(current===entry.id)deck.current=(deck.entries[index]??deck.entries.at(-1))?.id??null;
  const pageIndex=deck.pages.findIndex(p=>p.id===entry.pageId);
  const page=pageIndex>=0 && !deck.entries.some(e=>e.pageId===entry.pageId)
    ?deck.pages.splice(pageIndex,1)[0]:null;
  // A draft reconnects by choosing the same folder. Do not resurrect a
  // removed sheet on reconnect. Only a file signature is needed for this.
  const priorRemoved=deck.removedScans;
  if(page && !page.builtin && page.path.includes('/')) {
    const {path,size,modified}=page;
    deck.removedScans=[...(priorRemoved??[]),{path,size,modified}];
  }
  const removed=new Map();
  for(const id of [page?.id,entry.backgroundSource?.id,entry.colorSource?.id,entry.colorSource?.project?.id]){
    if(!id || !sources.has(id) || deck.booster?.source?.id===id ||
       deck.pages.some(p=>p.id===id) || deck.entries.some(e=>e.backgroundSource?.id===id))continue;
    removed.set(id,sources.get(id));sources.delete(id);
  }
  return ()=>{
    if(deck.entries.includes(entry))return;
    if(priorRemoved)deck.removedScans=priorRemoved;
    else delete deck.removedScans;
    if(page)deck.pages.splice(pageIndex,0,page);
    for(const [id,file] of removed)sources.set(id,file);
    deck.entries.splice(index,0,entry);orderByScan(deck);
    deck.current=entry.id;
  };
}
