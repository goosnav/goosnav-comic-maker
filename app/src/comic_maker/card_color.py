"""Send only the isolated drawing to Art Bot. Never send the printed card."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from PIL import Image, ImageChops

from . import coloring, imaging

MAX_BYTES = 32 * 1024 * 1024


def _drawing(png, mode):
    if not isinstance(png, bytes) or not 0 < len(png) <= MAX_BYTES:
        raise ValueError('Choose one PNG drawing up to 32 MiB.')
    try:
        with Image.open(BytesIO(png), formats=['PNG']) as image:
            pixels = image.width * image.height
            if image.n_frames != 1 or image.getexif().get(274, 1) != 1:
                raise ValueError('Use a single, upright PNG drawing.')
            if mode == 'luna' and (pixels > 8_000_000 or max(image.size) > 4000):
                raise ValueError('Luna supports 8 megapixels and up to 4,000 pixels per side.')
            if min(image.size) < 6 or max(image.size) > 2400:
                raise ValueError('Use a card drawing between 6 and 2,400 pixels per side.')
            rgba = image.convert('RGBA')
    except (OSError, Image.DecompressionBombError, SyntaxError):
        raise ValueError('Could not read this PNG drawing.') from None

    # Keep colored source ink in the editable scan. Both paid engines derive
    # their own grayscale inputs, without metadata or hidden RGB from the PNG.
    alpha = rgba.getchannel('A')
    paper = Image.new('RGB', rgba.size, 'white')
    paper.paste(rgba, mask=alpha)
    gray = paper.convert('L')
    dark, light = gray.getextrema()
    if dark >= 160 or light < 160:
        raise ValueError('Choose a drawing with dark ink and open areas for color.')
    tinted = ImageChops.difference(paper, gray.convert('RGB')).getbbox()
    return paper if tinted else gray, rgba if alpha.getextrema()[0] < 255 else None


def _cutout(original, gray, painted):
    # Card Maker stores linework on transparency. Keep the ink and the outside
    # alpha, letting paint through only inside outlines. Close tiny scan gaps
    # on a temporary mask, never on the drawing itself.
    ink = cv2.compare(np.asarray(gray), 160, cv2.CMP_LT)
    barrier = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    padded = np.pad(barrier, 1)
    cv2.floodFill(padded, None, (0, 0), 1)
    interior = (padded[1:-1, 1:-1] != 1) & (ink == 0)
    original.paste(painted, mask=Image.fromarray(interior))
    return original


def render(png: bytes, mode: str, api_key: str | None) -> tuple[bytes, bytes]:
    """Return the card PNG and editable layers. Luna provides a PNG only."""
    if mode not in ('local', 'openai', 'luna'):
        raise ValueError('Choose local, Sol or Luna for card coloring.')
    drawing, cutout = _drawing(png, mode)
    with TemporaryDirectory(prefix='card-color-') as temp:
        folder = Path(temp)
        source = folder/'drawing.png'
        drawing.save(source)
        engine = 'api' if mode == 'openai' else mode
        coloring.run_worker(source, folder, engine, None if mode == 'local' else api_key, card=True)
        try:
            painted = coloring.load_composite(folder/'composite.png', drawing.size)
        except (OSError, Image.DecompressionBombError, SyntaxError):
            raise ValueError('Art Bot did not return a usable card image.') from None
        draft = b''
        if mode != 'luna':
            path = folder/'draft.artbot'
            if not path.is_file() or not path.stat().st_size:
                raise ValueError('Art Bot did not return an editable card drawing.')
            draft = path.read_bytes()
    if cutout is not None:
        painted = _cutout(cutout, drawing.convert('L'), painted)
    painted.info.clear()
    return imaging.image_bytes(painted), draft
