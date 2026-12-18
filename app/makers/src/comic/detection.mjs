/**
 * PURPOSE    Find complete comic frames without mistaking artwork for crop edges.
 * KIND       CORE
 * CONTRACT   IN: bounded Raster with decoded RGBA pixels.
 *            OUT: ordered boxes plus estimation warning or a whole-image fallback.
 * GUARANTEES Deterministic; no I/O; never mutates supplied pixel buffers.
 * TUNING     36 line bands per axis, 2048 rectangle candidates, 40 output panels.
 * DECISIONS  A complete outer frame wins over nested artwork. A containing box is
 *            split only when separate framed children have an open white gutter.
 *            Overlapping child areas must never be added to justify a crop.
 * LIMITS     No automatic deskew. Ambiguous/dense scans retain the whole image.
 * TESTBENCH  node --test tests/comic-core.test.mjs tests/comic-detection.test.mjs
 */
import { grayPixels } from "./imaging.mjs";
import { groupRows } from "./layout.mjs";

const MAX_BANDS = 36;
const MAX_CANDIDATES = 2048;
const area = (b) => b.w * b.h;
const inside = (a, b, tolerance = 3) =>
  a.x >= b.x - tolerance && a.y >= b.y - tolerance &&
  a.x + a.w <= b.x + b.w + tolerance &&
  a.y + a.h <= b.y + b.h + tolerance;
const overlap = (a, b) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// Sliding-window dilation tolerates a few pixels of hand-drawn wobble. It is
// linear in pixel count; unlike per-candidate neighborhood sampling it is done once.
function dilate(mask, w, h, radius) {
  const horizontal = new Uint8Array(mask.length), out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    let count = 0;
    for (let x = -radius; x < w; x++) {
      if (x + radius < w) count += mask[y * w + x + radius];
      if (x - radius - 1 >= 0) count -= mask[y * w + x - radius - 1];
      if (x >= 0) horizontal[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = -radius; y < h; y++) {
      if (y + radius < h) count += horizontal[(y + radius) * w + x];
      if (y - radius - 1 >= 0) count -= horizontal[(y - radius - 1) * w + x];
      if (y >= 0) out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}
function integral(mask, w, h) {
  const stride = w + 1, sum = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row;
    }
  }
  return (x0, y0, x1, y1) => {
    x0 = Math.max(0, Math.min(w, x0)); x1 = Math.max(x0, Math.min(w, x1));
    y0 = Math.max(0, Math.min(h, y0)); y1 = Math.max(y0, Math.min(h, y1));
    return sum[y1 * stride + x1] - sum[y0 * stride + x1] -
      sum[y1 * stride + x0] + sum[y0 * stride + x0];
  };
}
function lineBands(mask, w, h, vertical, minimum) {
  const length = vertical ? h : w, count = vertical ? w : h;
  const scores = new Uint32Array(count);
  for (let axis = 0; axis < count; axis++) {
    let start = -1, last = -1;
    const flush = () => {
      if (start >= 0 && last - start + 1 >= minimum) scores[axis] += last - start + 1;
      start = last = -1;
    };
    for (let p = 0; p < length; p++) {
      if (mask[vertical ? p * w + axis : axis * w + p]) {
        if (start < 0) start = p;
        last = p;
      } else if (start >= 0 && p - last > 2) flush();
    }
    // Runs touching the right/bottom image edge need an explicit flush.
    flush();
  }
  // A broad above-threshold run can contain the frame, lettering and a speech
  // bubble. Its weighted center is not a border. Keep local line-strength peaks.
  const peaks = [], neighborhood = 3;
  for (let i = 0; i < count;) {
    if (scores[i] < minimum) { i++; continue; }
    let end = i;
    while (end + 1 < count && scores[end + 1] === scores[i]) end++;
    let localMaximum = true;
    for (let q = Math.max(0, i - neighborhood); q <= Math.min(count - 1, end + neighborhood); q++)
      if (scores[q] > scores[i]) { localMaximum = false; break; }
    if (localMaximum) {
      const positions = end - i > 8 ? [i + 2, end - 2] : [Math.round((i + end) / 2)];
      for (const pos of positions) {
        let lo = pos, hi = pos;
        while (lo > 0 && pos - lo < 5 && scores[lo - 1] >= scores[pos] * 0.65) lo--;
        while (hi + 1 < count && hi - pos < 5 && scores[hi + 1] >= scores[pos] * 0.65) hi++;
        peaks.push({ pos, lo, hi, strength: scores[pos] });
      }
    }
    i = end + 1;
  }
  const selected = [];
  for (const peak of peaks.sort((a, b) => b.strength - a.strength))
    if (!selected.some((p) => Math.abs(p.pos - peak.pos) < 5)) selected.push(peak);
  selected.sort((a, b) => a.pos - b.pos);
  if (selected.length <= MAX_BANDS) return selected;
  // Keep both outer extremes; truncating to the first N bands loses bottom/right borders.
  const outer = [selected[0], selected.at(-1)];
  return [...outer, ...selected.slice(1, -1).sort((a, b) => b.strength - a.strength)
    .slice(0, MAX_BANDS - 2)].sort((a, b) => a.pos - b.pos);
}

// Connected ink follows a wavy frame all the way around. Interior straight
// lines stay in that same component and cannot shorten its bounding rectangle.
function connectedFrames(ink, w, h, sum) {
  const seen = new Uint8Array(ink.length), queue = new Int32Array(ink.length), boxes = [];
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || seen[start]) continue;
    let head = 0, tail = 1;
    queue[0] = start; seen[start] = 1;
    let left = w, right = 0, top = h, bottom = 0;
    while (head < tail) {
      const p = queue[head++], x = p % w, y = Math.floor(p / w);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const q = yy * w + xx;
          if (ink[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
        }
    }
    const bw = right - left + 1, bh = bottom - top + 1;
    if (bw * bh < w * h * 0.015 || bw / bh < 0.25 || bw / bh > 4) continue;
    const band = Math.max(3, Math.round(Math.min(bw, bh) * 0.03));
    const hits = [0, 0, 0, 0], samples = 64;
    for (let i = 0; i < samples; i++) {
      const x = left + Math.round((bw - 1) * i / (samples - 1));
      const y = top + Math.round((bh - 1) * i / (samples - 1));
      hits[0] += sum(x, top, x + 1, top + band) > 0 ? 1 : 0;
      hits[1] += sum(x, bottom - band + 1, x + 1, bottom + 1) > 0 ? 1 : 0;
      hits[2] += sum(left, y, left + band, y + 1) > 0 ? 1 : 0;
      hits[3] += sum(right - band + 1, y, right + 1, y + 1) > 0 ? 1 : 0;
    }
    if (Math.min(...hits) >= samples * 0.75 && hits.reduce((a, b) => a + b, 0) >= samples * 3.52)
      boxes.push({ x: left, y: top, w: bw, h: bh, left, right, top, bottom });
  }
  return boxes.sort((a, b) => area(b) - area(a)).filter((b, i, all) =>
    !all.slice(0, i).some((o) => inside(b, o)));
}

// A plausible rectangle around lettering is not enough: substantial artwork
// outside all selected frames means the automatic result would discard content.
function retainsArtwork(boxes, ink, w, h) {
  const covered = new Uint8Array(ink.length);
  for (const b of boxes)
    for (let y = Math.max(0, b.top - 3); y < Math.min(h, b.bottom + 4); y++)
      covered.fill(1, y * w + Math.max(0, b.left - 3), y * w + Math.min(w, b.right + 4));
  let total = 0, outside = 0;
  for (let i = 0; i < ink.length; i++) if (ink[i]) { total++; outside += covered[i] ? 0 : 1; }
  if (outside > total * 0.08) return false;
  // Dense lettering inside a bad crop can dilute an ink-percentage check.
  // A long uncovered outline or limb is independent evidence of lost content;
  // small, isolated page numbers below the comic do not reach this span.
  const queue = new Int32Array(outside), limit = Math.max(24, Math.min(w, h) * 0.06);
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || covered[start]) continue;
    let head = 0, tail = 1, left = w, right = 0, top = h, bottom = 0;
    queue[0] = start; covered[start] = 2;
    while (head < tail) {
      const p = queue[head++], x = p % w, y = Math.floor(p / w);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      if (Math.max(right - left + 1, bottom - top + 1) >= limit) return false;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const q = yy * w + xx;
          if (ink[q] && !covered[q]) { covered[q] = 2; queue[tail++] = q; }
        }
    }
  }
  return true;
}

// Return narrow, mostly white corridors whose ends are open through both
// perimeter strokes. A small drawing stroke may bridge an otherwise real gutter.
function gutterCuts(b, rawSum, radius) {
  const cuts = [];
  for (const verticalCut of [true, false]) {
    const start = verticalCut ? b.x : b.y, length = verticalCut ? b.w : b.h;
    const low = start + radius + 1, high = start + length - radius - 1;
    const span = verticalCut ? b.h : b.w;
    let gapStart = -1;
    for (let p = low; p <= high + 1; p++) {
      const n = p > high ? Infinity : verticalCut
        ? rawSum(p, b.y, p + 1, b.y + b.h + 1)
        : rawSum(b.x, p, b.x + b.w + 1, p + 1);
      const openEnds = p <= high && (verticalCut
        ? rawSum(p, b.y - radius, p + 1, b.y + radius + 1) +
          rawSum(p, b.y + b.h - radius, p + 1, b.y + b.h + radius + 1)
        : rawSum(b.x - radius, p, b.x + radius + 1, p + 1) +
          rawSum(b.x + b.w - radius, p, b.x + b.w + radius + 1, p + 1)) === 0;
      if (n <= Math.max(1, span * 0.015) && openEnds) {
        if (gapStart < 0) gapStart = p;
        continue;
      }
      if (gapStart >= 0 && p - gapStart >= 2)
        cuts.push({verticalCut, cut: (gapStart + p - 1) / 2});
      gapStart = -1;
    }
  }
  return cuts;
}

function outputBoxes(frames, w, h, bleed = Math.max(2, Math.round(Math.min(w, h) * 0.006))) {
  return groupRows(frames).flat().map((i) => {
    const b = frames[i], margins = [bleed, bleed, bleed, bleed];
    for (const o of frames) {
      if (o === b) continue;
      if (Math.min(b.bottom, o.bottom) >= Math.max(b.top, o.top)) {
        if (o.left + o.right < b.left + b.right) margins[0] = Math.min(margins[0], Math.max(0, Math.floor((b.left - o.right - 1) / 2)));
        if (o.left + o.right > b.left + b.right) margins[1] = Math.min(margins[1], Math.max(0, Math.floor((o.left - b.right - 1) / 2)));
      }
      if (Math.min(b.right, o.right) >= Math.max(b.left, o.left)) {
        if (o.top + o.bottom < b.top + b.bottom) margins[2] = Math.min(margins[2], Math.max(0, Math.floor((b.top - o.bottom - 1) / 2)));
        if (o.top + o.bottom > b.top + b.bottom) margins[3] = Math.min(margins[3], Math.max(0, Math.floor((o.top - b.bottom - 1) / 2)));
      }
    }
    const x = Math.max(0, b.left - margins[0]), y = Math.max(0, b.top - margins[2]);
    return { x, y, w: Math.min(w, b.right + margins[1] + 1) - x,
      h: Math.min(h, b.bottom + margins[3] + 1) - y };
  });
}

export function detectPanels(im) {
  const { width: w, height: h } = im;
  const gray = grayPixels(im), ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = gray[i] < 205 ? 1 : 0;
  return detectInkPanels(ink, w, h);
}

// Book Maker supplies a locally thresholded 0/1 mask, splits narrow gutters
// and checks outside each crop for missed frames. Comic Maker keeps its
// original gutter check and all-artwork safeguard.
export function detectInkPanels(ink, w, h, { allowMarginNotes = false, bleed } = {}) {
  const fallback = (warning = "No clear panel borders found. The whole image is one panel; draw boxes to split it.") => ({
    boxes: [{ x: 0, y: 0, w, h }], method: "whole image", warning,
  });
  if (w < 8 || h < 8) return fallback();
  const radius = Math.max(1, Math.min(3, Math.round(Math.min(w, h) * 0.003)));
  const tolerant = dilate(ink, w, h, radius);
  const sum = integral(tolerant, w, h), rawSum = integral(ink, w, h);
  const connected = connectedFrames(ink, w, h, rawSum);
  if (connected.length && connected.length <= 40 && (allowMarginNotes ||
      (!connected.some((b) => gutterCuts(b, rawSum, radius).length) &&
       retainsArtwork(connected, ink, w, h))))
    return { boxes: outputBoxes(connected, w, h, bleed), method: "connected frame estimate",
      warning: "Check the detected panel edges and reading order." };
  const xlines = lineBands(tolerant, w, h, true, Math.max(12, h * 0.07));
  const ylines = lineBands(tolerant, w, h, false, Math.max(12, w * 0.07));
  const horizontal = (x0, x1, y) => sum(x0, y, x1 + 1, y + 1) / (x1 - x0 + 1);
  const vertical = (y0, y1, x) => sum(x, y0, x + 1, y1 + 1) / (y1 - y0 + 1);
  const candidates = [];
  for (let yi = 0; yi < ylines.length; yi++)
    for (let yj = yi + 1; yj < ylines.length; yj++)
      for (let xi = 0; xi < xlines.length; xi++)
        for (let xj = xi + 1; xj < xlines.length; xj++) {
          const left = xlines[xi], right = xlines[xj], top = ylines[yi], bottom = ylines[yj];
          const x = left.pos, y = top.pos, bw = right.pos - x, bh = bottom.pos - y;
          if (bw * bh < w * h * 0.015 || bw / bh < 0.25 || bw / bh > 4) continue;
          const cov = [horizontal(x, x + bw, y), horizontal(x, x + bw, y + bh),
            vertical(y, y + bh, x), vertical(y, y + bh, x + bw)];
          if (Math.min(...cov) < 0.45 || cov.reduce((a, b) => a + b, 0) < 3.12) continue;
          candidates.push({ x, y, w: bw, h: bh, left: left.lo, right: right.hi,
            top: top.lo, bottom: bottom.hi });
          if (candidates.length > MAX_CANDIDATES)
            return fallback("Too many competing lines for a reliable crop. The whole image is retained; draw panel boxes to split it.");
        }
  // Resolve nearly identical border hypotheses before examining panel layouts.
  const unique = [];
  for (const b of candidates.sort((a, b) => area(b) - area(a))) {
    if (unique.some((o) => Math.max(Math.abs(b.x - o.x), Math.abs(b.y - o.y),
      Math.abs(b.x + b.w - o.x - o.w), Math.abs(b.y + b.h - o.y - o.h)) <= radius &&
      overlap(b, o) / (area(b) + area(o) - overlap(b, o)) > 0.94)) continue;
    unique.push(b);
  }

  function hasGutter(b) {
    for (const {verticalCut, cut} of gutterCuts(b, rawSum, radius)) {
      // A false candidate can start at an interior line in the panel above a
      // real gutter, or borrow a neighboring panel's border. Its witnesses can
      // extend outside the candidate or just touch its boundary.
      const children = unique.filter((o) => o !== b &&
        o.x + o.w >= b.x - radius && o.x <= b.x + b.w + radius &&
        o.y + o.h >= b.y - radius && o.y <= b.y + b.h + radius);
      const before = children.filter((o) => (verticalCut ? o.x + o.w : o.y + o.h) < cut);
      const after = children.filter((o) => (verticalCut ? o.x : o.y) > cut);
      // Two independent, disjoint framed regions are required. Their clipped
      // support is used once, so nested/overlapping hypotheses cannot add up.
      if (before.some((a) => after.some((c) =>
        overlap(a, b) + overlap(c, b) >= area(b) * 0.45))) return true;
    }
    return false;
  }

  const final = [];
  for (const b of unique) {
    if (final.some((o) => inside(b, o) || overlap(b, o) > Math.min(area(b), area(o)) * 0.15)) continue;
    if (hasGutter(b)) continue;
    final.push(b);
    if (final.length > 40) return fallback("More than 40 possible frames found. The whole image is retained; choose panel boxes manually.");
  }
  if (!final.length) return fallback();
  if (!allowMarginNotes && !retainsArtwork(final, ink, w, h))
    return fallback("Artwork extends beyond the detected frames. The whole image is retained; draw panel boxes to split it.");
  const boxes = outputBoxes(final, w, h, bleed);
  return { boxes, method: "border estimate", warning: "Check the detected panel edges and reading order." };
}
