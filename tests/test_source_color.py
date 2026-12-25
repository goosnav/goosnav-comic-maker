"""Finished art should not need an Art Bot pass to stay in color."""
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import pipeline
from comic_maker.settings import Settings, Store


COLORS = [(232, 64, 28), (18, 72, 233)]


@pytest.fixture
def artwork(tmp_path):
    source = tmp_path / 'art.png'
    page = Image.new('RGB', (520, 300), 'white')
    pen = ImageDraw.Draw(page)
    for x, color in zip((15, 275), COLORS):
        pen.rectangle((x, 20, x + 225, 260), outline=(90,) * 3, width=5)
        pen.ellipse((x + 36, 55, x + 188, 213), fill=color)
    page.save(source)

    return source, pipeline.create_run(tmp_path / 'out'), Store(tmp_path / 'state')


def assert_red_and_blue(path):
    with Image.open(path) as image:
        assert image.mode == 'RGB'
        pixels = np.asarray(image, dtype=np.int16)
        red_minus_blue = pixels[:, :, 0] - pixels[:, :, 2]
        assert (red_minus_blue > 100).sum() > 100 and (red_minus_blue < -100).sum() > 100


def test_switch_from_pencil_to_finished_art_in_same_run(artwork):
    source, root, store = artwork
    pencil = Settings(pixel_grid=False).model_copy(update={'canvas_width': 216})
    ink_preview = pipeline.preview(source, pencil, store)
    ink = pipeline.process(source, root, pencil, store)
    target = Path(ink['output'])
    with Image.open(target / 'print/full-page.png') as image:
        assert image.mode == '1' and image.getpixel((15, 130)) == 0

    finished = pencil.model_copy(update={'pencil_to_ink': False})
    preview = pipeline.preview(source, finished, store)
    assert preview['boxes'] == ink_preview['boxes'] and preview['id'] != ink_preview['id']
    # The open filter editor reuses the original preview ID as switches change.
    proof, status = pipeline.filter_preview(store, ink_preview['id'], ink_preview['boxes'], finished)
    assert status == 'off' and proof.getpixel((108, 135)) == COLORS[0]
    restored, _ = pipeline.filter_preview(store, preview['id'], preview['boxes'], pencil, page=True)
    with Image.open(target / 'print/full-page.png') as image:
        assert restored.tobytes() == image.convert('RGB').tobytes()
    result = pipeline.process(source, root, finished, store)
    assert all(stage['files'] != ink['stages'][name]['files'] for name, stage in result['stages'].items())
    assert pipeline.process(source, root, finished, store)['cached']
    for path in (root / 'all-full-size-pages/art.png', target / 'print/full-page.tif'):
        with Image.open(path) as image, Image.open(source) as page:
            assert image.mode == 'RGB' and image.tobytes() == page.tobytes()
    assert_red_and_blue(target / 'print/comic.png')
    stylized = next(target.glob('stylized-carousel-*'))
    for folder in (target / 'regular-carousel', stylized):
        for slot, color in enumerate(COLORS, 1):
            with Image.open(folder / f'image-{slot}.png') as image:
                assert image.getpixel((108, 135)) == color
        assert_red_and_blue(folder / 'image-3.png')


def test_print_effects_can_extend_from_stylized_slides_to_every_export(artwork):
    source, root, store = artwork
    slides = Settings(pencil_to_ink=False, pixel_grid=False, dither='floyd',
                      newsprint=True).model_copy(update={'canvas_width': 216})
    first = pipeline.process(source, root, slides, store)
    target = Path(first['output'])
    summary = next(target.glob('stylized-carousel-*/image-3.png'))
    assert_red_and_blue(summary)
    with Image.open(target / 'print/full-page.png') as image, Image.open(source) as page:
        assert image.tobytes() == page.tobytes()

    everywhere = slides.model_copy(update={'filter_all': True})
    result = pipeline.process(source, root, everywhere, store)
    assert all(stage['files'] != first['stages'][name]['files'] for name, stage in result['stages'].items())
    assert_red_and_blue(root / 'all-full-size-pages/art.png')
    assert_red_and_blue(target / 'regular-carousel/image-3.png')
    meta = pipeline.preview(source, everywhere, store)
    proof, _ = pipeline.filter_preview(store, meta['id'], meta['boxes'], everywhere, summary=True)
    with Image.open(summary) as image:
        assert proof.tobytes() == image.tobytes()
