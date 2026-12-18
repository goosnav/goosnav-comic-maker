import { createCard, randomCard, resolveCard, hpLimits } from './domain.js';
import { registerScans, scanFiles, orderByScan, deleteCard } from './queue.js';
import { createQueueView } from './queue-view.js';
import { importCardFiles } from './imports.js';
import { detectDrawings, editSource, renderDrawing } from './drawings.js';
import { renderCard, templateArtColor } from './render.js';
import { newDeck, newEntry, fullPage, exportName, openProject, packProject, validateDeck } from './project.js';
import { cardPNG, dataFor, deckManifest, exportDeck, jsonBlob } from './output.js';
import {paintCard,backgroundFile,loadBackground} from './artwork-editor.js';
import {releaseImage} from './drawing-source.js';
import {normalizedRegion} from './drawing-regions.js';
import {canUndoColor, colorDrawing, coloredArtwork, setColor, undoColor} from './coloring.js';
import {sourceEditSize} from './drawing-ink.js';
import {appleSample,legacyAppleSelection} from './drawing-sample.js';
import {resolvedFinishes} from './appearance.js';
import { confirmAction } from '../ui/confirm.js';
import { openBoosterEditor } from './booster-editor.js';
import { assetURL, buildView, finishLabels } from './view.js';
import { readRecord, updateRecord } from '../storage.mjs';
import { download } from '../files.mjs';

const draftKey = 'goosklerf-card-maker:draft:1';
const plural = (n,word)=>n+' '+word+(n===1?'':'s');
const shortName = p => p?.split('/').at(-1) || 'Untitled';
const attachments = deck => deck.entries.flatMap(e=>[e.backgroundSource,e.colorSource,e.colorSource?.project]).filter(Boolean);


export function mount(root, services = {}) {
  buildView(root);
  const $ = sel => root.querySelector(sel);
  const part = name => $('[data-part="' + name + '"]');
  const input = name => $('[data-input="' + name + '"]');
  const controls = [...root.querySelectorAll('[data-field]')];
  const setup = $('.ck-setup'), exports = $('.ck-export'), settings = $('.ck-settings');
  let returnToSetup = false;
  const tell = message => { part('status').textContent = message; };
  const send = services.download || download;
  let deck = newDeck(), sources = new Map(), busy = false, controller = null, revision = 0;
  let previewVersion = 0, previewTimer, saveTimer, saving = Promise.resolve(), savedEdit = 0, edit = 0, storageError = '';
  let cachedArt = null, lastRoll = null, activeFilePage = null, undoDelete = null;
  const current = () => deck.entries.find(e => e.id === deck.current);
  const pageFor = entry => deck.pages.find(p => p.id === entry?.pageId);
  const currentPage = () => pageFor(current()) || deck.pages.find(p => p.id === activeFilePage);
  const missing = () => deck.pages.filter(p => !sources.has(p.id));
  const closeDialogs = () => { if (setup.open) setup.close(); if (exports.open) exports.close(); if (settings.open) settings.close(); };
  const isActive = () => !root.hidden && root.isConnected;

  let storedBackgrounds=new Map();
  const backgroundKey=id=>draftKey+':background:'+id;

  async function saveDraft() {
    if (edit === savedEdit) return;
    const at = edit;
    const snapshot = structuredClone(deck);
    const ids=new Set(attachments(snapshot).map(source=>source.id));
    const writes=[], retained=new Map();
    // WebKit file URLs can store ArrayBuffers in IndexedDB even when persisting
    // a File or Blob fails. Write original bytes only when an image is attached.
    for(const id of ids) {
      const file=sources.get(id);
      if (!file) continue;
      retained.set(id,file);
      if (storedBackgrounds.get(id)!==file) writes.push([backgroundKey(id),await file.arrayBuffer()]);
    }
    const removals=[...storedBackgrounds.keys()].filter(id=>!ids.has(id)).map(backgroundKey);
    const record = await updateRecord(draftKey, old => {
      if ((old?.revision || 0) !== revision) throw Error('Another window changed this draft. Save a project to keep this window’s edits.');
      return {revision:revision+1,deck:snapshot};
    },{writes,removals});
    storedBackgrounds=retained;
    revision = record.revision;
    savedEdit = at;
    storageError = '';
  }
  function flush() {
    clearTimeout(saveTimer);
    saving = saving.catch(()=>{}).then(saveDraft).catch(error => {
      storageError = error.message || 'Browser draft storage is unavailable. Save a project.';
      tell(storageError);
    });
    return saving;
  }
  function changed() {
    edit++;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 220);
  }
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

  let importWarnings=[];
  const queue=createQueueView(part('queue'),{
    select:entry=>task(()=>select(entry,{listed:true})),
    visit:page=>task(signal=>visitPage(page,signal)),
    remove:entry=>task(()=>removeCard(entry)),
    sourceFor:page=>sources.get(page.id),blocked:()=>busy || !isActive(),
    skip:page=>task(()=>{
      deck.entries.push(newEntry(page.id,fullPage(),{type:deck.defaults.type,name:shortName(page.path)},'skipped'));
      orderByScan(deck);page.state='ready';changed();sync();
      tell('Skipped '+page.path+'.');
    }),
  });
  const pendingScans=()=>deck.pages.filter(p=>p.state==='pending' && sources.has(p.id));
  function renderQueue() {
    queue.render(deck);
    refreshCounts();
  }
  function refreshCounts() {
    const ready=deck.entries.filter(e=>e.state==='ready').length;
    const skipped=deck.entries.filter(e=>e.state==='skipped').length;
    const failed=deck.pages.filter(p=>p.state==='error').length;
    const pending=deck.pages.filter(p=>p.state==='pending').length;
    part('counts').textContent=[plural(deck.pages.length,'file'),plural(deck.entries.length,'card'),
      ready+' finished',(deck.entries.length-ready-skipped)+' to review',skipped && skipped+' skipped',
      pending && pending+' unscanned',failed && failed+' unreadable'].filter(Boolean).join(' · ');
    $('[data-act=resume]').hidden=!pendingScans().length;
    $('[data-act=undo-delete]').hidden=!undoDelete;
  }
  function removeCard(entry) {
    const selected=current()===entry;
    undoDelete=deleteCard(deck,sources,entry);
    if(selected){invalidateArt();lastRoll=null;part('canvas').replaceChildren();}
    activeFilePage=current()?.pageId??null;
    changed();sync();refreshNotes();
    if(selected)queue.show(current());
    tell('Deleted “'+entry.card.name+'”. The original file is unchanged.');
  }
  function restoreCard() {
    if(!undoDelete)return;
    undoDelete();undoDelete=null;invalidateArt();lastRoll=null;
    part('canvas').replaceChildren();select(current());refreshNotes();tell('Card restored.');
  }

  function refreshFields(fill = true) {
    const e = current(), card = e?.card;
    part('fields').disabled = !e;
    const onPage = !!currentPage();
    for (const name of ['random','next','skip']) $('[data-act="'+name+'"]').disabled = !e;
    $('[data-act="add-region"]').disabled = !onPage;
    $('[data-act=transform]').disabled=!e || !onPage;
    part('empty-title').textContent=onPage?'Check this source':deck.pages.length?'Select a scan':'Start a deck';
    $('[data-act="undo-random"]').hidden = !lastRoll || lastRoll.id !== e?.id;
    const artButtons = root.querySelectorAll('[data-act=edit], [data-act=paint]');
    artButtons.forEach(b => b.disabled = !e);
    $('[data-act=new]').hidden = !deck.entries.length && !deck.pages.length && !deck.booster && !deck.removedScans?.length;
    part('restore-option').hidden=!deck.removedScans?.length;
    $('.ck-art-actions [data-act=edit]').textContent = onPage ? 'Edit source…' : 'Attach source…';
    $('.ck-inspector').hidden = !e;
    part('empty').hidden = !!e;
    $('.ck-preview').hidden = !e;
    const page=currentPage();
    part('source').textContent=page?[page.path,page.sheets>1 && 'Sheet '+((e?.region.page??0)+1)+' of '+page.sheets].filter(Boolean).join(' · '):e?'No scan attached':'';
    $('.ck-art-actions').hidden = !onPage && !e;
    $('.ck-color-actions').hidden = !e?.pageId;
    $('[data-act=color-card]').textContent = e?.colorFailed ? 'Retry color' : e?.colorSource ? 'Regenerate' : 'Color card';
    $('[data-act=edit-colors]').hidden = !e?.colorSource;
    $('[data-act=remove-color]').hidden = !e?.colorSource;
    $('[data-act=undo-color]').hidden = !canUndoColor(e);
    if (!card) { part('rating').textContent = ''; return; }
    const value = resolveCard(card,deck.defaults);
    const creature = card.type === 'entity' || card.type === 'fortress';
    $('input[data-field=super]').disabled = !creature;
    const [min,max] = hpLimits(card.type,card.super);
    Object.assign($('input[data-field=hp]'),{min,max});
    const buffLabel = card.type === 'item' || card.type === 'fortress' && !card.super;
    part('labels').textContent = card.type === 'entity' ? 'Miscellaneous' : 'Ability labels';
    const visible = {
      hpNoBuff: ['item','fortress'].includes(card.type) && !card.hpBuff,
      attackNoBuff: ['item','fortress'].includes(card.type) && !card.attackBuff,
      sideDecoration: card.type==='fortress' && card.super,
      labels:card.type === 'entity' || buffLabel, entity:card.type === 'entity', buffLabel, hp:creature, attack:card.type === 'entity', buff:['fortress','item'].includes(card.type), item:card.type === 'item', special:card.special };
    for (const block of root.querySelectorAll('[data-show]')) block.hidden = !visible[block.dataset.show];
    if (fill) for (const el of controls) {
      const key = el.dataset.field;
      if (el.type === 'checkbox') el.checked = !!card[key];
      else if (key==='backgroundColor') el.value=card.backgroundColor || templateArtColor(value);
      else el.value = card[key] ?? '';
    }
    for (const key of ['backgroundTexture','borderFinish']) {
      const select=$('[data-field='+key+']');
      const fromProject=resolvedFinishes({...card,[key]:'inherit'},deck.defaults)[key];
      select.options[0].textContent='Project default · '+finishLabels[fromProject];
    }
    $('[data-act=reset-bg-color]').disabled=!card.backgroundColor;
    part('rating').textContent = value.stars + (value.stars === 1 ? ' star' : ' stars') + ' · ' + value.rarity;
  }
  function sync() {
    part('title').value = deck.title;
    for (const el of root.querySelectorAll('[data-default]')) el.value = deck.defaults[el.dataset.default];
    renderQueue(); refreshFields(); preview();
  }
  function invalidateArt() { cachedArt = null; }
  function sourceFor(entry) {
    const source = sources.get(entry.pageId);
    if (!source) throw Error('Reconnect ' + pageFor(entry).path + ' using Sources, or open your saved project.');
    return source;
  }
  async function printArtwork(entry) {
    const canvas=entry.colorSource ? await coloredArtwork(entry,sources,false) :
      entry.pageId ? await renderDrawing(sourceFor(entry),entry.region,entry.edits) : null;
    try {
      const backgroundImage=await loadBackground(backgroundFile(entry,sources),false);
      return {artwork:canvas, backgroundImage, release:()=>{
        if (canvas) releaseImage(canvas);
        if (backgroundImage) releaseImage(backgroundImage);
      }};
    } catch (error) {if (canvas) releaseImage(canvas);throw error;}
  }
  async function artwork(entry) {
    if (!entry.pageId) return null;
    const source = entry.colorSource || sourceFor(entry);
    if (cachedArt?.entry === entry && cachedArt.source === source) return cachedArt.job;
    const job = entry.colorSource ? coloredArtwork(entry,sources) :
      renderDrawing(source, entry.region, entry.edits, {maxSide:sourceEditSize});
    const record = { entry, source, job };
    cachedArt = record;
    try { return await record.job; } catch(error) { if (cachedArt === record) cachedArt = null; throw error; }
  }
  function preview() {
    const version = ++previewVersion;
    clearTimeout(previewTimer);
    const e = current();
    if (!e) { part('canvas').replaceChildren(); return; }
    previewTimer = setTimeout(async () => {
      try {
        const [art,backgroundImage]=await Promise.all([artwork(e),loadBackground(backgroundFile(e,sources))]);
        if (version !== previewVersion) return;
        const canvas = await renderCard(resolveCard(e.card,deck.defaults), art, {width:720,backgroundImage});
        if (version !== previewVersion) { canvas.width = canvas.height = 1; return; }
        canvas.setAttribute('aria-label', e.card.name + ' card proof');
        part('canvas').replaceChildren(canvas);
      } catch(error) {
        if (version === previewVersion) { part('canvas').replaceChildren(); tell(error.message); }
      }
    },50);
  }
  function select(e,{listed=false}={}) {
    if (!e) return;
    if (deck.current !== e.id) { invalidateArt(); part('canvas').replaceChildren(); lastRoll = null; }
    deck.current = e.id;
    activeFilePage = e.pageId;
    changed();
    if(listed){refreshFields();preview();}
    else sync();
    queue.show(e);
  }
  async function task(work) {
    if (busy) return;
    busy = true; controller = new AbortController();
    $('.ck-body').inert = $('.ck-menubar').inert = $('.ck-step').inert = true;
    let completed = true;
    try { await work(controller.signal); }
    catch (error) { completed = false; tell(error.name === 'AbortError' ? 'Cancelled. Your queue is saved.' : error.message); }
    finally {
      busy = false; controller = null;
      $('.ck-body').inert = $('.ck-menubar').inert = $('.ck-step').inert = false;
      $('[data-act=cancel]').hidden = part('progress').hidden = true;
      if (completed && storageError) tell(storageError);
    }
  }

  part('color-mode').onchange=()=>{part('import-color-mode').value=part('color-mode').value;};
  part('import-color-mode').onchange=()=>{part('color-mode').value=part('import-color-mode').value;};

  function updateColor(entry) {
    changed();queue.updateEntry(entry);
    if (entry===current()) {invalidateArt();refreshFields(false);preview();}
  }
  async function editColors(signal) {
    const entry=current(), source=entry.colorSource;
    if (!window.parent.editCardColors) throw Error('Open Card Maker from Comic Maker to edit colors.');
    const image=sources.get(source.id), project=sources.get(source.project?.id) || null;
    if (!image || (source.project && !project)) throw Error('Reopen the saved project or regenerate this drawing.');
    const edit=original=>window.parent.editCardColors({name:entry.card.name,original,image,project});
    const result=await colorDrawing(entry,sources.get(entry.pageId),edit,signal,queue.preview);
    if (!result) return;
    setColor(entry,sources,result);
    updateColor(entry);
    await flush();
    tell('Color edits saved.');
  }
  async function colorCards(entries,signal) {
    if (!entries.length) {tell('No uncolored drawings remain.');return;}
    const available=entries.filter(e=>sources.has(e.pageId));
    if (!available.length) throw Error('Reconnect the original scans in Sources to color these drawings.');
    if (!window.parent.beginCardColor) throw Error('Open Card Maker from Comic Maker to use Art Bot.');
    const color=await window.parent.beginCardColor(part('color-mode').value,available.length);
    if (!color) {tell('Coloring cancelled.');return;}
    const bar=part('progress');
    bar.hidden=$('[data-act=cancel]').hidden=false;
    bar.value=0;bar.max=available.length;
    let failed=0,message='';
    for (const [i,entry] of available.entries()) {
      signal.throwIfAborted();
      tell('Coloring '+(i+1)+' of '+available.length+' · '+entry.card.name);
      try {
        const result=await colorDrawing(entry,sourceFor(entry),color,signal,queue.preview);
        if (!result) throw new DOMException('Cancelled','AbortError');
        setColor(entry,sources,result);
      } catch (error) {
        if (signal.aborted || error.name==='AbortError') throw error;
        failed++;
        message ||= error.message;
        entry.colorFailed=true;
      }
      updateColor(entry);
      bar.value=i+1;
    }
    await flush();
    tell([plural(available.length-failed,'drawing')+' colored',
      failed && failed+' failed. Select a card to retry. '+message,
      entries.length>available.length && 'Reconnect the remaining scans in Sources.'].filter(Boolean).join(' · '));
  }
  const uncolored=entry=>entry.pageId && !entry.colorSource && entry.state!=='skipped';
  function autoColor(entries,signal) {
    if (part('auto-color').checked && entries.some(uncolored)) return colorCards(entries.filter(uncolored),signal);
  }
  async function scanBatch(pages,signal,{focus,summary=[],added=[]}={}) {
    const bar=part('progress');
    bar.hidden=$('[data-act=cancel]').hidden=false;
    bar.value=0;bar.max=pages.length;
    let result;
    try {
      result=await scanFiles(deck,sources,pages,{
        signal,
        detect:(file,opts)=>detectDrawings(file,{...opts,onRegion:queue.preview}),
        progress:({index,total,page,sheet,sheets,count})=>{
          page.sheets=sheets;
          bar.value=index+sheet/sheets;
          tell(['Scanning '+(index+1)+' of '+total,shortName(page.path),sheets>1 && 'Sheet '+(sheet+1)+' of '+sheets,
            plural(count,'drawing')+' found'].filter(Boolean).join(' · '));
        },
        commit:(page,entries)=>{
          queue.renderGroup(page,entries,deck.current);
          changed();
        },
      });
    } finally {
      // Keep each file atomic so resuming never duplicates a partial sheet.
      orderByScan(deck);refreshNotes();
      const choices=new Set(pages.map(p=>p.id));
      const first=focus && deck.entries.find(e=>e.pageId===focus.id) ||
        deck.entries.find(e=>choices.has(e.pageId) && e.state==='draft');
      if(first)select(first);
      else {
        if(!current())activeFilePage=pages[0]?.id??null;
        sync();
      }
      await flush();
    }
    tell([plural(pages.length,'file')+' checked',plural(result.count,'drawing')+' found',
      result.failed && result.failed+' unreadable',...summary,!part('notes').hidden && 'See import notes'].filter(Boolean).join(' · '));
    const imported=new Set([...pages,...added].map(p=>p.id));
    await autoColor(deck.entries.filter(e=>imported.has(e.pageId)),signal);
  }
  async function visitPage(p,signal) {
    if(p.state!=='ready') {
      if(!sources.has(p.id))throw Error('Reconnect '+p.path+' in Sources.');
      return scanBatch([p],signal,{focus:p});
    }
    const group=deck.entries.filter(e=>e.pageId===p.id);
    select(group.find(e=>e.state==='draft')||group[0],{listed:true});
  }
  function advance(state) {
    const e=current();if(!e)return;
    e.state=state;changed();queue.updateEntry(e);refreshCounts();
    // The deck and queue use the same file order. Only change the two rows
    // involved in a review step, even for a folder with thousands of cards.
    const start=deck.entries.indexOf(e);
    for(let i=1;i<deck.entries.length;i++){
      const next=deck.entries[(start+i)%deck.entries.length];
      if(next.state!=='draft')continue;
      select(next,{listed:true});
      tell(state==='ready'?'Card kept.':'Drawing skipped.');
      return;
    }
    const errors = deck.pages.filter(p=>p.state === 'error').length;
    if(deck.pages.some(p=>p.state==='pending')){tell('More scans remain. Resume scanning or reconnect the source folder.');return;}
    tell(errors ? 'Review complete except for ' + errors + ' unreadable scan(s). Select a scan to retry.' : 'Review complete. Finished cards are ready to export.');
  }
  function refreshNotes({expand=false}={}) {
    const el=part('notes'),ul=el.querySelector('ul');
    const messages=[...importWarnings,...deck.pages.flatMap(p=>(p.issues??[]).map(message=>p.path+' · '+message))];
    ul.replaceChildren();
    el.hidden=!messages.length;
    if(expand || el.hidden)el.open=!el.hidden;
    for (const message of messages) { const li = document.createElement('li'); li.textContent = message; ul.append(li); }
  }
  async function addFiles(files,signal,folder=false) {
    if(!files.length)return;
    closeDialogs();
    tell('Reading file names and card data…');
    $('[data-act=cancel]').hidden=false;
    const {pages,warnings,skippedJSON}=await importCardFiles(files,{
      includeSubfolders:!folder || part('subfolders').checked,
      useCardData:!folder || part('card-data').checked,signal,
    });
    signal.throwIfAborted();
    if(skippedJSON)warnings.push(plural(skippedJSON,'JSON file')+' ignored. Enable paired JSON to use each matching image as a finished card.');
    const {added,pending,warnings:conflicts,linked,duplicates}=registerScans(deck,sources,pages,{
      restoreDeleted:folder && part('restore-deleted').checked,
    });
    part('restore-deleted').checked=false;
    importWarnings=[...warnings,...conflicts];
    refreshNotes({expand:true});
    const summary=[linked && linked+' reconnected',duplicates && duplicates+' already in deck',
      !pages.length && 'No supported scans found',
      missing().length && missing().length+' still need reconnecting'];
    if(added.length){undoDelete=null;changed();}
    const finished=added.filter(p=>p.state==='ready').length;
    if(finished)summary.unshift(plural(finished,'finished card')+' imported');
    if(pending.length) {
      renderQueue();part('title').value=deck.title;
      return scanBatch(pending,signal,{focus:added[0],summary,added});
    }
    if(added.length)select(deck.entries.find(e=>e.pageId===added[0].id));
    else sync();
    if(!part('notes').hidden)summary.push('See import notes');
    tell(summary.filter(Boolean).join(' · ')||'See import notes.');
    const imported=new Set(added.map(p=>p.id));
    await autoColor(deck.entries.filter(e=>imported.has(e.pageId)),signal);
  }
  function sampleLocation(skip) {
    const paths=new Set(deck.pages.filter(p=>p!==skip).map(p=>p.path));
    let path=appleSample.path, n=2;
    while(paths.has(path)) path=appleSample.path.replace(/\.[^.]+$/,suffix=>' ('+(n++)+')'+suffix);
    return path;
  }
  async function addSample(signal) {
    closeDialogs();
    const prev = deck.pages.find(p=>p.builtin === appleSample.builtin || p.builtin === 'apple');
    if (prev) return visitPage(prev,signal);
    const blob = await (await fetch(assetURL(appleSample.asset))).blob();
    undoDelete=null;
    const p = {id:crypto.randomUUID(),path:sampleLocation(),size:blob.size,mime:blob.type,modified:0,builtin:appleSample.builtin,state:'ready'};
    deck.pages.push(p); sources.set(p.id,blob);
    const entry = newEntry(p.id,structuredClone(appleSample.region),{name:'Autonomous Apple',type:'consumable',
      description:'This item heals one of your entities by +3 HP. You can play this card even if item is not equipped by current entity in combat or it’s not your turn. The apple just walks over to them to be eaten.' });
    entry.edits = structuredClone(appleSample.edits);
    deck.entries.push(entry); select(entry); tell('Sample card opened.');
    await autoColor([entry],signal);
  }
  async function paintArtwork(active='artwork') {
    const entry=current();if(!entry)return;
    const result=await paintCard(entry,await artwork(entry),sources,deck.defaults,active);
    if(!result)return;
    const previous=entry.backgroundSource?.id;
    Object.assign(entry,result);
    if(previous && !deck.entries.some(e=>e.backgroundSource?.id===previous) && !deck.pages.some(p=>p.id===previous) && deck.booster?.source?.id!==previous) sources.delete(previous);
    changed();sync();tell('Artwork and background saved.');
  }
  async function refine(add,signal) {
    const e = current();let p=currentPage();
    if (!p) { input('attach').click(); return; }
    const legacy=p.builtin==='apple';
    const source=legacy ? await (await fetch(assetURL(appleSample.asset))).blob() : sources.get(p.id);
    if (!source) { tell('Reconnect ' + p.path + ' in Sources.'); showSetup(); return; }
    const selection=add ? {region:{...fullPage(),...(e?.region.page!==undefined?{page:e.region.page}:{})},edits:{}} :
      legacy ? legacyAppleSelection(e) : {region:e.region,edits:e.edits};
    const result=await editSource({source,...selection,add,title:shortName(legacy ? appleSample.path : p.path)});
    if (!result) return;
    if (legacy) {
      const existing=deck.pages.find(page=>page!==p && page.builtin===appleSample.builtin);
      for (const entry of deck.entries.filter(item=>item.pageId===p.id)) {
        Object.assign(entry,legacyAppleSelection(entry));
        if(existing)entry.pageId=existing.id;
      }
      if (existing) {
        deck.pages=deck.pages.filter(page=>page!==p);sources.delete(p.id);p=existing;
      }
      Object.assign(p,{path:existing ? existing.path : sampleLocation(p),builtin:appleSample.builtin,size:source.size,mime:source.type});
      sources.set(p.id,source);activeFilePage=p.id;
    }
    if (add) {
      const n = newEntry(p.id,result.region,{type:deck.defaults.type,name:shortName(p.path).replace(/\.[^.]+$/,'')});
      if (p.state === 'error') { p.state='ready'; delete p.error; }
      n.edits = result.edits; deck.entries.push(n); orderByScan(deck); select(n);
    } else {
      const edits={...e.edits,operations:e.edits.operations || []};
      if (JSON.stringify([normalizedRegion(e.region),edits]) !== JSON.stringify([result.region,result.edits])) {
        setColor(e,sources,null,false);
      }
      e.region = result.region; e.edits = result.edits; invalidateArt(); changed(); sync();
    }
    tell('Source selection updated.');
    if (add) await autoColor([current()],signal);
  }
  async function attach(file,signal) {
    const e = current(); if (!file || !e) return;
    const result = await editSource({source:file, region:fullPage(), edits:{}, add:true, title:file.name});
    if (!result) return;
    let p = deck.pages.find(p=>p.path === file.name);
    if (p && (p.size !== file.size || p.modified !== file.lastModified)) throw Error('A different source uses this name. Rename this scan and try again.');
    if (!p) {
      p = {id:crypto.randomUUID(), path:file.name, size:file.size, mime:file.type, modified:file.lastModified, state:'ready'};
      deck.pages.push(p);
    }
    undoDelete=null;sources.set(p.id,file); e.pageId=p.id; e.region=result.region; e.edits=result.edits;
    orderByScan(deck); invalidateArt(); select(e); tell('Drawing attached.');
    await autoColor([e],signal);
  }
  async function open(file,signal) {
    if (!file) return;
    const loaded = await openProject(file);
    if ((deck.entries.length || deck.pages.length || deck.booster) && !await confirmAction(
      'Open this project in place of your current deck?', {title:'Open card project', accept:'Open project'})) return;
    closeDialogs(); undoDelete=null; deck = loaded.deck; sources = loaded.sources; lastRoll = null; invalidateArt(); activeFilePage = null;
    importWarnings=[];orderByScan(deck);refreshNotes({expand:true});
    changed();sync();queue.show(current());
    const pending=pendingScans();
    if(pending.length)return scanBatch(pending,signal);
    tell('Opened '+deck.title+'.');
  }
  async function save() {
    const file = packProject(deck,sources);
    await flush();
    send(file,exportName(deck.title) + '.goosklerf');
    tell('Project download started.');
  }
  function showSetup() {
    if (!setup.open) { setup.showModal(); $('[data-act=folder]').focus(); }
  }
  function showExport() {
    const e = current(), count = deck.entries.filter(n=>n.state === 'ready').length;
    part('export-info').textContent = (e?.card.name || 'No current card') + ' · ' + count + ' finished in this deck.';
    for (const name of ['png','json']) $('[data-act="'+name+'"]').disabled = !e;
    $('[data-act=zip]').disabled = !count;
    exports.showModal();
  }
  async function exportAction(action, signal) {
    closeDialogs(); const e = current();
    if (action === 'json') send(jsonBlob(dataFor(e,deck.pages,deck.defaults)), exportName(e.card.name)+'.json');
    else if (action === 'manifest') send(jsonBlob(deckManifest(deck)), exportName(deck.title)+'-statistics.json');
    else if (action === 'png') {
      tell('Rendering the native-size print PNG…');
      const art = await printArtwork(e);
      try { send(await cardPNG(e,deck.pages,art?.artwork,{defaults:deck.defaults,backgroundImage:art?.backgroundImage}),exportName(e.card.name)+'.png'); }
      finally { art?.release(); }
    } else {
      $('[data-act=cancel]').hidden = false;
      const blob = await exportDeck(deck,printArtwork,(i,n,name)=>tell('Rendering ' + i + ' of ' + n + ' · ' + name),signal);
      send(blob,exportName(deck.title)+'.zip');
    }
    tell('Export download started.');
  }

  const actions = {
    setup:showSetup, dismiss:closeDialogs,
    settings:()=>{
      returnToSetup=setup.open;closeDialogs();
      for(const el of settings.querySelectorAll('[data-pref]')) el.value=deck.defaults[el.dataset.pref];
      settings.showModal();
    },
    'reset-bg-color':()=>{
      const entry=current();if(!entry)return;
      entry.card=createCard({...entry.card,backgroundColor:null});changed();sync();
    },
    new:async ()=>{
      if (!await confirmAction('Start a new deck and replace the current draft?',{title:'New deck',accept:'Start new deck'})) return;
      undoDelete=null;deck = newDeck(); sources = new Map(); activeFilePage = null; invalidateArt(); lastRoll=null;
      for(const name of ['subfolders','card-data','restore-deleted'])part(name).checked=false;
      importWarnings=[];refreshNotes();
      changed(); sync(); tell('New deck. Choose scans or start with a blank card.');
    }, folder:()=>input('folder').click(), files:()=>input('files').click(), open:()=>input('project').click(),
    'undo-delete':restoreCard,resume:signal=>scanBatch(pendingScans(),signal),
    sample:addSample, export:showExport, save, next:()=>advance('ready'), skip:()=>advance('skipped'),
    booster:()=>{closeDialogs();return openBoosterEditor({root,deck,sources,changed,send,save});},
    transform:()=>paintArtwork('transform'),paint:()=>paintArtwork('artwork'), 'paint-bg':()=>paintArtwork('background'),
    edit:signal=>refine(false,signal), 'add-region':signal=>refine(true,signal),
    'color-card':signal=>colorCards([current()],signal),
    'edit-colors':editColors,
    'color-all':signal=>colorCards(deck.entries.filter(uncolored),signal),
    'remove-color':()=>{const e=current();setColor(e,sources);updateColor(e);tell('Original drawing restored.');},
    'undo-color':()=>{const e=current();undoColor(e,sources);updateColor(e);tell('Previous color restored.');},
    blank:()=>{ const e = newEntry(null,fullPage(),{type:deck.defaults.type}); deck.entries.push(e); orderByScan(deck); select(e); },
    random:()=>{ const e = current(); lastRoll = {id:e.id,card:structuredClone(e.card)}; e.card = randomCard(e.card); changed();sync(); },
    'undo-random':()=>{ const e = current(); if (e?.id === lastRoll?.id) e.card = lastRoll.card; lastRoll=null;changed();sync(); }
  };
  settings.querySelector('form').addEventListener('submit',event=>{
    event.preventDefault();
    for(const el of settings.querySelectorAll('[data-pref]')) deck.defaults[el.dataset.pref]=el.value;
    changed();sync();settings.close();tell('Project defaults updated.');
  });
  settings.addEventListener('close',()=>{if(returnToSetup){returnToSetup=false;showSetup();}});
  root.addEventListener('click',event => {
    const button = event.target.closest('[data-act]'); if (!button) return;
    const action = button.dataset.act;
    if (action === 'cancel') { controller?.abort(); return; }
    if (actions[action]) void task(actions[action]);
    else if (['json','manifest','png','zip'].includes(action)) void task(signal=>exportAction(action,signal));
  });
  for (const el of root.querySelectorAll('[data-input]')) el.onchange = () => {
    const files = Array.from(el.files); el.value = '';
    void task(signal=>el.dataset.input==='project'?open(files[0],signal):
      el.dataset.input==='attach'?attach(files[0],signal):addFiles(files,signal,el.dataset.input==='folder'));
  };
  for (const el of controls) {
    const key = el.dataset.field;
    el.addEventListener('input', () => {
      const e = current(); if (!e) return;
      if (el.type === 'number' && (!el.value || !el.validity.valid)) return;
      const value = el.type === 'checkbox' ? el.checked : el.type === 'number' || key === 'starOverride' && el.value ? Number(el.value) : el.value;
      const next = {...e.card,[key]:value === '' && key.endsWith('Override') ? null : value};
      if (key === 'type' && !['entity','fortress'].includes(value)) next.super = false;
      // Rebound the HP die total when a different template changes the valid range.
      if (key === 'type' || key === 'super') {
        const [lo,hi] = hpLimits(next.type,next.super);
        next.hp = Math.max(lo,Math.min(hi,next.hp || lo));
      }
      e.card = createCard(next); lastRoll=null;
      changed(); refreshFields(['super','type'].includes(key)); if (key === 'name') queue.updateEntry(e); preview();
    });
    if (el.type === 'number') el.addEventListener('change',()=>{ if (!el.value || !el.validity.valid) { refreshFields(); tell('Use a whole number in the allowed range.'); } });
    if (el.type === 'text' || el.tagName === 'TEXTAREA') el.addEventListener('blur',()=>{ if (current()) el.value=current().card[key]??''; });
  }
  part('title').oninput = e => { deck.title = e.target.value; changed(); };
  for (const el of root.querySelectorAll('[data-default]')) el.onchange = () => { deck.defaults ??= {}; deck.defaults[el.dataset.default]=el.value; changed(); };
  root.addEventListener('keydown',e=>{if ((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&!busy) {e.preventDefault(); void task(save);} });
  $('.ck-studio').inert = true;
  const initialized = (async () => {
    try {
      const old = await readRecord(draftKey);
      if (old) {
        revision = old.revision; deck = validateDeck(old.deck);
        const backgrounds=new Map(attachments(deck).map(source=>[source.id,source]));
        for(const [id,source] of backgrounds) {
          const bytes=await readRecord(backgroundKey(id));
          if(bytes instanceof ArrayBuffer && bytes.byteLength===source.size) {
            const file=new Blob([bytes],{type:source.mime});sources.set(id,file);storedBackgrounds.set(id,file);
          } else if(old.backgrounds?.get?.(id) instanceof Blob) sources.set(id,old.backgrounds.get(id));
        }
        for (const p of deck.pages) {
          const asset=p.builtin===appleSample.builtin ? appleSample.asset : p.builtin==='apple' ? 'apple-ink.png' : null;
          if(asset)sources.set(p.id,await(await fetch(assetURL(asset))).blob());
        }
      }
    } catch(error) { tell('Could not restore the browser draft. ' + error.message); }
    orderByScan(deck);refreshNotes();sync();queue.show(current());
    $('.ck-studio').inert = false;
    if (isActive() && !deck.pages.length && !deck.entries.length && !deck.booster) showSetup();
    else if (missing().length) tell('Draft recovered. Reconnect the original scans in Sources, or open a .goosklerf project.');
  })();
  return {
    async receiveAsset(asset) {
      await initialized;
      const blob = await(await fetch(asset.dataUrl)).blob();
      await task(signal=>addFiles([new File([blob],asset.name,{type:blob.type,lastModified:0})],signal));
    },
    async capture() {
      await initialized;
      const e=current(); if (!e) throw Error('Select a card first.');
      // The tray has a 16 MP ceiling. Full native dimensions are available in Print PNG.
      const [art,backgroundImage]=await Promise.all([artwork(e),loadBackground(backgroundFile(e,sources))]);
      const canvas=await renderCard(resolveCard(e.card,deck.defaults),art,{width:1250,backgroundImage});
      return {name:exportName(e.card.name)+'.png',dataUrl:canvas.toDataURL('image/png')};
    }
  };
}
