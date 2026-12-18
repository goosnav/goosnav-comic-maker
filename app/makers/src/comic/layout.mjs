/**
 * PURPOSE    Place ordered comic panels on a summary canvas.
 * KIND       CORE
 * CONTRACT   IN: valid nonempty boxes, canvas width/height, normalized layout settings.
 *            OUT: aspect-preserving ordered placements plus chosen layout score.
 *            RAISES: Error when no panel boxes exist.
 * GUARANTEES Deterministic; no I/O; never mutates supplied pixel buffers or settings.
 * TUNING     padding/gap settings; available plans inside layoutPanels.
 * DECISIONS  D1: chose to score coverage multiplied by scale uniformity. Alternative: maximize coverage alone.
 *            Why not: one large panel can crowd all other panels. Revisit if: a new reading-order layout needs a different scoring contract.
 * LIMITS     Rectangular panels only; overlapping input boxes remain caller responsibility.
 * TESTBENCH  tests/comic-core.test.mjs -- run with: node --test tests/comic-core.test.mjs
 */

import { normalizeConfig } from "./settings.mjs";
export function groupRows(boxes) {
  const rows = [];
  for (const item of boxes
    .map((b, i) => ({ ...b, i }))
    .sort((a, b) => a.y - b.y)) {
    const row = rows.find(
      (r) =>
        Math.min(item.y + item.h, r[0].y + r[0].h) - Math.max(item.y, r[0].y) >=
        0.5 * Math.min(item.h, r[0].h),
    );
    if (row) row.push(item);
    else rows.push([item]);
  }
  return rows.map((r) => r.sort((a, b) => a.x - b.x).map((b) => b.i));
}
export function layoutPanels(boxes, width = 1080, height = 1350, config = {}) {
  if (!boxes.length) throw Error("Add a panel before making the summary.");
  const s = normalizeConfig(config),
    n = boxes.length,
    plans = {
      "as-drawn": groupRows(boxes),
      stack: boxes.map((_, i) => [i]),
      grid: Array.from({ length: Math.ceil(n / 2) }, (_, i) =>
        [i * 2, i * 2 + 1].filter((v) => v < n),
      ),
    };
  if (n === 3) plans["one-over-two"] = [[0], [1, 2]];
  function place(rows) {
    const usableW = width * (1 - (s.padding * 2) / 100),
      usableH = height * (1 - (s.padding * 2) / 100),
      gutter = (width * s.gap) / 100;
    const heights = rows.map(
      (row) =>
        Math.max(1, usableW - gutter * (row.length - 1)) /
        row.reduce((sum, i) => sum + boxes[i].w / boxes[i].h, 0),
    );
    const totalH =
        heights.reduce((a, b) => a + b, 0) + gutter * (rows.length - 1),
      scale = Math.min(1, usableH / totalH),
      placements = new Array(n);
    let y = (height - totalH * scale) / 2;
    rows.forEach((row, r) => {
      let x = (width - usableW * scale) / 2;
      const h = heights[r] * scale;
      row.forEach((i) => {
        const w = (boxes[i].w / boxes[i].h) * h;
        placements[i] = {
          x: Math.round(x),
          y: Math.round(y),
          w: Math.max(1, Math.round(w)),
          h: Math.max(1, Math.round(h)),
        };
        x += w + gutter * scale;
      });
      y += h + gutter * scale;
    });
    const scales = placements.map((p, i) => p.w / boxes[i].w);
    return {
      placements,
      score:
        ((placements.reduce((a, p) => a + p.w * p.h, 0) / (width * height)) *
          Math.min(...scales)) /
        Math.max(...scales),
    };
  }
  const entries = Object.entries(plans).map(([layout, rows]) => ({
    layout,
    ...place(rows),
  }));
  return s.layout === "auto"
    ? entries.sort((a, b) => b.score - a.score)[0]
    : entries.find((e) => e.layout === s.layout) || entries[0];
}
