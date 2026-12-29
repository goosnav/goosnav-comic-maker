"""Match complete pen frames at their output size, as in Book Maker's frame plan."""
from math import ceil
from statistics import median

from PIL import ImageChops

from . import frames, layout_base


def slide_scale(width, height, canvas):
    return min(canvas * .95 / width, (canvas * 5 // 4) * .95 / height)


def placements(boxes, settings):
    layout = layout_base.choose_layout(boxes, settings.layout)
    cells, _ = layout_base.place(boxes, layout_base.row_plans(boxes)[layout])
    return layout, cells


def crop(image, box):
    return image.crop((box.x, box.y, box.x + box.w, box.y + box.h))


def samples(image, boxes, shared, settings, dpi):
    """One vote per complete frame. Don't measure a shared divider cut in half."""
    canvas = settings.canvas_width
    if shared:
        widths = frames.measure(crop(image, shared))
        if not widths:
            return []
        pen = median(widths)
        summary = pen * slide_scale(shared.w, shared.h, canvas)
        return [(pen * slide_scale(b.w, b.h, canvas), summary, pen * 72 / dpi[0]) for b in boxes]

    _, cells = placements(boxes, settings)
    votes = []
    for box, (_, _, w, h) in zip(boxes, cells):
        widths = frames.measure(crop(image, box))
        if widths:
            pen = median(widths)
            panel = pen * slide_scale(box.w, box.h, canvas)
            summary = pen * max(w, h) * canvas / 1080 / max(box.w, box.h)
            votes.append((panel, summary, pen * 72 / dpi[0]))
    return votes


def targets(votes):
    if not votes:
        return {'count': 0}
    panels, summaries, points = zip(*votes)
    return {'count': len(votes), 'panel': median(panels), 'summary': median(summaries),
            'print': min(6, max(.1, median(points)))}


def fit(image, box, target, scale, guide=None):
    piece = crop(image, box)
    if not target or scale <= 0:
        return piece
    # A white rim lets the pen grow outward on a tight manual crop. Don't
    # allocate an outsized margin for a tiny cell in a very crowded layout.
    width = min(target / scale, min(piece.size) * .1)
    reference = crop(guide, box) if guide is not None and guide is not image else None
    return frames.normalize(piece, width, ceil(width), reference)


def print_crop(image, bounds, boxes, shared, points, dpi, guide=None):
    """Work on the cropped print copy only. Keep the original page coordinates."""
    sheet = image.crop(bounds)
    if not points:
        return sheet
    boxes = [shared] if shared else boxes
    for b in boxes:
        x, y = b.x - bounds[0], b.y - bounds[1]
        width = min(points * dpi[0] / 72, min(b.w, b.h) * .1)
        pad = ceil(width)
        dx = min(pad, x, sheet.width - x - b.w)
        dy = min(pad, y, sheet.height - y - b.h)
        # Split each gutter between neighbors. A tight row can still have
        # room above and below even if the left and right sides touch.
        for other in boxes:
            if other is not b:
                horizontal = max(0, other.x-b.x-b.w, b.x-other.x-other.w)
                vertical = max(0, other.y-b.y-b.h, b.y-other.y-other.h)
                if horizontal >= vertical:
                    dx = min(dx, horizontal // 2)
                else:
                    dy = min(dy, vertical // 2)
        piece = crop(image, b)
        reference = crop(guide, b) if guide is not None and guide is not image else None
        framed = frames.normalize(piece, width, pad, reference)
        if framed is piece:
            continue
        if dx != pad or dy != pad:
            framed = framed.crop((pad-dx, pad-dy, pad+b.w+dx, pad+b.h+dy))
        if dx or dy:
            # Keep all existing marks outside the selected box.
            area = sheet.crop((x-dx, y-dy, x+b.w+dx, y+b.h+dy))
            area.paste('white', (dx, dy, b.w+dx, b.h+dy))
            framed = ImageChops.darker(area, framed)
        sheet.paste(framed, (x-dx, y-dy))
    return sheet
