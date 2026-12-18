'use strict';

// A confirmation authorizes one batch only. Keep keys out of settings,
// drafts, job records and URLs, including when an export is cancelled.
async function confirmColor(count, mode, cards = false) {
  const dialog = $('color-confirm'), key = $('color-key');
  if (dialog.open) throw Error('Finish the current color confirmation first.');
  const luna = mode === 'luna';
  const noun = cards ? 'drawing' : 'comic';
  $('confirm-title').textContent = cards ? 'Color with ' + (luna ? 'Luna' : 'Sol') + ' · OpenAI' : 'Color with OpenAI';
  $('color-estimate').textContent = count + ' ' + noun + (count === 1 ? '' : 's') + ' · ' +
    (luna ? 'One agent session per drawing. Art Bot reserves $' + (count * .15).toFixed(2)
      : 'Up to two requests per ' + noun + '. Art Bot estimates up to $' + (count * .233).toFixed(3)) +
    ' total. Actual charges may vary.';
  $('color-disclosure').textContent = cards
    ? 'Art Bot sends the selected drawings, including any visible lettering, to OpenAI. Card templates and stats stay local.'
    : 'Art Bot sends panels, visible lettering, detail crops and a color preview to OpenAI. Saved plans can be reused for free.';
  $('key-hint').textContent = state.colorKeyAvailable
    ? 'Leave blank to use OPENAI_API_KEY. An entered key applies to this batch only.'
    : 'Used for this batch only. Leave blank to use saved results only.';
  dialog.returnValue = '';
  key.value = '';
  dialog.showModal();
  await new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
  const entered = key.value.trim();
  key.value = '';
  return dialog.returnValue === 'send' ? entered : null;
}

async function requestColorRun(path, body, values, count) {
  if (values.auto_color && state.colorSetup) throw Error(state.colorSetup);
  if (values.auto_color && values.color_mode === 'api') {
    const entered = await confirmColor(count, 'openai');
    if (entered === null) return null;
    body = {...body, color_consent:true, color_key:entered};
  }
  return api(path, body);
}

// Card Maker supplies only the cropped art. The returned function keeps
// the session token and optional key out of the deck and its editor.
async function beginCardColor(mode, count) {
  if (state.colorSetup) throw Error(state.colorSetup);
  if (!['local', 'openai', 'luna'].includes(mode) || !Number.isSafeInteger(count) || count < 1)
    throw Error('Select a drawing and color method first.');
  const headers = {'X-Session':token, 'Content-Type':'image/png'};
  if (mode !== 'local') {
    const entered = await confirmColor(count, mode, true);
    if (entered === null) return null;
    headers['X-Color-Consent'] = 'true';
    headers['X-Color-Key'] = entered;
  }
  return async png => {
    if (count-- <= 0) throw Error('Start a new color batch for additional drawings.');
    const result = await fetch('/api/cards/color/' + mode, {method:'POST', headers, body:png});
    if (!result.ok) {
      const problem = await result.json().catch(() => ({}));
      throw Error(problem.error || 'Art Bot could not color this drawing.');
    }
    const body = await result.blob(), size = Number(result.headers.get('X-Image-Bytes'));
    if (!Number.isInteger(size) || size <= 0 || size > body.size)
      throw Error('Could not read the colored drawing.');
    return {image:body.slice(0, size, 'image/png'), project:size < body.size ? body.slice(size) : null};
  };
}

function editColors(job, item) {
  return openColorEditor({name:item.name, path:`/api/colors/${job.id}/${item.id}`});
}

function editCardColors(card) {
  return new Promise(resolve => openColorEditor({name:card.name || 'Card', card, resolve}));
}

function openColorEditor({name, path, card, resolve}) {
  if (state.colorSetup) throw Error(state.colorSetup);
  const dialog = $('color-editor'), frame = $('color-frame'), apply = $('color-apply');
  if (dialog.open) throw Error('Finish the current color edit first.');
  const message = $('color-message');
  let editor, cleanup, result = null, saving = false;
  const session = window.colorSession = {
    name, path, card,
    ready(tools, s) {
      if (window.colorSession !== session) return;
      if (s.$('colorTools')) cleanup = installColorTools(s);
      editor = tools;
      apply.disabled = false;
      message.textContent = !cleanup ? 'For the latest color tools run git submodule update --init vendor/art-bot.'
        : !s.p.pageRun ? 'Needs work reviews an automatic draft. Use Regenerate to start one.'
        : card && !card.project ? 'Editable flat-color copy of the PNG. Cancel to keep the original.'
        : 'Regenerate replaces automatic colors. Needs work reviews this draft locally.';
    },
    error(text) { message.textContent = text; }
  };
  function close() {
    if (saving || (editor?.dirty() && !confirm('Discard your color edits?'))) return;
    dialog.close();
  }
  $('color-title').textContent = 'Edit colors · ' + name;
  apply.textContent = card ? 'Save to card' : 'Save & update exports';
  $('color-close').onclick = $('color-cancel').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  dialog.onclose = () => {
    cleanup?.();
    frame.removeAttribute('src');
    window.colorSession = null;
    dialog.onclose = dialog.oncancel = apply.onclick = null;
    $('color-close').onclick = $('color-cancel').onclick = null;
    editor = null;
    apply.disabled = true;
    resolve?.(result);
  };
  apply.onclick = async () => {
    saving = apply.disabled = frame.inert = true;
    message.textContent = 'Saving colors…';
    try {
      const body = await editor.exportDraft();
      if (card) {
        result = body;
      } else {
        const response = await fetch(session.path, {method:'POST', body,
          headers:{'X-Session':token, 'Content-Type':'application/octet-stream'}});
        if (!response.ok) throw Error((await response.json()).error || 'Could not save colors.');
      }
      dialog.close();
      if (!card) await poll();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      saving = frame.inert = false;
      apply.disabled = !dialog.open;
    }
  };
  message.textContent = 'Opening Art Bot…';
  dialog.showModal();
  frame.src = '/art-bot/';
}
