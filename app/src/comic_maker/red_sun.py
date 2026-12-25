"""Grid processing adapted from Goosnav Red Sun core.py.

Keep the original monochrome Lanczos reduction and threshold by default.
The bicubic treatment also handles color. The compositor performs enlargement.
"""
import numpy as np
from PIL import Image, ImageFilter

def otsu_threshold(gray):
    hist = gray.histogram()
    total = sum(hist)
    sum_total = sum(i * hist[i] for i in range(256))
    sum_bg = weight_bg = 0
    best_variance, threshold = -1., 128
    for i in range(256):
        weight_bg += hist[i]
        if weight_bg == 0:
            continue
        weight_fg = total - weight_bg
        if weight_fg == 0:
            break
        sum_bg += i * hist[i]
        variance = weight_bg * weight_fg * (sum_bg / weight_bg - (sum_total-sum_bg) / weight_fg) ** 2
        if variance > best_variance:
            best_variance, threshold = variance, i
    return threshold

def process(image, grid_width=None, dither='none', *, bicubic=False, strength=100):
    # The original Red Sun treatment always works in monochrome. The bicubic
    # grid can also follow Art Bot or paper, so keep those pixels in color.
    if not bicubic or image.mode != 'RGB':
        image = image.convert('L')
    if grid_width and image.width > grid_width:
        size = (grid_width, max(1, round(image.height * grid_width / image.width)))
        image = image.resize(size, Image.Resampling.BICUBIC if bicubic else Image.Resampling.LANCZOS)
    return screen(image, dither, strength, grid=True)

def screen(image, method, strength, *, grid=False):
    if method == 'none' or not strength:
        return quantize(image, 'none') if grid else image
    # A standalone screen needs edge tones even on a cleaned binary scan.
    source = image.convert('L').filter(ImageFilter.GaussianBlur(.75)) if image.mode == '1' else image
    dots = quantize(source, method)
    if strength == 100:
        return dots
    # Mix against the same grid with its normal threshold, or the unaltered
    # source for a standalone screen. Leave RGB pigments in color.
    base = quantize(image, 'none') if grid else image
    if dots.mode == '1':
        base, dots = base.convert('L'), dots.convert('L')
    return Image.blend(base, dots, strength / 100)

def quantize(image, dither):
    color = image.mode == 'RGB'
    if color and dither == 'none':
        return image
    if dither == 'floyd':
        if color:
            return image.convert('P', palette=Image.Palette.WEB, dither=Image.Dither.FLOYDSTEINBERG).convert('RGB')
        return image.convert('1', dither=Image.Dither.FLOYDSTEINBERG)
    if dither == 'ordered':
        # A repeating 4x4 Bayer screen. Process each phase as a strided view
        # to avoid allocating a full-size threshold map for native grids.
        screen = ((0, 8, 2, 10), (12, 4, 14, 6), (3, 11, 1, 9), (15, 7, 13, 5))
        pixels = np.asarray(image)
        dots = np.empty_like(pixels, dtype=np.uint8 if color else bool)
        for y, row in enumerate(screen):
            for x, level in enumerate(row):
                phase = pixels[y::4, x::4]
                if color:
                    # Six levels per channel, the same palette as Floyd above.
                    table = ((np.arange(256) * 5 + 16 * level + 8) // 255 * 51).astype(np.uint8)
                    dots[y::4, x::4] = table[phase]
                else:
                    dots[y::4, x::4] = phase >= 16 * level + 8
        return Image.fromarray(dots)
    threshold = otsu_threshold(image)
    return image.point(lambda p: 255 if p > threshold else 0, mode='1')
