import {essayDialog} from './essay-editor.js';
import {spacingMethods} from './panel-spacing.js';

const input = (key, caption, attrs = 'type="text"') => `<label><span>${caption}</span><input data-setting="${key}" ${attrs}></label>`;
const number = (key, caption, attrs = '') => input(key,caption,`type="number" step="any" min="0" ${attrs}`);
const text = (key, caption, rows) => `<label><span>${caption}</span><textarea data-setting="${key}" rows="${rows}"></textarea></label>`;
const toggle = (key,caption) => `<label class="bk-check"><input type="checkbox" data-setting="${key}">${caption}</label>`;
const processing = attr=>`
  <label class="bk-check"><input type="checkbox" data-${attr}="processInk">Print scans in black ink</label>
  <label class="bk-check"><input type="checkbox" data-${attr}="normalizeFrames">Normalize frame widths</label>
  <details class="bk-frames" hidden>
    <summary>Frame width <span></span></summary>
    <div class="bk-stack">
    <label><span>Method</span><select data-${attr}="frameMode">
      <option value="fixed">Manual</option><option value="median">Book median</option>
      <option value="mean">Book average</option><option value="minimum">Minimum only</option>
    </select></label>
    <label class="bk-width"><span>Target (pt)</span><input type="number" min="0.1" max="6" step="0.01" data-${attr}="frameWidth"></label>
    <output class="bk-measure" hidden></output>
    <p></p></div>
  </details>`;

export function syncFrameControls(mode,width,enabled,measurement) {
  const details=mode.closest('details'),automatic=mode.value==='median' || mode.value==='mean';
  if(details.hidden && enabled)details.open=true;
  details.hidden=!enabled;
  mode.disabled=!enabled;
  width.disabled=!enabled || automatic;
  width.parentElement.hidden=automatic;
  const minimum=mode.value==='minimum';
  width.previousElementSibling.textContent=minimum?'Minimum (pt)':'Target (pt)';
  const output=details.querySelector('output');
  output.hidden=!automatic || !measurement;
  output.textContent=measurement?.message || '';
  const pt=automatic?measurement?.target:width.valueAsNumber;
  details.querySelector('summary span').textContent=mode.selectedOptions[0].textContent+
    (pt>0?' · '+Number(pt.toFixed(2))+' pt':'');
  details.querySelector('p').textContent=({
    fixed:'Thin or thicken the outside edge to match this width.',
    minimum:'Only add width to frames below the minimum.',
    median:'Match the middle width. A few heavy frames have little effect.',
    mean:'Match the average width. Each framed panel counts once.',
  })[mode.value];
}
const select = (key,caption,choices) => `<label><span>${caption}</span><select data-setting="${key}">${choices.map(([id,title])=>`<option value="${id}">${title}</option>`).join('')}</select></label>`;
export const formats = [
  ['Digest (zine)',9,6],
  ['Royal landscape',9.21,6.14],['Royal portrait',6.14,9.21],['US Letter',8.5,11],
  ['Half Letter landscape',8.5,5.5],['Square',8,8],['Tabloid',11,17],
];
export const mediaAccept = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.tif,.tiff';

// The standalone edition embeds the same four toolbar icons used by Center.
const icon = name => `<img width="16" height="16" alt="" src="${globalThis.GOOSNAV_BOOK_ICONS?.[name] || './icons/'+name+'.svg'}">`;
const command = (action, glyph, name, short, primary = false) =>
  `<button data-act="${action}" class="${primary ? 'primary' : ''}" aria-label="${name}">${icon(glyph)}<span class="bk-command-name">${name}</span><span class="bk-command-short" aria-hidden="true">${short}</span></button>`;
const closeWindow = title => `<button type="button" class="fw-close" data-act="close" aria-label="Close ${title}">×</button>`;

export function buildBookView(root, fonts) {
  root.innerHTML = `<div class="bk-studio">
    <header class="bk-toolbar production-tabs"><h2><span>Goosnav</span> Book Maker</h2><nav aria-label="Book commands">
      ${command('comics','folder-open','Add comics…','Comics…',true)}${command('drawings','photos','Add drawings…','Draw…')}
      ${command('essay','file','Add essay…','Essay…')}${command('project','file','Project…','Project…')}${command('export','save','Download PDF…','PDF…')}</nav></header>
    <div class="bk-work">
      <aside class="bk-rail" aria-label="Book navigation"><div class="bk-switch production-editions" aria-label="Navigation view">
        <button data-list="pages" aria-pressed="true">Pages</button><button data-list="sources" aria-pressed="false">Sources</button></div>
        <div class="bk-list" data-part="list" role="list" aria-label="Page previews"></div>
        <div class="bk-reorder"><button data-act="earlier" aria-label="Move page earlier" title="Move earlier">↑</button>
        <button data-act="later" aria-label="Move page later" title="Move later">↓</button><span data-part="listCount"></span></div>
        <div class="bk-arrange"><button data-act="undoDrawing" hidden>Undo delete</button><button data-act="review" hidden></button><button data-act="shuffle" title="Change comic order and drawing pairings">Reshuffle art</button><button data-act="undoShuffle" hidden>Undo shuffle</button><button data-act="undoEssay" hidden>Undo essay change</button></div>
      </aside>
      <section class="bk-proof" aria-label="Book proof"><header class="fw-heading"><h3 data-part="proofTitle"></h3><span data-part="dimensions"></span></header>
        <div class="bk-switch production-editions bk-drawing-view" role="group" aria-label="Artwork view" data-part="drawingView" hidden>
          <button data-view="highlight" aria-pressed="true">Highlight</button>
          <button data-view="isolate" aria-pressed="false">Drawing only</button>
          <button data-view="print" aria-pressed="false">Print preview</button>
        </div>
        <div class="bk-mat" data-part="mat"><div class="bk-sheet" data-part="paper"></div></div>
        <div class="bk-proof-foot"><div><button data-act="prev" aria-label="Previous page">‹</button><button data-act="next" aria-label="Next page">›</button></div>
          <span data-part="position"></span><div class="bk-proof-tools"><button data-act="paint">Paint page…</button><button data-act="zoom">Enlarge proof</button></div></div>
      </section>
      <aside class="bk-inspector" aria-label="Book settings"><div class="bk-switch production-editions" aria-label="Inspector">
        <button data-tab="page" aria-pressed="true">Page</button><button data-tab="book" aria-pressed="false">Book</button><button data-tab="cover" aria-pressed="false">Cover</button></div>
        <div class="bk-controls">
        <section data-pane="page"><h3 class="fw-heading" data-part="pageTitle"></h3>
          <div data-section="title">${input('title','Book title')}${input('subtitle','Subtitle')}${input('author','Byline')}</div>
          <div data-section="credits">${text('credits','Copyright & credits',9)}</div>
          <div data-section="blank"><p data-part="blankReason"></p></div>
          <div data-section="essay"><span data-part="essayRange"></span>
            <button class="primary" data-act="editEssay">Edit essay…</button><button data-act="deleteEssay">Delete essay</button>
          </div>
          <div data-section="art">
            <label><span>Artwork</span><select data-part="item"></select></label>
            <label hidden><span>Panel on this page</span><select data-part="panel"></select></label>
            <button class="bk-remove-art" data-act="removeArt" hidden>Delete selected artwork</button>
            <label hidden><span>Comic color</span><select data-part="comicColor">
              <option value="book">Use book setting</option><option value="ink">Black ink</option>
              <option value="original">Original colors</option>
            </select></label>
            <label><span>Drawing color</span><select data-part="drawingColor">
              <option value="auto">Use book setting</option><option value="ink">Black ink</option>
              <option value="original">Original colors</option><option value="color-paper">Color without paper</option>
            </select></label>
            <label><span>Source area</span><select data-part="capture"></select></label>
            <label><span>Placement</span><select data-part="layout"></select></label>
            <label><span>Panel spacing</span><select data-part="spacing"></select></label>
            <div data-part="scale" class="bk-measure"></div>
            <div class="bk-stack"><button data-act="edit">Edit panels…</button><button data-act="addDrawing">Select another drawing…</button>
              <button data-act="findDrawings">Find drawings again on this sheet…</button></div>
            <label class="bk-check"><input type="checkbox" data-part="include">Include in book pages</label>
          </div>
          <fieldset data-part="unplacedInk" hidden><legend>Paint from a previous layout</legend>
            <label><span>Original page</span><select data-part="paintSource"></select></label>
            <button data-act="moveInk">Move paint to this page</button>
          </fieldset>
        </section>
        <section data-pane="book" hidden><h3 class="fw-heading">Trim &amp; margins</h3>
          <label><span>Trim preset</span><select data-part="preset"><option value="">Custom</option>${formats.map(([s])=>`<option>${s}</option>`).join('')}</select></label>
          <div class="bk-two">${number('width','Width (in)')}${number('height','Height (in)')}</div>
          <fieldset><legend>Margins (in)</legend><div class="bk-two">${number('marginInner','Binding')}${number('marginOuter','Outside')}${number('marginTop','Top')}${number('marginBottom','Bottom')}</div></fieldset>
          ${select('panelSpacing','Panel spacing',Object.entries(spacingMethods))}
          <div class="bk-two">${number('gap','Artwork gap (in)')}${number('panelGap','Panel gap (in)')}</div>
          <fieldset class="bk-processing"><legend>Print processing</legend>
            ${processing('setting')}
            <button data-act="process">Run processing</button>
            <output data-part="processSummary" hidden></output>
            <details data-part="report" hidden><summary>Frame measurements</summary>
              <p>Original widths in points, clockwise from the top.</p><ol></ol></details>
          </fieldset>
          <fieldset><legend>Comic scans</legend>
            ${toggle('includeScanMargins','Include scan margins')}
            <button data-act="redetect" title="Recheck automatic selections and keep hand-edited panels">Find panels again</button>
          </fieldset>
          <details open><summary>Page design</summary>
            ${select('artScale','Preferred print scale',[['0.9','90% of drawn size'],['0.94','94% of drawn size'],['1','Original size']])}
            ${select('printPpi','Artwork resolution',[['300','300 ppi'],['600','600 ppi'],['1200','1,200 ppi']])}
            ${select('border','Border',[['none','None'],['rule','Single rule'],['double','Double rule']])}
            ${select('font','Book typeface',fonts.map(f=>[f.id,f.label]))}<button data-act="font">Load font…</button>
            ${toggle('titlePage','Title page')}${toggle('creditsPage','Copyright page')}${toggle('numbers','Page numbers')}
            ${input('numberStart','First page number','type="number" min="0" step="1"')}
          </details></section>
        <section data-pane="cover" hidden><h3 class="fw-heading">Wrap cover</h3>
          ${input('title','Front title')}${input('subtitle','Subtitle')}${input('author','Byline')}
          <label><span>Cover artwork</span><select data-setting="coverArtId"></select></label><button data-act="coverFile">Load cover art…</button>
          <div class="bk-two">${input('coverColor','Background','type="color"')}${input('coverInk','Lettering','type="color"')}</div>
          <details open><summary>Spine &amp; bleed</summary>
          ${input('spineTitle','Spine title','type="text" placeholder="Use front title"')}
          <output data-part="spine" class="bk-measure"></output>
          ${number('spineOverride','Publisher spine width (in)','placeholder="Use estimate"')}
          <div class="bk-two">${number('paperCaliper','Paper per leaf (in)')}${number('bleed','Bleed (in)')}</div></details>
          <details><summary>Back cover</summary>${input('coverBackTitle','Heading')}${text('coverBack','Back cover text',5)}</details>
        </section></div>
      </aside>
    </div>
    <footer class="bk-status status"><span role="status" aria-live="polite" data-part="status"></span><progress data-part="progress" hidden></progress><button data-act="cancel" hidden>Cancel</button><button data-act="openDownloads" hidden>Open Downloads</button></footer>
    <details class="bk-notes" data-part="notes" hidden><summary>Import notes</summary><ul></ul></details>
    <input type="file" data-input="folder" webkitdirectory multiple hidden>
    <input type="file" data-input="files" accept="${mediaAccept}" multiple hidden>
    <input type="file" data-input="cover" accept="${mediaAccept}" hidden>
    <input type="file" data-input="font" accept=".ttf,.otf,.woff,.woff2" hidden>
    <input type="file" data-input="open" accept=".gsbook" hidden>
    ${essayDialog}
    <dialog class="bk-dialog bk-setup" data-dialog="setup" aria-labelledby="bk-setup-title">
      <header class="titlebar"><h2 id="bk-setup-title">Set up your book</h2>${closeWindow('book setup')}</header>
      <div><label>Book template<select data-setup="template"><option value="">Custom trim</option>${formats.map(([name,w,h])=>`<option value="${name}">${name} · ${w} × ${h} in</option>`).join('')}</select></label>
        <div class="bk-two" data-setup="dimensions"><label>Width (in)<input data-setup="width" type="number" min=".01" step="any"></label>
          <label>Height (in)<input data-setup="height" type="number" min=".01" step="any"></label></div>
        <label>Folder contains<select data-setup="kind"><option value="comic">Comic scans or print strips</option><option value="drawing">Drawing sheets</option><option value="relink">Original files for this draft</option></select></label>
        <div class="bk-setup-source"><button data-act="setupFolder">Choose source folder…</button><span data-setup="path">No folder selected</span></div>
        <input type="file" data-setup="folder" webkitdirectory multiple hidden>
        <fieldset class="bk-processing"><legend>Print processing</legend>${processing('setup')}</fieldset>
        <p data-setup="error" role="alert" hidden></p>
        <footer><button data-act="open">Open project…</button><button data-act="begin" class="primary">Create book</button></footer>
      </div></dialog>
    <dialog class="bk-dialog" data-dialog="add" aria-labelledby="bk-add-title"><header class="titlebar"><h2 id="bk-add-title"></h2>${closeWindow('import')}</header><div>
      <p data-part="addHint"></p><button class="primary" data-act="chooseFolder">Choose folder…</button><button data-act="chooseFiles">Choose files…</button>
      <footer><button data-act="close">Cancel</button></footer></div></dialog>
    <dialog class="bk-dialog" data-dialog="project" aria-labelledby="bk-project-title"><header class="titlebar"><h2 id="bk-project-title">Book project</h2>${closeWindow('project')}</header><div>
      <p>Save a .gsbook file in Downloads to keep editing later. It includes your scans, edits, page order, essays and font.</p>
      <button class="primary" data-act="save">Save project to Downloads</button><button data-act="open">Open project…</button>
      <button data-act="setup">Book setup…</button><button data-act="relink">Reconnect source folder…</button>
      <footer><button data-act="new">New book…</button><button data-act="close">Close</button></footer></div></dialog>
    <dialog class="bk-dialog" data-dialog="export" aria-labelledby="bk-export-title"><header class="titlebar"><h2 id="bk-export-title">Download PDF</h2>${closeWindow('export')}</header><div>
      <p data-part="exportInfo"></p>
      <button class="primary" data-act="full">Download full PDF</button>
      <button data-act="checkExport" hidden></button>
      <details class="bk-print-options"><summary>Separate files for a print shop</summary>
        <div class="bk-stack"><button data-act="interior">Inside pages only</button><button data-act="wrap">Cover with spine and bleed</button>
        <p class="bk-hint" data-part="coverInfo"></p></div></details>
      <footer><button data-act="close">Close</button></footer></div></dialog>
    <dialog class="bk-dialog" data-dialog="download" aria-labelledby="bk-download-title"><header class="titlebar"><h2 id="bk-download-title">Couldn’t confirm the save</h2>${closeWindow('download')}</header><div>
      <p role="alert"></p><p>Check Downloads first. If the file is missing, use this link and check your browser’s downloads list.</p>
      <a></a><footer><button data-act="close">Close</button></footer></div></dialog>
    <dialog class="bk-dialog" data-dialog="saveError" aria-labelledby="bk-save-error"><header class="titlebar"><h2 id="bk-save-error">Couldn’t prepare the file</h2>${closeWindow('error')}</header><div>
      <p role="alert" data-part="saveReason"></p>
      <footer><button data-act="relink">Reconnect source folder…</button><button data-act="close">Close</button></footer></div></dialog>
    <dialog class="bk-dialog bk-zoom" data-dialog="zoom" aria-label="Enlarged book proof"><header class="titlebar"><h2 data-part="zoomTitle"></h2>${closeWindow('proof')}</header><div data-part="zoomBody"></div></dialog>
  </div>`;
}
