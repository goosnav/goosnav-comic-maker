"""Simulate a scanned newspaper impression on the finished social slide."""
import hashlib

import cv2
import numpy as np
from PIL import Image


def process(frame: Image.Image) -> Image.Image:
    gray = np.asarray(frame.convert('L'))
    height, width = gray.shape
    # Different pages get different paper, but reopening or retrying a page
    # reproduces the same impression. All distances are relative to slide width.
    seed = hashlib.blake2b(gray, digest_size=8).digest()
    rng = np.random.default_rng(int.from_bytes(seed, 'little'))
    scale = width / 1280

    def grain(x_size, y_size):
        shape = (max(1, round(height / (y_size * scale))),
                 max(1, round(width / (x_size * scale))))
        samples = rng.standard_normal(shape, dtype=np.float32)
        return cv2.resize(samples, (width, height), interpolation=cv2.INTER_CUBIC)

    # Short fibers, fine scanner noise and slower variation in the paper stock.
    fibers = grain(1.2, 2.5)
    paper = 9 * fibers + 5 * grain(2.8, 5) + 3 * grain(16, 19)
    paper += 5 * rng.standard_normal(gray.shape, dtype=np.float32)
    paper -= 24 * np.maximum(fibers - 2.3, 0) ** 2

    # Ink follows the tooth of the paper. Keep displacements small enough to
    # preserve the counters in lettering and the gaps between hatch marks.
    ink = 1 - gray.astype(np.float32) / 255
    x = np.arange(width, dtype=np.float32) + scale * (.29 * fibers + .17 * grain(4, 5))
    y = np.arange(height, dtype=np.float32)[:, None] + scale * .29 * grain(1.8, 1.3)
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
