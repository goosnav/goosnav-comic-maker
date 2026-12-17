// Runs inside the pinned editor. Use its native layer rendering and project
// validation, with Comic Maker responsible for saving and re-exporting.
import {compose} from '/art-bot/render.js';
import {surface} from '/art-bot/raster.js';
import {validateProject} from '/art-bot/project.js';

export async function openComic(s) {
  const session = window.parent.colorSession;
  if (!session) throw Error('Open a comic from Export history.');
  try {
    s.online = false;
    s.$('connection').textContent = 'Local edits';
    s.$('model').disabled = true;
    for (const id of ['open','training','batch','sample']) s.$(id).hidden = true;
    window.ondrop = event => event.preventDefault();
    s.persist = () => { s.$('saveState').textContent = 'Unsaved changes'; };
    const response = await fetch(session.path);
    if (!response.ok) throw Error((await response.json()).error || 'Could not open the draft.');
    const version = response.headers.get('X-Color-Version');
    const name = session.name.replace(/\.[^.]*$/, '') + '.png';
    const page = version ? {...await response.json(), name}
      : new File([await response.blob()], name, {type:'image/png'});
    await s.open(page, true);
    if (!s.p) throw Error(s.$('status').textContent || 'Could not open the drawing.');
    session.ready({
      dirty: () => s.dirty || !!s.preview,
      async exportDraft() {
        if (s.busy || s.preview || s.splitPreview?.patch) throw Error('Finish or cancel the preview first.');
        const project = s.p;
        validateProject(project);
        const canvas = surface(project);
        compose(canvas, s.source, project.layers, 'composite', project.panelClip, project.finish);
        const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        canvas.width = 1;
        if (!png) throw Error('Could not render this page. Save an editable project to keep your work.');
        // The server already has a verified copy of the original.
        return new Blob([JSON.stringify({version, project:{...project, image:undefined}}), '\n', png]);
      }
    }, !version);
  } catch (error) {
    session.error(error.message);
  }
}
