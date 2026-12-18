import {grayPixels} from '../comic/imaging.mjs';

// Match the native detector's local paper threshold on a bounded analysis
// image. Fine pencil borders can be lighter than the shadow on the other
// side of the sheet. This mask is never used to render the artwork.
export function frameInk(raster) {
  const {width:w,height:h}=raster,gray=grayPixels(raster);
  const stride=w+1,sum=new Uint32Array(stride*(h+1)),ink=new Uint8Array(gray.length);
  const radius=Math.max(5,Math.round(Math.max(w,h)*.012));
  for(let y=0;y<h;y++){
    let row=0;
    for(let x=0;x<w;x++){
      row+=gray[y*w+x];
      sum[(y+1)*stride+x+1]=sum[y*stride+x+1]+row;
    }
  }
  for(let y=0;y<h;y++){
    const top=Math.max(0,y-radius),bottom=Math.min(h,y+radius+1);
    for(let x=0;x<w;x++){
      const left=Math.max(0,x-radius),right=Math.min(w,x+radius+1);
      const total=sum[bottom*stride+right]-sum[bottom*stride+left]
        -sum[top*stride+right]+sum[top*stride+left];
      const i=y*w+x;
      ink[i]=gray[i]<85 || gray[i]+12<total/((bottom-top)*(right-left))?1:0;
    }
  }
  return ink;
}
