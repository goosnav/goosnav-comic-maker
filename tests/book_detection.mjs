import test from 'node:test';
import assert from 'node:assert/strict';
import {bookDrawingRegions} from '../app/makers/src/book/drawing-groups.js';
import {paginate} from '../app/makers/src/book/layout.js';
import {shuffleArt} from '../app/makers/src/book/shuffle.js';
import {sourceRect} from '../app/makers/src/cards/drawing-regions.js';

function sheet(width=1100,height=850) {
  const data = new Uint8ClampedArray(width*height*4).fill(255);
  function ink(x,y,w,h) {
    for (let row=y; row<y+h; row++) for (let col=x; col<x+w; col++) {
      const offset = 4*(row*width+col);
      data.fill(0,offset,offset+3);
    }
  }
  function frame(x,y,size) {
    ink(x,y,size,3);
    ink(x,y+size-3,size,3);
    ink(x,y,3,size);
    ink(x+size-3,y,3,size);
    ink(x+40,y+65,35,60);
  }
  return {raster:{width,height,data},ink,frame};
}

for (const gap of [-3,4,12]) {
  test('six independent drawings in reading order with '+(gap<0?'shared borders':gap+'px gutters'),()=>{
    const {raster,ink,frame} = sheet();
    const origins = Array.from({length:6},(_,i)=>[75+(i%3)*(300+gap),120+Math.floor(i/3)*(300+gap)]);
    for (const [x,y] of origins) frame(x,y,300);
    // A broken scanner streak with a few specks hanging off it.
    for (let x=100; x<540; x+=6) ink(x,24,2,1);
    ink(125,32,1,1);
    ink(175,39,1,1);
    const found = bookDrawingRegions(raster);
    assert.equal(found.length,6);
    found.forEach((region,i)=>{
      const box = sourceRect(region,raster.width,raster.height);
      const [x,y] = origins[i];
      assert.ok(box.x<=x && box.x+box.w>=x+300);
      assert.ok(box.y<=y && box.y+box.h>=y+300);
      assert.ok(box.w<330 && box.h<330);
    });
    const items = found.map((crop,i)=>({kind:'drawing',id:'drawing-'+i,width:1100,height:850,crop}));
    const settings = {width:9,height:6,titlePage:false,creditsPage:false};
    const pages = paginate(items,settings);
    const next = shuffleArt(items,settings,pages,()=>.4);
    const ids = list => list.flatMap(p=>p.placements?.map(a=>a.itemId) || []);
    const before = ids(pages), after = ids(paginate(next.items,settings,next.order));
    assert.notDeepEqual(after,before);
    assert.deepEqual(after.slice().sort(),items.map(i=>i.id));
  });
}

test('loose art and its lettering survive alongside close frames',()=>{
  const {raster,frame,ink} = sheet();
  frame(100,120,300);
  frame(404,120,300);
  ink(820,250,130,180);
  for (let x=820; x<950; x+=19) ink(x,210,10,20);
  const regions = bookDrawingRegions(raster);
  assert.equal(regions.length,3);
  const loose = sourceRect(regions[2],raster.width,raster.height);
  assert.ok(loose.x>704 && loose.y<=210 && loose.y+loose.h>=430);
});

test('small accents above a drawing stay with it at different sampling strengths',()=>{
  for (const thickness of [1,3]) {
    const {raster,ink} = sheet(850,1100);
    ink(180,650,175,250);
    // A nearby figure overlaps the tips of the steam only in its bounding box.
    ink(255,450,250,20);
    ink(480,460,25,155);
    for (const x of [235,246,266,277]) ink(x,600,thickness,30+(x%2)*10);
    ink(650,600,2,30); // Isolated faint mark, below the normal ink minimum.
    const regions = bookDrawingRegions(raster);
    assert.equal(regions.length,2);
    const mug = regions.find(r=>r.y>.5);
    const crop = sourceRect(mug,raster.width,raster.height);
    assert.ok(crop.y<=600 && crop.y+crop.h>=900);
    assert.ok(regions.find(r=>r!==mug).exclude?.length);
  }
});

test('a partially recognized grid keeps the unframed part of the drawing',()=>{
  const {raster,frame,ink} = sheet();
  frame(100,120,300);
  frame(404,120,300);
  // A third unframed figure close enough for the grid to join it.
  ink(708,125,35,290);
  const regions = bookDrawingRegions(raster);
  assert.ok(regions.some(region=>{
    const crop = sourceRect(region,raster.width,raster.height);
    return crop.x<=708 && crop.x+crop.w>=743;
  }));
});

test('scanner streaks do not become drawings on either axis, including empty sheets',()=>{
  const {raster,ink} = sheet(850,1100);
  assert.deepEqual(bookDrawingRegions(raster),[]);
  for (let x=0; x<680; x++) ink(x,1084+Math.floor(x/210),1,2);
  ink(2,50,2,825);
  assert.deepEqual(bookDrawingRegions(raster),[]);
  // Keep a wide, thin drawing with real vertical detail.
  ink(100,450,600,3);
  for (let x=100; x<700; x+=16) ink(x,450,3,30);
  const regions = bookDrawingRegions(raster);
  assert.equal(regions.length,1);
  assert.ok(regions[0].y>.35 && regions[0].y+regions[0].h<.5);
});
