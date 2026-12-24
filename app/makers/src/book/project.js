// The manifest precedes the original files. Blob slices let a book reopen without
// copying every TIFF into JavaScript memory or storing scans in the browser draft.
import {BOOK_DEFAULTS, paginate} from './layout.js';
import {PRESS_DEFAULTS, BOOK_FONTS, coverGeometry} from './press.js';
import {normalizedRegion} from '../cards/drawing-regions.js';
import {validateDrawingEdits} from '../cards/drawing-edits.js';
import {validateSurfaceInk} from '../paint/surface-ink.js';
import {unionRects} from './source-analysis.js';
import {spacingMethods} from './panel-spacing.js';
import {validateEssay} from './essay-layout.js';

export const labelLayouts = {auto:'Automatic',intact:'Keep original strip',stack:'Stack panels',grid:'Two panels per row',
  'two-pages':'Two pages','four-pages':'Four pages','per-panel':'One page per panel',spread:'Facing-page spread',solo:'Own page'};

// In the first book format a user could resize the strip independently of
// its panels. Only an automatic strip was exactly the union of the frames.
function restoreSelection(item) {
  if(item.kind!=='comic' || item.coverOnly || item.detection || item.capture || !item.panels.length)return item;
  const region=unionRects(item.panels);
  const custom=['x','y','w','h'].some(k=>Math.abs(region[k]-item.crop[k])>1e-6);
  if(custom && (!item.panelsEdited || item.layout==='intact'))return {...item,capture:'crop',customCrop:true,panelsEdited:true};
  return item;
}

const encoder = new TextEncoder();
const signature = encoder.encode('GOOSNAV BOOK 1\n');
const headerSize = signature.length + 4;
const manifestLimit = 64 * 1024 * 1024;
export const bookDefaults = () => ({...BOOK_DEFAULTS, ...PRESS_DEFAULTS});
export function newBook() {
  return {version:1, settings:bookDefaults(), files:[], items:[], essays:[], order:[], customFontId:null, pageInk:{}};
}
function requireValue(ok, reason) {
  if (!ok) throw Error('Invalid book project. ' + reason);
}
function idsOf(rows, label) {
  requireValue(Array.isArray(rows), 'Missing ' + label + ' list.');
  const ids = new Set();
  for (const row of rows) {
    requireValue(row && typeof row.id === 'string' && row.id && !ids.has(row.id), 'Repeated or missing ' + label + ' ID.');
    ids.add(row.id);
  }
  return ids;
}
export function validateBook(book) {
  requireValue(book?.version === 1 && book.settings && Array.isArray(book.order) && book.order.every(s=>typeof s === 'string'), 'Unknown book format.');
  const fileIds = idsOf(book.files,'file');
  const itemIds = idsOf(book.items,'artwork');
  // Version 1 art-only manifests have no essays field. Keep the original
  // file table and byte offsets, and store manuscripts beside the artwork.
  const essays = book.essays === undefined ? [] : book.essays;
  idsOf(essays,'essay');
  for (const essay of essays) validateEssay(essay);
  const allowedRoles = new Set(['comic','drawing','cover','font']);
  for (const file of book.files) {
    requireValue(typeof file.path === 'string' && file.path && Number.isSafeInteger(file.size) && file.size > 0 &&
      typeof file.type === 'string' && allowedRoles.has(file.role), 'Invalid source file.');
  }
  for (const item of book.items) {
    requireValue(fileIds.has(item.fileId) && ['comic','drawing'].includes(item.kind) && typeof item.name === 'string' &&
      Number.isFinite(item.width) && item.width > 0 && Number.isFinite(item.height) && item.height > 0 &&
      Number.isFinite(item.angle) && Math.abs(item.angle) <= 360 &&
      (item.page === undefined || Number.isInteger(item.page) && item.page >= 0) &&
      item.crop && Array.isArray(item.panels) && Object.hasOwn(labelLayouts,item.layout), 'An artwork record is incomplete.');
    requireValue(item.capture===undefined || ['panels','scan','crop'].includes(item.capture),'Unknown source area.');
    requireValue(item.panelSpacing===undefined || Object.hasOwn(spacingMethods,item.panelSpacing),'Unknown panel spacing.');
    requireValue(item.finish===undefined || ['book','original','ink'].includes(item.finish),'Unknown artwork finish.');
    requireValue(item.detection===undefined || ['frames','gaps','review'].includes(item.detection),'Unknown panel detection method.');
    if (item.pagePanelCounts!==undefined) {
      const counts=item.pagePanelCounts;
      requireValue(item.kind==='comic' && Array.isArray(counts) && counts.length>=2 &&
        ['spread','two-pages','four-pages','per-panel'].includes(item.layout) &&
        (item.layout!=='spread' || counts.length===2) &&
        counts.every(n=>Number.isSafeInteger(n) && n>0) &&
        counts.reduce((a,b)=>a+b,0)===item.panels.length,'Invalid comic page breaks.');
    }
    for (const key of ['rawWidth','rawHeight','dpi']) requireValue(Number.isFinite(item[key]) && item[key]>0, 'Invalid source scan geometry.');
    if (item.kind==='drawing') { requireValue(item.region,'Missing drawing selection.'); normalizedRegion(item.region); }
    normalizedRegion(item.crop);
    for(const panel of item.panels) {
      normalizedRegion(panel);
      if(panel.edges!=null)for(const key of ['insets','widths']){
        const sides=panel.edges[key];
        requireValue(Array.isArray(sides) && sides.length===4 && sides.every(n=>Number.isFinite(n) && n>=0 && n<=.25),
          'Invalid panel edge measurements.');
      }
    }
    if (item.edits) validateDrawingEdits(item.edits);
    for (const key of ['sourceWidthIn','sourceHeightIn']) requireValue(Number.isFinite(item[key]) && item[key] > 0, 'Invalid original drawing dimensions.');
  }
  const defaults = bookDefaults(), settings = {...defaults,...book.settings};
  // An older saved project with normalization enabled deliberately grew
  // thin lines only. Keep that choice until its owner switches methods.
  if(settings.normalizeFrames && !Object.hasOwn(book.settings,'frameMode'))settings.frameMode='minimum';
  if(!Object.hasOwn(book.settings,'panelSpacing') && settings.panelGap!==defaults.panelGap)settings.panelSpacing='fixed';
  requireValue(BOOK_FONTS.some(f=>f.id===settings.font) && ['none','rule','double'].includes(settings.border), 'Unknown font or border.');
  for(const key of ['titlePage','creditsPage','numbers','includeScanMargins']) requireValue(typeof settings[key]==='boolean','Invalid page design setting.');
  requireValue(!book.customFontId || book.files.some(f=>f.id === book.customFontId && f.role === 'font'), 'Missing custom font.');
  requireValue(settings.font !== 'custom' || book.customFontId, 'A custom font was selected without a font file.');
  requireValue(!settings.coverArtId || itemIds.has(settings.coverArtId), 'Missing cover artwork.');
  for (const key of ['title','author','subtitle','credits','coverBack','spineTitle','coverBackTitle']) {
    requireValue(typeof (settings[key] ?? '') === 'string', 'Invalid text field.');
  }
  for (const key of ['coverColor','coverInk']) requireValue(/^#[0-9a-f]{6}$/i.test(settings[key]), 'Invalid cover color.');
  requireValue(Number.isInteger(settings.numberStart) && settings.numberStart >= 0, 'Invalid first page number.');
  const items=book.items.map(item=>{
    // Early books used 'original' as the implicit scan default. Migrate
    // those comics to the book control while preserving explicit ink edits.
    const legacy=!Object.hasOwn(book.settings,'processInk') && item.kind==='comic' && !item.coverOnly && item.finish==='original';
    return restoreSelection(legacy?{...item,finish:'book'}:item);
  });
  const pages = paginate(items.filter(i=>!i.excluded && !i.coverOnly),settings,book.order,essays);
  coverGeometry(settings,pages.length);
  const pageInk = book.pageInk ?? {};
  requireValue(typeof pageInk === 'object' && !Array.isArray(pageInk), 'Invalid page paint.');
  for(const [id,strokes] of Object.entries(pageInk)) {
    requireValue(['title','credits','cover'].includes(id) || /^(art|spread|sequence|blank|essay)\/.+/.test(id), 'Unknown painted page.');
    validateSurfaceInk(strokes);
  }
  return {...book,items,essays,settings,pageInk};
}
export function packBook(book, blobs) {
  const checked = validateBook(book);
  const text = encoder.encode(JSON.stringify(checked));
  requireValue(text.length <= manifestLimit,'The page and crop records exceed 64 MiB.');
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0,text.length,true);
  const originals = checked.files.map(f=>{
    const blob = blobs.get(f.id);
    if (!(blob instanceof Blob) || blob.size !== f.size) throw Error('Reconnect ' + f.path + ' before saving this project.');
    return blob;
  });
  return new Blob([signature,length,text,...originals],{type:'application/octet-stream'});
}
export async function unpackBook(file) {
  const header = new Uint8Array(await file.slice(0,headerSize).arrayBuffer());
  requireValue(header.length === headerSize && signature.every((b,i)=>header[i]===b),'Choose a .gsbook file.');
  const n = new DataView(header.buffer).getUint32(signature.length,true);
  let pos = headerSize+n;
  requireValue(n>0 && n<=manifestLimit && pos<=file.size,'The project header is incomplete.');
  const bytes = await file.slice(headerSize,pos).arrayBuffer();
  const book = validateBook(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
  const blobs = new Map();
  for (const f of book.files) {
    requireValue(f.size <= file.size-pos,'The scan or font is incomplete.');
    blobs.set(f.id,file.slice(pos,pos+f.size,f.type));
    pos += f.size;
  }
  requireValue(pos===file.size,'Source sizes do not match the project.');
  return {book,blobs};
}
