"""Scan cleanup and hard-edge rendering. No network or application state."""
from __future__ import annotations
import io
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageChops, ImageOps, ImageCms
from .settings import Settings, atomic_bytes
from .detector_base import Box
from . import borders, layout_base, newsprint, red_sun

MAX_PIXELS = 85_000_000
MAX_PRINT_PIXELS = 200_000_000

def load(path: Path) -> Image.Image:
    with Image.open(path) as source:
        if source.width * source.height > MAX_PIXELS:
            raise ValueError('Image exceeds the 85 megapixel working limit')
        if getattr(source, 'n_frames', 1) != 1:
            raise ValueError('Use one image per comic; split multi-page or animated files first')
        source.load()
        img = ImageOps.exif_transpose(source)
        rgba = img.convert('RGBA')
        result = Image.alpha_composite(Image.new('RGBA', img.size, 'white'), rgba).convert('RGB')
        if source.info.get('icc_profile'):
            try:
                profile = ImageCms.ImageCmsProfile(io.BytesIO(source.info['icc_profile']))
                result = ImageCms.profileToProfile(result, profile, ImageCms.createProfile('sRGB'), outputMode='RGB')
            except (ValueError, OSError, ImageCms.PyCMSError):
                # Malformed profiles do not prevent processing the decoded pixels.
                pass
        result.info["dpi"] = source.info.get("dpi", (600, 600))
        return result

def image_bytes(img, fmt='PNG', dpi=None):
    buf = io.BytesIO()
    options = {'dpi': dpi} if dpi else {}
    if fmt == 'TIFF':
        options['compression'] = 'group4' if img.mode == '1' else 'tiff_lzw'
    elif fmt == 'JPEG':
        if img.mode != 'RGB':
            img = img.convert('L')
        options.update(quality=100, subsampling=0)
    elif fmt == 'WEBP':
        img = img.convert('RGB')
        options['lossless'] = True
    elif fmt == 'GIF' and img.mode != 'RGB':
        img = img.convert('L')
    img.save(buf, fmt, **options)
    return buf.getvalue()

def save(img: Image.Image, path: Path, dpi=None):
    fmt = 'TIFF' if path.suffix.lower() in ('.tif', '.tiff') else 'PNG'
    atomic_bytes(path, image_bytes(img, fmt, dpi))

def source_dpi(image):
    value = image.info.get('dpi', (600, 600))
    try:
        x, y = map(float, value)
        if not (0 < x < 100000 and 0 < y < 100000):
            raise ValueError
        return x, y
    except (ValueError, TypeError):
        return 600., 600.

def validate_enlargement(source, scale):
    with Image.open(source) as image:
        if image.width * image.height > MAX_PIXELS:
            raise ValueError('Image exceeds the 85 megapixel working limit')
        if image.width * image.height * scale ** 2 > MAX_PRINT_PIXELS:
            raise ValueError('Print enlargement exceeds 200 megapixels; choose a smaller scale')

def normalize(gray: np.ndarray) -> np.ndarray:
    """Estimate slow paper variation independently of narrow pencil strokes."""
    h, w = gray.shape
    scale = min(1, 1600 / max(h, w))
    small = cv2.resize(gray, (max(1, round(w*scale)), max(1, round(h*scale))), interpolation=cv2.INTER_AREA)
    paper = cv2.morphologyEx(small, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31,31)))
    paper = cv2.GaussianBlur(paper, (0,0), 12)
    paper = cv2.resize(paper, (w,h), interpolation=cv2.INTER_LINEAR)
    return cv2.divide(gray, np.maximum(paper, 80), scale=255)

def ink(rgb: Image.Image, settings: Settings) -> Image.Image:
    if not settings.pencil_to_ink:
        return rgb
    gray = np.asarray(rgb.convert('L'))
    if np.all((gray == 0) | (gray == 255)):
        return Image.fromarray(gray).convert('1', dither=Image.Dither.NONE)
    norm = normalize(gray)
    small = norm[::max(1, norm.shape[0]//1200), ::max(1, norm.shape[1]//1600)]
    threshold, _ = cv2.threshold(small, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    threshold = np.clip(threshold + (settings.ink_strength-50)*0.65 + 8, 110, 247)
    binary = (norm <= threshold).astype(np.uint8)
    # Remove only isolated tiny components; broad median filters erase punctuation.
    if settings.dust_removal and settings.cleanup:
        count, labels, stats, _ = cv2.connectedComponentsWithStats(binary, 8)
        cutoff = max(1, round(settings.cleanup / 20 * (rgb.width/6600)**2))
        keep = stats[:, cv2.CC_STAT_AREA] > cutoff
        keep[0] = False
        binary = keep[labels].astype(np.uint8)
    return Image.fromarray((1-binary)*255).convert('1', dither=Image.Dither.NONE)

def crop_bounds(boxes: list[Box], size):
    w, h = size
    margin = max(4, round(min(w, h) * .006))
    return (max(0, min(b.x for b in boxes) - margin), max(0, min(b.y for b in boxes) - margin),
            min(w, max(b.x+b.w for b in boxes) + margin), min(h, max(b.y+b.h for b in boxes) + margin))

def crop_panel(art, box):
    return borders.crop(art, box)

def resize_piece(piece, size, stylized=False):
    size = tuple(max(1, round(v)) for v in size)
    return piece.resize(size, Image.Resampling.NEAREST if stylized else Image.Resampling.LANCZOS)

def filter_steps(settings, before=False):
    """Split source effects from effects on each assembled sheet."""
    order = settings.filter_order
    if settings.auto_color:
        split = order.index('color')
        order = order[:split] if before else order[split + 1:]
    elif settings.filter_all:
        # Keep the shared grid/screen ahead of the press. Once the paper
        # starts, every following effect needs the final margins and gutters.
        split = order.index('newsprint') if settings.newsprint else len(order)
        order = order[:split] if before else order[split:]
    elif before:
        return []
    enabled = {'pixel_grid': settings.pixel_grid, 'dither': settings.dither_active,
               'newsprint': settings.newsprint}
    return [name for name in order if enabled.get(name)]

def _paper(image, settings):
    # The press uses several floating-point buffers. Keep its working sheet
    # within slide dimensions even if paper was dragged above Auto color.
    ink = image
    if image.mode == 'RGB':
        # Run the press on the dark linework. Apply the flat colors as a
        # separate pigment so the press never turns the whole page gray.
        r, g, b = image.split()
        ink = ImageChops.lighter(ImageChops.lighter(r, g), b).point(lambda v: min(255, 4 * v))
    plate = ink
    scale = min(2700 / max(plate.size), 2160 / min(plate.size))
    if scale < 1:
        plate = resize_piece(plate.convert('L'), (plate.width * scale, plate.height * scale))
    # The procedural texture samples per unit of sheet width. Pad tall strips.
    pad = max(0, plate.height // 8 - plate.width)
    sheet = ImageOps.expand(plate, (0, 0, pad, 0), 'white') if pad else plate
    printed = newsprint.process(sheet, style=settings.newsprint_style,
                                grain=settings.paper_grain, bleed=settings.color_bleed,
                                saturation=settings.saturation, paper_seed=settings.paper_seed,
                                paper_tone=settings.paper_tone)
    if pad:
        printed = printed.crop((0, 0, *plate.size))
    if printed.size != image.size:
        printed = printed.resize(image.size, Image.Resampling.BICUBIC)
        # Keep the original fine black strokes on the enlarged paper.
        printed.paste('black', (0, 0, *image.size), ImageOps.invert(ink.convert('L')))
    if image.mode == 'RGB':
        pigments = ImageChops.add(image, ImageOps.invert(ink).convert('RGB'))
        printed = ImageChops.multiply(printed, pigments)
    return printed

def _filter(image, steps, settings, grid_width):
    for i, step in enumerate(steps):
        if step == 'pixel_grid':
            # A neighboring dither acts on the reduced values before thresholding.
            method = settings.dither if steps[i+1:i+2] == ['dither'] else 'none'
            bicubic = settings.auto_color or image.mode == 'RGB'
            if not bicubic and method == 'none':
                image = red_sun.process(image, grid_width, method)
            else:
                image = red_sun.process(image, grid_width, method, bicubic=bicubic,
                                        strength=settings.dither_strength)
        elif step == 'dither':
            if i and steps[i-1] == 'pixel_grid':
                continue
            image = red_sun.screen(image, settings.dither, settings.dither_strength)
        elif step == 'newsprint':
            image = _paper(image, settings)
    return image

def _filter_at_size(image, steps, settings, grid_width):
    result = _filter(image, steps, settings, grid_width)
    return result if result.size == image.size else resize_piece(result, image.size, True)

def _page_filters(image, boxes, settings, steps):
    """One consistent grid across panels, with native coordinates for edits."""
    if not steps:
        return image
    widest = max((b['w'] if isinstance(b, dict) else b.w for b in boxes), default=image.width)
    width = settings.panel_grid_width
    if width:
        width = round(width * image.width / widest)
    return _filter_at_size(image, steps, settings, width)

def before_color(clean, boxes, settings):
    return _page_filters(clean, boxes, settings, filter_steps(settings, before=True))

def print_steps(settings):
    return filter_steps(settings) if settings.filter_all and not settings.auto_color else []

def finish_print(image, boxes, settings):
    return _page_filters(image, boxes, settings, print_steps(settings))

def _color_page(settings):
    return settings.auto_color or not settings.pencil_to_ink

def _canvas(settings, stylized):
    # Grid reduction normally precedes composition. Paper must span the entire
    # sheet, so anything placed below it also runs on the composed slide.
    steps = filter_steps(settings) if stylized else print_steps(settings)
    split = steps.index('newsprint') if 'newsprint' in steps else len(steps)
    early, late = steps[:split], steps[split:]
    # A partial screen contains gray pixels. Pasting those into a binary
    # frame would apply another implicit round of dithering.
    binary = early and not ('dither' in early and settings.dither_strength < 100)
    mode = 'RGB' if _color_page(settings) else '1' if binary else 'L'
    frame = Image.new(mode, (settings.canvas_width, settings.canvas_width * 5 // 4), 'white')
    nearest = bool(early) or ((stylized or bool(late)) and 'pixel_grid' in filter_steps(settings, before=True))
    return frame, early, late, nearest

def _piece(image, steps, settings, width):
    if _color_page(settings):
        image = image if image.mode == 'RGB' else image.convert('RGB')
    elif not steps or image.mode == 'RGB':
        image = image.convert('L')
    return _filter(image, steps, settings, width)

def panel_canvas(piece, settings, stylized=False):
    frame, early, late, nearest = _canvas(settings, stylized)
    piece = _piece(piece, early, settings, settings.panel_grid_width)
    width, height = frame.size
    scale = min(width * .95 / piece.width, height * .95 / piece.height)
    piece = resize_piece(piece, (piece.width * scale, piece.height * scale), nearest)
    frame.paste(piece, ((width-piece.width)//2, (height-piece.height)//2))
    return _filter_at_size(frame, late, settings, settings.panel_grid_width)

def panel_piece(art, box, settings, target=None, guide=None):
    return borders.fit(art, box, target, borders.slide_scale(box.w, box.h, settings.canvas_width), guide)

def summary_canvas(art, boxes, settings, stylized=False, shared_frame=None, target=None, guide=None):
    if shared_frame is not None and len(boxes) > 1:
        grid = settings.model_copy(update={'panel_grid_width': settings.summary_grid_width})
        piece = panel_piece(art, shared_frame, grid, target, guide)
        return panel_canvas(piece, grid, stylized), 'original crop'
    frame, early, late, nearest = _canvas(settings, stylized)
    layout, placements = borders.placements(boxes, settings)
    factor = frame.width / 1080
    for box, (x,y,w,h) in zip(boxes, placements):
        cell = (w * factor, h * factor)
        left, top = round(x*factor), round(y*factor)
        piece = borders.fit(art, box, target, max(cell) / max(box.w, box.h), guide)
        if piece.size != (box.w, box.h):
            # Fit the white rim inside this panel's slot without stretching the drawing.
            scale = min(cell[0] / piece.width, cell[1] / piece.height)
            size = (piece.width * scale, piece.height * scale)
            left += round((cell[0] - size[0]) / 2)
            top += round((cell[1] - size[1]) / 2)
            cell = size
        piece = _piece(piece, early, settings, settings.summary_grid_width)
        frame.paste(resize_piece(piece, cell, nearest), (left, top))
    return _filter_at_size(frame, late, settings, settings.summary_grid_width), layout

def thumbnail(img, edge=1400, pixelated=False):
    thumb = img.convert('RGB')
    thumb.thumbnail((edge,edge), Image.Resampling.NEAREST if pixelated else Image.Resampling.LANCZOS)
    return thumb
