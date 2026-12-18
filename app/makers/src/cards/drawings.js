import { wholePage } from "./drawing-regions.js";
import { detectInImage, openScan, releaseImage } from "./drawing-source.js";
import { drawInk } from "./drawing-ink.js";
export { editDrawing, editSource } from "./drawing-editor.js";

export async function detectDrawings(blob,{signal,onPage,onIssue,onRegion}={}) {
  signal?.throwIfAborted();
  const scan=await openScan(blob), regions=[];
  for (let page=0;page<scan.count;page++) {
    if(page)await new Promise(resolve=>setTimeout(resolve,0));
    signal?.throwIfAborted();
    onPage?.(page,scan.count);
    let image;
    try {
      image=await scan.read(page);
      signal?.throwIfAborted();
      const found=detectInImage(image);
      if(!found.length)onIssue?.('Sheet '+(page+1)+' needs a manual crop. Open Edit source.');
      for (const r of found.length?found:[wholePage]) {
        const region=page?{...r,page}:{...r};
        regions.push(region);
        onRegion?.(region,image);
      }
    } catch(error) {
      if(!onIssue || scan.count===1 || signal?.aborted || error.name==='AbortError')throw error;
      onIssue('Sheet '+(page+1)+' could not be read. '+error.message);
    } finally {
      if(image)releaseImage(image);
    }
  }
  return regions;
}

export async function renderDrawing(blob,region=wholePage,edits={},options={}) {
  const image=await (await openScan(blob)).read(region.page ?? 0);
  try {
    return drawInk(image,region,edits,options);
  } finally {
    releaseImage(image);
  }
}
