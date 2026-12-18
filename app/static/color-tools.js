'use strict';

// Share Art Bot's tool state, native undo stack and local review. A refinement
// compares individual pieces of this draft and never records a rating.
function installColorTools(s) {
  const bar = $('color-tools'), frame = $('color-frame');
  const doc = s.$('workspace').ownerDocument;
  const regenerate = $('color-regenerate'), refine = $('color-refine'), undo = $('color-undo');
  const size = $('color-size'), swatch = $('color-swatch');
  const events = new AbortController();
  const on = (el, name, handler) => el.addEventListener(name, handler, {signal:events.signal});

  // Keep the canvas in view on phones. The full toolbars remain one tap away.
  const more = $('color-more'), narrow = matchMedia('(max-width: 760px)');
  function showBars(expanded) {
    more.hidden = !narrow.matches;
    more.setAttribute('aria-expanded', String(expanded));
    more.textContent = expanded ? 'Less' : 'More';
    doc.querySelector('header.toolbar').hidden = s.$('colorTools').hidden = !expanded;
  }
  on(more, 'click', () => showBars(more.getAttribute('aria-expanded') !== 'true'));
  on(narrow, 'change', () => showBars(!narrow.matches));
  showBars(!narrow.matches);

  let processing = false, reviewing = false;
  function run(id) {
    processing = true;
    s.$(id).click();
  }
  on(regenerate, 'click', () => run('colorPage'));
  on(refine, 'click', () => run('retryPage'));
  on(undo, 'click', () => s.$('undo').click());
  on($('color-select'), 'click', () => s.setTool('select'));
  on($('color-bucket'), 'click', () => s.setTool('bucket'));
  on($('color-brush'), 'click', () => {
    s.setTool('pen');
    if (!s.$('paintBehind').checked) s.$('paintBehind').click();
  });
  on(swatch, 'input', () => s.useColor(swatch.value));
  on(size, 'input', () => {
    if (size.value && size.validity.valid) s.$('size').value = size.value;
  });
  on(size, 'change', () => {
    size.value = s.$('size').value = Math.max(1, Math.min(256, Math.round(size.valueAsNumber || 1)));
  });
  on(s.$('size'), 'input', () => { size.value = s.$('size').value; });

  function sync() {
    const locked = !!s.p.pageRun?.approved;
    const modal = !!doc.querySelector('dialog[open]');
    const blocked = frame.inert || modal || s.busy || s.original || locked || !!s.preview || !!s.splitPreview;
    if (processing && !s.busy) {
      processing = false;
      if (!modal && !frame.inert) $('color-message').textContent = s.$('status').textContent;
    }
    if (!reviewing && !s.$('review').hidden && narrow.matches)
      s.$('accept').scrollIntoView({block:'nearest'});
    reviewing = !s.$('review').hidden;
    regenerate.disabled = blocked || s.$('colorPage').disabled || s.$('colorPage').hidden;
    refine.disabled = blocked || s.$('retryPage').disabled || s.$('retryPage').hidden;
    more.disabled = frame.inert || modal;
    refine.title = locked ? 'Choose Keep editing to reopen the draft.'
      : s.p.pageRun?.pending ? 'Review local suggestions for this draft, one piece at a time.'
      : 'Regenerate a draft first to review individual pieces.';
    undo.disabled = blocked || s.$('undo').disabled;
    size.disabled = swatch.disabled = blocked;
    swatch.value = s.color();
    for (const tool of ['select', 'bucket', 'brush']) {
      const button = $('color-' + tool);
      button.disabled = blocked;
      const active = tool === 'brush' ? s.tool === 'pen' && s.$('paintBehind').checked : s.tool === tool;
      button.setAttribute('aria-pressed', String(active));
    }
  }

  const observer = new MutationObserver(sync);
  observer.observe(frame, {attributes:true, attributeFilter:['inert']});
  observer.observe(doc.body, {subtree:true, attributes:true,
    attributeFilter:['disabled','hidden','aria-pressed','aria-busy','open']});
  observer.observe(s.$('colorName'), {childList:true});
  size.value = s.$('size').value;
  sync();
  bar.hidden = false;
  return () => {
    observer.disconnect();
    events.abort();
    bar.hidden = true;
  };
}
