import assert from 'node:assert/strict';
import test from 'node:test';
import {paginate} from '../app/makers/src/book/layout.js';
import {newBook,packBook,unpackBook,validateBook} from '../app/makers/src/book/project.js';
import {removeFromBook} from '../app/makers/src/book/remove.js';

function comic(id,count=1,layout='auto') {
  const crop={x:0,y:0,w:1,h:1};
  const panels=Array.from({length:count},(_,i)=>({x:i/count,y:0,w:1/count,h:1}));
  return {id,name:id,fileId:'original',kind:'comic',angle:0,layout,crop,panels,
    width:1200,height:400,rawWidth:1200,rawHeight:400,dpi:300,sourceWidthIn:4,sourceHeightIn:4/3};
}
function bookOf(...items) {
  const book=newBook();
  book.settings.titlePage=book.settings.creditsPage=false;
  book.items=items;
  book.files=[{id:'original',path:'sheet.png',size:4,type:'image/png',role:'comic'}];
  return book;
}
const layout=b=>paginate(b.items.filter(i=>!i.excluded && !i.coverOnly),b.settings,b.order,b.essays);
const ink=[{color:'#000000',points:[[.1,.1]],size:.01}];

test('removing a shared drawing leaves siblings, page paint and original scans intact',()=>{
  const book=bookOf(comic('a'),{...comic('b'),kind:'drawing',region:{x:0,y:0,w:1,h:1},panels:[]});
  const pages=layout(book);
  assert.equal(pages.length,1);
  book.pageInk[pages[0].id]=ink;
  const previous=structuredClone(book);
  const next=removeFromBook(book,pages,pages[0].id,pages[0].placements[1]);
  assert.deepEqual(book,previous);
  assert.ok(next.items[1].excluded);
  assert.deepEqual(next.pageInk,{'art/a':ink});
  assert.deepEqual(layout(next).map(p=>p.id),['art/a']);
  assert.equal(layout(removeFromBook(next,layout(next),'art/a')).length,0);
  assert.throws(()=>removeFromBook(book,pages,'missing'));
  assert.throws(()=>removeFromBook(book,pages,pages[0].id,{...pages[0].placements[1]}));
});

test('deleting a panel keeps the full strip on the cover through a project roundtrip',async()=>{
  const book=bookOf(comic('shared',3));
  book.settings.coverArtId='shared';
  const pages=layout(book),previous=structuredClone(book);
  const result=removeFromBook(book,pages,pages[0].id,pages[0].placements[1]);
  assert.deepEqual(previous,book);
  const source=new Blob(['test']);
  const {book:saved,blobs}=await unpackBook(packBook(result,new Map([['original',source]])));
  assert.equal(await blobs.get('original').text(),'test');
  assert.equal(blobs.size,1);
  const cover=saved.items.find(i=>i.id===saved.settings.coverArtId);
  assert.ok(cover.coverOnly);
  assert.deepEqual(cover.panels,previous.items[0].panels);
  assert.deepEqual(layout(saved)[0].placements.map(p=>p.crop.x),[0,2/3]);
  assert.ok(saved.items[0].panelsEdited);
});

test('one leaf of a sequence disappears in place, including after reopening',()=>{
  const book=bookOf(comic('last',1,'solo'),comic('seq',9,'four-pages'),comic('first',1,'solo'));
  book.order=['art/first','sequence/seq','art/last'];
  const pages=layout(book);
  book.pageInk['sequence/seq/3']=ink;
  const next=validateBook(removeFromBook(book,pages,'sequence/seq/2'));
  const result=layout(next);
  assert.deepEqual(result.map(p=>p.id),['art/first','sequence/seq/1','sequence/seq/2','sequence/seq/3','art/last']);
  assert.deepEqual(result.map(p=>p.number),[1,2,3,4,5]);
  assert.deepEqual(result.map(p=>p.side),['right','left','right','left','right']);
  assert.deepEqual(result.flatMap(p=>p.placements.map(q=>q.crop)),pages.filter(p=>p.number!==3).flatMap(p=>p.placements.map(q=>q.crop)));
  assert.deepEqual(next.pageInk,{'sequence/seq/2':ink});
  const changed=removeFromBook(next,result,result[1].id,result[1].placements[0]);
  assert.deepEqual(layout(changed).map(p=>p.placements.length),[1,1,2,3,1]);
  const seq=changed.items.find(i=>i.id==='seq');
  for(const counts of [[0,6],[1,2],['1',5],null]) {
    seq.pagePanelCounts=counts;
    assert.throws(()=>validateBook(changed),/page breaks/);
  }
});

test('a spread can lose its alignment blank or either half without dropping other panels',()=>{
  const book=bookOf(comic('spread',5,'spread'));
  const pages=layout(book);
  assert.deepEqual(pages.map(p=>p.kind),['blank','art','art']);
  book.pageInk[pages[2].id]=ink;
  const unpaired=removeFromBook(book,pages,pages[0].id);
  const consecutive=layout(unpaired);
  assert.deepEqual(consecutive.map(p=>p.placements.map(q=>q.crop)),pages.slice(1).map(p=>p.placements.map(q=>q.crop)));
  assert.deepEqual(unpaired.pageInk[consecutive[1].id],ink);
  for(const index of [1,2]) {
    const next=removeFromBook(book,pages,pages[index].id);
    const kept=pages[3-index];
    assert.equal(layout(next).length,1);
    assert.deepEqual(layout(next)[0].placements.map(p=>p.crop),kept.placements.map(p=>p.crop));
    assert.deepEqual(next.pageInk['art/spread'],index===1?ink:undefined);
  }
});

test('front matter and essay alignment can be removed without deleting their text',()=>{
  const book=newBook();
  book.essays=[{id:'notes',title:'Notes',author:'Me',body:'Start\f\fMiddle\fEnd',style:{startSide:'left'}}];
  const a=removeFromBook(book,layout(book),'credits');
  const b=removeFromBook(a,layout(a),'title');
  const c=removeFromBook(b,layout(b),'blank/before/essay/notes');
  assert.equal(c.essays[0].style.startSide,'any');
  assert.equal(layout(c).length,4);
  const d=removeFromBook(c,layout(c),'essay/notes/2');
  const e=removeFromBook(d,layout(d),'essay/notes/2');
  assert.equal(e.essays[0].body,'Start\fEnd');
  assert.equal(e.essays[0].title,'Notes');
  const f=removeFromBook(e,layout(e),'essay/notes/1');
  assert.deepEqual([f.essays[0].title,f.essays[0].author,f.essays[0].body],['','','End']);
  assert.equal(removeFromBook(f,layout(f),'essay/notes/1').essays.length,0);
});

test('automatic essay pagination removes only its own words and retains other source formatting',()=>{
  const book=bookOf();
  const body='## Heading\r\n'+Array.from({length:520},(_,i)=>'cafe\u0301'+i).join('  ');
  book.essays=[{id:'prose',title:'Title',author:'A',body,style:{size:16,leading:20}}];
  const pages=layout(book);
  assert.ok(pages.length>=3);
  for(const page of pages) {
    const result=removeFromBook(book,pages,page.id);
    const expected=pages.filter(p=>p!==page).flatMap(p=>p.lines.map(l=>l.text)).join(' ').replace(/\s/g,'');
    assert.equal(layout(result).flatMap(p=>p.lines.map(l=>l.text)).join(' ').replace(/\s/g,''),expected);
    if(page.part>1)assert.ok(result.essays[0].body.startsWith('## Heading\r\ncafe\u03010  cafe\u03011'));
  }
});

test('deleting an intervening essay keeps adjacent illustrated pages and their paint separate',()=>{
  const book=bookOf(comic('a'),comic('b'));
  book.essays=[{id:'brief',title:'Hello',author:'',body:'One page.'}];
  book.order=['art/b','essay/brief','art/a'];
  const pages=layout(book);
  book.pageInk['art/a']=ink;
  assert.equal(pages.length,3);
  const next=removeFromBook(book,pages,'essay/brief/1');
  assert.deepEqual(layout(next).map(p=>p.id),['art/b','art/a']);
  assert.deepEqual(next.pageInk,{'art/a':ink});
});

test('a full-height notes column sits beside its grid and can be deleted independently',()=>{
  const scan=comic('notes',5);
  Object.assign(scan,{height:800,rawHeight:800,sourceWidthIn:11,sourceHeightIn:22/3});
  scan.panels=[0,1,2,3].map(i=>({x:(i%2)/3,y:Math.floor(i/2)/2,w:1/3,h:.5}));
  scan.panels.push({x:2/3,y:0,w:1/3,h:1,sideColumn:true});
  for(const panelSpacing of ['natural','fixed','fill']) {
    const book=bookOf(scan);
    Object.assign(book.settings,{panelSpacing,normalizeFrames:true});
    const pages=layout(book);
    assert.equal(pages.length,1);
    const [a,b,c,d,column]=pages[0].placements;
    assert.equal(a.y,b.y);
    assert.equal(c.y,d.y);
    assert.ok(c.y>a.y && column.h>a.h*1.9);
    assert.ok(b.x+b.w<=column.x && d.x+d.w<=column.x);
    assert.ok(column.x+column.w<=book.settings.width-book.settings.marginOuter+1e-6);
    const next=removeFromBook(book,pages,pages[0].id,column);
    const after=layout(next);
    assert.equal(after.length,1);
    assert.deepEqual(after[0].placements.map(p=>p.crop),scan.panels.slice(0,4));
  }
});
