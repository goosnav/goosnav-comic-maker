/**
 * PURPOSE    Adapt artwork files at the browser boundary.
 * KIND       SHELL
 * CONTRACT   File → data URL; URL → decoded image; Blob → user download.
 *            RAISES Error on unreadable, oversized or undecodable images.
 * GUARANTEES No upload. Download names cannot select local filesystem paths.
 * TUNING     MAX_BYTES=96MiB, decode limit=16 megapixels.
 * DECISIONS  D1: data URLs make portable local projects self-contained.
 *            Alternative: object URLs. Revisit if: streaming becomes necessary for large projects.
 * LIMITS     Supported codecs depend on the browser; source metadata is not preserved by Canvas.
 * TESTBENCH  tests/studio.browser.mjs -- run with: node --test tests/studio.browser.mjs
 */
export function readFile(file) {
  if (file.size > 96 * 1024 * 1024)
    return Promise.reject(Error("Choose a file smaller than 96 MB."));
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(Error("Could not read this file."));
    r.readAsDataURL(file);
  });
}
export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      if (img.width * img.height > 16777216)
        reject(Error("Image exceeds the 16 megapixel canvas limit."));
      else resolve(img);
    };
    img.onerror = () =>
      reject(Error("The image could not be decoded. Try PNG, JPEG or WebP."));
    img.src = url;
  });
}
export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name.replace(/[\\/:*?"<>|]/g, "_");
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
