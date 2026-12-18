import {comicInk,measureBookPanel} from './sources.js';
import {automaticFramePlan,isAutoFrame} from './frame-plan.js';
import {paginate} from './layout.js';

// Measurements live only for this editor session. A replaced source, a new
// crop, rotation or ink treatment invalidates its own sample.
export function createFrameMeter() {
  let samples=new WeakMap();
  function plan(items,settings,order,blobs,essays=[]) {
    function read(item,panelIndex) {
      const entry=samples.get(item.panels[panelIndex]);
      if(entry && entry.blob===blobs.get(item.fileId) && entry.angle===item.angle &&
        entry.ink===comicInk(item,settings))return entry.widths;
    }
    const result=automaticFramePlan(items,settings,order,read,essays);
    if(!isAutoFrame(settings))return result;
    const pending=result.missing.length;
    if(pending) {
      result.reconnect=result.missing.some(({item})=>!blobs.has(item.fileId));
      // Never use a partial sample or a provisional target on a proof.
      if(result.target!==null)result.pages=paginate(items,{...settings,frameTarget:null},order,essays);
      result.target=null;
      result.message=result.reconnect?'Reconnect the scans to measure frames.':'Run processing to finish measuring.';
    } else if(!result.count)result.message='No complete frames found. Borders unchanged.';
    else result.message=result.target.toFixed(2)+' pt · '+result.count+' framed panel'+(result.count===1?'':'s');
    return result;
  }
  async function measure(missing,settings,sourceFor,signal,onProgress) {
    for(const [i,{item,panelIndex}] of missing.entries()) {
      signal.throwIfAborted();
      onProgress(i,missing.length,'Measuring frame '+(i+1)+' of '+missing.length+' · '+item.name);
      await new Promise(resolve=>setTimeout(resolve,0));
      signal.throwIfAborted();
      const blob=sourceFor(item);
      const widths=await measureBookPanel(blob,item,panelIndex,settings);
      samples.set(item.panels[panelIndex],{blob,angle:item.angle,ink:comicInk(item,settings),widths});
    }
    signal.throwIfAborted();
  }
  return {plan,measure,reset(){samples=new WeakMap();}};
}
