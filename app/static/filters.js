'use strict';

function showFilterSummary(values) {
  $('quick-ink').checked = values.pencil_to_ink ?? true;
  $('quick-borders').checked = !!values.normalize_borders;
  updateBorderNotice();
  $('quick-newsprint').checked = !!values.newsprint;
  $('quick-grid').checked = values.pixel_grid ?? true;
  $('quick-color').checked = !!values.auto_color;
  $('quick-api').hidden = !values.auto_color || values.color_mode !== 'api';
}

function setupFilterOrder(list, update) {
  const rows = [...list.children];
  const order = () => [...list.children].map(row => row.dataset.step);
  function arrange(steps) {
    for (const [i, step] of steps.entries()) {
      const row = rows.find(row => row.dataset.step === step);
      list.append(row);
      row.querySelector('[data-move="-1"]').disabled = i === 0;
      row.querySelector('[data-move="1"]').disabled = i === rows.length - 1;
    }
  }
  function move(row, position) {
    const steps = order().filter(step => step !== row.dataset.step);
    steps.splice(position, 0, row.dataset.step);
    arrange(steps);
    update();
  }
  for (const row of rows) {
    const name = row.querySelector('label').textContent.split(' (')[0];
    const grip = document.createElement('span');
    grip.className = 'filter-grip';
    grip.title = 'Drag to move ' + name;
    row.prepend(grip);
    for (const [direction, label, icon] of [[-1, 'up', '↑'], [1, 'down', '↓']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'filter-move';
      button.dataset.move = direction;
      button.textContent = icon;
      button.setAttribute('aria-label', 'Move ' + name + ' ' + label);
      button.onclick = () => {
        move(row, order().indexOf(row.dataset.step) + direction);
        (button.disabled ? row.querySelector('button:enabled') : button).focus();
      };
      row.append(button);
    }
  }
  // Pointer capture keeps a drag working across the form, including on touch screens.
  let moving;
  list.onpointerdown = event => {
    if (event.button !== 0 || !event.target.closest('.filter-grip')) return;
    moving = event.target.closest('li');
    moving.classList.add('moving');
    list.setPointerCapture(event.pointerId);
  };
  list.onpointermove = event => {
    if (!moving) return;
    const y = event.clientY;
    const positions = [...list.children].map(row => row.getBoundingClientRect());
    const next = positions.findIndex(rect => y < rect.bottom);
    const index = next < 0 ? rows.length - 1 : next;
    if (list.children[index] !== moving) move(moving, index);
  };
  list.onlostpointercapture = () => {
    moving?.classList.remove('moving');
    moving = null;
  };
  const defaults = order();
  return {order, reset: steps => arrange(steps || defaults)};
}

function setupFilters() {
  const dialog = $('filters-dialog'), form = $('filters-form');
  const viewport = $('filter-window'), image = $('filter-preview'), zoom = $('filter-zoom');
  const status = $('filter-status'), view = $('filter-view');
  let session, timer, currentUrl, drag;

  const filters = setupFilterOrder($('filter-order'), update);
  const controls = $('slide-effects').querySelectorAll('input,button');
  for (const [id, key] of [['quick-ink', 'pencil_to_ink'], ['quick-borders', 'normalize_borders'],
                           ['quick-newsprint', 'newsprint'], ['quick-grid', 'pixel_grid'], ['quick-color', 'auto_color']]) {
    $(id).onchange = act(async () => {
      const value = $(id).checked;
      controls.forEach(control => control.disabled = true);
      state.settings[key] = value;
      showFilterSummary(state.settings);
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
    // Moving the grid above Auto color can hide an unfinished summary width.
    const width = (id, saved) => $(id).validity.valid ? $(id).valueAsNumber || null : saved;
    return {
      normalize_borders: $('normalize-borders').checked,
      pencil_to_ink: $('pencil-to-ink').checked,
      ink_strength: $('ink-strength').valueAsNumber,
      dust_removal: $('dust-removal').checked,
      cleanup: $('cleanup').valueAsNumber,
      auto_color: $('auto-color').checked,
      color_mode: $('color-mode').value,
      filter_order: filters.order(),
      filter_all: $('filter-target').value === 'all',
      pixel_grid: $('pixel-grid').checked,
      panel_grid_width: width('panel-grid', state.settings.panel_grid_width),
      summary_grid_width: width('summary-grid', state.settings.summary_grid_width),
      dither: $('dither').value,
      dither_enabled: $('dither-enabled').checked,
      dither_strength: $('dither-strength').valueAsNumber,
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
        body:JSON.stringify({preview:s.meta.id, boxes:s.meta.boxes, settings:values,
                            ids:values.normalize_borders ? [...state.selected] : undefined,
                            summary:view.value === 'summary', page:view.value === 'page'})
      });
      if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || 'Preview failed.');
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
        const count = response.headers.get('X-Border-Count');
        if (count !== null) $('border-count').textContent = count === '0' ? 'No complete frames'
          : `Median of ${count} frame${count === '1' ? '' : 's'}`;
        const message = {
          local: 'Local color draft',
          pending: 'Preview without color. OpenAI runs only after confirmation.',
          error: 'Color preview unavailable. Showing filters only.'
        }[response.headers.get('X-Color-Preview')];
        status.textContent = message ? message + ' · ' + s.source.name : s.source.name;
      } finally {
        if (url !== currentUrl) URL.revokeObjectURL(url);
      }
    } catch (error) {
      if (active()) {
        image.hidden = zoom.disabled = true;
        status.textContent = error.message;
      }
    } finally {
      s.busy = false;
      if (s.pending) render(s);
    }
  }

  function update() {
    $('border-count').textContent = 'Batch median';
    const ink = $('pencil-to-ink').checked;
    const color = $('auto-color').checked;
    const order = filters.order();
    const onPage = step => color
      ? order.indexOf(step) < order.indexOf('color')
      : $('filter-target').value === 'all' && (!$('newsprint').checked || order.indexOf(step) < order.indexOf('newsprint'));
    const preGrid = onPage('pixel_grid');
    $('ink-hint').textContent = ink ? 'Turn off to keep the original colors and shading.'
      : color ? 'Art Bot will recolor the original artwork.' : 'Keeping the original colors and shading.';
    $('ink-options').hidden = $('ink-options').disabled = !ink;
    $('ink-value').value = $('ink-strength').value;
    $('cleanup').disabled = !$('dust-removal').checked;
    $('cleanup-value').value = $('cleanup').disabled ? 'Off' : $('cleanup').value;
    $('dither-options').hidden = $('dither-options').disabled = !$('dither-enabled').checked;
    $('dither-value').value = $('dither-strength').value + '%';
    $('color-mode').hidden = $('color-mode').disabled = !color;
    $('bicubic').hidden = ink && !color;
    $('effect-target').hidden = color;
    $('filter-scope').hidden = !color;
    $('summary-grid').closest('label').hidden = $('summary-grid').disabled = preGrid;
    $('grid-hint').textContent = preGrid
      ? 'The widest panel sets the grid for the whole page.'
      : 'Lower widths give larger pixels. Leave blank for native size.';
    $('paper-section').hidden = !$('newsprint').checked;
    $('grid-section').hidden = !$('pixel-grid').checked;
    for (const [id, enabled] of [
      ['paper-options', $('newsprint').checked],
      ['press-options', $('newsprint-style').value !== 'original'],
      ['grid-options', $('pixel-grid').checked]
    ]) $(id).hidden = $(id).disabled = !enabled;
    const earlierFinish = ['stock', 'press', 'original'].includes($('newsprint-style').value);
    $('paper-limit').hidden = earlierFinish || onPage('newsprint');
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
    status.textContent = $('normalize-borders').checked && view.value !== 'page'
      ? 'Measuring borders across selected comics…' : 'Updating preview…';
    timer = setTimeout(() => { s.pending = true; render(s); }, 235);
  }
  $('dither-enabled').oninput = () => {
    if ($('dither-enabled').checked && $('dither').value === 'none') $('dither').value = 'floyd';
  };
  $('dither').oninput = () => { $('dither-enabled').checked = $('dither').value !== 'none'; };
  form.oninput = update;
  $('filters-open').onclick = () => {
    const v = state.settings;
    filters.reset(v.filter_order);
    $('normalize-borders').checked = !!v.normalize_borders;
    $('pencil-to-ink').checked = v.pencil_to_ink ?? true;
    $('ink-strength').value = v.ink_strength ?? 50;
    $('dust-removal').checked = v.dust_removal ?? true;
    $('cleanup').value = v.cleanup ?? 20;
    $('auto-color').checked = !!v.auto_color;
    $('color-mode').value = v.color_mode ?? 'local';
    $('filter-target').value = v.filter_all ? 'all' : 'slides';
    $('pixel-grid').checked = v.pixel_grid ?? true;
    $('panel-grid').value = v.panel_grid_width ?? '';
    $('summary-grid').value = v.summary_grid_width ?? '';
    $('dither').value = v.dither ?? 'none';
    $('dither-enabled').checked = v.dither_enabled !== false && $('dither').value !== 'none';
    $('dither-strength').value = v.dither_strength ?? 100;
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
