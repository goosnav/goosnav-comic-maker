import {Zip, ZipPassThrough} from '../../lib/fflate.js';
import {baseFinishes} from './appearance.js';
import {cardData, deckData} from './domain.js';
import {embedCardMetadata} from './metadata.js';
import {renderCard, CARD_PPI} from './render.js';
import {exportName} from './project.js';

function provenance(entry, pages) {
  if (entry.pageId === null) return {source: null, region: entry.region};
  const page = pages instanceof Map ? pages.get(entry.pageId) : pages.find(p => p.id === entry.pageId);
  if (!page) throw Error('The source scan record is missing for ' + entry.card.name + '.');
  return {source: page.path, region: entry.region};
}

export function dataFor(entry, pages, defaults = baseFinishes) {
  return {...cardData(entry.card,defaults), ...provenance(entry, pages), ...(entry.backgroundSource ? {backgroundFile:entry.backgroundSource.path} : {})};
}

export function deckManifest(deck) {
  const entries = deck.entries.filter(e => e.state === 'ready');
  const pages = new Map(deck.pages.map(p => [p.id, p]));
  const manifest = deckData(entries.map(entry => entry.card),deck.defaults);
  for (const [i, entry] of entries.entries()) Object.assign(manifest.cards[i], provenance(entry, pages), entry.backgroundSource ? {backgroundFile:entry.backgroundSource.path} : {});
  return {
    ...manifest, title: deck.title,
    queue: {
      drafts: deck.entries.filter(e => e.state === 'draft').length,
      skipped: deck.entries.filter(e => e.state === 'skipped').length,
      unreviewedScans: deck.pages.filter(p => p.state !== 'ready').map(p => p.path),
    },
  };
}

async function printPNG(record, artwork, backgroundImage) {
  if (record.source !== null && !artwork) throw Error('Reconnect the source scan before exporting: ' + record.source);
  if (record.backgroundFile && !backgroundImage) throw Error('Reconnect the background image before exporting: '+record.backgroundFile);
  const canvas = await renderCard(record, artwork, {backgroundImage});
  let blob;
  try {
    blob = await new Promise((resolve, reject) => canvas.toBlob(png =>
      png ? resolve(png) : reject(Error('The browser could not encode this card.')), 'image/png'));
  } finally {
    canvas.width = canvas.height = 1;
  }
  return embedCardMetadata(blob, record, CARD_PPI);
}
export async function cardPNG(entry, pages, artwork, {defaults,backgroundImage}={}) {
  return printPNG(dataFor(entry, pages, defaults), artwork, backgroundImage);
}
export const jsonBlob = data => new Blob([JSON.stringify(data, null, 2), '\n'], {type: 'application/json'});

// A stored ZIP references the original PNG Blob slices. Only the current
// checksum block, small ZIP headers, and the central directory need JS buffers.
export async function storeZip(files, count, signal) {
  if (count >= 0xffff) throw Error('This deck exceeds the ZIP entry limit.');
  const limit = 0xffffffff;
  const parts = [];
  let byteCount = 0, input = null, slice = null;
  const zip = new Zip((error, bytes) => {
    if (error) throw error;
    byteCount += bytes.length;
    if (byteCount >= limit) throw Error('This deck exceeds the 4 GiB ZIP limit. Export individual cards.');
    parts.push(bytes === input ? slice : new Blob([bytes]));
  });
  try {
    for await (const {name, blob} of files) {
      signal?.throwIfAborted();
      if (byteCount + blob.size >= limit) throw Error('This deck exceeds the 4 GiB ZIP limit. Export individual cards.');
      const file = new ZipPassThrough(name);
      zip.add(file);
      const stride = 1024 * 1024;
      for (let offset = 0; offset < blob.size; offset += stride) {
        signal?.throwIfAborted();
        slice = blob.slice(offset, offset + stride);
        input = new Uint8Array(await slice.arrayBuffer());
        file.push(input);
      }
      input = slice = null;
      file.push(new Uint8Array(), true);
    }
    signal?.throwIfAborted();
    zip.end();
    return new Blob(parts, {type: 'application/zip'});
  } catch (error) {
    zip.terminate();
    throw error;
  }
}

export async function exportDeck(deck, getArt, progress, signal) {
  const entries = deck.entries.filter(e => e.state === 'ready');
  if (!entries.length) throw Error('Finish a card first with Keep & next.');
  signal?.throwIfAborted();
  const manifest = deckManifest(deck);
  async function* files() {
    for (const [i, entry] of entries.entries()) {
      signal?.throwIfAborted();
      const record = manifest.cards[i];
      progress?.(i + 1, entries.length, record.name);
      const base = String(i + 1).padStart(3, '0') + '-' + exportName(record.name);
      const art = await getArt(entry);
      const owned = art && Object.hasOwn(art, 'artwork') && typeof art.release === 'function';
      let png;
      try {
        signal?.throwIfAborted();
        png = await printPNG(record, owned ? art.artwork : art, owned ? art.backgroundImage : null);
      } finally {
        if (owned) art.release();
      }
      yield {name: base + '.png', blob: png};
      yield {name: base + '.json', blob: jsonBlob(record)};
      record.imageFile = base + '.png';
      record.dataFile = base + '.json';
    }
    yield {name: 'deck.json', blob: jsonBlob(manifest)};
  }
  return storeZip(files(), entries.length * 2 + 1, signal);
}
