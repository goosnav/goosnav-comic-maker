"""Simulate a scanned newspaper impression on the finished social slide."""
import hashlib
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageEnhance


@lru_cache(maxsize=1)
def _stock():
    with Image.open(Path(__file__).with_name('newsprint-stock.jpg')) as image:
        return np.asarray(image)


def _impression(shape, rng):
    # Sample one continuous sheet across the entire slide, including gutters.
    stock = np.rot90(_stock(), int(rng.integers(4)))
    if rng.integers(2):
        stock = np.fliplr(stock)
    h, w = shape
    factor = rng.uniform(.74, .95) * min(stock.shape) / max(h, w)
    rows, cols = max(1, round(h * factor)), max(1, round(w * factor))
    y = rng.integers(stock.shape[0] - rows + 1)
    x = rng.integers(stock.shape[1] - cols + 1)
    patch = stock[y:y + rows, x:x + cols]
    return (cv2.resize(patch, (w, h), interpolation=cv2.INTER_CUBIC).astype(np.float32) - 145) / 30


# Size of the grain relative to a 1280-pixel reference and its contrast.
# Each sheet was assembled from unprinted areas of a different reference.
PAPERS = {'sunday': (1.0, 1.14), 'fine': (.70, .83), 'daily': (1.16, 1.27)}


@lru_cache(maxsize=3)
def _sheet(style):
    with Image.open(Path(__file__).with_name(f'grain-{style}.jpg')) as image:
        return np.asarray(image)


def _paper_grain(shape, style, rng, scale):
    sheet = _sheet(style)
    if rng.integers(2):
        sheet = np.fliplr(sheet)
    if rng.integers(2):
        sheet = np.flipud(sheet)
    # Take a single continuous crop. At larger sizes the fibers enlarge
    # with the page, so the material never repeats across a wide gutter.
    size, contrast = PAPERS[style]
    h, w = shape
    pitch = max(size * scale * rng.uniform(.95, 1.05),
                h / sheet.shape[0], w / sheet.shape[1])
    rows, cols = max(1, round(h / pitch)), max(1, round(w / pitch))
    y = rng.integers(sheet.shape[0] - rows + 1)
    x = rng.integers(sheet.shape[1] - cols + 1)
    sampled = cv2.resize(sheet[y:y + rows, x:x + cols], (w, h), interpolation=cv2.INTER_CUBIC)
    return (sampled.astype(np.float32) - 150) * (contrast / 3.4)


def _print_plates(gray, ink, paper, cyan, gold, saturation, tone):
    # Only exposed color plates contribute chroma. Solid ink and bare paper
    # stay neutral even at maximum saturation. Warmth is a separate paper tint.
    # Pinholes in a solid black region carry only the ink luminance.
    if tone == 'neutral':
        saturation = np.float32(saturation) * (cv2.dilate(gray, None) > 0)
    base = 235 + paper
    black = 30 + .36 * paper
    result = np.empty((*ink.shape, 3), dtype=np.uint8)
    # Luminance losses for cyan and yellow, followed by their RGB deviations.
    light = base - 40 * cyan - 28 * gold
    warmth = (7, -1, -7) if tone == 'warm' else (0, 0, 0)
    for channel, (cool, yellow) in enumerate(((-63, 29), (27, 8), (26, -90))):
        exposed = light + warmth[channel] + saturation * (cool * cyan + yellow * gold)
        density = exposed * (1 - ink) + black * ink
        result[:, :, channel] = np.clip(density + .5, 0, 255)
    return Image.fromarray(result)


def process(frame: Image.Image, style='sunday', grain=100, bleed=100, saturation=100,
            paper_seed=0, paper_tone='neutral') -> Image.Image:
    slide = _render(frame, style, grain, bleed, paper_seed, paper_tone, saturation / 100)
    # Earlier warm finishes applied saturation to the entire scanned image.
    if style in PAPERS or paper_tone == 'neutral' or saturation == 100:
        return slide
    return ImageEnhance.Color(slide).enhance(saturation / 100)


def _render(frame, style, grain, bleed, paper_seed, tone, saturation):
    """Render at export resolution so the paper continues across panel gutters."""
    gray = np.asarray(frame.convert('L'))
    height, width = gray.shape
    # Different pages get different paper, but reopening or retrying a page
    # reproduces the same impression. All distances are relative to slide width.
    seed = hashlib.blake2b(gray, digest_size=8).digest()
    rng = np.random.default_rng(int.from_bytes(seed, 'little'))
    scale = width / 1280

    def field(x_size, y_size):
        shape = (max(1, round(height / (y_size * scale))),
                 max(1, round(width / (x_size * scale))))
        samples = rng.standard_normal(shape, dtype=np.float32)
        return cv2.resize(samples, (width, height), interpolation=cv2.INTER_CUBIC)

    if style in PAPERS:
        paper_rng = np.random.default_rng([int.from_bytes(seed, 'little'), paper_seed])
        texture = _paper_grain(gray.shape, style, paper_rng, scale)
        rng = paper_rng
        return _press(gray, scale, rng, field, grain / 100, bleed / 100,
                      texture=texture, style=style, tone=tone, saturation=saturation)
    if style == 'stock':
        stock_rng = np.random.default_rng([int.from_bytes(seed, 'little'), paper_seed])
        stock = _impression(gray.shape, stock_rng)
        return _press(gray, scale, rng, field, grain / 100, bleed / 100, stock, tone=tone, saturation=saturation)
    if style == 'press':
        return _press(gray, scale, rng, field, grain / 100, bleed / 100, tone=tone, saturation=saturation)
    if style != 'original':
        raise ValueError('Unknown newsprint style')

    # Preserve the first release, including its random sampling order.
    # Short fibers, fine scanner noise and slower variation in the paper stock.
    fibers = field(1.2, 2.5)
    paper = 9 * fibers + 5 * field(2.8, 5) + 3 * field(16, 19)
    paper += 5 * rng.standard_normal(gray.shape, dtype=np.float32)
    paper -= 24 * np.maximum(fibers - 2.3, 0) ** 2

    # Ink follows the tooth of the paper. Keep displacements small enough to
    # preserve the counters in lettering and the gaps between hatch marks.
    ink = 1 - gray.astype(np.float32) / 255
    x = np.arange(width, dtype=np.float32) + scale * (.29 * fibers + .17 * field(4, 5))
    y = np.arange(height, dtype=np.float32)[:, None] + scale * .29 * field(1.8, 1.3)
    ink = cv2.remap(ink, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    ink = cv2.GaussianBlur(ink, (0, 0), max(.35, .46 * scale))
    ink = np.minimum(1, ink * 1.12)

    # Slightly displaced color plates peek out on opposite sides of the black
    # impression. The black plate stays continuous even on a one-pixel stroke.
    def plate(dx, dy):
        matrix = np.float32([[1, 0, dx * scale], [0, 1, dy * scale]])
        return cv2.warpAffine(ink, matrix, (width, height), borderMode=cv2.BORDER_REPLICATE)

    cyan = plate(-1.25, 1.1)
    gold = plate(1.05, -1.05)
    if tone == 'neutral':
        return _print_plates(gray, ink, paper, cyan, gold, saturation, tone)
    result = np.empty((height, width, 3), dtype=np.uint8)
    # Paper, black ink, and the absorption of each offset plate in R, G, B.
    for channel, (stock, black, cool, warm) in enumerate((
        (244, 32, 95, 3), (234, 28, 20, 41), (222, 26, 8, 102)
    )):
        background = stock + paper - cool * cyan - warm * gold
        density = background * (1 - ink) + (black + paper * .47) * ink
        result[:, :, channel] = np.clip(density + .5, 0, 255)
    return Image.fromarray(result)


def _press(gray, scale, rng, field, grain, bleed, stock=None, *, texture=None, style=None, tone, saturation):
    h, w = gray.shape
    if texture is not None:
        # Fine paper tooth affects the ink edge without large cloudy patches.
        # Light changes gradually across a scan. Fine scanner noise breaks up
        # repeated individual fibers without adding broad paper stains.
        paper = grain * (texture + 1.65 * field(42, 58)
                         + 2.2 * rng.standard_normal(gray.shape, dtype=np.float32))
        fiber = texture / 10
        pulp = field(2, 3) * .35
    else:
        fiber = field(1.35, 2.8)
        pulp = field(3.6, 4.2)
        paper = 12 * fiber + 8 * pulp + 4 * field(15, 19)
        paper += 6 * rng.standard_normal(gray.shape, dtype=np.float32)
        paper -= 34 * np.maximum(fiber + .45 * pulp - 2.05, 0) ** 2
        if stock is not None:
            paper = 18 * stock + .29 * paper
            fiber = .7 * stock + .3 * fiber
        paper *= grain
        tint = grain * (3 * field(2, 3) + 2 * field(9, 11))

    def blur(mask, radius):
        return cv2.GaussianBlur(mask, (0, 0), max(.32, radius * scale))

    def sample(mask, dx, dy):
        x = np.arange(w, dtype=np.float32) + scale * dx
        y = np.arange(h, dtype=np.float32)[:, None] + scale * dy
        return cv2.remap(mask, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    source = 1 - gray.astype(np.float32) / 255
    if texture is None:
        ink = sample(source, .34 * fiber + .23 * pulp, .38 * field(2, 1.6))
        ink = np.minimum(1, blur(ink, .62) * (1.12 + .045 * fiber))
    else:
        # Pressure varies across a sheet. The fibers that shade the paper also
        # affect the shape and density of the impression at that location.
        pressure = np.clip(field(60, 85) * .55 + field(13, 21) * .25, -1, 1)
        tooth = fiber * grain
        roughness = {'fine': .16, 'sunday': .29, 'daily': .37}[style]
        ink = sample(source, roughness * (tooth + pulp), roughness * field(2, 1.6))
        if style == 'fine':
            # A tight impression keeps fine lettering crisp.
            ink = blur(ink, .43) * (1.07 + .035 * pressure)
        elif style == 'sunday':
            # A soft second edge follows the pressure of the black plate.
            gain = np.clip(.18 + .09 * pressure + .045 * tooth, 0, .38)
            ink += gain * (cv2.dilate(ink, None) - ink)
            ink = blur(ink, .56) * (1.08 + .055 * pressure)
            del gain
        else:
            # Absorbent stock wicks along the fibers. Sparse dry spots let
            # the paper show through dense ink without breaking thin strokes.
            wick = cv2.GaussianBlur(ink, (0, 0), max(.32, .52 * scale),
                                    sigmaY=max(.32, 1.18 * scale))
            ink = np.maximum(blur(ink, .60), wick * (1.13 + .10 * pressure))
            ink *= 1 - np.clip((tooth - 1.1 - .35 * pressure) * .11, 0, .28)
            del wick
        ink = np.minimum(1, ink)
        del pressure, tooth
    del source
    del pulp
    if bleed:
        # The reference has yellow above and left of the type, turquoise below
        # and right. Registration wanders across the sheet. Diffusion and
        # uneven coverage keep the secondary impressions from looking stamped.
        if texture is not None:
            spread = .84 * blur(ink, .53) + .16 * blur(ink, 1.23)
            distance = bleed * .67
        else:
            distance = bleed
            spread = .68 * blur(ink, 1.04) + .32 * blur(ink, 2.35)
        spread *= np.clip(1 + .10 * fiber + .08 * field(6, 7), .65, 1.3)
        dx = 2.28 + .48 * field(95, 110)
        dy = 2.75 + .54 * field(125, 92)
        strength = min(1, bleed) ** .65 * (1 + .18 * (bleed - 1))
        cyan = strength * sample(spread, -distance * dx, -distance * dy)
        gold = strength * sample(spread, distance * (dx + .24 * field(42, 55)), distance * dy)
        del spread, dx, dy

    else:
        cyan = gold = 0
    del fiber
    if texture is not None or tone == 'neutral':
        return _print_plates(gray, ink, paper, cyan, gold, saturation, tone)

    split = gold - cyan
    result = np.empty((h, w, 3), dtype=np.uint8)
    for c, (stock, hue, black, cool, warm, edge) in enumerate((
        (245,  .6, 37, 101, -3,  19),
        (233, -.6, 25,  12, 29,   1),
        (225, 1.0, 29,  10, 104, -10),
    )):
        background = stock + paper + hue * tint - cool * cyan - warm * gold
        density = background * (1 - ink) + (black + .43 * paper + edge * split) * ink
        result[:, :, c] = np.clip(density + .5, 0, 255)
    return Image.fromarray(result)
