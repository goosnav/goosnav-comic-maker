import {essayStyle} from './essay-layout.js';
import {confirmAction} from '../ui/confirm.js';

const quantity = (key, label, min, max) =>
  `<label>${label}<input data-essay="${key}" type="number" step="any" min="${min}" max="${max}"></label>`;
const optionList = options => options.map(([value,label])=>`<option value="${value}">${label}</option>`).join('');
const alignment = [['left','Left'],['center','Center'],['right','Right']];
const sides = [['any','Next page'],['right','Right-hand page'],['left','Left-hand page']];
const typefaces = [['liberation-serif','Liberation Serif'],['goosnav-serif','Goosnav Serif'],['goosnav-sans','Goosnav Sans'],['goosnav-sans-bold','Goosnav Sans Bold']];
const margins = [['marginInner','Binding'],['marginOuter','Outside'],['marginTop','Top'],['marginBottom','Bottom']];

export const essayDialog = `
  <dialog class="bk-dialog bk-essay" data-dialog="essay" aria-labelledby="bk-essay-title">
    <header class="titlebar"><h2 id="bk-essay-title">Add essay</h2><button type="button" class="fw-close" data-essay-close aria-label="Close essay editor">×</button></header>
    <form>
      <div class="bk-essay-fields">
        <div class="bk-essay-heading"><label>Title<input data-essay="title" type="text"></label><label>Byline<input data-essay="author" type="text"></label></div>
        <section class="bk-manuscript" aria-label="Manuscript">
          <div class="bk-writing-bar"><label for="bk-essay-body">Manuscript</label><div>
            <button type="button" data-essay-command="heading">Heading</button><button type="button" data-essay-command="break">Page break</button>
          </div></div>
          <div data-manuscript></div>
        </section>
        <label class="bk-start-side">Start on<select data-essay="startSide">${optionList(sides)}</select></label>
        <details><summary>Type &amp; spacing</summary><div class="bk-essay-grid">
          <label>Typeface<select data-essay="font">${optionList(typefaces)}</select></label>
          <label>Alignment<select data-essay="align">${optionList(alignment)}</select></label>
          ${quantity('size','Type size (pt)',6,72)}${quantity('leading','Leading (pt)',6,144)}
          ${quantity('indent','First-line indent (pt)',0,144)}${quantity('paragraphSpace','Paragraph spacing (pt)',0,144)}
        </div></details>
        <details><summary>Essay margins</summary><div class="bk-essay-grid">
          ${margins.map(([k,label])=>quantity(k,label+' (in)',0,12)).join('')}
        </div></details>
        <p role="alert" data-essay-error hidden></p>
      </div>
      <footer><button type="button" data-essay-close>Cancel</button><button class="primary" type="submit">Insert essay</button></footer>
    </form>
  </dialog>`;

// Keep intentional breaks in the editable text as form feeds. Each break is a
// visible divider in the writing window, independent of automatic pagination.
export function createEssayEditor(dialog, apply, saveProject) {
  const form=dialog.querySelector('form'), manuscript=dialog.querySelector('[data-manuscript]');
  const field=key=>form.querySelector('[data-essay="'+key+'"]');
  const error=form.querySelector('[data-essay-error]');
  let selected, original, snapshot, initialBody;
  function paragraphs() {return [...manuscript.querySelectorAll('textarea')];}
  function writtenBody() {return paragraphs().map(el=>el.value).join('\f');}
  function read() {
    const style={};
    for(const el of form.querySelectorAll('[data-essay]')) {
      const key=el.dataset.essay;
      if(['title','author','body'].includes(key)) continue;
      if(el.type==='number') {
        if (!el.value && key.startsWith('margin')) continue;
        style[key]=el.valueAsNumber;
      } else style[key]=el.value;
    }
    // Textareas display CR and CRLF as LF. A title or style edit should keep the original manuscript bytes.
    const body=writtenBody();
    return {...original,title:field('title').value,author:field('author').value,
      body:body===initialBody?original.body:body,style};
  }
  function focusAt(el,pos) {
    el.focus();el.setSelectionRange(pos,pos);selected=el;
  }
  function resize(el, count=paragraphs().length) {
    el.rows=count===1?12:Math.min(10,Math.max(3,el.value.split(/\r\n|[\n\r\u2028\u2029]/u).length+1));
  }
  function writingArea(value) {
    const el=document.createElement('textarea');
    el.dataset.essay='body';el.value=value;
    el.setAttribute('aria-label','Manuscript');
    el.onfocus=()=>{selected=el;};
    return el;
  }
  function divider() {
    const divider=document.createElement('div');divider.className='bk-manual-break';
    const name=document.createElement('span');name.textContent='Page break';
    const remove=document.createElement('button');remove.type='button';remove.textContent='×';
    remove.setAttribute('aria-label','Remove page break');
    remove.onclick=()=>{
      const before=divider.previousElementSibling,after=divider.nextElementSibling,at=before.value.length;
      watchWriting();before.value+=after.value;divider.remove();after.remove();resize(before);focusAt(before,at);
    };
    divider.append(name,remove);return divider;
  }
  function protectWriting(e) {
    if(dialog.open && JSON.stringify(read())!==snapshot)e.preventDefault();
  }
  function watchWriting() {window.addEventListener('beforeunload',protectWriting);}
  form.addEventListener('input',watchWriting);
  dialog.addEventListener('close',()=>window.removeEventListener('beforeunload',protectWriting));
  function writeBody(body) {
    manuscript.replaceChildren();
    for(const part of body.split('\f')) {
      if(manuscript.childElementCount)manuscript.append(divider());
      manuscript.append(writingArea(part));
    }
    const areas=paragraphs();
    areas[0].id='bk-essay-body';
    areas.forEach(el=>resize(el,areas.length));
    selected=areas[0];
  }
  form.querySelector('[data-essay-command="break"]').onclick=()=>{
    watchWriting();
    const before=selected,at=before.selectionStart;
    const after=writingArea(before.value.slice(at));
    before.value=before.value.slice(0,at);
    before.after(divider(),after);resize(before);resize(after);focusAt(after,0);
  };
  form.querySelector('[data-essay-command="heading"]').onclick=()=>{
    watchWriting();
    const el=selected, caret=el.selectionStart;
    const text=el.value;
    let start=caret;
    while(start>0 && !/[\n\r\u2028\u2029]/u.test(text[start-1]))start--;
    const marker=el.value.slice(start).match(/^#{1,2} /)?.[0];
    el.setRangeText(marker?'':'## ',start,start+(marker?.length || 0),'preserve');
    focusAt(el,Math.max(start,caret+(marker?-marker.length:3)));
  };
  form.onsubmit=e=>{
    e.preventDefault();
    try {
      apply(read());dialog.close();
    } catch (err) {
      error.textContent=err.message;error.hidden=false;error.scrollIntoView({block:'nearest'});
    }
  };
  form.addEventListener('invalid',e=>{
    const details=e.target.closest('details');
    if(details)details.open=true;
  },true);
  async function cancel() {
    if(JSON.stringify(read())!==snapshot && !await confirmAction('Discard the changes to this essay?',{title:'Discard essay changes?',accept:'Discard changes',parent:dialog}))return;
    dialog.close();
  }
  dialog.querySelectorAll('[data-essay-close]').forEach(b=>{b.onclick=cancel;});
  dialog.addEventListener('cancel',e=>{if(e.target===dialog){e.preventDefault();void cancel();}});
  dialog.addEventListener('keydown',e=>{
    if(e.target.closest('dialog')!==dialog)return;
    if((e.ctrlKey || e.metaKey) && (e.key==='Enter' || e.key.toLowerCase()==='s')) {
      e.stopPropagation();e.preventDefault();form.requestSubmit();
      if(e.key.toLowerCase()==='s' && !dialog.open)saveProject();
    }
  });
  return function open(essay,settings) {
    original=essay || {id:crypto.randomUUID(),title:'',author:'',body:'',style:{}};
    const style=essayStyle(original.style);
    for(const el of form.querySelectorAll('[data-essay]')) {
      const key=el.dataset.essay;
      if(key!=='body')el.value=(original[key]??style[key])??'';
    }
    for(const [key] of margins)field(key).placeholder='Book · '+settings[key];
    writeBody(original.body);initialBody=writtenBody();
    dialog.querySelector('h2').textContent=essay?'Edit essay':'Add essay';
    form.querySelector('[type=submit]').textContent=essay?'Save changes':'Insert essay';
    for(const details of form.querySelectorAll('details'))details.open=false;
    error.hidden=true;snapshot=JSON.stringify(read());dialog.showModal();
    (essay?selected:field('title')).focus();
  };
}
