import {createEssayEditor} from './essay-editor.js';
import {essayGroupId, validateEssay} from './essay-layout.js';
import {removeFromBook} from './remove.js';
import {shuffleArt} from './shuffle.js';
import {paginate, movePage, bookSettings, usesFullScan, sourceBounds} from './layout.js';
import {BOOK_FONTS, loadBookFont, releaseBookFont, coverGeometry, renderBookPage, renderBookCover, exportFullBookPDF, exportBookPDF, exportCoverPDF, processBookArtwork} from './press.js';
import {bookImageFiles, bookArtwork, inspectBookFile, editBookSource, addBookDrawing, refreshBookPanels, renderBookRegion, clearBookImageCache} from './sources.js';
import {bookDefaults, newBook, packBook, unpackBook, validateBook, labelLayouts} from './project.js';
import {buildBookView, formats, syncFrameControls} from './view.js';
import {createFrameMeter} from './frame-meter.js';
import {isAutoFrame} from './frame-plan.js';
import {spacingMethods} from './panel-spacing.js';
import {readRecord, updateRecord} from '../storage.mjs';
import {saveToDownloads, offerBrowserDownload, openDownloads} from './downloads.js';
import {exportName} from '../cards/project.js';
import {editSurface} from '../paint/surface-editor.js';
import {confirmAction} from '../ui/confirm.js';

const draftKey = 'goosnav:book-maker:1';
const automatic=item=>item.kind==='comic' && !item.coverOnly && !item.panelsEdited && !['crop','scan'].includes(item.capture);
const inches = n => String(Number(n.toFixed(3)));
const filename = path => path.split('/').at(-1);
const filePath = f => f.webkitRelativePath || f.name;
const pause = () => new Promise(resolve=>setTimeout(resolve,0));

export function mount(root, services = {}) {
  buildBookView(root,BOOK_FONTS);
  const $ = selector=>root.querySelector(selector);
  const all = selector=>[...root.querySelectorAll(selector)];
  const part = key=>$('[data-part="'+key+'"]');
  const input = key=>$('[data-input="'+key+'"]');
  const button = key=>$('[data-act="'+key+'"]');
  const dialog = key=>$('[data-dialog="'+key+'"]');
  const setupField = key=>$('[data-setup="'+key+'"]');
  const status = text=>{ part('status').textContent=text; };
  let book=newBook(), blobs=new Map(), pages=[], selectedPage=null, selectedItem=null;
  let tab='page', list='pages', importKind='comic', customFamily=null;
  let action=null, revision=0, edits=0, saved=0, timer, write=Promise.resolve(), writeError='';
  let dragId=null, observer=null, artVersion=0, proofTicket=0, activePaint=null, painting=false, pendingProof=false;
  let letteringTimer, lastShuffle=null;
  let drawingView='highlight', selectedPanel=null;
  const essayHistory=[], removalHistory=[];
  const writeEssay=createEssayEditor(dialog('essay'),applyEssay,()=>saveJob(saveProject));
  const frameMeter=createFrameMeter();
  let measurement;
  const thumbnails = new Map();
  const currentPage = ()=>pages.find(p=>p.id===selectedPage);
  const currentEssay = ()=>book.essays.find(essay=>essay.id===currentPage()?.essayId);
  const currentItem = ()=>book.items.find(i=>i.id===selectedItem);
  const onPage = ()=>currentPage()?.placements.some(p=>p.itemId===selectedItem);
  const selectedPlacement = ()=>{
    const places=currentPage()?.placements.filter(p=>p.itemId===selectedItem) || [];
    return places.find(p=>p.panelIndex===selectedPanel) || places[0];
  };
  const selectedDrawing = ()=>tab==='page' && currentItem()?.kind==='drawing';
  const detachedItem = ()=>tab==='page' && ((list==='sources' && !onPage()) ||
    (selectedDrawing() && drawingView==='isolate')) ? currentItem() : null;
  const interiorItems = ()=>book.items.filter(i=>!i.coverOnly && !i.excluded);
  const needsReview = item=>item.warning && (!item.excluded || item.id===book.settings.coverArtId) &&
    !usesFullScan(item,book.settings) && item.capture!=='crop';
  const reviewList = ()=>book.items.filter(needsReview);
  const missing = ()=>book.files.filter(f=>!blobs.has(f.id));
  const sourceFor = item=>{
    const blob=blobs.get(item.fileId);
    if (!blob) throw Error('Reconnect '+(book.files.find(f=>f.id===item.fileId)?.path || item.name)+' in Project, or open the saved .gsbook.');
    return blob;
  };
  const renderOptions = (maxWidth,signal)=>({maxWidth,signal,customFamily,sourceFor,pageInk:book.pageInk});
  const close = ()=>all('.bk-dialog[open]').forEach(d=>d.close());
  function flush() {
    clearTimeout(timer);
    write=write.catch(()=>{}).then(async()=>{
      if (saved===edits) return;
      const stamp=edits,snapshot=structuredClone(book);
      const next=await updateRecord(draftKey,old=>{
        if ((old?.revision || 0)!==revision) throw Error('Another window edited this book. Save a project to keep this window’s changes.');
        return {revision:revision+1,book:snapshot};
      });
      revision=next.revision; saved=stamp;writeError='';
    }).catch(e=>{writeError=e.message || 'Draft storage unavailable. Save a project in Downloads.';status(writeError);});
    return write;
  }
  function changed(preserve) {
    if(preserve!=='essay') {essayHistory.length=0;button('undoEssay').hidden=true;}
    if(preserve!=='drawing')removalHistory.length=0;
    button('undoDrawing').hidden=!removalHistory.length;
    button('undoDrawing').textContent=removalHistory.at(-1)?.rescan?'Undo rescan':'Undo delete';
    part('report').hidden=part('processSummary').hidden=true;
    button('process').textContent='Run processing';
    if(preserve!=='shuffle' && lastShuffle) {lastShuffle=null;button('undoShuffle').hidden=true;}
    edits++;clearTimeout(timer);timer=setTimeout(flush,240);
  }
  window.addEventListener('pagehide',flush);
  document.addEventListener('visibilitychange',()=>{if(document.hidden) flush();});
  function addNotes(messages) {
    if (!messages.length) return;
    const notes=part('notes');notes.hidden=false;
    for(const message of messages) {const li=document.createElement('li');li.textContent=message;notes.querySelector('ul').append(li);}
  }
  function setFamily(name) {
    if (customFamily && customFamily!==name) releaseBookFont(customFamily);
    customFamily=name;
  }
  async function restoreFont() {
    const blob=blobs.get(book.customFontId);
    if(blob) setFamily(await loadBookFont(blob));
  }
  function checkFont() {
    if(book.settings.font==='custom' && !customFamily) throw Error('Reconnect the custom font with Load font, or choose a Goosnav typeface.');
  }
  function nameFor(page) {
    if (!page) return 'Book pages';
    if(page.kind==='essay')return book.essays.find(essay=>essay.id===page.essayId)?.title || 'Untitled essay';
    if(page.kind==='title') return 'Title page';
    if(page.kind==='credits') return 'Copyright & credits';
    if(page.kind==='blank') return 'Spread alignment';
    const ids=new Set(page.placements.map(p=>p.itemId));
    const first=book.items.find(i=>i.id===page.placements[0]?.itemId);
    return ids.size===1 ? first?.name || 'Artwork' : ids.size+' pieces';
  }
  function options(el,pairs,selected) {
    const children=pairs.map(([value,name])=>new Option(name,value));
    el.replaceChildren(...children);el.value=selected ?? '';
  }
  function releaseCanvas(canvas) { if(canvas) canvas.width=canvas.height=1; }
  function replaceProof(target,child) {
    const old=target.querySelector('canvas');
    target.replaceChildren(child);
    if(old && old!==child) releaseCanvas(old);
    target.removeAttribute('aria-busy');
  }
  // Keep the selection outside the canvas so it never reaches a print,
  // thumbnail, paint layer or captured image. Placements are in trim inches.
  function showPreview(target,canvas) {
    const placement=tab==='page' && drawingView==='highlight' && selectedPlacement();
    if(placement) {
      const frame=document.createElement('div'),box=document.createElement('span');
      frame.className='bk-selected-page';
      box.className='bk-highlight';
      box.setAttribute('aria-hidden','true');
      const {x,y,w,h}=placement, {width,height}=book.settings;
      Object.assign(box.style,{left:100*x/width+'%',top:100*y/height+'%',width:100*w/width+'%',height:100*h/height+'%'});
      canvas.setAttribute('aria-label',nameFor(currentPage())+' · Highlighted '+currentItem().name);
      if(target===part('paper'))canvas.onclick=event=>{
        const rect=canvas.getBoundingClientRect();
        const x=(event.clientX-rect.left)*width/rect.width,y=(event.clientY-rect.top)*height/rect.height;
        const hit=currentPage()?.placements.find(p=>x>=p.x && x<=p.x+p.w && y>=p.y && y<=p.y+p.h);
        if(hit)selectArtwork(hit.itemId,hit.panelIndex);
      };
      frame.append(canvas,box);
      replaceProof(target,frame);
    } else {
      if(detachedItem())canvas.setAttribute('aria-label',currentItem().name);
      replaceProof(target,canvas);
    }
  }
  function messageNode(text) { const p=document.createElement('p');p.textContent=text;return p; }
  async function proof(page,cover,width,signal) {
    checkFont();
    const opts=renderOptions(width,signal);
    if(cover) return renderBookCover(pages,book.items,book.settings,opts);
    if(!page) throw Error('Add artwork or an essay to begin.');
    return renderBookPage(page,book.items,book.settings,opts);
  }
  async function mainProof(width, signal) {
    const separate=detachedItem();
    if(separate) {
      const {crop,panels}=bookArtwork(separate,book.settings);
      return renderBookRegion(sourceFor(separate),separate,crop,{settings:book.settings,maxSide:width,panels});
    }
    return proof(currentPage(),tab==='cover',width,signal);
  }
  async function paintPage(signal) {
    const cover=tab==='cover',page=currentPage(),id=cover?'cover':page?.id;
    if(!id || detachedItem())return;
    checkFont();
    const opts={...renderOptions(1600,signal),pageInk:{},guides:false};
    const base=cover ? await renderBookCover(pages,book.items,book.settings,opts) : await renderBookPage(page,book.items,book.settings,opts);
    try {
      const before=book.pageInk[id] || [];
      const strokes=await editSurface(base,{title:cover?'Paint wrap cover':'Paint page '+page.number+' · '+nameFor(page),strokes:before});
      if(!strokes || strokes===before)return;
      if(strokes.length)book.pageInk[id]=strokes;
      else delete book.pageInk[id];
      changed();rebuild();status(cover?'Cover paint updated.':'Page paint updated.');
    } finally {releaseCanvas(base);}
  }
  // One proof or thumbnail at a time. Off-screen pages keep only their rectangles.
  async function paint() {
    if(painting || action) return;
    painting=true;
    try {
      while(!action && (pendingProof || thumbnails.size)) {
        const main=pendingProof;
        let page,id,target;
        const version=artVersion,ticket=proofTicket;
        const cover=main && tab==='cover';
        if(main) {pendingProof=false;page=currentPage();target=part('paper');}
        else {
          [id,target]=thumbnails.entries().next().value;thumbnails.delete(id);
          if(!target.isConnected || target.querySelector('canvas')) continue;
          page=pages.find(p=>p.id===id);if(!page) continue;
        }
        const worker=new AbortController();activePaint=worker;
        try {
          const canvas=main?await mainProof(1050,worker.signal):await proof(page,false,145,worker.signal);
          if(!worker.signal.aborted && version===artVersion && (!main || ticket===proofTicket) && (main || target.dataset.visible==='true') && target.isConnected) {
            canvas.setAttribute('aria-label',cover?'Wrap cover proof':nameFor(page));
            if(main)showPreview(target,canvas);
            else replaceProof(target,canvas);
          } else releaseCanvas(canvas);
        } catch(error) {
          if(main && !worker.signal.aborted && ticket===proofTicket) replaceProof(target,messageNode(error.message));
        } finally {
          if(!main && worker.signal.aborted && target.isConnected && target.dataset.visible==='true' && !target.querySelector('canvas'))
            thumbnails.set(id,target);
          if(activePaint===worker)activePaint=null;
        }
      }
    } finally { painting=false; }
  }
  function requestProof() {
    pendingProof=true;proofTicket++;activePaint?.abort();
    // Never leave the previous scan under the new page's name and controls
    // while a large TIFF is decoding.
    const paper=part('paper');
    const id=tab==='cover'?'cover':detachedItem()?.id || selectedPage;
    const key=artVersion+'/'+id+'/'+tab+'/'+drawingView;
    if(paper.dataset.proof!==key) {
      paper.dataset.proof=key;
      replaceProof(paper,messageNode('Preparing proof…'));
      paper.setAttribute('aria-busy','true');
    }
    void paint();
  }
  function updateNavigation() {
    button('shuffle').disabled=interiorItems().length<2;
    button('undoShuffle').hidden=!lastShuffle;
    for(const el of all('[data-list]')) el.setAttribute('aria-pressed',String(el.dataset.list===list));
    for(const el of all('[data-tab]')) el.setAttribute('aria-pressed',String(el.dataset.tab===tab));
    for(const el of all('[data-pane]')) el.hidden=el.dataset.pane!==tab;
    for(const el of all('[data-page-id]')) el.setAttribute('aria-current',String(tab!=='cover' && el.dataset.pageId===selectedPage));
    for(const el of all('[data-source-id]')) el.setAttribute('aria-current',String(el.dataset.sourceId===selectedItem));
    const page=currentPage(), index=pages.indexOf(page);
    const groups=[...new Set(pages.filter(p=>p.kind!=='blank').map(p=>p.groupId))];
    const at=groups.indexOf(page?.groupId),canMove=list==='pages' && page && page.kind!=='blank' && tab!=='cover';
    for(const [key,direction] of [['earlier','earlier'],['later','later']]) {
      const label='Move '+(page?.kind==='essay'?'essay':'page')+' '+direction;
      button(key).setAttribute('aria-label',label);button(key).title=label;
    }
    button('earlier').disabled=!canMove || at<=0;button('later').disabled=!canMove || at===groups.length-1;
    button('prev').disabled=tab==='cover' || index<=0;button('next').disabled=tab==='cover' || index<0 || index===pages.length-1;
    part('listCount').textContent=list==='pages'?`${pages.length} ${pages.length===1?'page':'pages'}`:`${book.items.length} sources`;
  }
  function selectPage(page) {
    if(!page) return;
    const wasSources=list==='sources';
    selectedPage=page.id;selectedPanel=null;tab='page';list='pages';
    const ids=page.placements.map(p=>p.itemId);
    selectedItem=ids.includes(selectedItem)?selectedItem:ids[0] || null;
    if(wasSources)renderList();
    inspector();updateNavigation();requestProof();
    const rail=part('list'),active=rail.querySelector('[aria-current=true]');
    if(active) {
      const b=active.getBoundingClientRect(),r=rail.getBoundingClientRect();
      if(b.top<r.top)rail.scrollTop+=b.top-r.top;
      if(b.bottom>r.bottom)rail.scrollTop+=b.bottom-r.bottom;
      if(b.left<r.left)rail.scrollLeft+=b.left-r.left;
      if(b.right>r.right)rail.scrollLeft+=b.right-r.right;
    }
  }
  function selectArtwork(id,panel=null) {
    selectedItem=id;selectedPanel=panel;
    inspector();updateNavigation();
    // Changing the selection on a finished page needs only a different outline.
    const canvas=part('paper').querySelector('.bk-selected-page canvas');
    if(canvas && drawingView==='highlight' && onPage())showPreview(part('paper'),canvas);
    else requestProof();
    if(list==='sources')part('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function selectSource(id) {
    selectedPanel=null;
    selectedItem=id; const item=currentItem();if(!item) return;
    const page=currentPage()?.placements.some(p=>p.itemId===id)?currentPage():pages.find(p=>p.placements.some(place=>place.itemId===id));
    if(page) selectedPage=page.id;
    tab='page';list='sources';inspector();updateNavigation();requestProof();
  }
  function reviewSource() {
    close();
    const pending=reviewList();
    const item=pending.find(i=>i.id===selectedItem) || pending[0];
    if(!item)return;
    selectSource(item.id);renderList();
    part('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    void job(()=>editSource());
  }
  function move(from,to) {
    if(!from || !to || pages.find(p=>p.id===from)?.groupId===pages.find(p=>p.id===to)?.groupId) return;
    const essayMove=pages.find(p=>p.id===from)?.kind==='essay';
    if(essayMove)rememberEssay('move');
    book.order=movePage(pages,from,to);selectedPage=from;tab='page';
    changed(essayMove?'essay':null);rebuild();part('list').querySelector('[aria-current=true]')?.focus();
    status('Page order and folios updated.');
  }
  // One undo step restores a whole section, including its position between art groups.
  function rememberEssay(label) {
    if(essayHistory.length===30)essayHistory.shift();
    essayHistory.push({label,essays:book.essays,order:book.order,page:selectedPage});
    button('undoEssay').textContent='Undo essay '+label;
    button('undoEssay').hidden=false;
  }
  function applyEssay(essay) {
    validateEssay(essay);
    if(![essay.title,essay.author,essay.body].some(text=>text.trim()))throw Error('Write a title or some text for the essay.');
    const existing=book.essays.some(entry=>entry.id===essay.id);
    const essays=existing?book.essays.map(entry=>entry.id===essay.id?essay:entry):[...book.essays,essay];
    const group=essayGroupId(essay.id);
    let order=book.order;
    if(!existing) {
      order=[...new Set(pages.filter(p=>p.kind!=='blank').map(p=>p.groupId))];
      const anchor=pages.find(p=>p.id===selectedPage);
      const next=anchor?.kind==='blank'?pages[pages.indexOf(anchor)+1]:null;
      const index=next?order.indexOf(next.groupId):anchor?order.indexOf(anchor.groupId)+1:order.length;
      order.splice(Math.max(0,index),0,group);
    }
    // Validate before replacing the source so a bad trim or an oversized
    // setting leaves the manuscript in the open editor for correction.
    const preview=paginate(interiorItems(),book.settings,order,essays);
    rememberEssay(existing?'edit':'insertion');
    book.essays=essays;book.order=order;tab='page';list='pages';selectedItem=null;
    const leaves=preview.filter(p=>p.essayId===essay.id);
    const focus=leaves.find(p=>p.id===selectedPage) || leaves[0];
    changed('essay');rebuild({focusPage:focus.id});
    status('Essay '+(existing?'updated':'inserted')+' · '+leaves.length+' '+(leaves.length===1?'page':'pages')+'.');
  }
  function deleteEssay() {
    const essay=currentEssay();if(!essay)return;
    rememberEssay('deletion');
    book.essays=book.essays.filter(entry=>entry.id!==essay.id);
    book.order=book.order.filter(id=>id!==essayGroupId(essay.id));
    changed('essay');rebuild();status('Essay deleted.');
    button('undoEssay').focus();
  }
  function undoEssay() {
    const previous=essayHistory.pop();if(!previous)return;
    book.essays=previous.essays;book.order=previous.order;
    tab='page';list='pages';selectedItem=null;
    changed('essay');rebuild({focusPage:previous.page});
    button('undoEssay').hidden=!essayHistory.length;
    if(essayHistory.length)button('undoEssay').textContent='Undo essay '+essayHistory.at(-1).label;
    status('Undid essay '+previous.label+'.');
  }
  function remix() {
    const next=shuffleArt(book.items,book.settings,pages);
    if(!next) return;
    lastShuffle={items:book.items,order:book.order,page:selectedPage,item:selectedItem};
    book.items=next.items;book.order=next.order;tab='page';list='pages';
    changed('shuffle');rebuild({focusItem:selectedItem});
    const inkNote=part('unplacedInk').hidden?'':' Select a page to place paint from an earlier layout.';
    status('Art reshuffled.'+(next.newPairs?' '+next.newPairs+' drawing'+(next.newPairs===1?' has':'s have')+' new comic pairings.':'')+inkNote);
  }
  function undoRemix() {
    if(!lastShuffle) return;
    const prior=lastShuffle;
    book.items=prior.items;book.order=prior.order;selectedItem=prior.item;
    tab='page';list='pages';changed();rebuild({focusPage:prior.page});
    status('Previous artwork order and pairings restored.');
  }
  function neighbor(direction) {
    const page=currentPage();if(!page) return;
    const index=pages.indexOf(page);
    for(let i=index+direction;i>=0 && i<pages.length;i+=direction) {
      if(pages[i].kind!=='blank' && pages[i].groupId!==page.groupId) return move(page.id,pages[i].id);
    }
  }
  function replaceDrawings(item,removed,replacements=[]) {
    if(removalHistory.length===30)removalHistory.shift();
    const {items,files,order,settings:{coverArtId}}=book;
    removalHistory.push({items,files,order,coverArtId,item,blob:blobs.get(item.fileId),rescan:!!replacements.length});
    const ids=new Set(removed.map(i=>i.id)),keys=new Set(removed.map(i=>encodeURIComponent(i.id)));
    book.items=items.flatMap(i=>i===item?replacements:ids.has(i.id)?[]:[i]);
    if(ids.has(coverArtId))book.settings.coverArtId=null;
    // Keep the new drawings in the selected drawing's place, including
    // when the page was moved across an essay or manually reordered.
    book.order=order.flatMap(token=>{
      if(!token.startsWith('art/'))return [token];
      const parts=token.split('/').slice(1).flatMap(id=>id===encodeURIComponent(item.id)?
        replacements.map(i=>encodeURIComponent(i.id)):keys.has(id)?[]:[id]);
      return parts.length?['art/'+parts.join('/')]:[];
    });
    // A single scan can supply many drawings, comic panels and cover art.
    if(!book.items.some(other=>other.fileId===item.fileId) && item.fileId!==book.customFontId) {
      book.files=files.filter(file=>file.id!==item.fileId);
      blobs.delete(item.fileId);
      clearBookImageCache();
    }
  }
  function deleteDrawing(item) {
    const index=book.items.indexOf(item);
    if(index<0 || item.kind!=='drawing')return;
    const wasCover=book.settings.coverArtId===item.id;
    replaceDrawings(item,[item]);
    if(selectedItem===item.id)selectedItem=(book.items[index] || book.items.at(-1))?.id || null;
    tab='page';
    changed('drawing');rebuild({focusItem:selectedItem});
    status('Deleted '+item.name+(wasCover?' from the book and cover.':'.')+' Original scan unchanged.');
    (part('list').querySelector('[aria-current=true]') || button('undoDrawing')).focus();
  }
  async function findDrawings(signal) {
    const item=currentItem();
    if(item?.kind!=='drawing')return;
    const name=filename(book.files.find(file=>file.id===item.fileId).path);
    const sheet=item.page??0;
    const previous=book.items.filter(i=>i.kind==='drawing' && i.fileId===item.fileId && (i.page??0)===sheet);
    status('Looking for drawings on '+name+'…');
    const found=await inspectBookFile(sourceFor(item),{kind:'drawing',name,onlyPage:sheet,signal});
    if(!found.length){status('No drawings found. Kept your selections.');return;}
    const cover=previous.some(i=>i.id===book.settings.coverArtId);
    const prompt='Found '+found.length+' on '+name+'. Replace all '+previous.length+' current selections on this sheet? '+
      'This resets their crops, edits and placement.'+(cover?' You’ll need to choose cover artwork again.':'');
    if(!await confirmAction(prompt,{title:'Replace drawings?',accept:'Replace drawings'})){
      status('Kept your selections.');return;
    }
    signal.throwIfAborted();
    replaceDrawings(item,previous,found.map(i=>({...i,fileId:item.fileId,coverOnly:false,excluded:false})));
    tab='page';list='sources';
    changed('drawing');rebuild({focusItem:found[0].id});
    status('Updated '+found.length+' drawings from '+name+'.');
  }
  function elementName(placement) {
    if(currentItem()?.kind==='drawing')return 'drawing';
    return placement?.panelIndex==null?'artwork':'panel '+(placement.panelIndex+1);
  }
  async function removePageContent(page,placement=null) {
    if(!page || action)return;
    const label=placement ? elementName(placement) : 'page '+page.number;
    let message;
    if(page.kind==='essay')message='Delete the text on page '+page.number+'? The remaining essay will reflow.';
    if(page.kind==='blank')message=pages[pages.indexOf(page)+1]?.kind==='essay' ?
      'Delete this blank page and let the essay start on either side?' :
      'Delete this blank page and let the next two pages print without facing each other?';
    if(message && !await confirmAction(message,{title:'Delete page '+page.number+'?',accept:'Delete page'}))return;
    try {
      const next=removeFromBook(book,pages,page.id,placement);
      if(removalHistory.length===30)removalHistory.shift();
      removalHistory.push({book,page:page.id,itemId:placement?.itemId,panel:placement?.panelIndex,label});
      book=next;tab='page';list='pages';selectedPage=page.id;selectedItem=selectedPanel=null;
      if(drawingView==='isolate')drawingView='highlight';
      changed('drawing');rebuild();
      const active=part('list').querySelector('[aria-current=true]');
      (active || button('undoDrawing')).focus();
      active?.scrollIntoView({block:'nearest',inline:'nearest'});
      status('Deleted '+label+'. '+pages.length+(pages.length===1?' page':' pages')+' remaining.');
    } catch(error) {status(error.message);}
  }
  function undoDrawing() {
    const previous=removalHistory.pop();if(!previous)return;
    if(previous.book) {
      book=previous.book;selectedPage=previous.page;selectedItem=previous.itemId;selectedPanel=previous.panel;
      tab='page';list='pages';
      changed('drawing');rebuild();
      part('list').querySelector('[aria-current=true]')?.focus();
      status('Restored '+previous.label+'.');
      return;
    }
    const {items,files,order,coverArtId,item,blob}=previous;
    Object.assign(book,{items,files,order});book.settings.coverArtId=coverArtId;
    if(blob)blobs.set(item.fileId,blob);
    tab='page';list='sources';
    changed('drawing');rebuild({focusItem:item.id});
    part('list').querySelector('[aria-current=true]')?.focus();
    status(previous.rescan?'Restored the previous drawings.':'Restored '+item.name+'.');
  }
  function renderList() {
    observer?.disconnect();thumbnails.clear();
    const container=part('list'),scrollTop=container.scrollTop,scrollLeft=container.scrollLeft,frag=document.createDocumentFragment();
    container.setAttribute('aria-label',list==='pages'?'Page previews':'Imported artwork');
    container.style.setProperty('--book-ratio',book.settings.width/book.settings.height);
    const incoming=[];
    for(const entry of (list==='pages'?pages:book.items)) {
      const wrap=document.createElement('div');wrap.setAttribute('role','listitem');
      const b=document.createElement('button');b.className='bk-leaf';
      if(list==='pages') {
        const label=nameFor(entry),num=entry.number;
        b.dataset.pageId=entry.id;b.draggable=entry.kind!=='blank';b.title='Page '+num+' · '+label;
        const mini=document.createElement('span');mini.className='bk-mini';mini.dataset.thumb=entry.id;mini.setAttribute('aria-hidden','true');
        const caption=document.createElement('span');caption.textContent=num+' · '+label;
        b.append(mini,caption);incoming.push(mini);
        b.onclick=()=>selectPage(entry);
        b.ondragstart=ev=>{dragId=entry.id;ev.dataTransfer.effectAllowed='move';ev.dataTransfer.setData('text/plain',entry.id);};
        b.ondragover=ev=>{if(dragId && entry.kind!=='blank') {ev.preventDefault();ev.dataTransfer.dropEffect='move';b.classList.add('bk-over');}};
        b.ondragleave=()=>b.classList.remove('bk-over');
        b.ondrop=ev=>{ev.preventDefault();b.classList.remove('bk-over');if(dragId && entry.kind!=='blank') move(dragId,entry.id);dragId=null;};
        b.ondragend=()=>{dragId=null;all('.bk-over').forEach(n=>n.classList.remove('bk-over'));};
        b.onkeydown=ev=>{if(ev.altKey && ['ArrowUp','ArrowDown'].includes(ev.key)) {ev.preventDefault();selectPage(entry);neighbor(ev.key==='ArrowUp'?-1:1);}};
      } else {
        b.dataset.sourceId=entry.id;b.classList.add('bk-source-row');
        const name=document.createElement('span');name.textContent=entry.name;
        const kind=document.createElement('span');kind.className='bk-small';
        kind.textContent=entry.coverOnly?'Cover artwork':entry.excluded?'Omitted':entry.kind==='drawing'?'Drawing':entry.panels.length+' panel'+(entry.panels.length===1?'':'s');
        if(needsReview(entry))kind.textContent+=' · Review';
        b.append(name,kind);b.onclick=()=>selectSource(entry.id);
      }
      wrap.append(b);
      if(list==='pages') {
        wrap.className='bk-page-row';
        const remove=document.createElement('button');
        remove.className='bk-delete';
        remove.title='Delete page '+entry.number;
        remove.setAttribute('aria-label',remove.title);
        remove.innerHTML='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4h12M6 4V2h4v2M4 5l.5 9h7l.5-9M7 6v6M9 6v6"/></svg>';
        remove.onclick=()=>removePageContent(entry);
        wrap.append(remove);
      } else if(entry.kind==='drawing') {
        wrap.className='bk-drawing-row';
        const remove=document.createElement('button');
        remove.className='bk-delete';remove.textContent='×';
        remove.title='Delete '+entry.name;remove.setAttribute('aria-label',remove.title);
        remove.onclick=()=>deleteDrawing(entry);
        wrap.append(remove);
      }
      frag.append(wrap);
    }
    for(const c of container.querySelectorAll('canvas'))releaseCanvas(c);
    container.replaceChildren(frag);container.scrollTop=scrollTop;container.scrollLeft=scrollLeft;
    if(incoming.length) {
      observer=new IntersectionObserver(records=>{
        for(const {target,isIntersecting} of records) {
          const id=target.dataset.thumb;
          target.dataset.visible=String(isIntersecting);
          if(!isIntersecting) {
            thumbnails.delete(id);releaseCanvas(target.querySelector('canvas'));target.replaceChildren();
          }
          else if(target.isConnected && !target.querySelector('canvas')) thumbnails.set(id,target);
        }
        void paint();
      },{root:container,rootMargin:'70px'});
      incoming.forEach(n=>observer.observe(n));
    }
    updateNavigation();
  }
  function inspector() {
    const page=currentPage(),item=currentItem(),s=book.settings,cover=tab==='cover';
    const useSource=list==='sources' && !!item;
    const art=useSource || page?.kind==='art';
    const geo=coverGeometry(s,pages.length);
    if(drawingView==='isolate' && !selectedDrawing())drawingView='highlight';
    const separate=detachedItem();
    part('drawingView').hidden=tab!=='page' || !onPage();
    $('[data-view=isolate]').hidden=!selectedDrawing();
    for(const el of all('[data-view]'))el.setAttribute('aria-pressed',String(el.dataset.view===drawingView));
    part('proofTitle').textContent=cover?'Wrap cover':separate?separate.name:nameFor(page);
    part('dimensions').textContent=cover?`${inches(geo.width)} × ${inches(geo.height)} in`:`${inches(s.width)} × ${inches(s.height)} in`;
    part('paper').style.setProperty('--proof-ratio',cover?geo.width/geo.height:s.width/s.height);
    if(separate) {
      part('dimensions').textContent='Source artwork';
      const crop=sourceBounds(separate,s);
      part('paper').style.setProperty('--proof-ratio',(separate.width*crop.w)/(separate.height*crop.h));
    }
    part('position').textContent=separate && !onPage()?(separate.coverOnly?'Cover artwork':'Omitted from book'):cover?'Back · spine · front':page?'Page '+page.number+' of '+pages.length+' · '+page.side:'No pages';
    part('pageTitle').textContent=useSource?item.name:page?.kind==='art'?'On this page':nameFor(page);
    if(page?.kind==='essay') {
      const leaves=pages.filter(p=>p.groupId===page.groupId && p.kind==='essay');
      part('essayRange').textContent=leaves.length===1?'Essay · 1 page':'Essay · page '+(leaves.indexOf(page)+1)+' of '+leaves.length;
    }
    if(page?.kind==='blank') {
      const next=pages[pages.indexOf(page)+1];
      part('blankReason').textContent='The next '+(next?.kind==='essay'?'essay':'spread')+' starts on a '+(next?.side==='right'?'right':'left')+'-hand page.';
    }
    const sections={essay:!useSource && page?.kind==='essay',title:!useSource && page?.kind==='title',
      credits:!useSource && page?.kind==='credits',blank:!useSource && page?.kind==='blank',art};
    for(const el of all('[data-section]')) el.hidden=!sections[el.dataset.section];
    const ids=useSource && !onPage()?[selectedItem]:[...new Set((page?.placements || []).map(p=>p.itemId))];
    options(part('item'),ids.map(id=>[id,book.items.find(i=>i.id===id)?.name || 'Artwork']),selectedItem);
    const count=reviewList().length;
    for(const key of ['review','checkExport']){
      button(key).hidden=!count;
      button(key).textContent='Review '+count+' crop'+(count===1?'':'s')+'…';
    }
    button('redetect').disabled=!book.items.some(i=>automatic(i) && blobs.has(i.fileId));
    button('process').disabled=!interiorItems().length && !s.coverArtId;
    if(item) {
      const full=usesFullScan(item,s),single=full || item.capture==='crop',comic=item.kind==='comic';
      part('capture').parentElement.hidden=!comic || item.coverOnly;
      options(part('capture'),[['','Book default ('+(s.includeScanMargins?'full scan':'panels')+')'],
        ['panels','Panels only'],['crop','Single crop'],['scan','Full scan']],item.capture);
      const layouts=!comic || single?['auto','solo']:Object.keys(labelLayouts);
      options(part('layout'),layouts.map(k=>[k,labelLayouts[k]]),layouts.includes(item.layout)?item.layout:'auto');
      part('spacing').parentElement.hidden=!comic || single || item.panels.length<2 || item.layout==='per-panel';
      options(part('spacing'),[['','Book default ('+spacingMethods[s.panelSpacing]+')'],
        ['natural',spacingMethods.natural],['fill',spacingMethods.fill]],item.panelSpacing);
      const places=page?.placements.filter(p=>p.itemId===item.id) || [];
      const placement=selectedPlacement();
      selectedPanel=placement?.panelIndex ?? null;
      part('panel').parentElement.hidden=places.length<2;
      options(part('panel'),places.map(p=>[p.panelIndex,'Panel '+(p.panelIndex+1)+(p.crop.sideColumn?' · Right column':'')]),selectedPanel);
      part('comicColor').parentElement.hidden=!comic;
      part('comicColor').value=item.finish || 'book';
      button('removeArt').hidden=!placement;
      button('removeArt').textContent='Delete '+elementName(placement);
      const scale=places[0]?.scale;
      part('scale').textContent=(scale?'Printed at '+Math.round(scale*100)+'% of drawn size. ':'')+
        (!comic?'':full?'Full scan with margins. ':single?'Single crop. ':item.panels.length+' selected panel'+(item.panels.length===1?'':'s')+'. ')+
        (needsReview(item)?item.warning:places.length?page?.note || '':'');
      part('include').checked=!item.excluded && !item.coverOnly;part('include').disabled=!!item.coverOnly;
      part('layout').disabled=!!item.coverOnly;
      button('edit').textContent=item.kind==='drawing'?'Edit drawing…':'Edit panels…';
      button('addDrawing').hidden=button('findDrawings').hidden=part('drawingColor').parentElement.hidden=comic;
      part('drawingColor').value=item.edits?.colorMode || 'auto';
    }
    options($('[data-setting=coverArtId]'),[['','No artwork'],...book.items.map(i=>[i.id,i.name])],s.coverArtId);
    for(const el of all('[data-setting]')) {
      const k=el.dataset.setting;
      if(el===document.activeElement && !['checkbox','color'].includes(el.type) && el.tagName!=='SELECT') continue;
      if(el.type==='checkbox') el.checked=!!s[k]; else el.value=s[k]??'';
    }
    syncFrameControls($('[data-setting=frameMode]'),$('[data-setting=frameWidth]'),s.normalizeFrames,measurement);
    $('[data-setting=panelGap]').parentElement.hidden=s.panelSpacing!=='fixed';
    part('preset').value=formats.find(([,w,h])=>s.width===w && s.height===h)?.[0] || '';
    part('spine').textContent='Estimate '+inches(geo.estimatedSpine)+' in · '+Math.ceil(pages.length/2)+' leaves';
    button('zoom').disabled=!cover && !page && !separate;
    button('paint').hidden=!!separate || (!cover && !page);
    button('paint').textContent=cover?'Paint cover…':'Paint page…';
    const present=new Set(pages.map(p=>p.id));
    const unplaced=Object.keys(book.pageInk).filter(id=>id!=='cover' && !present.has(id));
    part('unplacedInk').hidden=!page || !!separate || !unplaced.length;
    if(!part('unplacedInk').hidden) {
      const name=id=>{
        if(id==='title')return 'Title page';
        if(id==='credits')return 'Copyright & credits';
        const names=book.items.filter(i=>id.split('/').includes(encodeURIComponent(i.id))).map(i=>i.name);
        const leaf=/^(spread|sequence)\//.test(id)?' · '+id.split('/').at(-1):'';
        return (names.join(' + ') || 'Previous page')+leaf;
      };
      options(part('paintSource'),unplaced.map(id=>[id,name(id)]),unplaced.includes(part('paintSource').value)?part('paintSource').value:unplaced[0]);
    }
    button('zoom').textContent=!cover && !separate && page?.groupId.startsWith('spread/') && page.kind!=='blank'?'View spread':'Enlarge proof';
  }
  function canMeasure() {return measurement?.missing.length && !measurement.reconnect;}
  async function measureFrames(signal) {
    if(!measurement.missing.length)return;
    button('cancel').hidden=part('progress').hidden=false;
    await frameMeter.measure(measurement.missing,book.settings,sourceFor,signal,progress);
    rebuild({focusItem:selectedItem});
    status(measurement.message);
  }
  function rebuild({focusItem,focusPage}={}) {
    artVersion++;activePaint?.abort();
    const priorPosition=pages.findIndex(p=>p.id===selectedPage);
    measurement=frameMeter.plan(interiorItems(),book.settings,book.order,blobs,book.essays);
    if(isAutoFrame(book.settings))book.settings.frameTarget=measurement.target;
    else delete book.settings.frameTarget;
    pages=measurement.pages;
    if(focusItem)selectedItem=focusItem;
    const candidate=focusItem && (pages.find(p=>p.id===selectedPage && p.placements.some(q=>q.itemId===focusItem)) ||
      pages.find(p=>p.placements.some(q=>q.itemId===focusItem)));
    const chosen=candidate || pages.find(p=>p.id===(focusPage || selectedPage)) ||
      pages.find(p=>p.placements.some(q=>q.itemId===selectedItem)) || pages[Math.max(0,Math.min(pages.length-1,priorPosition))];
    selectedPage=chosen?.id || null;
    if(list!=='sources' && !chosen?.placements.some(p=>p.itemId===selectedItem)) selectedItem=chosen?.placements[0]?.itemId || null;
    renderList();inspector();
    if(focusItem && list==='sources')part('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    if(!action && canMeasure())void job(measureFrames,{progress:true});
    requestProof();
  }
  function saveJob(fn) {
    return job(fn,{progress:true,onError:reason=>{
      part('saveReason').textContent=reason;
      dialog('saveError').querySelector('[data-act=relink]').hidden=!missing().length;
      dialog('saveError').showModal();
    }});
  }
  async function job(fn, {progress=false,onError}={}) {
    if(action) return;
    const ctl=new AbortController();action=ctl;activePaint?.abort();
    $('.bk-work').inert=$('.bk-toolbar').inert=true;
    button('cancel').hidden=!progress;part('progress').hidden=!progress;
    part('progress').removeAttribute('value');
    const prior=measurement;
    try {
      const result=await fn(ctl.signal);
      // Imports and source edits may rebuild several times. Wait until the
      // last rebuild so each new panel is measured once.
      if(measurement!==prior && canMeasure()) {
        const message=part('status').textContent;
        await measureFrames(ctl.signal);
        status(message);
      }
      return result;
    }
    catch(e) {
      if(e.name==='AbortError')status('Cancelled.');
      else {status(e.message);onError?.(e.message);}
    }
    finally {
      action=null;$('.bk-work').inert=$('.bk-toolbar').inert=false;
      button('cancel').hidden=part('progress').hidden=true;
      if(writeError && part('status').textContent!==writeError)status(part('status').textContent+' '+writeError);
      pendingProof=true;void paint();
    }
  }
  function progress(done,total,text) {
    const bar=part('progress');bar.max=Math.max(1,total);bar.value=done;status(text);
  }
  function matchingFile(file) {
    const path=filePath(file);
    const same=book.files.find(f=>f.path===path);
    if(same && (same.size!==file.size || same.modified && file.lastModified && same.modified!==file.lastModified))
      throw Error('A different file uses '+path+'. Rename it, or reconnect the original.');
    return same;
  }
  function fileRecord(file,role) {
    return {id:crypto.randomUUID(),role,path:filePath(file),type:file.type || '',size:file.size,modified:file.lastModified || 0};
  }
  function connectOnly(files) {
    let n=0;
    for(const file of files) {
      const path=filePath(file);
      const candidates=book.files.filter(f=>!blobs.has(f.id) && f.size===file.size &&
        (!file.lastModified || !f.modified || file.lastModified===f.modified) &&
        (f.path===path || path.endsWith('/'+f.path) || (!path.includes('/') && filename(f.path)===path)));
      if(candidates.length===1) {blobs.set(candidates[0].id,file);n++;}
    }
    return n;
  }
  // Older projects only stored rectangles. Recheck those originals once,
  // and never replace a hand-picked crop or reading order on reconnection.
  async function findPanels(signal,legacyOnly=false) {
    const needsEdges=i=>i.kind==='comic' && i.detection==='frames' && i.panels.length>1 && i.panels.some(p=>p.edges===undefined);
    const items=book.items.filter(i=>blobs.has(i.fileId) &&
      (legacyOnly?(automatic(i) && !i.detection) || needsEdges(i):automatic(i)));
    let updated=0;
    try {
      for(const [i,item] of items.entries()) {
        signal.throwIfAborted();
        progress(i,items.length,'Finding panels '+(i+1)+' of '+items.length+' · '+item.name);
        try {
          const next=await refreshBookPanels(sourceFor(item),item,legacyOnly && needsEdges(item));
          signal.throwIfAborted();
          Object.assign(item,next);
          updated++;
        } catch(error) {
          if(error.name==='AbortError')throw error;
          item.warning='Check this scan. '+error.message;
        }
        changed();
        await pause();
      }
    } finally {
      if(items.length)rebuild({focusItem:selectedItem});
    }
    if(!legacyOnly)status('Checked '+updated+' automatic selection'+(updated===1?'':'s')+'. Hand-edited panels kept.');
  }
  async function processArtwork(signal) {
    let total=0,inked=0,expanded=0,reduced=0,mixed=0,unmatched=0;
    const report=part('report'),summary=part('processSummary'),lines=document.createDocumentFragment();
    report.hidden=summary.hidden=true;
    clearBookImageCache();
    if(isAutoFrame(book.settings)) {
      frameMeter.reset();
      rebuild();
      await measureFrames(signal);
    }
    const pageNames=new Map(pages.map(p=>[p.id,'Page '+p.number]));
    await processBookArtwork(pages,book.items,book.settings,{
      sourceFor,signal,
      onProgress:(i,n,name)=>progress(i,n,'Processing '+(i+1)+' of '+n+' · '+name),
      onProcessed:({ink,frame,item,id,panelIndex})=>{
        total++;if(ink)inked++;
        if(!frame)return;
        if(!frame.matched)unmatched++;
        else if(frame.expanded && frame.reduced)mixed++;
        else if(frame.expanded)expanded++;
        else if(frame.reduced)reduced++;
        const change=frame.expanded && frame.reduced?'Expanded and reduced':frame.expanded?'Expanded':frame.reduced?'Reduced':'Kept';
        const li=document.createElement('li');
        li.textContent=(pageNames.get(id) || 'Cover')+' · '+item.name+' · Panel '+(panelIndex+1)+' · '+
          (frame.matched?frame.widths.map(n=>n.toFixed(2)).join(' / ')+' pt · '+change:
            'No complete frame found. Left unchanged.');
        lines.append(li);
      },
    });
    const message=['Processed '+total,inked+' inked',book.settings.normalizeFrames && expanded+' frame'+(expanded===1?'':'s')+' expanded',
      reduced && reduced+' reduced',mixed && mixed+' adjusted both ways',unmatched && unmatched+' unconfirmed'].filter(Boolean).join(' · ');
    summary.textContent=message;summary.hidden=false;
    report.querySelector('ol').replaceChildren(lines);report.hidden=!report.querySelector('li');
    button('process').textContent='Run again';
    rebuild({focusItem:selectedItem});status(message);
  }
  async function addFiles(files,kind,signal) {
    if(!files.length) return;
    close();
    const linked=connectOnly(files);
    if(book.customFontId && blobs.has(book.customFontId) && !customFamily) await restoreFont();
    if(linked)await findPanels(signal,true);
    if(kind==='relink') {
      rebuild();status(linked+' reconnected · '+missing().length+' still missing.');return;
    }
    const ordered=bookImageFiles(files,kind);
    let count=0,duplicates=0;const warnings=[];let first=null;
    try {
      for(const [i,file] of ordered.entries()) {
        signal.throwIfAborted();
        progress(i,ordered.length,'Reading '+(i+1)+' of '+ordered.length+' · '+file.name);
        try {
          const prev=matchingFile(file),role=kind==='cover'?'comic':kind;
          if(prev && book.items.some(it=>it.fileId===prev.id && it.kind===role && !!it.coverOnly===(kind==='cover'))) {duplicates++;continue;}
          const entries=await inspectBookFile(file,{kind,name:filename(file.name),signal,onSkip:note=>warnings.push(note)});
          signal.throwIfAborted();
          if(!entries.length)continue;
          const rec=prev || fileRecord(file,kind);
          if(!prev)book.files.push(rec);
          blobs.set(rec.id,file);
          for(const entry of entries) {
            const item={...entry,fileId:rec.id,coverOnly:kind==='cover',excluded:false};
            book.items.push(item);first??=item.id;count++;
          }
          changed();
        } catch(e) {
          if(e.name==='AbortError')throw e;
          warnings.push(filePath(file)+' · '+e.message);
        }
        await pause();
      }
    } finally {
      if(kind==='cover' && first) {book.settings.coverArtId=first;tab='cover';changed();}
      else if(first) {tab='page';list=kind==='drawing'?'sources':'pages';}
      if(warnings.length)addNotes(warnings);
      rebuild({focusItem:first});
    }
    status([count+' '+(kind==='drawing'?'drawings':'artwork sources')+' added',linked && linked+' reconnected',
      duplicates && duplicates+' already in book',warnings.length && 'See import notes',!ordered.length && 'No supported images found'].filter(Boolean).join(' · '));
  }
  async function chooseFont(file) {
    if(!file) return;
    const family=await loadBookFont(file);
    const existing=book.files.find(f=>f.id===book.customFontId && f.size===file.size && f.path===filePath(file));
    const rec=existing || fileRecord(file,'font');
    if(!existing) {
      book.files=book.files.filter(f=>f.id!==book.customFontId);
      blobs.delete(book.customFontId);book.files.push(rec);
    }
    blobs.set(rec.id,file);book.customFontId=rec.id;book.settings.font='custom';
    setFamily(family);changed();rebuild();status('Loaded '+file.name+'.');
  }
  async function editSource(add=false) {
    const item=currentItem();if(!item) return;
    const result=add?await addBookDrawing(sourceFor(item),item,book.settings,nextDrawingName(item)):
      await editBookSource(sourceFor(item),item,book.settings,selectedPanel);
    if(!result)return;
    const next={...item,...result,fileId:item.fileId};
    // A fresh detection can produce a different set of panels, even when
    // the number of frames happens to match the previous selection.
    if(next.kind==='comic' && (!next.panelsEdited || next.panels.length!==item.panels.length))delete next.pagePanelCounts;
    if(add) book.items.splice(book.items.indexOf(item)+1,0,next);
    else book.items[book.items.indexOf(item)]=next;
    changed();rebuild({focusItem:next.id});
    status(add?'Drawing added to the book.':'Artwork and pages updated.');
  }
  function nextDrawingName(item) {
    const stem=item.name.replace(/(?: · drawing(?: \d+)?)+$/,'');
    const names=new Set(book.items.filter(i=>i.fileId===item.fileId).map(i=>i.name));
    let index=names.size+1;
    while(names.has(stem+' · drawing '+index))index++;
    return stem+' · drawing '+index;
  }
  function updateSettings(patch) {
    const next={...book.settings,...patch};
    try {
      bookSettings(next);coverGeometry(next,pages.length);
      if(book.essays.length || 'panelSpacing' in patch || 'panelGap' in patch ||
        (next.normalizeFrames && ('frameMode' in patch || Object.values(patch).some(v=>typeof v!=='string'))))
        frameMeter.plan(interiorItems(),next,book.order,blobs,book.essays);
    }
    catch(e) {status(e.message);return false;}
    book.settings=next;changed();
    if(Object.keys(patch).every(k=>['title','subtitle','author','credits','coverBack','coverBackTitle','spineTitle'].includes(k))) {
      // Editing a line of type does not move artwork. Keep the page rail in place
      // and repaint its text pages after a short pause in typing.
      clearTimeout(letteringTimer);
      letteringTimer=setTimeout(()=>{
        for(const kind of ['title','credits']) {
          const thumb=part('list').querySelector('[data-thumb="'+kind+'"][data-visible="true"]');
          if(!thumb)continue;
          releaseCanvas(thumb.querySelector('canvas'));thumb.replaceChildren();
          thumbnails.set(kind,thumb);
        }
        inspector();requestProof();
      },100);
    } else rebuild({focusItem:selectedItem});
    return true;
  }
  async function open(file,signal) {
    if(!file)return;
    close();
    const loaded=await unpackBook(file);
    const uploaded=loaded.blobs.get(loaded.book.customFontId);
    const face=uploaded?await loadBookFont(uploaded):null;
    if ((book.items.length || book.essays.length || edits || revision) && !await confirmAction('Replace the current book with this project? Save the current project first if you need a separate copy.',{title:'Open book project',accept:'Replace book'})) {
      if(face)releaseBookFont(face);return;
    }
    close();clearBookImageCache();book=loaded.book;blobs=loaded.blobs;setFamily(face);selectedPage=selectedItem=null;tab='page';list='pages';
    part('notes').hidden=true;part('notes').querySelector('ul').replaceChildren();
    changed();rebuild();
    await findPanels(signal,true);
    status('Opened '+book.settings.title+'.');
  }
  function showAdd(kind) {
    importKind=kind;
    $('#bk-add-title').textContent=kind==='comic'?'Add comics':'Add drawings';
    part('addHint').textContent=kind==='comic'?'Choose scans or a Comic Maker print folder. Only the panels are printed by default.':
      'Choose drawing sheets. Each detected drawing can share a comic page or have a page of its own.';
    dialog('add').showModal();button('chooseFolder').focus();
  }
  let startNew=false;
  function syncTemplate() {
    const choice=formats.find(([name])=>name===setupField('template').value);
    setupField('dimensions').hidden=!!choice;
    if(choice){setupField('width').value=choice[1];setupField('height').value=choice[2];}
  }
  function showSetup(fresh=false) {
    close();startNew=fresh;
    const s=fresh?bookDefaults():book.settings;
    setupField('template').value=formats.find(([,w,h])=>w===s.width && h===s.height)?.[0] || '';
    setupField('width').value=s.width;setupField('height').value=s.height;syncTemplate();
    setupField('processInk').checked=s.processInk;setupField('normalizeFrames').checked=s.normalizeFrames;
    setupField('frameMode').value=s.frameMode;setupField('frameWidth').value=s.frameWidth;
    syncSetupFrames();
    const reconnect=!fresh && missing().length>0,kind=setupField('kind');
    kind.querySelector('[value=relink]').hidden=!reconnect;kind.value=reconnect?'relink':'comic';
    setupField('folder').value='';setupField('error').hidden=true;
    setupField('path').textContent=reconnect?'Select the folder containing your original files.':'No folder selected';
    button('begin').textContent=fresh || (!book.files.length && !revision && !edits)?'Create book':'Continue book';
    dialog('setup').showModal();setupField('template').focus();
  }
  async function beginSetup(signal) {
    const width=setupField('width').valueAsNumber,height=setupField('height').valueAsNumber;
    const patch={width,height,processInk:setupField('processInk').checked,normalizeFrames:setupField('normalizeFrames').checked,
      frameMode:setupField('frameMode').value,frameWidth:setupField('frameWidth').valueAsNumber};
    try {
      const next=bookSettings({...(startNew?bookDefaults():book.settings),...patch});
      if(!startNew && (next.normalizeFrames || book.essays.length))paginate(interiorItems(),next,book.order,book.essays);
    }
    catch(e){setupField('error').textContent=e.message;setupField('error').hidden=false;return;}
    const files=Array.from(setupField('folder').files),kind=setupField('kind').value;
    if(startNew && (book.items.length || edits || revision) && !await confirmAction('Replace the current book with a new book? Save the current project first if you need a separate copy.',{title:'New book',accept:'Create book',parent:dialog('setup')}))return;
    if(startNew) {
      clearBookImageCache();book=newBook();blobs=new Map();setFamily(null);
      tab='page';list='pages';selectedItem=selectedPage=null;
      part('notes').hidden=true;part('notes').querySelector('ul').replaceChildren();changed();
    }
    if(Object.keys(patch).some(k=>book.settings[k]!==patch[k])) {
      book.settings={...book.settings,...patch};changed();
    }
    close();rebuild();
    if(files.length)await addFiles(files,kind,signal);
    else status(book.files.length && missing().length?'Draft recovered. Reconnect the original files in Project.':'Book ready.');
  }
  setupField('template').onchange=syncTemplate;
  function syncSetupFrames() {
    const width=setupField('frameWidth');
    const enabled=setupField('normalizeFrames').checked,mode=setupField('frameMode');
    if((!enabled || ['median','mean'].includes(mode.value)) && (!width.value || !width.validity.valid))
      width.value=book.settings.frameWidth;
    syncFrameControls(mode,width,enabled);
  }
  for(const key of ['normalizeFrames','frameMode','frameWidth'])setupField(key).onchange=syncSetupFrames;
  setupField('folder').onchange=e=>{
    const files=e.target.files;
    if(files.length)setupField('path').textContent=filePath(files[0]).split('/')[0]+' · '+files.length+' '+(files.length===1?'file':'files');
  };
  function showExport() {
    const geo=coverGeometry(book.settings,pages.length);
    const trim=inches(book.settings.width)+' × '+inches(book.settings.height)+' in';
    part('exportInfo').textContent=pages.length ?
      'Front cover, '+pages.length+' inside '+(pages.length===1?'page':'pages')+' and back cover · '+trim+'. Saves to Downloads.' :
      'Add a page to download the full book. You can still download the cover.';
    part('coverInfo').textContent=inches(geo.width)+' × '+inches(geo.height)+' in with bleed. Spine '+inches(geo.spine)+' in'+
      (book.settings.spineOverride==null?' (estimate). Confirm with your printer.':'.');
    button('full').disabled=button('interior').disabled=!pages.length;
    dialog('export').showModal();
    if(pages.length)button('full').focus();
  }
  async function saveFile(blob,suffix,signal) {
    signal.throwIfAborted();
    const name=exportName((book.settings.title || '').replace(/^[. ]+/,''))+suffix;
    status('Saving '+name+' to Downloads…');
    part('progress').removeAttribute('value');
    if(services.download) {
      await services.download(blob,name);
      status('Sent '+name+' to your browser. Check its downloads list.');
      return;
    }
    try {
      const path=await saveToDownloads(blob,name,signal);
      button('openDownloads').hidden=false;
      button('openDownloads').title=path;
      status('Saved to '+path);
    } catch(error) {
      signal.throwIfAborted();
      status('Could not confirm the save. Check Downloads or use the download link.');
      offerBrowserDownload(dialog('download'),blob,name,error.message);
    }
  }
  async function exportPDF(kind,signal) {
    close();checkFont();await pause();
    await measureFrames(signal);
    const [render,suffix]={
      full:[exportFullBookPDF,'.pdf'],interior:[exportBookPDF,'-inside.pdf'],wrap:[exportCoverPDF,'-cover.pdf'],
    }[kind];
    status('Preparing PDF…');
    const blob=await render(pages,book.items,book.settings,{...renderOptions(undefined,signal),
      onProgress:(done,total)=>progress(done,total,'Preparing PDF · '+done+' of '+total+' pages')});
    await saveFile(blob,suffix,signal);
  }
  async function saveProject(signal) {
    close();
    status('Preparing project…');
    const blob=packBook(book,blobs);
    await flush();
    await saveFile(blob,'.gsbook',signal);
  }
  const commands={
    essay:()=>writeEssay(null,book.settings),editEssay:()=>writeEssay(currentEssay(),book.settings),
    removeArt:()=>removePageContent(currentPage(),selectedPlacement()),
    deleteEssay,undoEssay,undoDrawing,findDrawings:()=>job(findDrawings,{progress:true}),
    review:reviewSource,checkExport:reviewSource,redetect:()=>job(findPanels,{progress:true}),
    process:()=>job(processArtwork,{progress:true}),
    comics:()=>showAdd('comic'), drawings:()=>showAdd('drawing'),project:()=>dialog('project').showModal(),
    chooseFolder:()=>input('folder').click(),chooseFiles:()=>input('files').click(),close,open:()=>input('open').click(),
    new:()=>showSetup(true),setup:()=>showSetup(),setupFolder:()=>setupField('folder').click(),
    begin:()=>job(beginSetup,{progress:setupField('folder').files.length>0}),
    paint:()=>job(paintPage),
    moveInk:()=>{
      const id=part('paintSource').value,target=currentPage()?.id;
      if(!target || !book.pageInk[id] || id===target)return;
      book.pageInk[target]=[...(book.pageInk[target] || []),...book.pageInk[id]];
      delete book.pageInk[id];changed();rebuild();status('Paint moved to this page.');
    },
    save:()=>saveJob(saveProject),
    openDownloads:()=>openDownloads().catch(error=>status(error.message+' Open Downloads manually.')),
    relink:()=>{importKind='relink';close();input('folder').click();},
    font:()=>input('font').click(),coverFile:()=>input('cover').click(),export:showExport,
    shuffle:remix,undoShuffle:undoRemix,earlier:()=>neighbor(-1),later:()=>neighbor(1), prev:()=>selectPage(pages[pages.indexOf(currentPage())-1]),
    next:()=>selectPage(pages[pages.indexOf(currentPage())+1]),
  };
  root.addEventListener('click',ev=>{
    const el=ev.target.closest('button');if(!el)return;
    if(el.dataset.view){drawingView=el.dataset.view;inspector();requestProof();return;}
    if(el.dataset.list) {
      list=el.dataset.list;
      if(list==='sources' && book.items.length) selectSource(selectedItem || book.items[0].id);
      if(list==='pages' && !currentPage()?.placements.some(p=>p.itemId===selectedItem)) selectedItem=currentPage()?.placements[0]?.itemId || null;
      renderList();inspector();requestProof();
      part('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
      return;
    }
    if(el.dataset.tab) {tab=el.dataset.tab;inspector();updateNavigation();requestProof();return;}
    const a=el.dataset.act;if(!a)return;
    if(a==='cancel'){action?.abort();return;}
    if(commands[a]) {
      try {commands[a]();} catch(e){status(e.message);if(a==='save')close();}
    } else if(a==='edit' || a==='addDrawing') void job(()=>editSource(a==='addDrawing'));
    else if(['full','interior','wrap'].includes(a))void saveJob(signal=>exportPDF(a,signal));
    else if(a==='zoom')void job(async signal=>{
      const group=currentPage()?.groupId;
      const spread=tab!=='cover' && !detachedItem() && currentPage()?.kind==='art' && group?.startsWith('spread/') ?
        pages.filter(p=>p.kind==='art' && p.groupId===group):[];
      const body=part('zoomBody');body.classList.toggle('bk-facing',spread.length===2);
      if(spread.length===2) {
        part('zoomTitle').textContent='Facing pages '+spread[0].number+'–'+spread[1].number;
        const leaves=[];
        try {for(const leaf of spread) leaves.push(await proof(leaf,false,1100,signal));}
        catch(error) {leaves.forEach(releaseCanvas);throw error;}
        body.replaceChildren(...leaves);
      } else {
        part('zoomTitle').textContent=part('proofTitle').textContent;
        showPreview(body,await mainProof(1900,signal));
      }
      dialog('zoom').showModal();
    });
  });
  dialog('zoom').addEventListener('close',()=>{const el=part('zoomBody');el.querySelectorAll('canvas').forEach(releaseCanvas);el.replaceChildren();});
  for(const el of all('[data-input]')) el.onchange=()=>{
    const files=[...el.files];el.value='';if(!files.length)return;
    if(el.dataset.input==='open') void job(signal=>open(files[0],signal),{progress:true});
    else if(el.dataset.input==='font')void job(()=>chooseFont(files[0]));
    else void job(signal=>addFiles(files,el.dataset.input==='cover'?'cover':importKind,signal),{progress:true});
  };
  for(const el of all('[data-setting]')) {
    const key=el.dataset.setting;
    const typing=el.type==='text' || el.tagName==='TEXTAREA';
    el.addEventListener(typing?'input':'change',()=>{
      if (key==='font' && el.value==='custom' && !customFamily) {el.value=book.settings.font;input('font').click();return;}
      let value=el.type==='checkbox'?el.checked:el.value;
      if(el.type==='number' || ['artScale','printPpi'].includes(key)) value=el.value==='' && key==='spineOverride'?null:el.value===''?NaN:Number(el.value);
      if(key==='coverArtId' && !value)value=null;
      if(!updateSettings({[key]:value})) {
        if(el.type==='checkbox')el.checked=!!book.settings[key];else el.value=book.settings[key]??'';
      }
    });
  }
  part('preset').onchange=()=>{
    const choice=formats.find(([name])=>name===part('preset').value);
    if(choice)updateSettings({width:choice[1],height:choice[2]});
  };
  part('item').onchange=e=>selectArtwork(e.target.value);
  part('panel').onchange=e=>selectArtwork(selectedItem,Number(e.target.value));
  part('comicColor').onchange=e=>{
    const item=currentItem();if(item?.kind!=='comic')return;
    item.finish=e.target.value;changed();rebuild({focusItem:item.id});
    status('Comic color updated.');
  };
  part('capture').onchange=e=>{
    const item=currentItem();if(!item || item.kind!=='comic')return;
    item.capture=e.target.value || undefined;changed();rebuild({focusItem:item.id});
  };
  part('drawingColor').onchange=e=>{
    const item=currentItem();if(item?.kind!=='drawing')return;
    item.edits={...item.edits,colorMode:e.target.value};
    changed();rebuild({focusItem:item.id});
    status('Drawing color updated.');
  };
  part('layout').onchange=e=>{
    const item=currentItem();if(!item)return;
    item.layout=e.target.value;delete item.pagePanelCounts;changed();rebuild({focusItem:item.id});
    status(currentPage()?.note || 'Page layout updated.');
  };
  part('spacing').onchange=e=>{
    const item=currentItem();if(!item || item.kind!=='comic')return;
    item.panelSpacing=e.target.value || undefined;
    changed();rebuild({focusItem:item.id});
    status('Panel spacing updated for '+item.name+'.');
  };
  part('include').onchange=e=>{
    const item=currentItem();if(!item || item.coverOnly)return;
    item.excluded=!e.target.checked;
    list='sources';changed();rebuild({focusItem:item.id});status(item.excluded?'Removed from book pages.':'Included in book pages.');
  };
  root.addEventListener('keydown',e=>{
    if(dialog('essay').open)return;
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z' && !e.shiftKey && !action && (essayHistory.length || removalHistory.length) &&
      !e.target.closest('input,textarea,select,dialog,[contenteditable=true]')) {
      e.preventDefault();
      if(removalHistory.length)undoDrawing();else undoEssay();
      return;
    }
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s' && !action) {
      e.preventDefault();try{commands.save();}catch(error){status(error.message);}
    }
  });
  $('.bk-studio').inert=true;
  const ready=(async()=>{
    let note='';
    try{
      const old=await readRecord(draftKey);
      if(old) {revision=old.revision;book=validateBook(old.book);note=book.files.length?'Draft recovered. Reconnect the original files in Project, or open a saved .gsbook.':'Draft recovered.';}
    }catch(e){note='Could not open the browser draft. '+e.message;}
    $('.bk-studio').inert=false;rebuild();status(note || 'Ready.');
    if(!root.hidden)showSetup();
    else {
      const watch=new MutationObserver(()=>{if(!root.hidden){watch.disconnect();showSetup();}});
      watch.observe(root,{attributes:true,attributeFilter:['hidden']});
    }
  })();
  return {
    async receiveAsset(asset) {
      await ready;
      const blob=await(await fetch(asset.dataUrl)).blob();
      await job(signal=>addFiles([new File([blob],asset.name,{type:blob.type,lastModified:0})],'comic',signal),{progress:true});
    },
    async capture() {
      await ready;
      const canvas=await proof(currentPage(),tab==='cover',1400);
      try {return {name:exportName(book.settings.title)+'-proof.png',dataUrl:canvas.toDataURL('image/png')};}
      finally {releaseCanvas(canvas);}
    }
  };
}
