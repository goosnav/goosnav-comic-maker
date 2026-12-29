"""Native crop behavior and parity with the Book Maker frame processor."""
import json
from pathlib import Path
import shutil
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageOps
import pytest

from comic_maker import frames


def panel(widths, margin=0, mode='RGB'):
    piece = Image.new(mode, (140, 106), 'white')
    pen = ImageDraw.Draw(piece)
    t, r, b, l = widths
    x, y = piece.width - margin, piece.height - margin
    ink = (15, 57, 80) if mode == 'RGB' else 'black'
    for x1, y1, x2, y2 in [(margin, margin, x, margin+t), (x-r, margin, x, y),
                           (margin, y-b, x, y), (margin, margin, margin+l, y)]:
        if x2 > x1 and y2 > y1:
            pen.rectangle((x1, y1, x2-1, y2-1), fill=ink)
    return piece


@pytest.mark.parametrize('mode', ['1', 'L', 'RGB'])
def test_tight_frame_grows_outward_and_preserves_inner_art(mode):
    piece = panel([2]*4, mode=mode)
    ImageDraw.Draw(piece).rectangle((48, 2, 76, 30), fill='black')
    before = piece.copy()
    grown = frames.normalize(piece, 5, pad=5)
    assert grown.size == (150, 116) and grown.mode == mode
    assert frames.measure(grown) == [5]*4
    assert grown.crop((5, 5, 145, 111)) == before == piece
    assert grown.getpixel((2, 2)) == piece.getpixel((0, 0))
    assert frames.normalize(grown, 2) == ImageOps.expand(before, 5, fill='white')


@pytest.mark.parametrize('widths,margin', [([0, 2, 2, 2], 0), ([3]*4, 24), ([0]*4, 0)])
def test_unreliable_frame_skips_padding_and_drawing(widths, margin):
    piece = panel(widths, margin)
    ImageDraw.Draw(piece).text((45, 46), 'Artwork', fill='black')
    assert frames.measure(piece) == []
    assert frames.normalize(piece, 4, pad=5) is piece


def test_solid_banner_touching_a_frame_is_not_erased():
    piece = panel([3]*4)
    ImageDraw.Draw(piece).rectangle((8, 3, 131, 9), fill='black')
    assert frames.measure(piece) == [3]*4
    trimmed = frames.normalize(piece, 1.5)
    assert trimmed.crop((3, 3, 137, 103)) == piece.crop((3, 3, 137, 103))
    assert trimmed.getpixel((65, 1)) == (135, 156, 168)


@pytest.mark.skipif(not shutil.which('node'), reason='Node is optional for JS parity only')
@pytest.mark.parametrize('widths,target', [([2]*4, 5), ([1, 7, 1, 7], 4), ([6, 4, 3, 5], 2.5)])
def test_matches_book_maker_pixels(widths, target):
    piece = panel(widths, margin=4)
    ImageDraw.Draw(piece).rectangle((56, 4, 60, 32), fill='black')
    padded = ImageOps.expand(piece, 6, fill='white')
    script = """
        import {readFileSync} from 'node:fs';
        const source = readFileSync('./app/makers/src/book/frame-width.js');
        const {normalizeFrame} = await import('data:text/javascript;base64,' + source.toString('base64'));
        const data = new Uint8ClampedArray(readFileSync(0));
        const frame = normalizeFrame({width:152, height:118, data}, +process.argv[1], 6, {thin:true});
        console.error(JSON.stringify(frame.widths));
        process.stdout.write(Buffer.from(data));
    """
    result = subprocess.run(['node', '--input-type=module', '-e', script, str(target)],
                            input=padded.convert('RGBA').tobytes(), capture_output=True,
                            cwd=Path(__file__).resolve().parents[1], check=True)
    assert frames.measure(piece) == json.loads(result.stderr) == widths
    expected = Image.frombytes('RGBA', padded.size, result.stdout).convert('RGB')
    np.testing.assert_array_equal(frames.normalize(piece, target, 6), expected)
