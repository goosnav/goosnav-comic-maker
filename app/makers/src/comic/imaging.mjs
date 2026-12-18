/**
 * PURPOSE    Render a comic finish from immutable pixels.
 * KIND       CORE
 * CONTRACT   IN: Raster {width,height,data:Uint8ClampedArray} and partial ComicSettings.
 *            OUT: new opaque raster containing binary ink, flattened colors or original colors.
 *            RAISES: allocation errors propagate for oversized inputs.
 * GUARANTEES Deterministic; no I/O; never mutates supplied pixel buffers or settings.
 * TUNING     inkStrength/cleanup/crunch/paletteColors settings; local paper radius 8 analysis pixels.
 * DECISIONS  D1: chose to use local paper estimation plus thresholding. Alternative: apply one global threshold.
 *            Why not: scanned paper has uneven illumination. Revisit if: a scan regression demonstrates loss of faint lines.
 * LIMITS     Browser approximation of the Python pipeline; no ICC transform or neural coloring.
 * TESTBENCH  tests/comic-core.test.mjs -- run with: node --test tests/comic-core.test.mjs
 */

import { normalizeConfig } from "./settings.mjs";
const clamp = (v, lo, hi, fallback) =>
  Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fallback;
export function grayPixels(im) {
  const out = new Uint8Array(im.width * im.height);
  for (let i = 0; i < out.length; i++) {
    const p = i * 4,
      a = im.data[p + 3] / 255;
    out[i] = Math.round(
      (0.299 * im.data[p] + 0.587 * im.data[p + 1] + 0.114 * im.data[p + 2]) *
        a +
        255 * (1 - a),
    );
  }
  return out;
}
function otsu(gray) {
  const h = new Uint32Array(256);
  for (const v of gray) h[v]++;
  let total = 0;
  for (let i = 0; i < 256; i++) total += i * h[i];
  let count = 0,
    sum = 0,
    best = -1,
    threshold = 170;
  for (let i = 0; i < 255; i++) {
    count += h[i];
    sum += i * h[i];
    if (!count || count === gray.length) continue;
    const d = sum / count - (total - sum) / (gray.length - count),
      variance = count * (gray.length - count) * d * d;
    if (variance > best) {
      best = variance;
      threshold = i;
    }
  }
  return threshold;
}
// A bright local paper estimate removes broad scanner shading without blurring ink.
function paperEstimate(gray, width, height) {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 700)),
    w = Math.ceil(width / step),
    h = Math.ceil(height / step),
    small = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      small[y * w + x] =
        gray[
          Math.min(height - 1, y * step) * width + Math.min(width - 1, x * step)
        ];
  const radius = 8,
    horizontal = new Uint8Array(w * h),
    out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let max = 80;
      for (
        let xx = Math.max(0, x - radius);
        xx <= Math.min(w - 1, x + radius);
        xx++
      )
        max = Math.max(max, small[y * w + xx]);
      horizontal[y * w + x] = max;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let max = 80;
      for (
        let yy = Math.max(0, y - radius);
        yy <= Math.min(h - 1, y + radius);
        yy++
      )
        max = Math.max(max, horizontal[yy * w + x]);
      out[y * w + x] = max;
    }
  return { data: out, width: w, step };
}
function removeDust(mask, width, height, cutoff) {
  if (cutoff < 1) return;
  const seen = new Uint8Array(mask.length),
    queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let head = 0,
      tail = 1;
    queue[0] = start;
    seen[start] = 1;
    while (head < tail) {
      const p = queue[head++],
        x = p % width,
        y = Math.floor(p / width);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++)
        for (
          let xx = Math.max(0, x - 1);
          xx <= Math.min(width - 1, x + 1);
          xx++
        ) {
          const q = yy * width + xx;
          if (mask[q] && !seen[q]) {
            seen[q] = 1;
            queue[tail++] = q;
          }
        }
    }
    if (tail <= cutoff) for (let j = 0; j < tail; j++) mask[queue[j]] = 0;
  }
}
function makePalette(data, count) {
  const sample = [];
  const step = Math.max(1, Math.floor(data.length / 4 / 12000));
  for (let p = 0; p < data.length; p += 4 * step) {
    const a = data[p + 3] / 255;
    sample.push(
      [0, 1, 2].map((c) => Math.round(data[p + c] * a + 255 * (1 - a))),
    );
  }
  let groups = [sample];
  while (groups.length < count - 2) {
    let best = -1,
      bestSpread = -1,
      axis = 0;
    groups.forEach((g, i) => {
      if (g.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let min = 255,
          max = 0;
        for (const color of g) {
          min = Math.min(min, color[c]);
          max = Math.max(max, color[c]);
        }
        const spread = (max - min) * Math.sqrt(g.length);
        if (spread > bestSpread) {
          bestSpread = spread;
          best = i;
          axis = c;
        }
      }
    });
    if (best < 0 || bestSpread === 0) break;
    const g = groups.splice(best, 1)[0].sort((a, b) => a[axis] - b[axis]),
      mid = Math.floor(g.length / 2);
    groups.push(g.slice(0, mid), g.slice(mid));
  }
  return [
    [0, 0, 0],
    [255, 255, 255],
    ...groups
      .filter((g) => g.length)
      .map((g) =>
        [0, 1, 2].map((c) =>
          Math.round(g.reduce((a, b) => a + b[c], 0) / g.length),
        ),
      ),
  ];
}
export function cleanPixels(im, raw = {}) {
  const s = normalizeConfig(raw),
    { width, height } = im,
    data = new Uint8ClampedArray(im.data.length);
  if (s.mode === "original") {
    for (let p = 0; p < data.length; p += 4) {
      const a = im.data[p + 3] / 255;
      for (let c = 0; c < 3; c++)
        data[p + c] = im.data[p + c] * a + 255 * (1 - a);
      data[p + 3] = 255;
    }
    return { width, height, data };
  }
  if (s.mode === "color") {
    const palette = makePalette(im.data, Math.round(s.paletteColors)),
      cache = new Map();
    for (let p = 0; p < data.length; p += 4) {
      const a = im.data[p + 3] / 255,
        r = Math.round(im.data[p] * a + 255 * (1 - a)),
        g = Math.round(im.data[p + 1] * a + 255 * (1 - a)),
        b = Math.round(im.data[p + 2] * a + 255 * (1 - a)),
        key = (r >> 3) * 1024 + (g >> 3) * 32 + (b >> 3);
      let col = cache.get(key);
      if (!col) {
        const neutral = Math.max(r, g, b) - Math.min(r, g, b) < 28;
        let best = Infinity;
        for (const c of palette) {
          if (neutral && Math.max(...c) - Math.min(...c) >= 28) continue;
          const d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;
          if (d < best) {
            best = d;
            col = c;
          }
        }
        cache.set(key, col);
      }
      data[p] = col[0];
      data[p + 1] = col[1];
      data[p + 2] = col[2];
      data[p + 3] = 255;
    }
    return { width, height, data };
  }
  const gray = grayPixels(im),
    paper = paperEstimate(gray, width, height),
    norm = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      norm[i] = Math.min(
        255,
        (gray[i] * 255) /
          paper.data[
            Math.floor(y / paper.step) * paper.width +
              Math.floor(x / paper.step)
          ],
      );
    }
  const threshold = clamp(
      otsu(norm) + (s.inkStrength - 50) * 0.65 + 8,
      110,
      247,
      180,
    ),
    mask = new Uint8Array(norm.length);
  for (let i = 0; i < mask.length; i++) mask[i] = norm[i] <= threshold ? 1 : 0;
  if (s.cleanup)
    removeDust(
      mask,
      width,
      height,
      Math.max(1, Math.round((s.cleanup / 20) * (width / 6600) ** 2)),
    );
  const cell =
    s.mode === "paint"
      ? Math.max(1, Math.round((1 + s.crunch / 40) * Math.max(1, width / 2160)))
      : 1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const q =
          Math.min(height - 1, Math.floor(y / cell) * cell) * width +
          Math.min(width - 1, Math.floor(x / cell) * cell),
        p = (y * width + x) * 4,
        v = mask[q] ? 0 : 255;
      data[p] = data[p + 1] = data[p + 2] = v;
      data[p + 3] = 255;
    }
  return { width, height, data };
}
