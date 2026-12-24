// Editable source stays in the project. Line positions are a disposable print plan.
const defaults = Object.freeze({
  font:'liberation-serif', size:11, leading:15, paragraphSpace:6, indent:0,
  align:'left', startSide:'any',
});
const margins = ['marginInner','marginOuter','marginTop','marginBottom'];
const folioPad = .25;
const epsilon = 1e-7;
export const essayGroupId = id => 'essay/'+encodeURIComponent(id);

export function essayStyle(style={}) {
  if (!style || typeof style!=='object' || Array.isArray(style)) throw Error('Invalid essay style.');
  const s={...defaults,...style};
  if (!['liberation-serif','goosnav-serif','goosnav-sans','goosnav-sans-bold'].includes(s.font)) throw Error('Choose a bundled essay typeface.');
  if (!['left','center','right'].includes(s.align)) throw Error('Choose left, center or right alignment.');
  if (!['any','left','right'].includes(s.startSide)) throw Error('Choose the next, left or right starting page.');
  for (const [key,min,max] of [['size',6,72],['leading',6,144],['indent',0,144],['paragraphSpace',0,144]]) {
    if (!Number.isFinite(s[key]) || s[key]<min || s[key]>max) throw Error('Invalid essay '+key+' (use '+min+'–'+max+' pt).');
  }
  if (s.leading<s.size) throw Error('Line spacing must be at least the essay type size.');
  if (s.font==='liberation-serif' && s.leading+epsilon<s.size*1.08)
    throw Error('Allow at least '+(Math.ceil(s.size*1.08*100)/100)+' pt of leading for Liberation Serif accents and descenders.');
  for (const key of margins) {
    if (s[key]!=null && (!Number.isFinite(s[key]) || s[key]<0 || s[key]>12)) throw Error('Essay margins must be between 0 and 12 inches.');
  }
  return s;
}

export function validateEssay(essay) {
  if (!essay || typeof essay.id!=='string' || !essay.id || !['title','author','body'].every(k=>typeof essay[k]==='string'))
    throw Error('An essay needs an ID, title, author and editable text.');
  essayStyle(essay.style);
  return essay;
}

function blocksFor(essay) {
  const blocks=[];
  if (essay.title.trim()) blocks.push({role:'title',text:essay.title.trim()});
  if (essay.author.trim()) blocks.push({role:'author',text:essay.author.trim()});
  // Blank-line-separated paragraphs also accept the single returns typical of
  // text pasted from a word processor. Keep literal source in the manifest.
  const sections=essay.body.replace(/\r\n?/g,'\n').split('\f');
  for (const [i,section] of sections.entries()) {
    if (i) blocks.push({role:'break'});
    for (const raw of section.split(/[\n\u2029]/u)) {
      const paragraph=raw.trim();
      if (!paragraph) continue;
      let body;
      for (const part of paragraph.split('\u2028')) {
        const line=part.trim();
        const heading=line.match(/^#{1,2}\s+(.+)$/);
        if (heading) {
          blocks.push({role:'heading',text:heading[1]});
          body=null;
        } else if (body) {
          body.text+='\u2028'+line;
        } else if (line) {
          body={role:'body',text:line};
          blocks.push(body);
        }
      }
    }
  }
  return blocks;
}

function wrap(text,font,size,measure,width,indent,fail) {
  const lines=[];
  const space=measure(' ',font,size);
  let line='',advance=0;
  const room=()=>width-(lines.length?0:indent);
  function flush() {
    lines.push({text:line,width:advance,indent:lines.length?0:indent});
    line='';advance=0;
  }
  for (const word of text.normalize('NFC').split(/[^\S\u00a0]+/u)) {
    const wordWidth=measure(word,font,size);
    if (line && advance+space+wordWidth>room()+epsilon) flush();
    if (wordWidth<=room()+epsilon) {
      if (line) {line+=' ';advance+=space;}
      line+=word;advance+=wordWidth;
      continue;
    }
    // Single tokens may span several lines. Use characters of the normalized
    // text, never UTF-16 halves, and account for a first-line indent only once.
    for (const char of word) {
      const charWidth=measure(char,font,size);
      if (line && advance+charWidth>room()+epsilon) flush();
      if (charWidth>room()+epsilon) fail('A character is wider than the text area.');
      line+=char;advance+=charWidth;
    }
  }
  if (line) flush();
  return lines;
}

function typeFor(role,s) {
  if (role==='body') return {font:s.font,size:s.size,leading:s.leading,indent:s.indent};
  if (role==='author') return {font:s.font,size:s.size,leading:s.leading,indent:0};
  const size=role==='title'?Math.min(72,s.size*1.8):Math.min(72,s.size*1.24);
  return {font:'goosnav-sans-bold',size,leading:size*1.2,indent:0};
}

// Measure and paginate once in points. The two press surfaces use the resulting
// baseline and measured width in trim inches, including the mirrored gutter.
export function layoutEssay(essay,settings,firstNumber,measure) {
  validateEssay(essay);
  const s=essayStyle(essay.style);
  const bounds=Object.fromEntries(margins.map(key=>[key,s[key]??settings[key]]));
  if (settings.numbers!==false) bounds.marginBottom=Math.max(bounds.marginBottom,folioPad);
  const width=(settings.width-bounds.marginInner-bounds.marginOuter)*72;
  const height=(settings.height-bounds.marginTop-bounds.marginBottom)*72;
  function fail(reason) {
    throw Error('Essay “'+(essay.title || 'Untitled')+'”: '+reason+' Reduce type, indent or margins, or enlarge the trim.');
  }
  if (width<=s.indent || height<s.leading) fail('The margins leave too little room for text.');
  const blocks=blocksFor(essay).map(block=>{
    if (block.role==='break') return block;
    const type=typeFor(block.role,s);
    // The extremes of the bundled Liberation glyphs include a negative left
    // bearing and right overhang. Keep even an f or fraction slash inside trim.
    const inset=type.font==='liberation-serif'?.18*type.size:0;
    const lines=()=>block.text.split('\u2028').flatMap((part,i)=>{
      // A hard line break resumes the same paragraph's measure and leading.
      const indent=i===0?type.indent:0;
      return part ? wrap(part,type.font,type.size,measure,width-2*inset,indent,fail) : [{text:'',width:0,indent}];
    });
    let rows=lines();
    // Zine Maker steps a long opening title down instead of spending the
    // whole first page on it. Keep the title at least as large as body copy.
    while (block.role==='title' && rows.length*type.leading>height/3 && type.size>s.size) {
      type.size=Math.max(s.size,type.size*.9);
      type.leading=type.size*1.2;
      rows=lines();
    }
    return {...block,...type,rows,inset};
  });
  const pages=[],groupId=essayGroupId(essay.id);
  let page,top,section=0;
  function newPage() {
    const part=pages.length+1;
    page={id:groupId+'/'+part,groupId,kind:'essay',essayId:essay.id,part,section,placements:[],lines:[],essayMargins:bounds};
    pages.push(page);
    top=0;
  }
  function draw(block,row) {
    const {size,leading}=block;
    const left=(firstNumber+pages.length-1)%2?bounds.marginInner:bounds.marginOuter;
    const free=width-2*block.inset-row.indent-row.width;
    const shift=s.align==='right'?free:s.align==='center'?free/2:0;
    const x=left+(block.inset+row.indent+shift)/72;
    // Center each family's ink envelope in the requested baseline spacing.
    const [ascent,descent]=block.font==='liberation-serif'?[.86,.22]:[.8,.14];
    const y=bounds.marginTop+(top+(leading-(ascent+descent)*size)/2+ascent*size)/72;
    page.lines.push({text:row.text,role:block.role,font:block.font,size,x,y,width:row.width/72});
    top+=leading;
  }
  newPage();
  for (let i=0;i<blocks.length;) {
    if (blocks[i].role==='break') {section++;newPage();i++;continue;}
    // A run of title/byline/subheads stays with at least the first two body
    // lines. An explicit break takes precedence over that keep.
    const heads=[];
    while(i<blocks.length && !['body','break'].includes(blocks[i].role)) heads.push(blocks[i++]);
    const para=blocks[i]?.role==='body'?blocks[i++]:null;
    const openingRows=Math.min(2,para?.rows.length??0);
    const headHeight=heads.reduce((sum,b)=>sum+b.rows.length*b.leading+s.paragraphSpace,0);
    const keep=headHeight+(para?openingRows*para.leading:heads.length?-s.paragraphSpace:0);
    let gap=page.lines.length?s.paragraphSpace:0;
    // A three-line paragraph cannot split 2+1. Move its heading with it.
    const minBlock=para?.rows.length===3?keep+para.leading:keep;
    if (top+gap+minBlock>height+epsilon && page.lines.length) {newPage();gap=0;}
    if (minBlock>height+epsilon) fail('A heading or paragraph cannot fit with its opening lines.');
    top+=gap;
    for (const head of heads) {
      for (const row of head.rows) draw(head,row);
      top+=s.paragraphSpace;
    }
    if (!para) continue;
    let offset=0;
    while (offset<para.rows.length) {
      const left=para.rows.length-offset;
      const capacity=Math.floor((height-top+epsilon)/para.leading);
      let n=Math.min(left,capacity);
      if (n===left-1) n--; // Leave at least two lines on the next page.
      if (n<left && n<2) {
        if (!page.lines.length) fail('A paragraph cannot fit without an isolated line.');
        newPage();continue;
      }
      for (const row of para.rows.slice(offset,offset+n)) draw(para,row);
      offset+=n;
      if (offset<para.rows.length) newPage();
    }
  }
  return pages;
}
