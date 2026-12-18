/**
 * PURPOSE    Normalize comic finish settings.
 * KIND       CORE
 * CONTRACT   IN: raw: partial ComicSettings.
 *            OUT: complete bounded ComicSettings.
 *            RAISES: none; invalid values fall back to defaults.
 * GUARANTEES Deterministic; no I/O; never mutates supplied pixel buffers or settings.
 * TUNING     DEFAULTS; inkStrength/cleanup/crunch 0..100, margin 0..25 percent.
 * DECISIONS  D1: chose to normalize a fresh settings record. Alternative: retain unchecked browser form values.
 *            Why not: saved projects may contain invalid old values. Revisit if: a schema migration requires strict rejection.
 * LIMITS     Provider AI settings are outside this local browser contract.
 * TESTBENCH  tests/comic-core.test.mjs -- run with: node --test tests/comic-core.test.mjs
 */

export const DEFAULTS = {
  mode: "ink",
  inkStrength: 50,
  cleanup: 20,
  crunch: 20,
  paletteColors: 24,
  canvasWidth: 1080,
  layout: "auto",
  padding: 2.5,
  gap: 2.5,
  border: 0,
  watermark: "",
  watermarkColor: "#777777",
};
const clamp = (v, lo, hi, fallback) =>
  Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fallback;
export function normalizeConfig(raw = {}) {
  const s = { ...DEFAULTS };
  for (const key of ["mode", "layout"]) {
    const choices =
      key === "mode"
        ? ["ink", "paint", "color", "original"]
        : ["auto", "as-drawn", "stack", "grid", "one-over-two"];
    if (choices.includes(raw[key])) s[key] = raw[key];
  }
  for (const [key, lo, hi] of [
    ["inkStrength", 0, 100],
    ["cleanup", 0, 100],
    ["crunch", 0, 100],
    ["paletteColors", 4, 64],
    ["padding", 0, 25],
    ["gap", 0, 15],
    ["border", 0, 20],
  ])
    if (raw[key] !== undefined) s[key] = clamp(raw[key], lo, hi, s[key]);
  s.canvasWidth = Number(raw.canvasWidth) === 2160 ? 2160 : 1080;
  s.watermark = String(raw.watermark ?? "").slice(0, 120);
  if (/^#[0-9a-f]{6}$/i.test(raw.watermarkColor || ""))
    s.watermarkColor = raw.watermarkColor;
  return s;
}
