// The published cards retain the numeral, then print the small dice in round
// brackets. Stat emblems sit alongside their words. The editable copy stays plain.
import {fitText} from './render-text.js';

const statWord = /(?<![\p{L}_])(HP|ATTACK|ATK|SPECIAL)\b/giu;
const placeholder = /^[ \t]*\([ \t]*\)/;
const modifiers = '(?:(?:ADDITIONAL|EXTRA|BONUS|BASE|MORE|LESS|MAXIMUM|MAX|POINTS?|OF|TO|THE|ITS|YOUR|ENTITY|FORTRESS|ENEMY|ALLIED|PERMANENT|TEMPORARY)[ \\t]+){0,5}';
const nextStat = new RegExp('^[ \\t]*'+modifiers+'(HP|ATTACK|ATK)\\b','i');
const precedingStat = /\b(HP|ATTACK|ATK)\s*(?:(?:BONUS|BUFF|STAT|SCORE|IS|BY|TO|OF|AT|EQUALS?)\s*){0,3}$/i;
const roll = /\bROLL(?:S|ED|ING)?\s+(?:(?:AN?|EXACTLY|AT LEAST|AT MOST)\s+)?$/i;
const splitDice = value => {
  const result=[];
  while (value>0) {const die=Math.min(value,6);result.push('inline-die-'+die);value-=die;}
  return result;
};

function hpMarks(before,after,fortress) {
  const explicit=/\b(FORTRESS|BASE|ENTIT(?:Y|IES))(?:['’]S|S['’])?\s*$/i.exec(before) ||
    /^\s+OF\s+(?:(?:THE|AN?|THIS|THAT|YOUR|ENEMY)\s+){0,3}(FORTRESS|BASE|ENTITY)\b/i.exec(after);
  const clause=before.split(/[.!?;]/).at(-1);
  const either=/\b(?:ENTIT(?:Y|IES)\s+(?:AND|OR)\s+(?:AN?\s+)?FORTRESS(?:ES)?|FORTRESS(?:ES)?\s+(?:AND|OR)\s+(?:AN?\s+)?ENTIT(?:Y|IES)|ENEMY TARGET)\b/i;
  if (either.test(clause) || /\bON HIT\b/i.test(clause) && /^\s+OF DAMAGE\b/i.test(after)) {
    return ['inline-fortress-hp','inline-hp'];
  }
  // Later sentences on cards such as Brick Parts refer back to “fortress HP”.
  const earlier=Array.from(before.matchAll(/\b(FORTRESS|BASE|ENTITY)\s+HP\b/gi)).at(-1);
  const target=explicit?.[1] || earlier?.[1];
  return [(target ? /^(fortress|base)$/i.test(target) : fortress) ? 'inline-fortress-hp' : 'inline-hp'];
}

function blockWords(text,fortress,icons) {
  const marks=new Map(), statNumbers=new Set();
  for (const m of text.matchAll(/[+\-−±]?[ \t]*\d+(?:\.\d+)?/g)) {
    // The initial whitespace is only part of the modifier when a sign precedes it.
    const token=m[0].trimStart(),start=m.index+m[0].length-token.length;
    let end=m.index+m[0].length;
    // Appendix Apparatus specifies “3+ HP”. Keep that order in print.
    const trailingSign=/^[+−-](?=[ \t]*(?:HP|ATTACK|ATK|\(\s*\)))/i.test(text.slice(end));
    if(trailingSign) end++;
    const before=text.slice(0,start),after=text.slice(end),signed=trailingSign || /^[+\-−±]/.test(token);
    if (/[\p{L}\p{N}_.]$/u.test(before) || /^\.\d|^%/.test(after)) continue;
    const value=Number(token.replace(/^[+\-−±]\s*/,''));if (!Number.isInteger(value)||value<1||value>18) continue;
    const slot=placeholder.exec(after)?.[0] || '', rest=after.slice(slot.length);
    const following=nextStat.exec(rest),prior=precedingStat.exec(before);
    if(!slot && following && /^\s+(?:dice|die)\b/i.test(rest.slice(following[0].length))) continue;
    const math=/[=×*/]\s*$/.test(before) || /^\s*[=×*/]/.test(rest);
    if (!slot && (math || !following && !prior && !roll.test(before) &&
        !(signed && /\b(?:HP|ATTACK|ATK)\b[^.!?;]{0,80}$/i.test(before)))) continue;
    const dice=splitDice(value);dice.forEach(name=>icons.add(name));
    marks.set(end,{kind:'dice',icons:dice,skip:slot.length});
    if(following)statNumbers.add(end+slot.length+following.index+following[0].length);
    if(prior)statNumbers.add(prior.index+prior[1].length);
  }
  for (const m of text.matchAll(statWord)) {
    const word=m[1].toUpperCase(),end=m.index+m[0].length,after=text.slice(end),before=text.slice(0,m.index);
    let names;
    if (word==='SPECIAL') names=['inline-special'];
    else if (word==='HP') names=hpMarks(before,after,fortress);
    else if (word==='ATK' || statNumbers.has(end) ||
      /^\s+(?:BUFF|STAT|SCORE|BONUS|MODIFIER|VALUE|DIE|POWER)\b/i.test(after) ||
      /^\s*(?:\/|&|AND|OR)\s*HP\b/i.test(after) ||
      /(?:['’]S|\bHP\s*(?:\/|AND|OR)|\b(?:BOOST|GAIN|REDUCE|ADD|SUBTRACT|LOSE|INCREASE|DECREASE))\s*$/i.test(before))
      names=['inline-attack'];
    if(names) {
      names.forEach(name=>icons.add(name));
      marks.set(end,{kind:'stat',icons:names,skip:placeholder.exec(after)?.[0].length || 0});
    }
  }
  const words=[];
  let word=[];
  function literal(value) {
    for(const piece of value.split(/(\s+)/)) {
      if(!piece)continue;
      if(/^\s/.test(piece)){if(word.length)words.push(word);word=[];}
      else word.push({text:piece.toUpperCase()});
    }
  }
  let cursor=0;
  for (const [end,mark] of [...marks].sort((a,b)=>a[0]-b[0])) {
    literal(text.slice(cursor,end));
    if(mark.kind==='dice')word.push({text:' ('});
    for(const icon of mark.icons)word.push({icon});
    if(mark.kind==='dice')word.push({text:')'});
    cursor=end+mark.skip;
  }
  literal(text.slice(cursor));if(word.length)words.push(word);
  return words;
}

export function parseParagraph(value,{fortress=false}={}) {
  const text=String(value ?? '').trim(), icons=new Set();
  const blocks=text.split(/\r\n?|\n/).map(block=>blockWords(block,fortress,icons));
  return {text,blocks,icons:[...icons]};
}

function typeset(ctx,paragraph,sprites,px,width,height) {
  ctx.font=px+'px GoosklerfCard, sans-serif';ctx.letterSpacing=(px*.085)+'px';
  const metric=ctx.measureText('ÁGJ'), cap=ctx.measureText('H').actualBoundingBoxAscent || px*.7;
  const baseUp=metric.actualBoundingBoxAscent || cap,baseDown=metric.actualBoundingBoxDescent || px*.08;
  const space=ctx.measureText(' ').width;
  const rows=[];let y=0;
  function shape(run) {
    if(!run.icon)return {...run,width:ctx.measureText(run.text).width,up:baseUp,down:baseDown};
    const sprite=sprites[run.icon],die=run.icon.startsWith('inline-die-');
    const h=cap*(die?1.45:1.29),w=h*sprite.width/sprite.height;
    const gap=cap*(die?.065:.30);
    return {...run,width:w+gap+(die?cap*.065:0),offset:gap,w,h,up:(cap+h)/2,down:(h-cap)/2};
  }
  for (const block of paragraph.blocks) {
    let row=[],used=0,up=baseUp,down=baseDown;
    function endRow() {
      rows.push({runs:row,baseline:y+up,up,down});
      y+=up+down+Math.max(px*.05,px*.91-up-down);
      row=[];used=0;up=baseUp;down=baseDown;
    }
    for(const word of block) {
      const runs=word.map(shape),total=runs.reduce((n,r)=>n+r.width,0);
      if(total>width) return null;
      if(row.length && used+space+total>width)endRow();
      if(row.length)used+=space;
      for(const r of runs) {
        row.push({...r,x:used});used+=r.width;up=Math.max(up,r.up);down=Math.max(down,r.down);
      }
    }
    endRow();
    if(rows.at(-1).baseline+rows.at(-1).down>height)return null;
  }
  return rows;
}

export function drawParagraph(ctx,paragraph,box,sprites) {
  if(!paragraph.text)return [];
  if(!paragraph.icons.length) {fitText(ctx,paragraph.text,box,{size:282,tracking:.085});return [];}
  const [x,y,w,h]=box;ctx.save();
  try {
    ctx.textBaseline='alphabetic';ctx.textAlign='left';
    let low=1,high=282,rows=null,chosen=0;
    while(low<=high){
      const size=(low+high)>>>1,result=typeset(ctx,paragraph,sprites,size,w,h);
      if(result){rows=result;chosen=size;low=size+1;}else high=size-1;
    }
    if(!rows)throw Error('The description is too long to print in this card.');
    ctx.font=chosen+'px GoosklerfCard, sans-serif';ctx.letterSpacing=(chosen*.085)+'px';
    ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();ctx.fillStyle='#171515';
    for(const row of rows) for(const run of row.runs) {
      const left=x+run.x,baseline=y+row.baseline;
      if(run.icon)ctx.drawImage(sprites[run.icon],left+run.offset,baseline-run.up,run.w,run.h);
      else ctx.fillText(run.text,left,baseline);
    }
    return rows;
  } finally {ctx.restore();}
}
