/** Paint controls and drawing tool artwork. User content is never interpolated here. */
export const TOOLS = [
  ["select", "Select area", "M"],
  ["move", "Move layer", "V"],
  ["pencil", "Pencil", "P"],
  ["brush", "Brush", "B"],
  ["eraser", "Eraser", "E"],
  ["fill", "Fill", "F"],
  ["eyedropper", "Pick color", "I"],
  ["text", "Text", "T"],
  ["line", "Line", "L"],
  ["rectangle", "Rectangle", "R"],
  ["ellipse", "Ellipse", "O"],
];
export const ICONS = {
  select: '<rect x="3" y="3" width="18" height="18" stroke-dasharray="3 2"/>',
  move: '<path d="M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4"/>',
  pencil: '<path d="m4 20 2-6L17 3l4 4L10 18Z M6 14l4 4M15 5l4 4"/>',
  brush: '<path d="m9 13 8-11 4 4-11 8M9 13c-7-1-1 7-7 8 9 2 12-3 7-8Z"/>',
  eraser: '<path d="m3 15 10-12 9 7-10 12H9Z M7 10l9 7"/>',
  fill: '<path d="m4 9 7-7 10 10-9 9-10-10Z M2 11h18M21 15q-5 7 0 7t0-7"/>',
  eyedropper: '<path d="m4 20 1-5L17 3l4 4L9 19Z M12 4l8 8"/>',
  text: '<path d="M4 5V3h16v2M12 3v18M8 21h8"/>',
  line: '<path d="M3 21 21 3"/>',
  rectangle: '<rect x="3" y="5" width="18" height="14"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="9" ry="7"/>',
};
export const COLORS = [
  "#000000",
  "#808080",
  "#800000",
  "#808000",
  "#008000",
  "#008080",
  "#000080",
  "#800080",
  "#808040",
  "#004040",
  "#0080ff",
  "#004080",
  "#8000ff",
  "#804000",
  "#ffffff",
  "#c0c0c0",
  "#ff0000",
  "#ffff00",
  "#00ff00",
  "#00ffff",
  "#0000ff",
  "#ff00ff",
  "#ffff80",
  "#00ff80",
  "#80ffff",
  "#8080ff",
  "#ff0080",
  "#ff8040",
];
export function paintMarkup() {
  return `<div class="paint-toolbar">
    <div class="paint-command toolbar">
      <nav class="paint-menus" aria-label="Paint commands">
        <details class="paint-menu" id="paint-files" name="paint-commands"><summary>File</summary>
          <div class="dropdown">
            <button data-action="new">New</button>
            <button data-action="import">Open image</button>
            <button data-action="open">Open project</button>
            <button data-action="save">Save project</button>
            <hr>
            <button data-action="export">Export PNG</button>
          </div>
        </details>
        <details class="paint-menu" id="paint-edit" name="paint-commands"><summary>Edit</summary>
          <div class="dropdown"><button data-action="undo">Undo</button><button data-action="redo">Redo</button></div>
        </details>
        <button id="paint-help" data-action="help">Help</button>
      </nav>
      <input aria-label="Open image" id="paint-import" type="file" accept="image/*" multiple hidden>
      <input aria-label="Open project" id="paint-open" type="file" accept=".goospaint,.json" hidden>
      <div class="phone-document"><strong id="phone-document-name">Untitled</strong><small><span id="phone-document-size"></span><span id="phone-document-state" role="status"></span></small></div>
    </div>
    <div class="paint-history"><button data-action="undo" aria-label="Undo" title="Undo"><svg class="phone-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5-6 6 6 6M4 11h9c5 0 7 3 7 7"/></svg></button><button data-action="redo" aria-label="Redo" title="Redo"><svg class="phone-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 6 6-6 6m5-6h-9c-5 0-7 3-7 7"/></svg></button></div>
    <div class="paint-options toolbar" aria-label="Drawing tool options">
      <label class="phone-tool"><span id="paint-tool-label">Tool</span><svg id="phone-tool-icon" viewBox="0 0 24 24" aria-hidden="true"></svg>
        <select id="paint-tool" aria-labelledby="paint-tool-label">${TOOLS.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select>
      </label>
      <label class="current-color">Color <input id="paint-color" aria-label="Drawing color" type="color" value="#000000"></label>
      <div class="tool-settings"><div id="size-option" hidden><label for="brush-size">Size</label><input id="phone-brush-slider" aria-label="Adjust size" type="range" min="1" max="100" value="4"><input id="brush-size" type="number" min="1" max="100" value="4"></div>
      <label id="shape-option" hidden><input id="shape-fill" type="checkbox"> Fill shapes</label>
      <label id="text-options" hidden>Text <input id="paint-text" value="Your text"><input id="text-size" aria-label="Text size" type="number" min="6" max="400" value="32"></label>
      <button data-action="crop" hidden>Crop selection</button></div>
    </div>
  </div>
  <div class="paint-workarea"><aside class="tool-rail" aria-label="Paint tools">${TOOLS.map(([id, label, key]) => `<button data-tool="${id}" aria-label="${label}" title="${label} (${key})" aria-pressed="${id === "pencil"}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg></button>`).join("")}<div id="tool-hint">Pencil</div></aside>
  <div class="canvas-well"><div class="canvas-stack"><canvas id="paint-view" aria-label="Drawing preview"></canvas><canvas id="paint-surface" aria-label="Drawing canvas" tabindex="0"></canvas></div></div>
  <div class="paint-palette"><details id="paint-palette-panel" class="swatch-picker phone-pane" open><summary>Swatches</summary><div class="swatches" role="group" aria-label="Drawing colors">${COLORS.map((c) => `<button data-color="${c}" style="background:${c}" aria-label="Color ${c}" title="${c}"></button>`).join("")}</div></details><span id="paint-dimensions"></span><span id="paint-position"></span><span id="paint-save-state" role="status">Ready</span></div>
  <div class="phone-inspector-tabs" role="group" aria-label="Drawing panels">
    <button data-phone-panel="layers" aria-controls="paint-layer-panel" aria-pressed="true">Layers</button>
    <button data-phone-panel="palette" aria-controls="paint-palette-panel" aria-pressed="false">Palette</button>
    <button data-phone-panel="cleanup" aria-controls="paint-cleanup-panel" aria-pressed="false">Cleanup</button>
    <button data-phone-panel="canvas" aria-controls="paint-canvas-panel" aria-pressed="false">Canvas</button>
  </div><aside class="paint-inspector"><section id="paint-layer-panel" class="phone-pane"><h2>Layers</h2><div id="paint-layers"></div><div class="layer-tools"><button data-action="add-layer" aria-label="Add layer" title="Add layer">+<span class="phone-label"> Layer</span></button>
    <details class="layer-more" open><summary aria-label="Layer actions" title="Layer actions">•••</summary><div class="layer-more-items">
      <button data-action="remove-layer" aria-label="Delete layer" title="Delete layer"><span class="desktop-label">−</span><span class="phone-label">Delete layer</span></button>
      <button data-action="layer-up" aria-label="Move layer up" title="Move layer up"><span class="desktop-label">↑</span><span class="phone-label">Move up</span></button>
      <button data-action="layer-down" aria-label="Move layer down" title="Move layer down"><span class="desktop-label">↓</span><span class="phone-label">Move down</span></button>
      <button data-action="merge" title="Merge down"><span class="desktop-label">Merge</span><span class="phone-label">Merge down</span></button>
    </div></details></div><label class="layer-opacity">Opacity <input id="layer-opacity" type="range" min="0" max="1" step=".05" value="1"></label></section>
  <details id="paint-cleanup-panel" class="cleanup paint-fold phone-pane" open><summary>Image cleanup</summary><div><label>Filter <select id="paint-filter"><option value="threshold">Black & white</option><option value="remove-color">Remove color</option><option value="replace-color">Replace color</option><option value="palette">Red Sun palette</option><option value="pixelate">Pixelate</option><option value="despeckle">Remove dust</option><option value="grayscale">Grayscale</option><option value="invert">Invert</option></select></label><label>Target <input id="filter-target" type="color" value="#ffffff"></label><label>Replace with <input id="filter-replace" type="color" value="#000000"></label><label>Tolerance <input id="filter-tolerance" type="range" min="0" max="255" value="30"></label><label>Threshold <input id="filter-threshold" type="range" min="0" max="255" value="180"></label><label><input id="filter-auto" type="checkbox" checked> Automatic threshold</label><label>Palette <select id="filter-palette"><option value="paint28">Paint 28</option><option value="win16">Windows 16</option><option value="web216">Web safe</option><option value="dominant">Flat colors</option></select></label><label><input id="filter-dither" type="checkbox"> Dither</label><label>Pixel size <input id="filter-pixel" type="number" min="1" max="64" value="4"></label><button data-action="filter">Apply to layer</button></div></details>
  <details id="paint-canvas-panel" class="paint-fold canvas-options phone-pane" open><summary>Canvas</summary>
    <div><label>Name <input id="paint-name" value="Untitled" size="12"></label>
    <label>Zoom <select id="paint-zoom"><option value="fit">Fit</option><option value=".5">50%</option><option value="1">100%</option><option value="2">200%</option><option value="4">400%</option></select></label>
    <div class="canvas-actions"><button data-action="rotate">Rotate</button><button data-action="flip">Flip</button><button data-action="resize">Canvas size…</button></div>
    </div></details></aside></div>
  <dialog id="canvas-size" aria-labelledby="canvas-size-title"><header class="titlebar"><h2 id="canvas-size-title">Canvas size</h2><button type="button" class="fw-close" data-size-close aria-label="Close canvas size">×</button></header><form method="dialog"><label>Width <input id="canvas-width" type="number" min="1" max="8192" required></label><label>Height <input id="canvas-height" type="number" min="1" max="8192" required></label><label><input id="canvas-scale" type="checkbox"> Scale artwork to fit</label><div class="dialog-buttons"><button value="cancel" formnovalidate>Cancel</button><button id="canvas-apply" value="apply">Apply</button></div></form></dialog>`;
}

export function bindFilterOptions(root){
 const $=s=>root.querySelector(s);
  function filterOptions() {
    const mode = $('#paint-filter').value;
    const fields = {
      'filter-target': ['remove-color', 'replace-color'],
      'filter-replace': ['replace-color'],
      'filter-tolerance': ['remove-color', 'replace-color'],
      'filter-threshold': ['threshold'],
      'filter-auto': ['threshold'],
      'filter-palette': ['palette'],
      'filter-dither': ['palette', 'threshold'],
      'filter-pixel': ['pixelate'],
    };
    for (const [id, modes] of Object.entries(fields))
      $('#' + id).closest('label').hidden = !modes.includes(mode);
    $('#filter-threshold').disabled = $('#filter-auto').checked;
  }
  $('#paint-filter').onchange = filterOptions;
  $('#filter-auto').onchange = filterOptions;
  filterOptions();

}
