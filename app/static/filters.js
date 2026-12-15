'use strict';

function showFilterSummary(values) {
  $('quick-newsprint').checked = !!values.newsprint;
  $('quick-grid').checked = values.pixel_grid ?? true;
}

function setupFilters() {
  const dialog = $('filters-dialog'), form = $('filters-form');
  const viewport = $('filter-window'), image = $('filter-preview'), zoom = $('filter-zoom');
  const status = $('filter-status'), view = $('filter-view');
  let session, timer, currentUrl, drag;

  for (const [id, key] of [['quick-newsprint', 'newsprint'], ['quick-grid', 'pixel_grid']]) {
    $(id).onchange = act(async () => {
      const value = $(id).checked;
      const controls = [$('quick-newsprint'), $('quick-grid'), $('filters-open')];
      controls.forEach(control => control.disabled = true);
      state.settings[key] = value;
      try {
        await api('/api/settings', {[key]:value}, {keepalive:true});
      } catch (error) {
        state.settings[key] = !value;
        showFilterSummary(state.settings);
        throw error;
      } finally {
        controls.forEach(control => control.disabled = false);
      }
    });
  }

  function draft() {
    return {
      pixel_grid: $('pixel-grid').checked,
      panel_grid_width: $('panel-grid').valueAsNumber || null,
      summary_grid_width: $('summary-grid').valueAsNumber || null,
      dither: $('dither').value,
      newsprint: $('newsprint').checked,
      newsprint_style: $('newsprint-style').value,
      paper_tone: $('paper-tone').value,
      saturation: $('saturation').valueAsNumber,
      paper_grain: $('paper-grain').valueAsNumber,
      color_bleed: $('color-bleed').valueAsNumber
    };
  }

  function setZoom(detail, x = .5, y = .5) {
    viewport.classList.toggle('detail', detail);
    zoom.textContent = detail ? 'Fit' : '100%';
    if (detail) {
      viewport.scrollLeft = x * image.clientWidth - viewport.clientWidth / 2;
      viewport.scrollTop = y * image.clientHeight - viewport.clientHeight / 2;
    }
  }
  zoom.onclick = () => setZoom(!viewport.classList.contains('detail'));
  image.onclick = event => {
    if (!viewport.classList.contains('detail')) {
      setZoom(true, event.offsetX / image.clientWidth, event.offsetY / image.clientHeight);
    }
  };
  viewport.onpointerdown = event => {
    if (!viewport.classList.contains('detail') || event.pointerType === 'touch') return;
    viewport.setPointerCapture(event.pointerId);
    drag = [event.clientX + viewport.scrollLeft, event.clientY + viewport.scrollTop];
  };
  viewport.onpointermove = event => {
    if (drag) viewport.scrollTo(drag[0] - event.clientX, drag[1] - event.clientY);
  };
  viewport.onlostpointercapture = () => { drag = null; };

  // Keep one render in flight. Discard stale results and render the latest draft next.
  async function render(s) {
    if (s !== session || s.busy || !s.pending) return;
    s.busy = true;
    s.pending = false;
    const revision = s.revision;
    const active = () => session === s && s.revision === revision;
    try {
      const values = {...settings(), ...draft()};
      s.meta ??= await api('/api/preview', {id:s.source.id, settings:values});
      if (!active()) return;
      if (!s.meta.boxes.length) throw Error('Add a panel in Edit panels to preview filters.');
      const response = await fetch('/api/preview/filter', {
        method:'POST',
        headers:{'Content-Type':'application/json', 'X-Session':token},
        body:JSON.stringify({preview:s.meta.id, boxes:s.meta.boxes, settings:values, summary:view.value === 'summary'})
      });
      if (!response.ok) throw Error((await response.json()).error || 'Preview failed.');
      const blob = await response.blob();
      if (!active()) return;
      const url = URL.createObjectURL(blob);
      try {
        const next = new Image();
        next.src = url;
        await next.decode();
        if (!active()) return;
        URL.revokeObjectURL(currentUrl);
        currentUrl = image.src = url;
        image.hidden = zoom.disabled = false;
        status.textContent = s.source.name;
      } finally {
        if (url !== currentUrl) URL.revokeObjectURL(url);
      }
    } catch (error) {
      if (active()) status.textContent = error.message;
    } finally {
      s.busy = false;
      if (s.pending) render(s);
    }
  }

  function update() {
    for (const [id, enabled] of [
      ['paper-options', $('newsprint').checked],
      ['press-options', $('newsprint-style').value !== 'original'],
      ['grid-options', $('pixel-grid').checked]
    ]) $(id).hidden = $(id).disabled = !enabled;
    const earlierFinish = ['stock', 'press', 'original'].includes($('newsprint-style').value);
    $('paper-limit').hidden = earlierFinish;
    $('saturation-label').textContent = earlierFinish && $('paper-tone').value === 'warm'
      ? 'Saturation' : 'Bleed saturation';
    $('saturation-value').value = $('saturation').value + '%';
    $('grain-value').value = $('paper-grain').value + '%';
    $('bleed-value').value = $('color-bleed').value + '%';
    clearTimeout(timer);
    const s = session;
    if (!s?.source) return;
    s.revision++;
    s.pending = false;
    if (!form.checkValidity()) {
      status.textContent = 'Use widths from 16 to 16384 or leave them blank.';
      return;
    }
    status.textContent = 'Updating preview…';
    timer = setTimeout(() => { s.pending = true; render(s); }, 235);
  }
  form.oninput = update;
  $('filters-open').onclick = () => {
    const v = state.settings;
    $('pixel-grid').checked = v.pixel_grid ?? true;
    $('panel-grid').value = v.panel_grid_width ?? '';
    $('summary-grid').value = v.summary_grid_width ?? '';
    $('dither').value = v.dither ?? 'none';
    $('newsprint').checked = !!v.newsprint;
    $('newsprint-style').value = v.newsprint_style ?? 'sunday';
    $('paper-tone').value = v.paper_tone ?? 'neutral';
    $('saturation').value = v.saturation ?? 100;
    $('paper-grain').value = v.paper_grain ?? 100;
    $('color-bleed').value = v.color_bleed ?? 100;
    const source = state.sources.find(item => state.selected.has(item.id));
    session = {source, revision:0};
    $('filter-error').textContent = '';
    status.textContent = source ? '' : 'Select a comic to preview filters.';
    view.value = v.export_mode === 'single' && (v.selected_outputs || [v.single_output]).includes('all-social-summaries') ? 'summary' : 'panel';
    view.disabled = !source;
    viewport.hidden = !source;
    setZoom(false);
    update();
    dialog.showModal();
  };
  dialog.onclose = () => {
    session = null;
    clearTimeout(timer);
    image.hidden = zoom.disabled = true;
    image.removeAttribute('src');
    URL.revokeObjectURL(currentUrl);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    $('filters-save').disabled = true;
    try {
      state.settings = await api('/api/settings', draft());
      showFilterSummary(state.settings);
      dialog.close();
    } catch (error) {
      $('filter-error').textContent = error.message;
    } finally {
      $('filters-save').disabled = false;
    }
  };
}
