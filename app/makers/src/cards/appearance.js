// Project defaults stay live until a card chooses its own finish.
export const TEXTURES = ['none','dots','hatch','dither'];
export const DITHERS = ['none','ordered','diffusion'];
export const baseFinishes = {backgroundTexture:'dots',borderFinish:'none',artDither:'none'};
export const finishChoices = {backgroundTexture:TEXTURES,borderFinish:TEXTURES,artDither:DITHERS};

export function finishDefaults(raw = {}) {
  const defaults = {...baseFinishes};
  if (raw.texture !== undefined) {
    defaults.backgroundTexture = raw.texture;
    defaults.borderFinish = raw.texture === 'none' ? 'dither' : raw.texture;
  }
  for (const [key,values] of Object.entries(finishChoices)) {
    defaults[key] = raw[key] ?? defaults[key];
    if (!values.includes(defaults[key]) && defaults[key] !== 'random') throw Error('Invalid project default for '+key+'.');
  }
  return defaults;
}

export function cardFinishes(raw) {
  const legacy = raw.texture !== undefined || raw.textureTarget !== undefined || raw.borderTexture !== undefined;
  const old = TEXTURES.includes(raw.texture) ? raw.texture : 'dots';
  const migrated = legacy ? {
    backgroundTexture:raw.textureTarget === 'drawing' ? 'none' : old,
    borderFinish:raw.borderTexture === false ? 'none' : old === 'none' ? 'dither' : old,
    artDither:['drawing','both'].includes(raw.textureTarget) && old !== 'none' ? 'ordered' : 'none',
  } : {};
  return Object.fromEntries(Object.entries(finishChoices).map(([key,values])=>{
    const value = raw[key] ?? migrated[key] ?? 'inherit';
    if (![...values,'inherit','random'].includes(value)) throw Error('Invalid card finish for '+key+'.');
    return [key,value];
  }));
}

export function resolvedFinishes(card, defaults = baseFinishes) {
  return Object.fromEntries(Object.entries(finishChoices).map(([key,values])=>{
    let value = card[key] === 'inherit' ? defaults[key] ?? baseFinishes[key] : card[key];
    if (value === 'random') {
      // Choose once per card ID and surface, independently of preview size or reopen.
      let hash = 2166136261;
      for (const c of key + '/' + card.id) hash = Math.imul(hash ^ c.charCodeAt(0),16777619);
      const options = values.filter(v=>v!=='none');
      value = options[(hash >>> 0) % options.length];
    }
    return [key,value];
  }));
}
