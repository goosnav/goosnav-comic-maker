import {validateSurfaceInk} from '../paint/surface-ink.js';
import {normalizeArtPlacement,normalizeStrokePlacements} from './art-placement.js';
import {cardFinishes, resolvedFinishes} from './appearance.js';
import {statRows, proofSha256, catalogueSha256} from './calibration.js';

export const CARD_TYPES = ['entity', 'fortress', 'item', 'consumable'];
export {TEXTURES} from './appearance.js';
export const TEXTURE_TARGETS = ['background', 'drawing', 'both'];
export const CARD_PALETTE = {
  entity: {normal: '#b72025', rare: '#602974'},
  fortress: {normal: '#1c3f74', rare: '#ed6623'},
  item: {normal: '#3b6f36', rare: '#f7e91f'},
  consumable: {normal: '#3b6f36', rare: '#f7e91f'},
};
export const NO_BUFF_ART = [
  ['template', 'Template default'], ['mascot', 'Seated mascot'], ['oval', 'Crossed oval'],
  ['cross', 'Red cross'], ['none', 'None label'],
];
export const FORTRESS_DECOR = [['vine', 'Vine'], ['faces', 'Stacked faces'], ['shapes', 'Geometric shapes']];
const option = (value, choices) => choices.some(([id]) => id === value) ? value : choices[0][0];
const statFields = ['hp', 'attack', 'hpBuff', 'attackBuff'];
const relevant = {entity: [0, 1], fortress: [0, 2, 3], item: [2, 3], consumable: []};
const quintiles = [-0.841621, -0.253347, 0.253347, 0.841621];

export function hpLimits(type, isSuper = false) {
  if (type === 'entity') return isSuper ? [2, 12] : [1, 6];
  if (type === 'fortress') return isSuper ? [3, 18] : [2, 12];
  return [0, 0];
}
const bounded = (value, min, max, fallback) => {
  if (value === '' || value == null || !Number.isFinite(Number(value))) return fallback;
  return Math.min(max, Math.max(min, Math.round(Number(value))));
};
const str = (value, fallback = '') => typeof value === 'string' ? value : fallback;

export function createCard(input = {}) {
  const type = CARD_TYPES.includes(input.type) ? input.type : 'entity';
  const isSuper = (type === 'entity' || type === 'fortress') && input.super === true;
  const [min, max] = hpLimits(type, isSuper);
  const buffs = type === 'item' || type === 'fortress';
  return {
    id: str(input.id) || globalThis.crypto.randomUUID(),
    name: str(input.name, 'Untitled card'),
    type, super: isSuper,
    hp: bounded(input.hp, min, max, type === 'entity' ? (isSuper ? 7 : 3) : type === 'fortress' ? (isSuper ? 15 : 9) : 0),
    attack: type === 'entity' ? bounded(input.attack, 1, 6, 3) : 0,
    hpBuff: buffs ? bounded(input.hpBuff, -6, 6, 0) : 0,
    attackBuff: buffs ? bounded(input.attackBuff, -6, 6, 0) : 0,
    miscLabel: str(input.miscLabel, 'Status'), misc: str(input.misc),
    hpBuffLabel: str(input.hpBuffLabel), attackBuffLabel: str(input.attackBuffLabel),
    special: input.special === true, specialName: str(input.specialName),
    description: str(input.description),
    rarityOverride: ['normal', 'rare'].includes(input.rarityOverride) ? input.rarityOverride : null,
    starOverride: Number.isInteger(input.starOverride) && input.starOverride >= 1 && input.starOverride <= 5 ? input.starOverride : null,
    hpNoBuff: option(input.hpNoBuff, NO_BUFF_ART),
    attackNoBuff: option(input.attackNoBuff, NO_BUFF_ART),
    sideDecoration: option(input.sideDecoration, FORTRESS_DECOR),
    ...cardFinishes(input),
    backgroundFit: input.backgroundFit === 'contain' ? 'contain' : 'cover',
    backgroundColor: /^#[0-9a-f]{6}$/i.test(input.backgroundColor) ? input.backgroundColor.toLowerCase() : null,
    backgroundInk: validateSurfaceInk(input.backgroundInk ?? [],{allowErase:true,allowFill:true}),
    artPlacement: normalizeArtPlacement(input.artPlacement),
    artInk: normalizeStrokePlacements(validateSurfaceInk(input.artInk ?? [],{allowErase:true,allowFill:true})),
  };
}

function weightedMean(rows, value) {
  return rows.reduce((sum, row) => sum + value(row) * row[6], 0) / rows.reduce((sum, row) => sum + row[6], 0);
}
function calibration(type) {
  const rows = statRows[type];
  const axes = relevant[type].map(index => {
    const mean = weightedMean(rows, row => row[index]);
    const deviation = Math.sqrt(weightedMean(rows, row => (row[index] - mean) ** 2));
    return {index, mean, deviation};
  });
  const rawScore = values => axes.reduce((sum, axis) => sum + (values[axis.index] - axis.mean) / axis.deviation, 0);
  const spread = Math.sqrt(weightedMean(rows, row => rawScore(row) ** 2));
  const ordered = rows.map(row => ({score: rawScore(row), count: row[6]})).sort((a, b) => b.score - a.score);
  const rareCount = rows.reduce((total, row) => total + row[5] * row[6], 0);
  let cumul = 0;
  const cutoff = ordered.find(entry => (cumul += entry.count) >= rareCount).score;
  return {
    infer(values) {
      if (!spread) return {z: 0, rare: false};
      const score = rawScore(values);
      return {z: score / spread, rare: score >= cutoff};
    },
    count: rows.reduce((sum, row) => sum + row[6], 0),
  };
}
const profiles = Object.fromEntries(CARD_TYPES.map(type => [type, calibration(type)]));

export function resolveCard(input, defaults) {
  const card = createCard(input);
  const {z, rare} = profiles[card.type].infer(statFields.map(key => card[key]));
  const rarity = card.rarityOverride ?? (card.super || rare ? 'rare' : 'normal');
  const borderColor = CARD_PALETTE[card.type][rarity];
  let stars = 1 + quintiles.filter(boundary => z >= boundary).length;
  if (card.type === 'entity') {
    stars = rarity === 'rare' ? Math.max(3, stars) : Math.min(3, stars);
  }
  return {...card, ...resolvedFinishes(card,defaults), rarity, borderColor, stars: card.starOverride ?? stars, template: (card.super ? 'super' : '') + card.type};
}

// A seeded partial shuffle keeps the same five marks on reopening or changing the count.
export function starIndices(id, count, available) {
  const order = Array.from({length: Math.max(0, Math.floor(available))}, (_, i) => i);
  let seed = 2166136261;
  for (const char of String(id)) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  const take = Math.min(order.length, Math.max(0, Math.floor(count)));
  for (let i = 0; i < take; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = i + Math.floor((seed / 4294967296) * (order.length - i));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order.slice(0, take);
}

const ideas = {
  entity: ['Quantum Physician', 'The Amazing Meatball Man', 'Constable Wimbledon', 'Death Squid', 'Captain Chunks', 'Microscopic Landlord'],
  fortress: ['Tooth Booth', 'The Homunculus Files Office', 'Municipal Sock Exchange', 'Basement Observatory', 'Twenty-Four-Hour Vat'],
  item: ['Bug Bitten Mug Mittens', 'The Tome of Gnomes', 'Reverse-Osmosis Tie', 'Portable Paper Jam', 'Emergency Trousers'],
  consumable: ["A Brimming Glass of ’Plasm", 'A Fistful of Duckwads', 'Mystery Mudfly Muttonchop', 'Single-Use Receipt', 'Spare Pudding'],
};
const flavor = [
  'It came in the mail with no return address.', 'The city insists this is a temporary arrangement.',
  'The instructions were printed on the inside.', 'Nobody remembers ordering a second one.',
  'Previously employed by the Department of Teeth.', 'Ask for it by its government name.',
];
const plays = {
  entity: ['After this entity misses, it may swap one item with an ally in the same battle.', 'Once per battle, heal one ally for 1 HP instead of attacking.'],
  fortress: ['When an entity enters this fortress, it may hand one equipped item to another occupant.', 'Once per battle, one occupant may reroll a missed attack. Use the new roll.'],
  item: ['Once per battle, its holder may reroll a missed attack. Use the new roll.', 'When its holder retreats, it may pass this item to an ally in the same battle.'],
  consumable: ['Heal an allied entity for 2 HP, up to its maximum. Discard this card.', 'Choose an enemy in this battle. It loses 1 HP. Discard this card.'],
};
export function randomCard(base = {}, random = Math.random) {
  const pick = list => list[Math.floor(random() * list.length)];
  const type = pick(CARD_TYPES);
  let ticket = Math.floor(random() * profiles[type].count);
  const row = statRows[type].find(value => (ticket -= value[6]) < 0);
  const [hp, attack, hpBuff, attackBuff, hpDice, rare] = row;
  const special = type !== 'consumable' && random() < 0.55;
  return createCard({
    ...cardFinishes(base), backgroundFit:base.backgroundFit, backgroundColor:base.backgroundColor, backgroundInk:base.backgroundInk,
    id: base.id, artInk: base.artInk, artPlacement:base.artPlacement, type, name: pick(ideas[type]), hp, attack, hpBuff, attackBuff,
    super: type === 'entity' ? hpDice > 1 : type === 'fortress' && hpDice > 2,
    rarityOverride: rare ? 'rare' : 'normal',
    miscLabel: pick(['Status', 'Occupation', 'Outlook']), misc: pick(['On break', 'Certified', 'Unclear', 'Unlicensed', 'Overdue']),
    hpBuffLabel: type === 'item' && hpBuff ? pick(['Extra lining', 'Spare parts', 'Warranty']) : '',
    attackBuffLabel: type === 'item' && attackBuff ? pick(['Leverage', 'Bad grip', 'Pointy end']) : '',
    special, specialName: special ? pick(['Office hours', 'Clerical error', 'Spare change', 'Return policy']) : '',
    description: pick(type === 'consumable' || special ? plays[type] : flavor),
  });
}

export function cardData(card,defaults) {
  const resolved=resolveCard(card,defaults);
  return {schema:'goosklerf.card',schemaVersion:1,...resolved,...(defaults ? {} : cardFinishes(card))};
}
function statSummary(values) {
  if (!values.length) return {count: 0, min: null, max: null, mean: null};
  let min = Infinity, max = -Infinity, sum = 0;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  return {count: values.length, min, max, mean: sum / values.length};
}
export function deckData(cards,defaults) {
  const records = cards.map(card=>cardData(card,defaults));
  const byType = Object.fromEntries(CARD_TYPES.map(type => [type, 0]));
  const byRarity = {normal: 0, rare: 0};
  const byStars = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0};
  const values = Object.fromEntries([...statFields, 'stars'].map(field => [field, []]));
  for (const card of records) {
    byType[card.type]++;
    byRarity[card.rarity]++;
    byStars[card.stars]++;
    for (const index of relevant[card.type]) values[statFields[index]].push(card[statFields[index]]);
    values.stars.push(card.stars);
  }
  return {
    schema: 'goosklerf.deck', schemaVersion: 1, cards: records,
    statistics: {
      count: records.length, byType, byRarity, byStars,
      ...Object.fromEntries(Object.entries(values).map(([key, vals]) => [key, statSummary(vals)])),
    },
    calibration: {edition: 'Goosklerf II', fronts: 180, model: 'type-standardized-quintiles-v1', proofSha256, catalogueSha256},
  };
}
