'use strict';

// Only the explicit submission carries consent. Neither the key nor consent
// belongs in saved settings, jobs, previews or a restarted queue.
async function requestColorRun(path, body, values, count) {
  if (values.auto_color && state.colorSetup) throw Error(state.colorSetup);
  if (values.auto_color && values.color_mode === 'api') {
    const dialog = $('color-confirm'), key = $('color-key');
    $('color-estimate').textContent = count + ' comic' + (count === 1 ? '' : 's') +
      ' · Up to two requests per comic. Art Bot estimates up to $' +
      (count * .233).toFixed(3) + ' total. Actual charges may vary.';
    $('key-hint').textContent = state.colorKeyAvailable
      ? 'Leave blank to use OPENAI_API_KEY. An entered key applies to this batch only.'
      : 'Used for this batch only. Leave blank to use saved plans only.';
    dialog.returnValue = '';
    key.value = '';
    dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
    const entered = key.value.trim();
    key.value = '';
    if (dialog.returnValue !== 'send') return null;
    body = {...body, color_consent:true, color_key:entered};
  }
  return api(path, body);
}

function editColors(job, item) {
  if (state.colorSetup) throw Error(state.colorSetup);
  const dialog = $('color-editor'), frame = $('color-frame'), apply = $('color-apply');
  const message = $('color-message');
  let editor, saving = false;
  const session = window.colorSession = {
    name:item.name,
    path:`/api/colors/${job.id}/${item.id}`,
    ready(tools, manual) {
      editor = tools;
      apply.disabled = false;
      message.textContent = manual ? 'Use Color page to try locally, or paint by hand.' : 'Changes apply to this comic only.';
    },
    error(text) { message.textContent = text; }
  };
  function close() {
    if (saving || (editor?.dirty() && !confirm('Discard your color edits?'))) return;
    dialog.close();
  }
  $('color-title').textContent = 'Edit colors · ' + item.name;
  $('color-close').onclick = $('color-cancel').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  dialog.onclose = () => {
    frame.removeAttribute('src');
    window.colorSession = null;
    editor = null;
    apply.disabled = true;
  };
  apply.onclick = async () => {
    saving = apply.disabled = frame.inert = true;
    message.textContent = 'Saving colors…';
    try {
      const body = await editor.exportDraft();
      const response = await fetch(session.path, {method:'POST', body,
        headers:{'X-Session':token, 'Content-Type':'application/octet-stream'}});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Could not save colors.');
      dialog.close();
      await poll();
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
