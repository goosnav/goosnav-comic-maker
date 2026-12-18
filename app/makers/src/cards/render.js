import {resolveCard,starIndices} from './domain.js';
import {parseParagraph,drawParagraph} from './paragraph.js';
import {fitText, drawMiscHeading} from './render-text.js';
import {artBox, centerSubject, createFieldPlates, drawBorder, surface} from './render-texture.js';

export const CARD_WIDTH = 4676;
export const CARD_HEIGHT = 6360;
export const CARD_PPI = 600;
const previewWidth = 1169;
const artColors = {entity:'#22b1e7', superentity:'#a869aa', fortress:'#7392ba', superfortress:'#a869aa', item:'#5fbe77', consumable:'#5fbe77'};
const assetUrl = file => globalThis.GOOSKLERF_ASSETS?.[file] ?? './cards/' + file;
const images = new Map();
let fontReady;
let lastPrintFrame;

function font() {
  if (!fontReady) {
    const faces = [['GoosklerfCard','goosnav-card-bold.woff'],['GoosklerfHeading','goosnav-card-extra-bold.woff']];
    fontReady = Promise.all(faces.map(async ([family,file])=>{
      const face = new FontFace(family, 'url("' + assetUrl(file) + '")');
      document.fonts.add(await face.load());
    })).catch(error => {
      fontReady = null;
      throw error;
    });
  }
  return fontReady;
}

function loadImage(name) {
  if (!images.has(name)) {
    const image = new Image();
    image.src = assetUrl(name + '.webp');
    images.set(name, image.decode().then(() => image).catch(() => {
      images.delete(name);
      throw Error('Could not open the original template asset ' + name + '.');
    }));
  }
  return images.get(name);
}

function hpDice(total, slots) {
  return Array.from({length:slots}, (_, i) => {
    const die = Math.min(6, total - (slots - i - 1));
    total -= die;
    return die;
  });
}

const centered = (ctx, value, box, size = 210) => fitText(ctx,value,box,{size,align:'center',center:true});

// Inner white rectangles measured on the immutable Mark 4 print frames.
const hpWells = {
  entity:[[545,3256,909,911]],
  superentity:[[549,3259,910,910],[1707,3261,910,908]],
  fortress:[[549,3259,910,910],[1707,3261,910,908]],
  superfortress:[[551,3257,906,908],[1706,3253,910,910],[2864,3255,910,908]],
};
function pips(ctx, image, box, single=false) {
  const [x,y,w,h]=box;
  const scale=Math.min(w/image.width,h/image.height)*(single?1.10:1);
  const dw=image.width*scale,dh=image.height*scale;
  ctx.drawImage(image,x+(w-dw)/2,y+(h-dh)/2,dw,dh);
}
function hpRow(ctx,sprites,dice,type) {
  dice.forEach((n,i)=>pips(ctx,sprites['hp-'+n],hpWells[type][i],n===1));
}
function dieIn(ctx,sprites,stat,box,free=false) {
  let well=box;
  if(free) {
    const [x,y,w,h]=box;
    ctx.drawImage(sprites['stat-face'],x,y,w,h);
    well=[x+.07*w,y+.07*h,.86*w,.86*h];
  }
  const value=Math.abs(stat);
  pips(ctx,sprites['stat-'+value],well,value===1);
}
const buffArt = (variant,type) => variant==='template' && type==='item' ? 'mascot' : variant;
function fortressNoBuff(ctx,sprites,variant,art,well,free=false) {
  if(variant==='none') centered(ctx,'No buff',art,173);
  else pips(ctx,sprites['no-buff-'+variant],art);
  dieIn(ctx,sprites,0,well,free);
}
const itemWells=[[1934,3256,287,280],[3830,3256,286,281]];
function noBuff(ctx,sprites,variant,index) {
  const x=index?1889:0,well=itemWells[index];
  if(variant==='none') {
    centered(ctx,'None',[505+x,3211,1142,278],215);
    centered(ctx,'No effect on entity '+(index?'attack':'HP'),[493+x,3480,1330,82],94);
    centered(ctx,'±',[1648+x,3210,200,328],225);
    dieIn(ctx,sprites,0,well);
  } else {
    const art=sprites['no-buff-'+variant];
    const area=[497+x,3195,variant==='mascot'?975:940,376];
    pips(ctx,art,area);
    fitText(ctx,'No buff',[1487+x,3231,360,300],{size:157,align:'center',center:true});
    pips(ctx,sprites['stat-cross'],well);
  }
}
function renderStats(ctx, sprites, card, dice) {
  const {template, attack, attackBuff, hpBuff} = card;
  if (dice.length) hpRow(ctx,sprites,dice,template);
  if (template === 'entity') {
    fitText(ctx,'Attack',[492,4625,589,305],{size:190,single:true,align:'center',center:true});
    centered(ctx,'Roll (' + attack + ')',[991,4473,532,132],136);
    dieIn(ctx,sprites,attack,[1107,4596,347,335],true);
    centered(ctx,'or below',[994,4935,538,110],125);
    drawMiscHeading(ctx,card.miscLabel,489,5233,1040,.075,[469,5239]);
    centered(ctx,card.misc,[509,5300,1000,533],235);
  } else if (template === 'superentity') {
    centered(ctx,'Roll ' + attack + ' or below',[2844,3217,892,355],190);
    dieIn(ctx,sprites,attack,[3835,3257,275,277]);
    drawMiscHeading(ctx,card.miscLabel,2814,3785,1360,.25);
    centered(ctx,card.misc,[2842,3849,1311,357],220);
  } else if (template === 'fortress') {
    for (const [value,label,variant,y] of [[attackBuff,card.attackBuffLabel,card.attackNoBuff,3204],[hpBuff,card.hpBuffLabel,card.hpNoBuff,3843]]) {
      const well=y===3204?[3835,3257,275,277]:[3833,3896,285,282];
      if(!value && variant!=='template') {
        fortressNoBuff(ctx,sprites,variant,[2834,y+18,921,306],well);
        continue;
      }
      centered(ctx,label || (value ? 'All entities in fortress' : 'None'),[2834,y,754,353],196);
      centered(ctx,value ? (value > 0 ? '+' : '−') : '±',[3592,y,193,353],225);
      dieIn(ctx,sprites,value,well);
    }
  } else if (template === 'superfortress') {
    for (const [value,variant,y] of [[attackBuff,card.attackNoBuff,4606],[hpBuff,card.hpNoBuff,5419]]) {
      if(!value && variant!=='template') {
        // The master prints a caption on either side of this central strip.
        fortressNoBuff(ctx,sprites,variant,[522,y+15,613,272],[1176,y+25,265,265],true);
        continue;
      }
      centered(ctx,value ? (value > 0 ? '+' : '−') : '±',[642,y,208,308],235);
      dieIn(ctx,sprites,value,[865,y-9,337,330],true);
    }
  } else if (template === 'item') {
    for (const [value,label,x] of [[hpBuff,card.hpBuffLabel,0],[attackBuff,card.attackBuffLabel,1886]]) {
      if (!value) {
        noBuff(ctx,sprites,buffArt(x?card.attackNoBuff:card.hpNoBuff,'item'),x?1:0);
        continue;
      }
      centered(ctx,label || (value > 0 ? 'Boost' : value < 0 ? 'Penalty' : 'None'),[495+x,3200,1135,295],228);
      centered(ctx,value ? (value > 0 ? '+' : '−') : '±',[1658+x,3209,210,322],230);
      const stat = x ? 'attack' : 'HP';
      const explanation = value < 0 ? 'Subtract ' + -value + ' ' + stat + ' from entity' :
        value > 0 ? 'Add ' + value + ' ' + stat + ' to entity' : 'No effect on entity ' + stat;
      centered(ctx,explanation,[495+x,3498,1338,82],98);
      dieIn(ctx,sprites,value,itemWells[x?1:0]);
    }
  }
}

const descriptionBoxes = {
  entity:[1610,3057,4223,5889], superentity:[458,4329,4223,5889],
  fortress:[461,4329,4223,5889], superfortress:[1611,4321,4223,5889],
  item:[457,3659,4223,5889], consumable:[457,3196,4223,5889],
};

function drawText(ctx, card, sprites, paragraph) {
  ctx.font = '168px GoosklerfCard, sans-serif';
  ctx.letterSpacing = '16.8px';
  const shortTitle = ctx.measureText(card.name.toUpperCase()).width <= 3220;
  fitText(ctx,card.name,[518,502,3220,321],{size:shortTitle ? 300 : 166,single:shortTitle,center:true,tracking:.10});
  const [x,y,right,bottom] = descriptionBoxes[card.template];
  let top = y+64;
  if (card.special) {
    ctx.drawImage(sprites.special,x,y);
    fitText(ctx,card.specialName,[x+1090,y+17,right-x-1140,185],{size:197,single:true,center:true});
    top = y+285;
  }
  drawParagraph(ctx,paragraph,[x+79,top,right-x-150,bottom-top-55],sprites);
}

const starWidth = 284, starHeight = 265, starSpacing = 265;
const firstStar = card => 4153-starWidth-starSpacing*(card.stars-1);
const decorOrigins = {vine:[3869,2994],faces:[3882,3002],shapes:[3882,3006]};

function drawStars(ctx,sheet,card) {
  const left=firstStar(card);
  for(const [i,index] of starIndices(card.id,card.stars,15).entries()) {
    // The atlas has extra horizontal padding around the outward stroke.
    // Retain the original 600 px registration and scale for the gold artwork.
    const cellWidth=sheet.width/5, cellHeight=sheet.height/3, width=starWidth*cellWidth/600;
    ctx.drawImage(sheet,index%5*cellWidth,Math.floor(index/5)*cellHeight,cellWidth,cellHeight,
      left+i*starSpacing+(starWidth-width)/2,1093-starHeight/2,width,starHeight);
  }
}

export function templateArtColor(input) {
  return artColors[input.template || resolveCard(input).template];
}

export function createArtPainter(input,artwork=null,{width=1000}={}) {
  const w=Math.max(1,Math.round(width)),h=Math.max(1,Math.round(w*artBox.h/artBox.w));
  const plates=createFieldPlates(artwork,w,h);
  return {
    width:w,height:h,
    center:(placement,fit)=>centerSubject(artwork,firstStar(input),placement,fit),
    draw(ctx,card=input,backgroundImage=null,layer='composite') {
      const resolved=card.template && Number.isInteger(card.stars) ? card : resolveCard(card);
      plates.draw(ctx,resolved,resolved.backgroundColor || templateArtColor(resolved),
        firstStar(resolved),backgroundImage,layer);
    },
    dispose:plates.dispose,
  };
}

export function renderArtField(input,artwork=null,{width=1000,backgroundImage=null,layer='composite'}={}) {
  const card=resolveCard(input),painter=createArtPainter(card,artwork,{width});
  const canvas=surface(painter.width,painter.height);
  try {painter.draw(canvas.getContext('2d'),card,backgroundImage,layer);}
  finally {painter.dispose();}
  return canvas;
}

// Preview and print use the same registration and typography. Only the frame's
// decode size changes, to keep phones from decoding an entire print master.
export async function renderCard(input, artwork = null, {width = CARD_WIDTH,backgroundImage=null} = {}) {
  const card=resolveCard(input);
  if (!Object.hasOwn(artColors,card.template)) throw Error('Choose a supported Goosklerf template.');
  if (!Number.isFinite(width) || width < 1 || width > CARD_WIDTH) throw Error('Invalid card render width.');
  const native = width > previewWidth;
  const frame = card.template + (native ? '' : '-preview');
  if (native && lastPrintFrame !== frame) {
    images.delete(lastPrintFrame);
    lastPrintFrame = frame;
  }
  const slots = {entity:1,superentity:2,fortress:2,superfortress:3}[card.template] || 0;
  const dice = hpDice(card.hp,slots);
  const paragraph=parseParagraph(card.description,{fortress:card.type==='fortress'});
  const names = new Set([frame,'stars',...paragraph.icons,...dice.map(n => 'hp-' + n)]);
  for (const field of card.type === 'entity' ? ['attack'] : ['fortress','item'].includes(card.type) ? ['attackBuff','hpBuff'] : []) {
    names.add('stat-' + Math.abs(card[field]));
  }
  if (card.special) names.add('special');
  if (card.template==='entity' || card.template==='superfortress') names.add('stat-face');
  if (card.template==='superfortress') names.add('decor-'+card.sideDecoration);
  if (card.type==='item' || card.type==='fortress') {
    for(const [modifier,selection] of [[card.hpBuff,card.hpNoBuff],[card.attackBuff,card.attackNoBuff]]) {
      const variant=buffArt(selection,card.type);
      if(!modifier && variant!=='none' && variant!=='template') {
        names.add('no-buff-'+variant);
        if(card.type==='item') names.add('stat-cross');
      }
    }
  }
  const loaded = await Promise.all([font(), ...Array.from(names, async name => [name,await loadImage(name)])]);
  const sprites = Object.fromEntries(loaded.slice(1));
  const canvas = surface(width, width*CARD_HEIGHT/CARD_WIDTH);
  const ctx = canvas.getContext('2d',{alpha:false});
  if (!ctx) throw Error('This browser could not allocate the card canvas.');
  const scale = canvas.width/CARD_WIDTH;
  ctx.scale(scale,canvas.height/CARD_HEIGHT);
  ctx.imageSmoothingQuality = 'high';
  drawBorder(ctx,card,CARD_WIDTH,CARD_HEIGHT);
  // Register the whole interior together. The original ink edges remain intact
  // while the extra color at the trim is about 25–36 master pixels per side.
  const inset = 0.013;
  ctx.translate(CARD_WIDTH*inset/2, CARD_HEIGHT*inset/2);
  ctx.scale(1-inset,1-inset);
  const painter=createArtPainter(card,artwork,{width:artBox.w*scale*(1-inset)});
  ctx.save();
  ctx.translate(artBox.x,artBox.y);ctx.scale(artBox.w/painter.width,artBox.h/painter.height);
  try {painter.draw(ctx,card,backgroundImage);}
  finally {ctx.restore();painter.dispose();}
  ctx.drawImage(sprites[frame],0,0,CARD_WIDTH,CARD_HEIGHT);
  if(card.template==='superfortress') ctx.drawImage(sprites['decor-'+card.sideDecoration],...decorOrigins[card.sideDecoration]);
  renderStats(ctx,sprites,card,dice);
  drawText(ctx,card,sprites,paragraph);
  drawStars(ctx,sprites.stars,card);
  return canvas;
}
