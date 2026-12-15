// The packaged stock is opt-in and uses the same settings events as a file picker.
if (window.parent !== window && window.name === 'goosnav-center-desk') document.body.classList.add('center-desk');
for (const [field, title, path] of [
  ['lines','Use bundled captions','Goosnav_Phrasebook_Curated.txt'],
  ['ad-folder','Use bundled ads','ADs']
]) {
  const input=document.getElementById(field);
  if (!input || document.body.dataset.page==='history') continue;
  const button=document.createElement('button');
  button.type='button';button.textContent=title;
  button.onclick=()=>{
    input.value=document.querySelector('meta[name=comic-stock]').content+'/'+path;
    if (field==='ad-folder')document.getElementById('ad-on').checked=true;
    input.dispatchEvent(new Event('change',{bubbles:true}));
  };
  input.nextElementSibling.after(button);
}


// The same editor controls and handlers move between the full desk and phone disclosures.
function fitComicEditor(editor) {
  if (!editor) return;
  const media = matchMedia('(max-width: 650px)');
  let restore = [];
  function fold(label, className, controls, anchor) {
    const details = document.createElement('details'), title = document.createElement('summary');
    details.className = className; title.textContent = label; details.append(title);
    const content = document.createElement('div'); details.append(content);
    anchor.before(details);
    for (const control of controls) {
      const slot = document.createComment('editor control');
      control.before(slot); content.append(control); restore.push(() => slot.replaceWith(control));
    }
    restore.push(() => details.remove());
    return details;
  }
  function arrange() {
    const focused = editor.contains(document.activeElement) ? document.activeElement : null;
    for (const reset of restore) reset();
    restore = [];
    if (!media.matches) { focused?.focus({preventScroll:true}); return; }
    const toolbar = editor.querySelector('.editor-toolbar');
    const view = ['zoom-out','zoom-label','zoom-in','fit-page','native-size','fit-panel','editor-view'].map(id => document.getElementById(id));
    const tools = fold('View', 'editor-view-tools', view, toolbar.querySelector('#undo'));
    for (const name of ['inspector','summary']) {
      const pane = editor.querySelector('.editor-' + name);
      const drawer = fold(pane.querySelector('h3').textContent, 'editor-drawer drawer-' + name, [pane], pane);
      drawer.name = 'comic-editor-inspection';
    }
    const dismiss = event => {
      if (tools.open && !tools.contains(event.target)) tools.open = false;
    };
    const escape = event => {
      if (tools.open && event.key === 'Escape') {
        event.preventDefault(); tools.open = false; tools.querySelector('summary').focus();
      }
    };
    editor.addEventListener('pointerdown',dismiss); editor.addEventListener('keydown',escape);
    restore.push(() => {editor.removeEventListener('pointerdown',dismiss);editor.removeEventListener('keydown',escape);});
    if (focused) {
      const containingFold = focused.closest('.editor-view-tools,.editor-drawer');
      if (containingFold) containingFold.open = true;
      focused.focus({preventScroll:true});
    }
  }
  media.addEventListener('change',arrange); arrange();
}
fitComicEditor(document.getElementById('editor-dialog'));

function fitComicDownloads(jobs) {
  const phone = matchMedia('(max-width: 650px)'), expanded = new Set(), slots = new WeakMap();
  function arrange() {
    for (const actions of jobs.querySelectorAll('.batch-title .actions')) {
      const current = actions.querySelector('.other-outputs');
      if (current && !phone.matches) {
        for (const [slot,button] of slots.get(current)) slot.replaceWith(button);
        current.remove();
      }
      if (!phone.matches || current) continue;
      const buttons = [...actions.querySelectorAll('[data-social],[data-carousels],[data-summaries],[data-book-prints],[data-processed-pages],[data-full-size-pages]')];
      if (!buttons.length) continue;
      const job = actions.querySelector('[data-open]').dataset.open;
      const fold = document.createElement('details'), title = document.createElement('summary'), choices = document.createElement('div');
      fold.className='other-outputs'; title.textContent='Other outputs'; fold.append(title,choices);
      buttons[0].before(fold);
      const positions = buttons.map(button => {
        const slot = document.createComment('output action'); button.before(slot); choices.append(button); return [slot,button];
      });
      slots.set(fold,positions); fold.open=expanded.has(job);
      fold.ontoggle=()=>{if (fold.isConnected) { if (fold.open) expanded.add(job); else expanded.delete(job); }};
    }
  }
  // Upstream replaces the job list for running batches and when history changes.
  new MutationObserver(arrange).observe(jobs,{childList:true});
  phone.addEventListener('change',arrange); arrange();
}
fitComicDownloads(document.getElementById('jobs'));
