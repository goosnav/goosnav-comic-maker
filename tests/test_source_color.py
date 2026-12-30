"""Finished art should not need an Art Bot pass to stay in color."""
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import imaging, pipeline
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


@pytest.mark.parametrize('pencil', [False, True])
def test_all_exports_prints_the_finished_sheets_once(artwork, pencil):
    source, root, store = artwork
    slides = Settings(pencil_to_ink=pencil, pixel_grid=False, newsprint=True,
                      paper_seed=27, normalize_borders=True).model_copy(update={'canvas_width': 432})
    all_outputs = slides.model_copy(update={'filter_all': True})
    meta = pipeline.preview(source, slides, store)
    boxes = meta['boxes']
    assert len(boxes) == 2
    targets = dict(count=2, panel=6, summary=3, print=.36)

    # The existing slide-only press is the reference. Extending its scope
    # must not change the size of the fibers or leave blank paper outside a crop.
    reference = pipeline.process(source, root, slides, store, border_targets=targets)
    result = pipeline.process(source, root, all_outputs, store, border_targets=targets)
    target = Path(result['output'])
    stylized = next(target.glob('stylized-carousel-*'))
    assert result['stages']['stylized-carousel']['files'] == reference['stages']['stylized-carousel']['files']
    preview = pipeline.render_preview(store, meta['id'], boxes, all_outputs, border_targets=targets)
    folder = store.root/'previews'/preview['id']
    for slot, name in [(1, 'regular'), (3, 'summary')]:
        filename = f'image-{slot}.png'
        proof, _ = pipeline.filter_preview(store, meta['id'], boxes, all_outputs, summary=slot == 3,
                                           border_targets=targets)
        with Image.open(stylized/filename) as slide, Image.open(folder/f'{name}.png') as shown:
            np.testing.assert_array_equal(slide, proof)
            np.testing.assert_array_equal(slide, shown)
            assert np.asarray(slide)[:6].std() > 4
            if slot == 3:
                assert np.asarray(slide)[200:300, 214:218].std() > 4
            with Image.open(target/'regular-carousel'/filename) as regular:
                assert regular == slide

    proof, _ = pipeline.filter_preview(store, meta['id'], boxes, all_outputs, page=True, border_targets=targets)
    with Image.open(root/'all-full-size-pages/art.png') as full:
        np.testing.assert_array_equal(full, proof)
        assert np.asarray(full)[:10].std() > 4
    # The crop needs its own impression, after the borders have been adjusted.
    plain = all_outputs.model_copy(update={'newsprint': False})
    pipeline.process(source, root, plain, store, border_targets=targets)
    with Image.open(target/'print/comic.png') as crop:
        expected = imaging.finish_print(crop, boxes, all_outputs)
    pipeline.process(source, root, all_outputs, store, border_targets=targets)
    with Image.open(target/'print/comic.png') as crop:
        np.testing.assert_array_equal(crop, expected)
    assert pipeline.process(source, root, all_outputs, store, border_targets=targets)['cached']
