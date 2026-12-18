/**
 * PURPOSE Transform drawing layers into fresh canvas surfaces.
 * KIND SHELL
 * CONTRACT Validated dimensions/layers → fresh surfaces or a cleared composite target.
 * GUARANTEES Transform metadata and source pixels remain intact; scaling uses nearest neighbor.
 * TUNING No independent size policy; caller supplies bounded canvas dimensions.
 * DECISIONS D1: use fresh canvases instead of in-place transforms to preserve source layers.
 *           Alternative: transform one shared canvas. Why not: undo and layer isolation require originals.
 *           Revisit if: tiled storage makes large copies unnecessary.
 * LIMITS Caller owns memory validation.
 * TESTBENCH tests/paint.browser.mjs -- run with: node --test tests/paint.browser.mjs
 */
export function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function compositeLayers(
  layers,
  width,
  height,
  target = createCanvas(width, height),
) {
  target.width = width;
  target.height = height;
  const ctx = target.getContext("2d");
  for (const layer of layers) {
    if (!layer.visible) continue;
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(layer.canvas, 0, 0);
  }
  ctx.globalAlpha = 1;
  return target;
}

export function transformLayers(layers, width, height, kind, options = {}) {
  const rotated = kind === "rotate";
  const nextWidth = options.width ?? (rotated ? height : width);
  const nextHeight = options.height ?? (rotated ? width : height);
  const next = layers.map((layer) => {
    const canvas = createCanvas(nextWidth, nextHeight),
      ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    if (rotated) {
      ctx.translate(height, 0);
      ctx.rotate(Math.PI / 2);
    } else if (kind === "flip") {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    if (options.scale) ctx.drawImage(layer.canvas, 0, 0, nextWidth, nextHeight);
    else ctx.drawImage(layer.canvas, -(options.x ?? 0), -(options.y ?? 0));
    return { ...layer, canvas };
  });
  return { layers: next, width: nextWidth, height: nextHeight };
}
