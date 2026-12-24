import test from 'node:test';
import assert from 'node:assert/strict';
import {comicInk} from '../app/makers/src/book/sources.js';
import {preparePrintSurface} from '../app/makers/src/book/print-surface.js';
import {processPrintInk} from '../app/makers/src/book/print-ink.js';

const paper = [247,226,186,255];
const blue = [25,50,190,255];
const black = [0,0,0,255];
const white = [255,255,255,255];

function scan() {
  const width=120,height=96,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
    const grid=x%20===0 || y%20===0;
    const stroke=x===52 && y>=20 && y<=74;
    const pixel=stroke ? blue : grid ? [241,222,180,255] : paper;
    data.set(pixel,4*(y*width+x));
  }
  return {width,height,data};
}

function pixel({data,width},x,y) {
  return Array.from(data.subarray(4*(y*width+x),4*(y*width+x+1)));
}

// Supply just the native-size canvas interface used before PDF embedding.
function print(finish,processInk) {
  const source=scan(),settings={processInk};
  const ink=comicInk({finish},settings);
  let output=source;
  const art={width:source.width,height:source.height,getContext:()=>({
    getImageData:()=>structuredClone(source),
    putImageData:raster=>{output=raster;},
  })};
  preparePrintSurface(art,{ink,settings,paddingRatio:0,maxSide:Infinity});
  return output;
}

test('book ink removes yellow stock and faint ruling while preserving fine colored strokes',()=>{
  for(const raster of [print('book',true),print(undefined,undefined),print('ink',false)]) {
    assert.deepEqual(pixel(raster,10,10),white);
    assert.deepEqual(pixel(raster,20,20),white);
    assert.deepEqual(pixel(raster,52,40),black);
    for(let i=0;i<raster.data.length;i+=4) {
      const data=raster.data;
      assert.ok(data[i]===data[i+1] && data[i]===data[i+2] && data[i+3]===255);
    }
  }
});

test('original comic colors survive both the source override and a disabled book setting',()=>{
  for(const raster of [print('original',true),print('book',false)]) {
    assert.deepEqual(raster.data,scan().data);
  }
});

test('the drawing pass leaves transparent paper ready for colored paint',()=>{
  const raster=processPrintInk(scan(),{transparentPaper:true});
  assert.deepEqual(pixel(raster,10,10),[0,0,0,0]);
  assert.deepEqual(pixel(raster,52,40),black);
});
