import {finishChoices} from './appearance.js';
import {TEXTURES, TEXTURE_TARGETS, NO_BUFF_ART, FORTRESS_DECOR, createCard, hpLimits} from './domain.js';

const typeNames = {
  entity: 'entity', superentity: 'entity', fortress: 'fortress', superfortress: 'fortress',
  item: 'item', itemregular: 'item', equippeditem: 'item', consumable: 'consumable', itemconsumable: 'consumable',
};
const imageName = /\.(png|jpe?g|jfif|jpe|webp|bmp|gif|avif|tiff?)$/i;
const own = (object, field) => Object.hasOwn(object, field);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const collator = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});

function boolean(value, label) {
  if ([true, 1, 'true', 'y', 'yes'].includes(typeof value === 'string' ? value.toLowerCase().trim() : value)) return true;
  if ([false, 0, 'false', 'n', 'no'].includes(typeof value === 'string' ? value.toLowerCase().trim() : value)) return false;
  throw Error(label + ' must be true or false.');
}
function integer(value, min, max, label) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[-+]?\d+(?:\.0+)?$/.test(value.trim()))) {
    throw Error(label + ' must be a whole number.');
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw Error(label + ' must be between ' + min + ' and ' + max + '.');
  return n;
}
function textField(value, label) {
  if (typeof value !== 'string') throw Error(label + ' must be text.');
  return value;
}

// Accept a card sidecar, a hand-authored card, or the field names in the original OCR CSV.
export function parseCardRecord(record, fallbackName = 'Untitled card') {
  if (!plain(record)) throw Error('Expected a JSON object containing one card.');
  if (own(record, 'schema') && record.schema !== 'goosklerf.card') throw Error('This JSON describes something other than an individual card.');
  if (own(record, 'schemaVersion') && record.schemaVersion !== 1) throw Error('Unsupported card schema version.');
  if (own(record, 'stats') && !plain(record.stats)) throw Error('stats must contain a JSON object.');
  const data = {...record.stats, ...record};
  const typeText = data.type ?? data.card_type ?? 'entity';
  const key = textField(typeText, 'type').toLowerCase().trim().replace(/[\s_-]/g, '');
  if (!own(typeNames, key)) throw Error('Unknown card type ' + typeText + '.');
  const type = typeNames[key];
  let isSuper = key.startsWith('super');
  if (own(data, 'super')) isSuper = boolean(data.super, 'super');
  if (isSuper && !['entity', 'fortress'].includes(type)) throw Error('Only an entity or fortress has a super template.');
  const output = {type, super: isSuper};
  let fieldsFound = ['type', 'card_type', 'super'].some(key => own(data, key));
  function read(field, aliases, validate) {
    const key = [field, ...aliases].find(name => own(data, name));
    if (key === undefined) return;
    fieldsFound = true;
    if (data[key] == null) return;
    output[field] = validate(data[key], field);
  }
  for (const [field, aliases] of Object.entries({
    id: [], name: ['card_name'], description: [], misc: ['misc_stat'], miscLabel: [], hpBuffLabel: [], attackBuffLabel: [], specialName: [],
  })) read(field, aliases, textField);
  read('special', ['has_special'], boolean);
  const [min, max] = hpLimits(type, isSuper);
  const hpField = type === 'fortress' && data.fortress_hp != null && !data.hp ? 'fortress_hp' : 'hp';
  const hp = data[hpField] ?? data.health;
  if (hp !== undefined && hp !== null && hp !== '') {
    fieldsFound = true;
    output.hp = integer(hp, min, max, 'hp');
  }
  const buffs = type === 'fortress' || type === 'item';
  for (const [field, aliases, low, high] of [
    ['attack', [], type === 'entity' ? 1 : 0, type === 'entity' ? 6 : 0],
    ['attackBuff', ['attack_buff'], buffs ? -6 : 0, buffs ? 6 : 0],
    ['hpBuff', ['hp_buff'], buffs ? -6 : 0, buffs ? 6 : 0],
  ]) {
    read(field, aliases, value => value === '' ? undefined : integer(value, low, high, field));
  }
  read('rarityOverride', ['rarity'], value => {
    if (!['normal', 'rare'].includes(value)) throw Error('rarity must be normal or rare.');
    return value;
  });
  read('starOverride', ['stars'], value => integer(value, 1, 5, 'stars'));
  // Template colors in older sidecars are superseded by the press palette.
  read('borderTexture', [], boolean);
  for (const key of ['artPlacement','artInk','backgroundInk']) read(key, [], value=>value);
  read('backgroundColor', [], value=>{
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw Error('Invalid background color.');
    return value;
  });
  for (const [field, values] of [
    ...Object.entries(finishChoices).map(([key,values])=>[key,[...values,'inherit','random']]),
    ['backgroundFit',['cover','contain']], ['texture', TEXTURES], ['textureTarget', TEXTURE_TARGETS], ['sideDecoration', FORTRESS_DECOR.map(([id])=>id)],
    ['hpNoBuff', NO_BUFF_ART.map(([id])=>id)], ['attackNoBuff', NO_BUFF_ART.map(([id])=>id)],
  ]) {
    read(field, [], value => {
      if ((field==='hpNoBuff' || field==='attackNoBuff') && value==='ink') return 'template';
      if (!values.includes(value)) throw Error(field + ' must be one of ' + values.join(', ') + '.');
      return value;
    });
  }
  if (!fieldsFound) throw Error('The JSON has no recognized card fields.');
  if (output.name === undefined) output.name = fallbackName;
  return createCard(output);
}

// Directory pickers return "chosen folder/…/name", including descendants.
// Keep the unfiltered file-list API for explicit picks and existing callers.
export async function importCardFiles(files, {includeSubfolders=true, useCardData=true, signal}={}) {
  const folders = new Map();
  const pages = [];
  const warnings = [];
  let excludedImages = 0, skippedJSON = 0;
  signal?.throwIfAborted();
  for (const file of files) {
    const path = (file.webkitRelativePath || file.name).replaceAll('\\', '/').replace(/^\/+/, '');
    const parts = path.split('/');
    if (parts.some(part => part.startsWith('.') || part === '__MACOSX')) continue;
    const name = parts.at(-1);
    const image = imageName.test(name);
    // Filter before parsing metadata. An excluded JSON file must never
    // affect a same-named root scan, or create a misleading import error.
    if (!includeSubfolders && file.webkitRelativePath && parts.length>2) {
      if (image) excludedImages++;
      continue;
    }
    if (!image && !/\.json$/i.test(name)) {
      if (file.type?.startsWith('image/') || /\.(psd|psb|heic|heif|svg|pdf|jxl)$/i.test(name)) warnings.push(path + ' uses an unsupported import format.');
      continue;
    }
    // A metadata match implies one complete card, which would bypass
    // finding individual subjects on a sheet of drawings.
    if (!image && !useCardData) { skippedJSON++; continue; }
    const dir = path.slice(0, path.lastIndexOf('/') + 1);
    if (!folders.has(dir)) folders.set(dir, {images: [], json: []});
    const entry = {file, path, stem: name.replace(/\.[^.]+$/, '')};
    folders.get(dir)[image ? 'images' : 'json'].push(entry);
  }
  if (excludedImages) warnings.push('Skipped ' + excludedImages + (excludedImages===1 ? ' scan in a subfolder.' : ' scans in subfolders.') +
    ' Turn on Include subfolders in Sources and choose the folder again.');
  // Finish each directory before starting the next, always visiting the
  // chosen folder first. Browser file enumeration order varies across systems.
  const compare = (a,b) => collator.compare(a,b) || (a===b ? 0 : a<b ? -1 : 1);
  for (const dir of [...folders.keys()].sort(compare)) {
    const {images, json} = folders.get(dir);
    images.sort((a,b)=>compare(a.path,b.path));
    const claimed = new Set();
    const index = entries => {
      const byStem = new Map();
      for (const entry of entries) {
        const key = entry.stem.normalize('NFC').toLowerCase();
        if (!byStem.has(key)) byStem.set(key, []);
        byStem.get(key).push(entry);
      }
      return byStem;
    };
    const imageStems = json.length ? index(images) : null;
    const jsonStems = index(json);
    for (const {file, path, stem} of images) {
      signal?.throwIfAborted();
      const key = json.length ? stem.normalize('NFC').toLowerCase() : null;
      const candidates = jsonStems.get(key) ?? [];
      let sidecar = null;
      let card = null;
      if (candidates.length === 1 && imageStems.get(key).length === 1) sidecar = candidates[0];
      else if (images.length === 1 && json.length === 1) sidecar = json[0];
      else if (candidates.length) warnings.push(path + ' has an ambiguous JSON match. Review this drawing.');
      if (sidecar) {
        claimed.add(sidecar);
        try {
          if (sidecar.file.size > 2 * 1024 * 1024) throw Error('Individual card JSON exceeds 2 MiB.');
          const object = JSON.parse((await sidecar.file.text()).replace(/^\uFEFF/, ''));
          card = parseCardRecord(object, stem);
        } catch (error) {
          warnings.push(sidecar.path + ' — ' + error.message);
        }
        signal?.throwIfAborted();
      }
      if (file.size === 0) {
        card = null;
        warnings.push(path + ' is empty. Replace the scan before generating a card.');
      }
      pages.push({file, path, card});
    }
    for (const sidecar of json) {
      if (!claimed.has(sidecar)) warnings.push(sidecar.path + ' could not be paired with one drawing in its folder.');
    }
  }
  return {pages, warnings, excludedImages, skippedJSON};
}
