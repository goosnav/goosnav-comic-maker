"""Book Maker's frame-width.js for native comic crops (no browser required).

Each side is a view indexed [along the edge, depth from the paper, channel].
Only a complete frame can be normalized. A bad crop can be measured again
after moving the panel boundaries without touching the source.
"""
from dataclasses import dataclass
from math import ceil, isfinite

import numpy as np
from PIL import Image


def _sides(pixels):
    return pixels.swapaxes(0, 1), pixels[:, ::-1], pixels[::-1].swapaxes(0, 1), pixels


def _light(pixels):
    if pixels.shape[-1] == 1:
        return pixels[..., 0]
    return pixels @ np.array([.299, .587, .114], np.float32)


def _median(values):
    return int(np.sort(values)[len(values) // 2])


@dataclass
class _Side:
    paper: float
    stock: np.ndarray
    ink: np.ndarray
    rim: int
    center: int
    width: int
    first: int
    last: int
    aligned: np.ndarray
    edge: np.ndarray
    depth: np.ndarray
    widths: np.ndarray

    def exposed(self, peers):
        # A banner can touch most of a side. Look for an independent
        # stretch of the narrower line before accepting a wide measurement.
        span = max(3, ceil(len(self.edge) * .02))
        limit = self.width - (1 if all(w == self.width - 1 for w in peers) else 2)
        narrow = self.aligned & (self.widths <= limit)
        if not narrow.any():
            return self.width
        starts, ends = np.flatnonzero(np.diff(np.r_[False, narrow, False])).reshape(-1, 2).T
        return min((int(self.widths[i:i + span].max()) for i, j in zip(starts, ends)
                    if j - i >= span), default=self.width)

    def stabilize(self, peers):
        # Reject specks and bridge small gaps with the local upper median.
        # Only observed pixels are eligible for thinning.
        step = max(1, int(len(self.edge) * .004 + .5))
        neighbors = np.arange(len(self.edge))[:, None] + step * np.arange(-5, 6)
        valid = (neighbors >= 0) & (neighbors < len(self.edge))
        neighbors = neighbors.clip(0, len(self.edge) - 1)
        valid &= self.aligned[neighbors]
        count = valid.sum(axis=1)

        def local(values):
            window = np.where(valid, values[neighbors], 3 * self.rim)
            return np.sort(window, axis=1)[np.arange(len(values)), count // 2]

        depth, usual = local(self.depth), local(self.widths)
        close = (valid & (abs(self.widths[neighbors] - usual[:, None]) <= 1)).sum(axis=1)
        junction = (usual >= self.rim) | ((usual > 2 * self.width) & (close < .45 * count))
        consistent = self.aligned & (abs(self.depth - depth) <= max(2, step))
        self.support = self.aligned | (count >= 3)
        self.contour = np.where(consistent, self.depth, depth)
        self.stroke = np.where(junction, self.width, usual)
        # A single very thick edge may be solid artwork right up to the frame.
        widest = max(peers)
        limit = _median(peers) if self.width >= max(widest * 1.5, widest + 2) else self.width
        safe = np.minimum(np.minimum(self.widths, self.stroke), limit)
        self.safe = np.where(consistent & (self.depth - self.edge <= 1), safe, 0)


def _trace(side):
    length, cross = side.shape[:2]
    rim = min(cross // 4, max(6, ceil(cross * .14)))
    sample = side[::ceil(length / 64), :2 * rim:ceil(rim / 12)].reshape(-1, side.shape[-1])
    shades = _light(sample)
    p = np.argsort(shades, kind='stable')[int(len(sample) * .9)]
    paper = float(shades[p])
    # Find the first contiguous stroke in each ray, measuring its width
    # at half contrast so a gray fringe does not count as a full pixel.
    light = _light(side[:, :2 * rim])
    dark = light <= paper - 18
    edge = dark.argmax(axis=1)
    pos = np.arange(2 * rim)
    ends = (~dark & (pos >= edge[:, None])).argmax(axis=1)
    ends = np.where(ends > edge, np.minimum(ends, edge + rim), edge + rim)
    stroke = np.where((pos >= edge[:, None]) & (pos < ends[:, None]), light, 255)
    peak = stroke.argmin(axis=1)
    darkest = stroke[np.arange(length), peak]
    inside = stroke <= (darkest.astype(float)[:, None] + paper) / 2
    depth = inside.argmax(axis=1)
    widths = 2 * rim - inside[:, ::-1].argmax(axis=1) - depth

    inset = ceil(length * .16)
    middle = (np.arange(length) >= inset) & (np.arange(length) < length - inset)
    found = (edge < rim) & dark.any(axis=1)
    if not np.any(middle & found):
        return None
    center = _median(depth[middle & found])
    aligned = found & (abs(depth - center) <= max(2, ceil(cross * .035)))
    strokes = middle & aligned & (widths < rim)
    if (middle & aligned).sum() < middle.sum() * .84 or strokes.sum() < middle.sum() * .45:
        return None
    first, last = np.flatnonzero(aligned)[[0, -1]]
    if first > inset or last < length - 1 - inset:
        return None
    ordered = np.flatnonzero(strokes)[np.argsort(darkest[strokes], kind='stable')]
    i = ordered[len(ordered) // 2]
    return _Side(paper, sample[p], side[i, peak[i]], rim, center, _median(widths[strokes]),
                 first, last, aligned, edge, depth, widths)


def _detect(pixels):
    if min(pixels.shape[:2]) < 12:
        return None
    sides = [_trace(side) for side in _sides(pixels)]
    if any(side is None for side in sides):
        return None
    def peers(side):
        return [other.width for other in sides if other is not side]
    exposed = [s.exposed(peers(s)) for s in sides]
    for s, width in zip(sides, exposed):
        s.width = width
    for s in sides:
        s.stabilize(peers(s))

    # Meet the approaching contours at their crossing, ignoring stray tips.
    top, right, bottom, left = sides
    corners = []
    for h in (top, bottom):
        for v in (left, right):
            dx, dy = (-1 if v is right else 1), (-1 if h is bottom else 1)
            x0, y0 = (len(h.edge) - 1 if v is right else 0), (len(v.edge) - 1 if h is bottom else 0)
            x, y = x0 + dx * v.center, y0 + dy * h.center
            for _ in range(2):
                if not h.support[x] or not v.support[y]:
                    break
                x, y = x0 + dx * v.contour[y], y0 + dy * h.contour[x]
            else:
                if h.support[x] and v.support[y]:
                    if v is right:
                        h.last = x
                    else:
                        h.first = x
                    if h is bottom:
                        v.last = y
                    else:
                        v.first = y
                    h.contour[x], v.contour[y] = abs(y0 - y), abs(x0 - x)
                    corners.append((h, v, x, y, dx, dy))
    return (sides, corners) if len(corners) >= 3 else None


def _pixels(piece):
    if piece.mode == 'RGB':
        return np.asarray(piece)
    return np.asarray(piece.convert('L'))[..., None]


def measure(piece):
    """Return [top, right, bottom, left] in source pixels or [] if unsure."""
    frame = _detect(_pixels(piece))
    return [s.width for s in frame[0]] if frame else []


def _extend(view, side, x, y, amount):
    tone = amount[:, None] * side.ink + (1 - amount[:, None]) * side.paper
    # Preserve any darker original pen marks.
    change = _light(view[x, y]) > _light(tone) + .5
    view[x[change], y[change]] = np.rint(tone[change])


def normalize(piece, target, pad=0, guide=None):
    """Return a padded copy with the matched frame grown or trimmed outside.
    Unmatched panels return the original object with no added margin.
    """
    if target is None or not isfinite(target) or target <= 0 or pad < 0:
        return piece
    pixels = _pixels(piece)
    # Whole-page paper grain and paint can obscure the edge. Trace the
    # clean scan in those cases, then adjust only the rim on the final art.
    frame = _detect(_pixels(guide) if guide is not None else pixels)
    if not frame:
        return piece
    if piece.mode == '1':
        target = max(1, int(target + .5))
    sides, corners = frame
    result = np.pad(pixels, ((pad, pad), (pad, pad), (0, 0)), constant_values=255)
    for side, view in zip(sides, _sides(result)):
        side.view = view
        side.trim = np.where(abs(side.depth - side.contour) <= 1, np.maximum(0, side.safe - target), 0)
        side.start_trim = side.end_trim = 0
    for h, v, x, y, dx, dy in corners:
        for side, direction, trim in ((h, dx, v.trim[y]), (v, dy, h.trim[x])):
            if direction > 0:
                side.start_trim = trim
            else:
                side.end_trim = trim
    for side in sides:
        a = np.arange(len(side.edge))
        coverage = np.minimum(a - side.first + 1 - side.start_trim,
                              side.last - a + 1 - side.end_trim).clip(0, 1)
        side.extra = np.where(side.support & (coverage > 0),
                              np.minimum(side.contour + pad, (target - side.stroke).clip(min=0)), 0)
        for n in range(ceil(side.extra.max())):
            i = np.flatnonzero(side.extra > n)
            _extend(side.view, side, i + pad, pad + side.contour[i] - n - 1,
                    coverage[i] * np.minimum(1, side.extra[i] - n))
    for h, v, x, y, dx, dy in corners:
        width, height = v.extra[y], h.extra[x]
        if width and height:
            xx, yy = np.indices((ceil(width), ceil(height))).reshape(2, -1)
            _extend(result, h, y + pad - dy * (yy + 1), x + pad - dx * (xx + 1),
                    np.minimum(1, width - xx) * np.minimum(1, height - yy))
    for side in sides:
        i = np.arange(side.first, side.last + 1)
        i = i[side.trim[i] > 0]
        end = side.depth[i] + side.trim[i] - side.edge[i]
        for n in range(ceil(end.max(initial=0))):
            active = end > n
            x = i[active]
            y = pad + side.edge[x] + n
            saved = side.view[x + pad, y]
            amount = np.minimum(1, end[active] - n)[:, None]
            tone = np.rint((1 - amount) * saved + amount * side.stock)
            change = _light(saved) < side.paper - .5
            side.view[x[change] + pad, y[change]] = tone[change]
    if piece.mode == 'RGB':
        return Image.fromarray(result)
    return Image.fromarray(result[..., 0]).convert(piece.mode, dither=Image.Dither.NONE)
