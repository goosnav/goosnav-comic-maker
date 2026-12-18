import {openScan,releaseImage} from './drawing-source.js';
import {wholePage} from './drawing-regions.js';

const states={draft:'Needs review',ready:'Finished',skipped:'Skipped'};
const count=(n,word)=>n+' '+word+(n===1?'':'s');

// Thumbnails are disposable source crops, never project assets. Reuse the
// live scan during import, then lazily rebuild visible crops after reopening.
export function createQueueView(list,{select,visit,remove,skip,sourceFor,blocked}) {
  const thumbs=new WeakMap(), sections=new Map(), rows=new Map(), visible=new Set();
  const scratch=document.createElement('canvas');
  const ctx=scratch.getContext('2d');
  scratch.width=scratch.height=72;
  let timer,running=false,selected=null;
  function preview(region,image,key=region) {
    try {
      const w=region.w*image.width,h=region.h*image.height,s=70/Math.max(w,h);
      ctx.fillStyle='white';ctx.fillRect(0,0,72,72);
      ctx.drawImage(image,image.width*region.x,image.height*region.y,w,h,(72-w*s)/2,(72-h*s)/2,w*s,h*s);
      thumbs.set(key,scratch.toDataURL('image/jpeg',.8));
    } catch { /* A thumbnail failure never stops a scan or export. */ }
  }
  function schedule() {
    clearTimeout(timer);
    if(visible.size && !running)timer=setTimeout(loadVisible,140);
  }
  async function loadVisible() {
    if(blocked()){schedule();return;}
    running=true;
    try {
      while(visible.size && !blocked()) {
        const section=visible.values().next().value;
        visible.delete(section);
        if(!section.isConnected)continue;
        for(const image of section.querySelectorAll('img:not([src])')){
          const source=image.colorSource;
          if(!source || !sourceFor(source))continue;
          try {
            const color=await (await openScan(sourceFor(source))).read();
            preview(wholePage,color,source);
            releaseImage(color);
            if(image.colorSource===source && thumbs.has(source))image.src=thumbs.get(source);
          } catch { /* Fall back to the original scan thumbnail. */ }
        }
        const file=sourceFor(section.page);
        if(!file || !section.querySelector('img:not([src])'))continue;
        try {
          const scan=await openScan(file),pages=new Map();
          for(const image of section.querySelectorAll('img:not([src])')){
            const i=image.region.page??0;
            if(!pages.has(i))pages.set(i,[]);
            pages.get(i).push(image);
          }
          for(const [i,images] of pages){
            if(!section.isConnected)break;
            const sheet=await scan.read(i);
            try {
              for(const image of images){
                preview(image.region,sheet);
                if(!image.hasAttribute('src') && thumbs.has(image.region))image.src=thumbs.get(image.region);
              }
            } finally {releaseImage(sheet);}
          }
        } catch { /* The proof provides the full reconnect or decode error. */ }
        await new Promise(resolve=>setTimeout(resolve,0));
      }
    } finally {running=false;schedule();}
  }
  const observer=new IntersectionObserver(changes=>{
    for(const {target,isIntersecting} of changes) {
      if(isIntersecting && target.isConnected)visible.add(target);
      else visible.delete(target);
    }
    schedule();
  },{root:list});
  function button(text,cls,handler) {
    const b=document.createElement('button');
    b.type='button';b.className=cls;b.textContent=text;b.onclick=handler;
    return b;
  }
  function renderGroup(page,entries,current) {
    const section=sections.get(page);
    section.replaceChildren();
    if(page) {
      const name=page.path.split('/').slice(page.path.includes('/')?1:0).join('/');
      const prefix=page.state==='pending'?'Scan · ':page.state==='error'?'Retry · ':'';
      const head=button(prefix+name,'ck-page',()=>visit(page));
      head.title=[page.path,...(page.issues??[])].join('\n');
      const total=document.createElement('span');
      total.textContent=page.state==='ready'?String(entries.length):page.state==='error'?'!':'…';
      total.setAttribute('aria-label',page.state==='ready'?count(entries.length,'card'):page.state);
      head.append(total);section.append(head);
      if(page.state==='error')section.append(button('Skip unreadable scan','ck-skip-file',()=>skip(page)));
    }
    for(const [index,entry] of entries.entries()) {
      const wrap=document.createElement('div');wrap.className='ck-queue-item';
      const b=button('','ck-row',()=>select(entry));
      b.dataset.entry=entry.id;
      b.setAttribute('aria-current',String(current===entry.id));
      if(current===entry.id)selected=b;
      const caption=document.createElement('span'),name=document.createElement('span'),info=document.createElement('small');
      name.className='ck-entry-name';
      const prefix=entries.length>1?(index+1)+' / '+entries.length+' · ':'';
      caption.append(name,info);
      let img;
      if(page) {
        img=document.createElement('img');img.alt='';img.region=entry.region;
        b.append(img);
      }
      b.append(caption);
      const del=button('','ck-delete',()=>remove(entry));
      del.title='Delete card';
      rows.set(entry,{b,name,info,del,prefix,img,section});
      updateEntry(entry);
      del.innerHTML='<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><path d="M2 4h12M6 4V2h4v2M4 5l.7 9h6.6l.7-9M7 6v6m2-6v6"/></svg>';
      wrap.append(b,del);section.append(wrap);
    }
    if(page && section.querySelector('img:not([src])'))observer.observe(section);
  }
  function render(deck) {
    observer.disconnect();visible.clear();sections.clear();rows.clear();selected=null;
    const groups=new Map([[null,[]],...deck.pages.map(p=>[p.id,[]])]);
    for(const entry of deck.entries)groups.get(entry.pageId).push(entry);
    const frag=document.createDocumentFragment();
    for(const page of [null,...deck.pages]){
      const section=document.createElement('div');
      section.page=page;sections.set(page,section);
      renderGroup(page,groups.get(page?.id??null),deck.current);
      frag.append(section);
    }
    list.replaceChildren(frag);
  }
  function updateEntry(entry) {
    const row=rows.get(entry);
    if(!row)return;
    row.name.textContent=entry.card.name||'Untitled card';
    row.del.setAttribute('aria-label','Delete card '+row.name.textContent);
    const color=entry.colorFailed?' · Color failed':entry.colorSource?' · Colored':'';
    row.info.textContent=row.prefix+states[entry.state]+color;
    const {img,section}=row;
    if(img && (!img.hasAttribute('src') || img.colorSource!==entry.colorSource)) {
      img.colorSource=entry.colorSource;
      const thumb=thumbs.get(entry.colorSource || entry.region);
      if(thumb)img.src=thumb;
      else if(img.hasAttribute('src')) {
        img.removeAttribute('src');
        observer.unobserve(section);observer.observe(section);
      }
    }
  }
  function show(entry) {
    const next=rows.get(entry)?.b;
    if(!next)return;
    if(selected!==next){
      selected?.setAttribute('aria-current','false');
      selected=next;
      selected.setAttribute('aria-current','true');
    }
    const area=list.getBoundingClientRect(), bounds=selected.getBoundingClientRect();
    if(bounds.top<area.top)list.scrollTop+=bounds.top-area.top;
    else if(bounds.bottom>area.bottom)list.scrollTop+=bounds.bottom-area.bottom;
  }
  return {preview,render,renderGroup,updateEntry,show};
}
