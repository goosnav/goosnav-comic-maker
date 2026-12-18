// A project contains a short UTF-8 manifest followed by the original scan bytes, in page order.
import {createCard, CARD_TYPES} from './domain.js';
import {finishDefaults} from './appearance.js';
import {validateBooster} from './booster-model.js';
import {parseCardRecord} from './imports.js';
import {validateDrawingEdits} from './drawing-edits.js';
import {normalizedRegion} from './drawing-regions.js';

const encoder = new TextEncoder();
const signature = encoder.encode('GOOSKLERF DECK 1\n');
const headerBytes = signature.length + 4;
const maxManifest = 64 * 1024 * 1024;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.length > 0;
export const fullPage = () => ({x: 0, y: 0, w: 1, h: 1});
export function newDeck() {
  return {version: 1, id: crypto.randomUUID(), title: 'Untitled deck', defaults: {type:'entity', ...finishDefaults()}, pages: [], entries: [], current: null, booster: null};
}
export function newEntry(pageId, region, fields = {}, state = 'draft') {
  return {id: crypto.randomUUID(), pageId, region, edits: pageId ? {colorMode:'auto'} : {}, card: createCard(fields), state};
}

function check(value, message) {
  if (!value) throw Error('Invalid Goosklerf project. ' + message);
}
export function validateDeck(deck) {
  check(record(deck) && deck.version === 1 && id(deck.id) && typeof deck.title === 'string' &&
    Array.isArray(deck.pages) && Array.isArray(deck.entries), 'The deck header is incomplete.');
  const type = deck.defaults?.type ?? 'entity';
  check((deck.defaults === undefined || record(deck.defaults)) && CARD_TYPES.includes(type), 'Invalid deck defaults.');
  const defaults = {type,...finishDefaults(deck.defaults)};
  const pages = new Set(), paths = new Set();
  for (const p of deck.pages) {
    check(record(p) && id(p.id) && !pages.has(p.id) && id(p.path) && !paths.has(p.path) &&
      Number.isSafeInteger(p.size) && p.size >= 0 && (p.mime === undefined || typeof p.mime === 'string') &&
      (p.sheets === undefined || (Number.isSafeInteger(p.sheets) && p.sheets > 0)) &&
      (p.issues === undefined || (Array.isArray(p.issues) && p.issues.every(message=>typeof message==='string'))) &&
      ['pending', 'ready', 'error'].includes(p.state), 'Invalid or duplicate source scan.');
    pages.add(p.id);
    paths.add(p.path);
  }
  if(deck.removedScans!==undefined) {
    check(Array.isArray(deck.removedScans) && deck.removedScans.every(p=>record(p) &&
      id(p.path) && !paths.has(p.path) && Number.isSafeInteger(p.size) && p.size>=0 &&
      (p.modified===undefined || Number.isFinite(p.modified))), 'Invalid deleted scan record.');
  }
  const ids = new Set(), cardIds = new Set();
  const entries = deck.entries.map(entry => {
    check(record(entry) && id(entry.id) && !ids.has(entry.id) && (entry.pageId === null || pages.has(entry.pageId)) &&
      ['draft', 'ready', 'skipped'].includes(entry.state), 'Invalid card queue entry or source reference.');
    ids.add(entry.id);
    check(record(entry.card) && id(entry.card.id) && !cardIds.has(entry.card.id), 'Missing or repeated card identity.');
    cardIds.add(entry.card.id);
    check(record(entry.region) && record(entry.edits), 'Missing drawing region or edits.');
    try {
      validateDrawingEdits(entry.edits);
      if (entry.backgroundSource != null) {
        const src = entry.backgroundSource;
        check(record(src) && id(src.id) && id(src.path) && typeof src.mime === 'string' &&
          Number.isSafeInteger(src.size) && src.size > 0, 'Invalid background image reference.');
      }
      if (entry.colorSource != null) {
        const src = entry.colorSource;
        check(entry.pageId && record(src) && id(src.id) && id(src.path) && src.mime === 'image/png' &&
          Number.isSafeInteger(src.size) && src.size > 0, 'Invalid colored drawing reference.');
        const project = src.project;
        if (project != null) check(record(project) && id(project.id) && id(project.path) &&
          project.mime === 'application/octet-stream' && Number.isSafeInteger(project.size) && project.size > 0,
          'Invalid Art Bot project reference.');
      }
      const card = parseCardRecord(entry.card);
      // Legacy decks saved a copy of the deck finish on each new card.
      if (deck.defaults?.texture !== undefined && entry.card.backgroundTexture === undefined) {
        for (const key of ['backgroundTexture','borderFinish','artDither']) {
          if (card[key] === defaults[key]) card[key] = 'inherit';
        }
      }
      return {...entry, region: normalizedRegion(entry.region), card};
    } catch (error) {
      throw Error('Invalid Goosklerf project. ' + error.message);
    }
  });
  check(deck.current === null || ids.has(deck.current), 'The selected card is missing.');
  const booster = validateBooster(deck.booster);
  const result = {...deck, defaults, entries, booster};
  projectSources(result);
  return result;
}

// Existing projects stored scans first, followed by the optional booster image.
// Keep that byte order, then append distinct backgrounds and colored drawings.
function projectSources(deck) {
  const byId = new Map(deck.pages.map(p=>[p.id,p]));
  const extras = [deck.booster?.source,...deck.entries.map(e=>e.backgroundSource)];
  for (const source of extras) {
    if (!source) continue;
    const prior = byId.get(source.id);
    if (prior) check(prior.path === source.path && prior.size === source.size, 'Conflicting artwork reference.');
    else byId.set(source.id,source);
  }
  for (const {colorSource} of deck.entries) {
    if (!colorSource) continue;
    for (const file of [colorSource,colorSource.project]) {
      if (!file) continue;
      check(!byId.has(file.id), 'Duplicate colored drawing reference.');
      byId.set(file.id,file);
    }
  }
  return [...byId.values()];
}

export function packProject(deck, sources) {
  const checked = validateDeck(deck);
  const parts = projectSources(checked).map(p => {
    const blob = sources.get(p.id);
    if (!(blob instanceof Blob) || blob.size !== p.size) throw Error('Reconnect the source scan before saving: ' + p.path);
    return blob;
  });
  const manifest = encoder.encode(JSON.stringify(checked));
  if (manifest.length > maxManifest) throw Error('This deck exceeds the 64 MiB project metadata limit.');
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, manifest.length, true);
  return new Blob([signature, length, manifest, ...parts], {type: 'application/octet-stream'});
}

export async function openProject(file) {
  check(file instanceof Blob, 'Choose a .goosklerf project.');
  const header = new Uint8Array(await file.slice(0, headerBytes).arrayBuffer());
  check(header.length === headerBytes && signature.every((b, i) => b === header[i]), 'Choose a .goosklerf project.');
  const length = new DataView(header.buffer).getUint32(signature.length, true);
  let offset = headerBytes + length;
  check(length > 0 && length <= maxManifest && offset <= file.size, 'The project header is truncated or too large.');
  let value;
  try {
    const bytes = await file.slice(headerBytes, offset).arrayBuffer();
    value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  } catch {
    throw Error('Invalid Goosklerf project. The deck metadata is unreadable.');
  }
  const deck = validateDeck(value);
  const sources = new Map();
  for (const p of projectSources(deck)) {
    check(p.size <= file.size - offset, 'A source scan is incomplete.');
    sources.set(p.id, file.slice(offset, offset + p.size, p.mime || 'application/octet-stream'));
    offset += p.size;
  }
  check(offset === file.size, 'The source sizes do not match this file.');
  return {deck, sources};
}

export function exportName(name) {
  const clean = String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  // Leave room for an archive index and extension under a 255-byte filesystem limit.
  let result = '', bytes = 0;
  for (const char of clean) {
    bytes += encoder.encode(char).length;
    if (bytes > 220 || result.length + char.length > 110) break;
    result += char;
  }
  result = result.replace(/[. ]+$/, '') || 'Untitled';
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(result)) result = '_' + result;
  return result;
}
