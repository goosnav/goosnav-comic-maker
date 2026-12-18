import {renderDrawing} from './drawings.js';
import {releaseImage} from './drawing-source.js';
import {wholePage} from './drawing-regions.js';
import {loadBackground} from './artwork-editor.js';

// Keep a single previous result per card in memory. Project files carry the
// untouched scan and current color layer, never the undo history.
const previous = new WeakMap();
export const canUndoColor = entry => previous.has(entry);

export function setColor(entry, sources, result = null, remember = true) {
  const source = entry.colorSource;
  const blob = sources.get(source?.id);
  const project = sources.get(source?.project?.id);
  if (remember && blob) previous.set(entry, {source, blob, project});
  else previous.delete(entry);
  if (source) sources.delete(source.id);
  if (source?.project) sources.delete(source.project.id);
  delete entry.colorFailed;
  delete entry.colorSource;
  if (result) {
    sources.set(result.source.id, result.blob);
    if (result.project) sources.set(result.source.project.id, result.project);
    entry.colorSource = result.source;
  }
}

export function undoColor(entry, sources) {
  if (previous.has(entry)) setColor(entry, sources, previous.get(entry), false);
}

async function colorInput(entry, file) {
  // Only the isolated source crop goes to Art Bot. The template, background,
  // lettering and hand-painted corrections stay in Card Maker.
  const maxSide = 2400;
  let nativeInk = false;
  const canvas = await renderDrawing(file, entry.region, entry.edits, {
    maxSide,
    onSource: (mode, size) => { nativeInk = mode === 'ink' && size > maxSide; }
  });
  let png;
  try {
    if (canvas.width < 6 || canvas.height < 6) throw Error('Check the drawing in Edit source.');
    png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw Error('Could not prepare this drawing.');
  } finally {
    releaseImage(canvas);
  }
  return {png, nativeInk};
}

export async function colorDrawing(entry, file, color, signal, thumbnail) {
  // A recovered browser draft can still edit its saved Art Bot project
  // while the original folder is disconnected.
  const {png,nativeInk} = file ? await colorInput(entry, file) :
    {png:null, nativeInk:entry.colorSource.nativeInk};
  signal.throwIfAborted();
  const result = await color(png);
  if (!result) return null;
  // Re-wrap parent window Blobs for this frame's project and scan readers.
  const blob = new Blob([result.image], {type:'image/png'});
  const project = result.project ? new Blob([result.project], {type:'application/octet-stream'}) : null;
  const id = crypto.randomUUID();
  const source = {id, path:id+'.png', size:blob.size, mime:blob.type, nativeInk};
  if (project) {
    if (!project.size) throw Error('Art Bot returned an empty project. Please retry.');
    source.project = {id:crypto.randomUUID(), path:id+'.artbot', size:project.size, mime:project.type};
  }
  const image = await loadBackground(blob, false);
  try { thumbnail(wholePage, image, source); }
  finally { releaseImage(image); }
  return {blob, source, project};
}

export async function coloredArtwork(entry, sources, preview = true) {
  const file = sources.get(entry.colorSource.id);
  if (!file) throw Error('Color this drawing again or open the saved project.');
  // Use the studio's single active proof cache. Caching every colored drawing
  // alongside reusable backgrounds would keep an entire deck decoded.
  const result = await loadBackground(file, false);
  // For high-resolution line scans put the original ink over the color on
  // print. An opaque or already-colored original would obscure the new fills.
  if (preview || !entry.colorSource.nativeInk || !sources.has(entry.pageId)) return result;
  try {
    const ink = await renderDrawing(sources.get(entry.pageId), entry.region, entry.edits);
    const ctx = ink.getContext('2d');
    ctx.globalCompositeOperation = 'destination-over';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(result, 0, 0, ink.width, ink.height);
    return ink;
  } finally {
    releaseImage(result);
  }
}
