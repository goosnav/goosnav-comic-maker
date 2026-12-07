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


def process(frame: Image.Image, style='stock', grain=100, bleed=100, saturation=100, paper_seed=0) -> Image.Image:
    slide = _render(frame, style, grain, bleed, paper_seed)
    if saturation == 100:
        return slide
    return ImageEnhance.Color(slide).enhance(saturation / 100)


def _render(frame, style, grain, bleed, paper_seed):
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

    if style == 'stock':
        stock_rng = np.random.default_rng([int.from_bytes(seed, 'little'), paper_seed])
        stock = _impression(gray.shape, stock_rng)
        return _press(gray, scale, rng, field, grain / 100, bleed / 100, stock)
    if style == 'press':
        return _press(gray, scale, rng, field, grain / 100, bleed / 100)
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
    result = np.empty((height, width, 3), dtype=np.uint8)
    # Paper, black ink, and the absorption of each offset plate in R, G, B.
    for channel, (stock, black, cool, warm) in enumerate((
        (244, 32, 95, 3), (234, 28, 20, 41), (222, 26, 8, 102)
    )):
        background = stock + paper - cool * cyan - warm * gold
        density = background * (1 - ink) + (black + paper * .47) * ink
        result[:, :, channel] = np.clip(density + .5, 0, 255)
    return Image.fromarray(result)


def _press(gray, scale, rng, field, grain, bleed, stock=None):
    # Several sizes of paper pulp remain visible after a phone-sized reduction.
    # Sparse dark pits have softer shoulders than uniform salt-and-pepper noise.
    h, w = gray.shape
    fiber = field(1.35, 2.8)
    pulp = field(3.6, 4.2)
    paper = 12 * fiber + 8 * pulp + 4 * field(15, 19)
    paper += 6 * rng.standard_normal(gray.shape, dtype=np.float32)
    paper -= 34 * np.maximum(fiber + .45 * pulp - 2.05, 0) ** 2
    if stock is not None:
        # The same fibers interrupt ink coverage and shade the exposed sheet.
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

    # Disturb the outline slightly where ink catches on the paper. Keep the
    # central black impression intact even at the strongest color setting.
    ink = sample(1 - gray.astype(np.float32) / 255,
                 .34 * fiber + .23 * pulp, .38 * field(2, 1.6))
    ink = np.minimum(1, blur(ink, .62) * (1.12 + .045 * fiber))
    del pulp
    if bleed:
        # The reference has yellow above and left of the type, turquoise below
        # and right. Registration wanders across the sheet. Diffusion and
        # uneven coverage keep the secondary impressions from looking stamped.
        spread = .68 * blur(ink, 1.04) + .32 * blur(ink, 2.35)
        spread *= np.clip(1 + .10 * fiber + .08 * field(6, 7), .65, 1.3)
        dx = 2.28 + .48 * field(95, 110)
        dy = 2.75 + .54 * field(125, 92)
        strength = min(1, bleed) ** .65 * (1 + .18 * (bleed - 1))
        cyan = strength * sample(spread, -bleed * dx, -bleed * dy)
        gold = strength * sample(spread, bleed * (dx + .24 * field(42, 55)), bleed * dy)
        del spread, dx, dy
        # A faint warm/cool shift also crosses the ink itself.
        split = gold - cyan
    else:
        cyan = gold = split = 0
    del fiber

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
