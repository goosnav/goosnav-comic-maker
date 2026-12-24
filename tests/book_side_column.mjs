import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyseStraightSheet, measureSelectedEdges} from '../app/makers/src/book/source-analysis.js';

function sheet({columns=3,divider=2,margin=0,caption=false}={}) {
  const size=170,width=columns*size+24,height=2*size+24+margin;
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  function line(x,y,w,h,value=0) {
    for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++) {
      const i=4*(width*row+col);
      data.fill(value,i,i+3);
    }
  }
  for(let c=0;c<=columns;c++)line(10+c*size,10,3,2*size+3);
  for(let r=0;r<=2;r++)line(10,10+r*size,(r===1?divider:columns)*size+3,3);
  for(let c=0;c<columns;c++)for(let r=0;r<2;r++)line(60+c*size,80+r*size,18,12);
  if(margin) {
    line(10,10+size*2,3,margin+3);
    line(10+columns*size,10+size*2,3,margin+3);
    line(10,10+size*2+margin,columns*size+3,3,155);
    if(caption)line(160,20+size*2,36,6);
  }
  return {width,height,data};
}

for(const margin of [0,50])test('keeps a right-hand notes column separate from four frames, margin '+margin,()=>{
  const raster=sheet({margin});
  const {panels,warning,detection}=analyseStraightSheet(raster);
  assert.equal(detection,'review');
  assert.match(warning,/Panel 5/);
  assert.equal(panels.length,5);
  const measured=measureSelectedEdges(raster,panels);
  for(let i=0;i<4;i++) {
    const p=measured[i];
    assert.ok(p.edges && !p.sideColumn);
    assert.ok(Math.abs(p.x*raster.width-(10+(i%2)*170))<6);
    assert.ok(Math.abs(p.y*raster.height-(10+Math.floor(i/2)*170))<6);
  }
  const notes=measured[4];
  assert.equal(notes.sideColumn,true);
  assert.ok(notes.x*raster.width<=350 && (notes.x+notes.w)*raster.width>=523);
  assert.ok(notes.y*raster.height<=10 && (notes.y+notes.h)*raster.height>=353);
  if(margin)assert.ok((notes.y+notes.h)*raster.height<370);
});

test('preserves complete six-panel grids, single frames and ink outside the grid',()=>{
  const full=analyseStraightSheet(sheet({divider:3}));
  assert.equal(full.panels.length,6);
  for(const sample of [sheet({divider:0}),sheet({margin:50,caption:true})]) {
    const {panels,crop}=analyseStraightSheet(sample);
    assert.equal(panels.length,1);
    assert.ok(!panels[0].sideColumn);
    assert.ok((crop.y+crop.h)*sample.height>sample.height-16);
  }
});
