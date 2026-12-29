'use strict';
const $ = id => document.getElementById(id);
const token = document.querySelector('meta[name=session]').content;
const state = {settings:{}, sources:[], selected:new Set(), paths:[], sourcePath:'', jobs:[], lastJobs:'', currentJobId:null, outputManual:false};
const historyPage=document.body.dataset.page==='history';
if(historyPage){document.title='Export history · Goosnav Comic Maker';document.querySelector('.import').hidden=true;$('history-title').hidden=false;$('export-heading').hidden=true;const link=$('history-link');link.textContent='Back to comics';link.href='/';link.removeAttribute('target');}
const esc = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path, body, options = {}) {
  const response = await fetch(path, {
    ...options, method:body === undefined ? 'GET' : 'POST',
    headers:body === undefined ? {} : {'Content-Type':'application/json','X-Session':token},
    body:body === undefined ? undefined : JSON.stringify(body)
  });
  let value;
  try { value = await response.json(); }
  catch { throw Error('The app returned an unreadable response.'); }
  if (!response.ok) {
    const error = Error(value.error || value.detail || 'Request failed');
    error.status = response.status;
    throw error;
  }
  return value;
}
function notice(message){$('notice').textContent=message;$('notice').hidden=!message;}
function act(fn){return async event=>{try{await fn(event);}catch(error){notice(error.message);}};}

const folderButtons = [...document.querySelectorAll('[data-open-folder]')];
function readSourcePaths() {
  return $('paths').value.split('\n').map(path => path.trim()).filter(Boolean);
}
function currentSourcePath(paths = readSourcePaths()) {
  return paths.includes(state.sourcePath) ? state.sourcePath : (paths.at(-1) ?? '');
}
function folderPath(field) {
  if (field === 'paths') return currentSourcePath();
  return field === 'output' ? $(field).value : $(field).value.trim();
}
function updateFolderButtons() {
  for (const button of folderButtons) button.disabled = !folderPath(button.dataset.openFolder).trim();
}
for (const button of folderButtons) {
  const field = button.dataset.openFolder;
  $(field).addEventListener('input', () => {
    if (field === 'paths') state.sourcePath = '';
    updateFolderButtons();
  });
  button.onclick = act(async () => {
    try {
      await api('/api/open-folder', {path:folderPath(field), mode:button.dataset.folderMode});
    } catch (error) {
      if (error.status === 404) throw Error('Reopen Comic Maker to load the folder shortcuts.');
      throw error;
    }
    notice('');
  });
}
// Keep the preview and export on the same sheet. Advance only after queuing.
function newPaperSeed() { return crypto.getRandomValues(new Uint32Array(1))[0]; }
let paperSeed = newPaperSeed();
function settings(){return {...state.settings,paper_seed:paperSeed,...extraSettings(),recursive:$('recursive').checked,lines_file:$('lines').value.trim(),ad_enabled:$('ad-on').checked,ad_folder:$('ad-folder').value.trim(),export_mode:$('export-mode').value,selected_outputs:selectedOutputs().length?selectedOutputs():state.settings.selected_outputs,caption_filenames:$('caption-filenames').checked};}
function fill(values){state.settings={...values};fillExtraSlides(values);showFilterSummary(values);$('recursive').checked=values.recursive;$('lines').value=values.lines_file||'';$('ad-on').checked=!!values.ad_enabled;$('ad-folder').value=values.ad_folder||'';$('export-mode').value=values.export_mode||'full';$('caption-filenames').checked=!!values.caption_filenames;for(const box of folderBoxes)box.checked=(values.selected_outputs||[values.single_output||'all-full-size-pages']).includes(box.value);exportControls();for(const [id,key] of Object.entries({'master-scale':'master_scale','pattern':'pattern'}))$(id).value=values[key]??'';
  updateFolderButtons();
}
const folderBoxes = [...$('selected-outputs').querySelectorAll('input')];
function selectedOutputs(){return folderBoxes.filter(box=>box.checked).map(box=>box.value);}
function needsFolder(){return $('export-mode').value==='single' && !selectedOutputs().length;}
function updateBorderNotice(){
  const folders = selectedOutputs();
  const pagesOnly = folders.length && folders.every(f => ['all-full-size-pages','all-processed-pages'].includes(f));
  $('page-border-note').hidden = !$('quick-borders').checked || !pagesOnly;
}
function exportControls(){
  const custom=$('export-mode').value==='single', folders=selectedOutputs();
  const slides=!custom || folders.some(f=>['all-social','all-social-carousels'].includes(f));
  const images=!custom || folders.some(f=>f!=='all-social-carousels');
  $('selected-outputs').hidden=!custom;
  $('folder-required').hidden=!needsFolder();
  updateBorderNotice();
  $('caption-options').hidden=!slides && !images;
  $('caption-naming').hidden=!images;
  $('caption-hint').hidden=!images || !$('caption-filenames').checked;
  $('ad-options').hidden=$('extra-options').hidden=!slides;
  $('additions-title').textContent=slides?'Captions, ads and extra slides':'Captions';
  $('caption-active').hidden=$('caption-hint').hidden;
}
for(const id of ['export-mode','selected-outputs'])$(id).onchange=act(async()=>{
  exportControls();
  controls();
  if(needsFolder())return;
  const {export_mode,selected_outputs}=settings();
  state.settings=await api('/api/settings',{export_mode,selected_outputs});
});
function controls(){const n=state.selected.size;$('source-count').textContent=state.sources.length?`${n} of ${state.sources.length} comics selected`:'No comics selected';$('process').disabled=!n||needsFolder();$('process').textContent=n?`Process ${n} comic${n===1?'':'s'}`:'Process comics';}
function renderSources(){$('sources').innerHTML=state.sources.length?state.sources.map(s=>`<div class="source-row"><input type="checkbox" id="select-${s.id}" data-select="${s.id}" ${state.selected.has(s.id)?'checked':''}><label for="select-${s.id}" title="${esc(s.path)}">${esc(s.name)}</label><button data-edit="${s.id}">Edit panels</button></div>`).join(''):'<p class="empty">Choose your scans to begin.</p>';controls();}
async function scan() {
  state.paths = readSourcePaths();
  state.sourcePath = currentSourcePath(state.paths);
  updateFolderButtons();
  notice('Reading files…');
  const value = await api('/api/scan', {
    paths:state.paths, source_path:state.sourcePath, settings:settings(),
    destination:$('output').value, manual:state.outputManual
  });
  state.sources = value.sources;
  if (!state.outputManual && value.default_output) $('output').value = value.default_output;
  state.selected = new Set(value.sources.map(s => s.id));
  renderSources();
  updateFolderButtons();
  notice(value.warnings.join(' · ') || (!value.sources.length ? 'No matching images found.' : ''));
  return value;
}
async function choose(kind) {
  const {paths} = await api('/api/dialog', {kind});
  if (!paths.length) return;
  if (kind === 'output') {
    $('output').value = paths[0];
    state.outputManual = true;
    updateFolderButtons();
    return;
  }
  state.sourcePath = paths.at(-1).trim();
  $('paths').value = [...new Set([...readSourcePaths(), ...paths])].join('\n');
  await scan();
}
let extraFiles = [];
function extraSettings(){
  return {extra_slide_mode:$('extra-mode').value, extra_slide_files:[...extraFiles],
    extra_slide_folder:$('extra-folder').value.trim(), extra_slide_count:Number($('extra-count').value)};
}
function fillExtraSlides(values){
  extraFiles = [...(values.extra_slide_files || [])];
  $('extra-mode').value = values.extra_slide_mode || 'off';
  $('extra-folder').value = values.extra_slide_folder || '';
  $('extra-count').value = values.extra_slide_count || 1;
  renderExtraSlides();
}
function renderExtraSlides(){
  const mode = $('extra-mode').value;
  for(const id of ['extra-folder','extra-folder-picker','extra-count-label','extra-count'])
    $(id).hidden = mode !== 'folder';
  $('add-extra-files').hidden = mode !== 'files';
  $('add-extra-files').disabled = extraFiles.length >= 5;
  $('add-extra-files').textContent = `Add images (${extraFiles.length}/5)`;
  $('extra-files').hidden = mode !== 'files' || !extraFiles.length;
  $('extra-files').replaceChildren(...extraFiles.map((path, index)=>{
    const item = document.createElement('li');
    const name = path.split(/[\\/]/).pop();
    item.textContent = name;
    item.title = path;
    for(const [action,label] of [['up','Move earlier'],['remove','Remove']]){
      const button = document.createElement('button');
      button.textContent = label;
      button.setAttribute('aria-label', label + ' ' + name);
      button.dataset.action = action;
      button.dataset.index = index;
      button.disabled = action === 'up' && index === 0;
      item.append(button);
    }
    return item;
  }));
}
let extraSave = Promise.resolve();
function saveExtraSlides(){
  renderExtraSlides();
  updateFolderButtons();
  const values = extraSettings();
  extraSave = extraSave.catch(()=>{}).then(()=>api('/api/settings',values));
  return extraSave;
}
for(const id of ['extra-mode','extra-folder','extra-count']) $(id).onchange = act(saveExtraSlides);
$('choose-extra-folder').onclick = act(async()=>{
  const {paths} = await api('/api/dialog',{kind:'output'});
  if(paths.length){ $('extra-folder').value = paths[0]; await saveExtraSlides(); }
});
$('add-extra-files').onclick = act(async()=>{
  const {paths} = await api('/api/dialog',{kind:'files'});
  if(!paths.length) return;
  const selection = [...new Set([...extraFiles,...paths])];
  if(selection.length > 5) throw Error('Choose up to five extra images in total.');
  extraFiles = selection;
  notice('');
  await saveExtraSlides();
});
$('extra-files').onclick = act(async event=>{
  const button = event.target.closest('button');
  if(!button) return;
  const index = Number(button.dataset.index);
  if(button.dataset.action === 'remove') extraFiles.splice(index,1);
  else if(index > 0) [extraFiles[index-1],extraFiles[index]] = [extraFiles[index],extraFiles[index-1]];
  await saveExtraSlides();
});
const saveExtras=act(async()=>{
  updateFolderButtons();
  const {lines_file,caption_filenames,ad_enabled,ad_folder}=settings();
  state.settings=await api('/api/settings',{lines_file,caption_filenames,ad_enabled,ad_folder});
});
$('caption-filenames').onchange=()=>{exportControls();saveExtras();};
$('choose-lines').onclick=act(async()=>{const value=await api('/api/dialog',{kind:'files'});if(!value.paths.length)return;$('lines').value=value.paths[0];await saveExtras();});
$('choose-ad').onclick=act(async()=>{const value=await api('/api/dialog',{kind:'folder'});if(!value.paths.length)return;$('ad-folder').value=value.paths[0];$('ad-on').checked=true;await saveExtras();});
for(const id of ['lines','ad-folder','ad-on'])$(id).onchange=saveExtras;
$('output').oninput=()=>{state.outputManual=true;};
function artifact(job,item,name){return `/api/artifact/${job.id}/${item.id}/${name.split('/').map(encodeURIComponent).join('/')}?v=${item.result?.files?.[name]||''}`;}
function borderStatus(job) {
  if (job.border_progress) return ` · Measuring borders ${job.border_progress} / ${job.items.length}`;
  const count = job.border_targets?.count;
  if (count === undefined) return '';
  return count ? ` · Median of ${count} frame${count === 1 ? '' : 's'}` : ' · No complete frames';
}
function renderJobs(){const active=state.jobs.filter(job=>['running','queued'].includes(job.status));if(!state.currentJobId&&active.length)state.currentJobId=active[0].id;const jobs=historyPage?state.jobs:state.jobs.filter(job=>job.id===state.currentJobId||['running','queued'].includes(job.status));const hash=JSON.stringify(jobs);if(hash===state.lastJobs)return;state.lastJobs=hash;$('export-results').hidden=!historyPage&&!jobs.length;$('jobs').innerHTML=jobs.length?jobs.map(job=>{const running=['running','queued'].includes(job.status),done=job.items.filter(i=>!['running','queued'].includes(i.status)).length;return `<article class="batch"><div class="batch-title"><strong>${new Date(job.created*1000).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</strong><small>${done} / ${job.items.length} · ${esc(job.status)}${esc(borderStatus(job))}</small><div class="actions"><button data-open="${job.id}">Open exports</button>${job.social_output?`<button data-social="${job.id}">Open all social</button>`:''}${job.carousel_output?`<button data-carousels="${job.id}">Open all social carousels</button>`:''}${job.carousel_output&&!running?`<button data-drive="${job.id}">Upload to Drive</button>`:''}${job.summary_output?`<button data-summaries="${job.id}">Open summary slides</button>`:''}${job.book_print_output?`<button data-book-prints="${job.id}">Open book prints</button>`:''}${job.processed_page_output?`<button data-processed-pages="${job.id}">Open processed pages</button>`:''}${job.full_size_page_output?`<button data-full-size-pages="${job.id}">Open full-size pages</button>`:''}${running?`<button data-stop="${job.id}">${job.cancel_requested?'Stopping…':'Stop'}</button>`:job.schema_version===2&&['partial','cancelled'].includes(job.status)?`<button data-retry="${job.id}">Retry unfinished</button>`:''}</div></div>${job.drive_upload?`<p class="hint${job.drive_upload.status==='failed'?' error':''}">${esc(job.drive_upload.message)}${job.drive_upload.has_log?` · <a href="/api/jobs/${job.id}/drive-log" target="_blank" rel="noopener">View upload log</a>`:''}</p>`:''}<progress value="${done}" max="${job.items.length}" aria-label="Batch progress"></progress>${job.items.map(item=>{const r=item.result;const summary=r?(r.summary_file&&r.files?.[r.summary_file]?r.summary_file:null)||Object.keys(r.files||{}).find(n=>n.startsWith('regular-carousel/')&&n.endsWith('-summary.png'))||Object.keys(r.files||{}).find(n=>n==='bw/summary.png'):null;return `<div class="result-row">${summary?`<img src="${artifact(job,item,summary)}" alt="${esc(item.name)} summary" loading="lazy">`:'<div style="width:64px"></div>'}<div class="result-copy"><h3>${esc(item.name)}</h3><p>${r?.needs_review||r?.warnings?.length?'<span class="review-flag">Needs review</span>':''}${esc(item.stage)}${r?.color_edited?' · Colors edited':''}${r?' · '+r.panel_count+' panel'+(r.panel_count===1?'':'s'):''}</p>${item.error?`<p class="error">${esc(item.error)}</p>`:''}${r?.stages?`<div class="phase-status">${[['Print','full-page'],['Crop','comic-crop'],['Regular','regular-carousel'],['Stylized','stylized-carousel'],['Summary','stylized-summary']].filter(([,key])=>key in r.stages).map(([label,key])=>`<span>${label} ${r.stages[key]?.status==='complete'?'✓':'…'}</span>`).join('')}</div>`:''}</div><div class="actions">${job.settings?.auto_color&&!running?`<button data-colors="${job.id}" data-source="${item.id}">Edit colors</button>`:''}<button data-job-edit="${job.id}" data-source="${item.id}">Edit panels</button>${r?`<button data-comic-open="${job.id}" data-source="${item.id}">Open comic</button>`:''}${r&&['complete','warning'].includes(item.status)?`<a class="download-button" href="/api/download/${job.id}/${item.id}">Download</a>`:''}</div></div>`;}).join('')}</article>`;}).join(''):'<p class="empty">No exports yet.</p>';}
async function poll(){try{state.jobs=await api('/api/jobs');renderJobs();updateDriveControls();}catch{/* Keep existing results while the server reconnects. */}}
const editor=new PanelEditor({api,notice,onJob:async job=>{state.currentJobId=job.id;state.jobs=state.jobs.filter(j=>j.id!==job.id);state.jobs.unshift(job);renderJobs();await poll();},destination:()=>$('output').value});
$('add-folder').onclick=act(()=>choose('folder'));$('add-files').onclick=act(()=>choose('files'));$('choose-output').onclick=act(()=>choose('output'));$('scan').onclick=act(scan);
$('recursive').onchange=act(async()=>{if(state.paths.length)await scan();});
$('select-all').onclick=()=>{state.selected=new Set(state.sources.map(s=>s.id));renderSources();};
$('clear-sources').onclick=act(async()=>{$('paths').value='';await scan();});
$('sources').addEventListener('change',event=>{const id=event.target.dataset.select;if(id){event.target.checked?state.selected.add(id):state.selected.delete(id);controls();}});
$('sources').addEventListener('click',act(async event=>{const b=event.target.closest('[data-edit]');if(b)await editor.open(state.sources.find(s=>s.id===b.dataset.edit),settings());}));
$('jobs').addEventListener('click',act(async event=>{const b=event.target.closest('button');if(!b)return;if(b.dataset.drive){await uploadToDrive(b.dataset.drive);return;}if(b.dataset.open)await api('/api/open-output',{job:b.dataset.open});if(b.dataset.social)await api('/api/open-output',{job:b.dataset.social,social:true});if(b.dataset.carousels)await api('/api/open-output',{job:b.dataset.carousels,collection:'social-carousels'});if(b.dataset.summaries)await api('/api/open-output',{job:b.dataset.summaries,collection:'summaries'});if(b.dataset.bookPrints)await api('/api/open-output',{job:b.dataset.bookPrints,collection:'book-prints'});if(b.dataset.processedPages)await api('/api/open-output',{job:b.dataset.processedPages,collection:'processed-pages'});if(b.dataset.fullSizePages)await api('/api/open-output',{job:b.dataset.fullSizePages,collection:'full-size-pages'});if(b.dataset.comicOpen)await api('/api/open-output',{job:b.dataset.comicOpen,source:b.dataset.source});if(b.dataset.stop)await api(`/api/jobs/${b.dataset.stop}/cancel`,{});
  if(b.dataset.colors){
    const job=state.jobs.find(j=>j.id===b.dataset.colors);
    editColors(job,job.items.find(i=>i.id===b.dataset.source));
    return;
  }
  if(b.dataset.retry){
    const job=state.jobs.find(j=>j.id===b.dataset.retry);
    const count=job.items.filter(i=>['failed','partial','cancelled'].includes(i.status)).length;
    await requestColorRun(`/api/jobs/${job.id}/resume`,{},job.settings,count);
  }
  if(b.dataset.jobEdit){const job=state.jobs.find(j=>j.id===b.dataset.jobEdit),item=job.items.find(i=>i.id===b.dataset.source);await editor.open({id:item.id,name:item.name,path:item.source},{...job.settings,canvas_width:2160,layout:item.layout||job.settings.layout},job,item);}await poll();}));
let driveConnection, driveRequest=false, savedDriveLink='';
function driveFolderUrl() {
  let url;
  try { url = new URL($('drive-link').value.trim()); }
  catch { return null; }
  if (url.origin !== 'https://drive.google.com' || url.username || url.password) return null;
  const folder = /^\/drive\/(?:u\/\d+\/)?folders\/[\w-]+\/?$/.test(url.pathname);
  const id = url.pathname === '/open' && /^[\w-]+$/.test(url.searchParams.get('id') || '');
  return folder || id ? url.href : null;
}
function updateDriveControls(){
  const uploading=state.jobs.some(job=>['queued','running'].includes(job.drive_upload?.status));
  $('drive-connect').disabled=driveRequest||uploading;
  $('drive-connect').textContent=driveConnection?.connected?'Reconnect Google Drive':'Connect Google Drive';
  $('open-drive-folder').disabled = !driveFolderUrl();
}
function showDriveStatus(message){
  $('drive-status').textContent=message;
  $('drive-status').hidden=!message;
}
async function saveDriveLink(){
  const link=$('drive-link').value.trim();
  if(link===savedDriveLink)return;
  await api('/api/drive/destination',{link},{keepalive:true});
  savedDriveLink=link;
}
$('drive-link').addEventListener('change',async()=>{
  try{await saveDriveLink();showDriveStatus('');}
  catch(error){showDriveStatus(error.message);}
});
$('drive-link').addEventListener('input', updateDriveControls);
$('open-drive-folder').onclick = () => {
  const url = driveFolderUrl();
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
};
window.addEventListener('pagehide',()=>{saveDriveLink().catch(()=>{});});
$('drive-connect').onclick=async()=>{
  driveRequest=true;
  showDriveStatus('Finish signing in with Google in your browser.');
  updateDriveControls();
  try{driveConnection=await api('/api/drive/connect',{});showDriveStatus('Google Drive connected.');}
  catch(error){showDriveStatus(error.message);}
  finally{driveRequest=false;updateDriveControls();}
};
async function uploadToDrive(id){
  if(driveRequest)return;
  const link=$('drive-link').value.trim();
  if(!link||!$('drive-link').checkValidity()){
    $('drive-link').focus();
    showDriveStatus('Paste the Drive folder link here first.');
    return;
  }
  driveRequest=true;
  updateDriveControls();
  try{
    const upload=await api(`/api/jobs/${id}/upload-drive`,{link});
    savedDriveLink=link;
    const job=state.jobs.find(job=>job.id===id);
    if(job)job.drive_upload=upload;
    showDriveStatus('');
    renderJobs();
  }catch(error){showDriveStatus(error.message);}
  finally{driveRequest=false;updateDriveControls();}
}
$('process').onclick=act(async()=>{const button=$('process');button.disabled=true;try{const values=settings();
  const job=await requestColorRun('/api/jobs',{ids:[...state.selected],output:$('output').value,manual:state.outputManual,settings:values},values,state.selected.size);
  if(!job)return;
  paperSeed=newPaperSeed();state.currentJobId=job.id;state.jobs.unshift(job);renderJobs();notice('');}finally{controls();}});
setupFilters();
$('settings-open').onclick=()=>{$('settings-dialog').showModal();};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$(b.dataset.close).close());
$('settings-form').onsubmit=act(async event=>{event.preventDefault();const values={...settings(),master_scale:Number($('master-scale').value),canvas_width:2160,pattern:$('pattern').value||'*'};fill(await api('/api/settings',values));$('settings-dialog').close();if(state.paths.length)await scan();});
let pollTimer;
$('quit').onclick=act(async()=>{await api('/api/quit',{});clearInterval(pollTimer);notice('The app has stopped. Reopen the launcher to return.');});
(async()=>{
  try {
    const value = await api('/api/state');
    fill(value.settings);
    state.colorKeyAvailable = value.color_key_available;
    state.colorSetup = value.color_setup;
    state.outputManual = !!value.session.output_manual;
    $('output').value = (state.outputManual && value.session.output) || value.default_output;
    state.paths = value.session.paths || [];
    state.sourcePath = value.session.source_path || '';
    $('paths').value = state.paths.join('\n');
    state.sources = value.session.sources || [];
    state.selected = new Set(state.sources.map(s => s.id));
    state.jobs = value.jobs;
    renderSources();
    updateFolderButtons();
    renderJobs();
    api('/api/drive').then(value=>{driveConnection=value;savedDriveLink=value.link;if(!$('drive-link').value)$('drive-link').value=value.link;updateDriveControls();}).catch(error=>showDriveStatus(error.message));
    pollTimer = setInterval(poll, 1800);
  } catch (error) {
    notice(error.message);
  }
})();
