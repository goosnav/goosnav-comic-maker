// Runs inside the pinned editor. Comic Maker owns the save destination.
import {compose} from '/art-bot/render.js';
import {surface} from '/art-bot/raster.js';
import {intersection} from '/art-bot/panels.js';
import {toRuns} from '/art-bot/runs.js';
import {validateProject} from '/art-bot/project.js';

// A borderless card uses the paper around the drawing as transparency.
// Constrain automatic fills to the subject on every pass, while allowing
// the artist to add new brush strokes outside its original silhouette.
async function cardPage(s, card, name) {
  const page = card.project ? JSON.parse(await card.project.text())
    : await (await import('./artbot-png.js')).importFlatCard(s, {...card, name});
  validateProject(page);
  if (Math.max(page.width, page.height) > 2400) throw Error('This drawing is too large. Reconnect the scan and regenerate.');
  const mask = surface(page), ctx = mask.getContext('2d');
  const bitmap = await createImageBitmap(card.image);
  try {
    if (bitmap.width !== page.width || bitmap.height !== page.height)
      throw Error('The color project does not match this card.');
    ctx.drawImage(bitmap, 0, 0);
  } finally { bitmap.close(); }
  const data = ctx.getImageData(0, 0, page.width, page.height).data;
  const alpha = new Uint8Array(data.length / 4);
  for (let i=0; i<alpha.length; i++) alpha[i] = data[4*i+3];
  const clip = toRuns(alpha);
  function clipLayers(patch) {
    if (!patch.layers) return patch;
    const layers = patch.layers.flatMap(layer => {
      if (!layer.auto || !layer.pageKey) return [layer];
      const runs = intersection(layer.runs, clip);
      if (!runs.length) return [];
      const area = runs.reduce((total,n,i) => i%2 ? total+n : total, 0);
      const seed = [runs[0]%page.width, Math.floor(runs[0]/page.width)];
      return [{...layer, runs, area, seed}];
    });
    return {...patch, layers};
  }
  const generate = s.productionRequest;
  s.productionRequest = async (...args) => clipLayers(await generate(...args));
  await s.open(clipLayers({...page, name}), true);
  return (canvas, project) => {
    // Keep the original antialiased edges and any deliberate manual additions.
    const additions = surface(project);
    compose(additions, s.source, project.layers.filter(layer => !layer.auto), 'manual', project.panelClip);
    ctx.drawImage(additions, 0, 0);
    additions.width = 1;
    const output = canvas.getContext('2d');
    output.globalCompositeOperation = 'destination-in';
    output.drawImage(mask, 0, 0);
  };
}

export async function openComic(s) {
  const session = window.parent.colorSession;
  if (!session) throw Error('Open Edit colors from Comic Maker or Card Maker.');
  try {
    s.online = false;
    s.$('connection').textContent = 'Local edits';
    s.$('model').disabled = true;
    for (const id of ['open','training','batch','sample']) s.$(id).hidden = true;
    window.ondrop = event => event.preventDefault();
    s.persist = () => { s.$('saveState').textContent = 'Unsaved changes'; };
    const name = session.name.replace(/\.[^.]*$/, '') + '.png';
    let version, applyMask;
    if (session.card) {
      applyMask = await cardPage(s, session.card, name);
    } else {
      const response = await fetch(session.path);
      if (!response.ok) throw Error((await response.json()).error || 'Could not open the draft.');
      version = response.headers.get('X-Color-Version');
      const page = version ? {...await response.json(), name}
        : new File([await response.blob()], name, {type:'image/png'});
      await s.open(page, true);
    }
    if (!s.p) throw Error(s.$('status').textContent || 'Could not open the drawing.');
    session.ready({
      dirty: () => s.dirty || !!s.preview || !!s.splitPreview?.patch,
      async exportDraft() {
        if (s.busy || s.preview || s.splitPreview?.patch || document.querySelector('dialog[open]'))
          throw Error('Finish or cancel the preview first.');
        if (session.card && !s.dirty) return null;
        const project = s.p;
        validateProject(project);
        const canvas = surface(project);
        compose(canvas, s.source, project.layers, 'composite', project.panelClip, project.finish);
        applyMask?.(canvas, project);
        const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        canvas.width = 1;
        if (!png) throw Error('Could not render this page. Save an editable project to keep your work.');
        if (session.card) return {image:png, project:new Blob([JSON.stringify(project)])};
        // Comic drafts already have a verified server copy of the original.
        return new Blob([JSON.stringify({version, project:{...project, image:undefined}}), '\n', png]);
      }
    }, s);
  } catch (error) {
    session.error(error.message);
  }
}
