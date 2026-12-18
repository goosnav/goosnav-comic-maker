import {NO_BUFF_ART, FORTRESS_DECOR} from './domain.js';
const types = '<option value="entity">Entity</option><option value="fortress">Fortress</option><option value="item">Item</option><option value="consumable">Consumable</option>';
export const finishLabels = {inherit:'Use project default',none:'None',dots:'Stipple dots',hatch:'Hatching',dither:'Screened tone',ordered:'Ordered dither',diffusion:'Error diffusion',random:'Random per card'};
export const finishOptions = (values,inherit=false) => (inherit?['inherit',...values,'random']:[...values,'random']).map(key=>`<option value="${key}">${finishLabels[key]}</option>`).join('');
const printFinishes = ['none','dots','hatch','dither'];
const label = (name, control, condition = '') => `<label ${condition ? 'data-show="' + condition + '"' : ''}><span>${name}</span>${control}</label>`;
const field = (name, key, extra = '', condition = '') => label(name, `<input data-field="${key}" ${extra}>`, condition);
const select = (name, key, opts, condition) => label(name, `<select data-field="${key}">${opts}</select>`, condition);
const toggle = (name, key) => `<label class="ck-toggle"><input type="checkbox" data-field="${key}"> ${name}</label>`;

export const assetURL = file => globalThis.GOOSKLERF_ASSETS?.[file] ?? './cards/' + file;

const options = choices => choices.map(([key,name]) => `<option value="${key}">${name}</option>`).join('');
const command = (action, image, name, short, primary = false) =>
  `<button data-act="${action}" aria-label="${name}" class="${primary?'primary':''}"><img width="16" height="16" alt="" src="${globalThis.GOOSKLERF_ICONS?.[image] || './icons/'+image+'.svg'}"><span class="ck-long">${name}</span><span aria-hidden="true" class="ck-short">${short}</span></button>`;
const closeWindow = label => `<button type="button" data-act="dismiss" class="fw-close" aria-label="Close ${label}">×</button>`;
const colorMode = part => `<select data-part="${part}" aria-label="Art Bot mode">
  <option value="local">Local</option><option value="openai">Sol (OpenAI)</option><option value="luna">Luna (OpenAI)</option>
</select>`;

export function buildView(root) {
  root.innerHTML = `<div class="ck-studio">
    <header class="ck-menubar production-tabs"><h2><span>Goosklerf</span> Card Maker</h2><nav class="ck-actions" aria-label="Card commands">
      ${command('setup','folder-open','Sources…','Sources',true)}${command('open','file','Open project…','Open')}${command('save','save','Save project','Save')}
      ${command('booster','playing-cards','Booster pack…','Booster')}${command('export','forward','Export…','Export')}
    </nav></header>
    <div class="ck-body">
      <aside class="ck-deck" aria-label="Deck and drawing queue"><label class="ck-deck-title">Deck name<input data-part="title" aria-label="Deck name" maxlength="140"></label>
        <div class="ck-project-action"><button data-act="settings">Project settings…</button></div>
        <div class="ck-queue-head fw-heading"><h3>Card queue</h3><button data-act="blank" title="Add a blank card" aria-label="Add a blank card">+</button></div>
        <div class="ck-queue" data-part="queue"></div>
        <div class="ck-counts"><div data-part="counts"></div>
          <button data-act="resume" hidden>Resume scan</button>
          <button data-act="undo-delete" hidden>Undo delete</button>
        </div>
      </aside>
      <section class="ck-proof" aria-label="Card proof">
        <div class="ck-mat"><button data-act="paint" class="ck-preview" title="Paint artwork" aria-label="Paint card artwork"><span data-part="canvas"></span></button>
        <div data-part="empty" class="ck-empty"><h3 data-part="empty-title">Start a deck</h3><button data-act="setup">Choose drawings…</button></div></div>
        <div class="ck-source"><span data-part="source"></span><div class="ck-art-actions">
          <button data-act="edit" title="Choose or crop a drawing from the full sheet">Edit source…</button>
          <button data-act="transform" title="Move, scale or rotate the subject inside the card">Position artwork…</button>
          <button data-act="paint" title="Brush, fill or erase artwork and background layers">Paint artwork…</button>
          <button data-act="add-region" title="Make another card from this sheet">Add missed drawing…</button>
        </div><div class="ck-color-actions" role="group" aria-label="Art Bot">
          ${colorMode('color-mode')}
          <button data-act="color-card">Color card</button>
          <button data-act="edit-colors" title="Regenerate, run another pass or paint with Art Bot" hidden>Edit colors…</button>
          <button data-act="color-all" title="Color uncolored drawings in this deck, excluding skipped cards">Color remaining</button>
          <button data-act="remove-color" hidden>Remove color</button>
          <button data-act="undo-color" hidden>Undo color</button>
        </div></div>
      </section>
      <section class="ck-inspector" aria-label="Card fields"><div class="ck-section-top fw-heading"><h3>Card details</h3><button data-act="random">Randomize</button><button data-act="undo-random" hidden>Undo roll</button></div>
        <fieldset data-part="fields" class="ck-fields">
        ${field('Card name','name','maxlength="180" autocomplete="off"')}
        <div class="ck-pair">${select('Type','type',types)}${toggle('Super', 'super')}</div>
        <div class="ck-stats">
          ${field('HP','hp','type="number" step="1"','hp')}${field('Attack die','attack','type="number" min="1" max="6" step="1"','attack')}
          ${field('HP modifier','hpBuff','type="number" min="-6" max="6" step="1"','buff')}${field('Attack modifier','attackBuff','type="number" min="-6" max="6" step="1"','buff')}
        </div>
        ${select('HP no-buff image','hpNoBuff',options(NO_BUFF_ART),'hpNoBuff')}
        ${select('Attack no-buff image','attackNoBuff',options(NO_BUFF_ART),'attackNoBuff')}
        ${select('Side decoration','sideDecoration',options(FORTRESS_DECOR),'sideDecoration')}
        ${toggle('Special box', 'special')}
        ${field('Special name','specialName','maxlength="180"','special')}
        ${label('Description','<textarea data-field="description" rows="4"></textarea>')}
        <details data-show="labels"><summary data-part="labels">Miscellaneous</summary>
        ${field('Miscellaneous heading','miscLabel','maxlength="180"','entity')}${field('Miscellaneous text','misc','','entity')}
        ${field('HP ability name','hpBuffLabel','maxlength="180"','buffLabel')}${field('Attack ability name','attackBuffLabel','maxlength="180"','buffLabel')}</details>
        <div class="ck-bg-row">
          ${field('Background color','backgroundColor','type="color"')}
          <button type="button" data-act="reset-bg-color">Template color</button><button type="button" data-act="paint-bg">Paint background…</button>
        </div>
        <details open><summary>Print textures</summary>
          ${select('Background texture','backgroundTexture',finishOptions(printFinishes,true))}
          ${select('Border texture','borderFinish',finishOptions(printFinishes,true))}
        </details>
        <details><summary>Power &amp; rarity</summary>
        <div class="ck-pair">${select('Rarity','rarityOverride','<option value="">Automatic</option><option value="normal">Normal</option><option value="rare">Rare</option>')}
        ${select('Power stars','starOverride','<option value="">Automatic</option>' + [1,2,3,4,5].map(n=>`<option value="${n}">${n}</option>`).join(''))}</div>
        </details>
        <output class="ck-rating" data-part="rating"></output></fieldset>
      </section>
    </div>
    <footer class="ck-footer status"><span role="status" aria-live="polite" data-part="status"></span>
      <progress data-part="progress" aria-label="Batch progress" hidden></progress><button data-act="cancel" hidden>Cancel</button>
      <div class="ck-step"><button data-act="skip">Skip</button><button data-act="next" class="primary">Keep &amp; next →</button></div></footer>
    <details class="ck-notes" data-part="notes" hidden><summary>Import notes</summary><ul></ul></details>
    <input type="file" data-input="folder" webkitdirectory multiple hidden>
    <input type="file" data-input="files" multiple accept=".json,.png,.jpg,.jpeg,.webp,.avif,.bmp,.gif,.tif,.tiff" hidden>
    <input type="file" data-input="attach" accept=".png,.jpg,.jpeg,.webp,.avif,.bmp,.gif,.tif,.tiff" hidden>
    <input type="file" data-input="project" accept=".goosklerf" hidden>
    <dialog class="ck-dialog ck-setup" aria-labelledby="ck-welcome"><header class="titlebar"><h2 id="ck-welcome">Set up your deck</h2>${closeWindow('sources')}</header>
      <div class="ck-wizard"><div class="ck-reference"><img alt="Autonomous Apple, an original Goosklerf II card"></div>
      <div class="ck-wizard-main">
      <p>Scan each sheet for drawings. Review one card per drawing in file order.</p>
      <div class="ck-pair">${label('Default type','<select data-default="type">'+types+'</select>')}<button data-act="settings">Project settings…</button></div>
      <div class="ck-pair ck-color-options">
        <label class="ck-toggle"><input type="checkbox" data-part="auto-color"> Auto color</label>
        ${colorMode('import-color-mode')}
      </div>
      <fieldset class="ck-folder-options"><legend>Folder import</legend>
        <label class="ck-toggle"><input type="checkbox" data-part="subfolders"> Include subfolders</label>
        <label class="ck-toggle" data-part="restore-option" hidden><input type="checkbox" data-part="restore-deleted"> Include deleted scans</label>
        <label class="ck-toggle" title="A matched image and JSON create one finished card using the entire image."><input type="checkbox" data-part="card-data"> Use paired JSON as finished cards</label>
        <button class="primary" data-act="folder">Choose folder…</button>
      </fieldset>
      <button data-act="files">Choose files…</button>
      <p class="ck-hint">Choose files with matching JSON for finished cards. In folders, pairing is optional.</p>
      </div></div>
      <div class="ck-wizard-foot"><button data-act="new" hidden>New deck…</button><button data-act="sample">Try sample card</button><button data-act="booster">Design booster pack…</button><button data-act="open">Open project…</button><button data-act="dismiss">Close</button></div>
    </dialog>
    <dialog class="ck-dialog ck-settings" aria-labelledby="ck-settings-title"><header class="titlebar"><h2 id="ck-settings-title">Project settings</h2>${closeWindow('project settings')}</header>
      <form class="ck-settings-body" method="dialog"><fieldset><legend>Deck defaults</legend>
        ${label('Background texture','<select data-pref="backgroundTexture">'+finishOptions(printFinishes)+'</select>')}
        ${label('Border texture','<select data-pref="borderFinish">'+finishOptions(printFinishes)+'</select>')}
        ${label('Artwork dithering','<select data-pref="artDither">'+finishOptions(['none','ordered','diffusion'])+'</select>')}
      </fieldset><p class="ck-hint">These settings apply to cards that use the project default. Random gives each card a repeatable choice.</p>
      <div class="ck-actions"><button type="button" data-act="dismiss">Cancel</button><button type="submit" value="apply" class="primary">Apply defaults</button></div></form>
    </dialog>
    <dialog class="ck-dialog ck-export" aria-labelledby="ck-export-title"><header class="titlebar"><h2 id="ck-export-title">Export cards</h2>${closeWindow('export')}</header><div class="ck-export-body"><p data-part="export-info"></p>
      <fieldset><legend>Current card</legend><button data-act="png">Print PNG</button><button data-act="json">Card JSON</button></fieldset>
      <fieldset><legend>Finished cards</legend><button data-act="zip">Deck ZIP</button><button data-act="manifest">Deck statistics JSON</button></fieldset>
      <p class="ck-hint">The ZIP contains each finished card as a PNG and JSON, plus the deck statistics. Save a project to keep editing your scans and cards.</p>
      <div class="ck-actions"><button data-act="dismiss">Close</button></div>
    </div></dialog>
  </div>`;
  root.querySelector('.ck-reference img').src = assetURL('welcome-apple.jpg');
}
