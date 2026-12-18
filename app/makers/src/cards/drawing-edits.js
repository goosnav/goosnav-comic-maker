// Coordinates for paint operations are relative to the original sheet, even
// when the user paints on a rotated, cropped preview.
const point = value => Array.isArray(value) && value.length === 2 &&
  value.every(n => Number.isFinite(n) && n >= 0 && n <= 1);
export function validateDrawingEdits(edits = {}) {
  if (!edits || typeof edits !== "object" || Array.isArray(edits)) throw Error("Invalid drawing edits.");
  if (edits.colorMode !== undefined && !["auto","original","color-paper","ink"].includes(edits.colorMode))
    throw Error("Invalid source color treatment.");
  if (edits.turns !== undefined && ![0,1,2,3].includes(edits.turns))
    throw Error("Invalid drawing rotation.");
  if (edits.paper !== undefined && (!Number.isFinite(edits.paper) || edits.paper < 100 || edits.paper > 250))
    throw Error("Invalid drawing paper cutoff.");
  if (edits.dither !== undefined && typeof edits.dither !== "boolean")
    throw Error("Invalid drawing dither setting.");
  if (edits.operations === undefined) return edits;
  if (!Array.isArray(edits.operations)) throw Error("Invalid drawing paint history.");
  for (const op of edits.operations) {
    if (!op || typeof op !== "object" || !/^#[a-f0-9]{6}$/i.test(op.color)) throw Error("Invalid drawing ink color.");
    if (op.type === "bucket") {
      if (!point(op.at) || !["solid","dots","hatch"].includes(op.pattern)) throw Error("Invalid drawing bucket fill.");
    } else if (op.type === "brush" || op.type === "erase") {
      if (!Number.isFinite(op.size) || op.size<=0 || !Array.isArray(op.points) || !op.points.length || !op.points.every(point))
        throw Error("Invalid drawing stroke.");
    } else throw Error("Unknown drawing tool in paint history.");
  }
  return edits;
}
