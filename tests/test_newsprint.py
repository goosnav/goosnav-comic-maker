from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import imaging, pipeline, red_sun
from comic_maker.settings import Settings, Store


def strip():
    page = Image.new('L', (800, 460), 'white')
    pen = ImageDraw.Draw(page)
    for x in (35, 435):
        pen.rectangle((x, 40, x + 320, 420), outline='black', width=4)
        pen.text((x + 60, 80), 'HELLO!', fill='black')
        pen.ellipse((x + 40, 140, x + 240, 360), outline='black', width=3)
    return page


def test_newsprint_preserves_dark_ink_and_adds_textured_paper():
    settings = Settings()
    assert settings.pixel_grid and not settings.newsprint
    panel = strip().crop((35, 40, 356, 421)).convert('1')
    default = imaging.panel_canvas(panel, settings, stylized=True)
    assert default.mode == '1'
    settings = Settings(newsprint=True, pixel_grid=False)
    rendered = imaging.panel_canvas(panel, settings, stylized=True)
    assert rendered.mode == 'RGB' and rendered.size == (2160, 2700)
    # The margin is blank in the drawing. Check grain and paper warmth there,
    # independently of the contrast supplied by the black artwork.
    paper = np.asarray(rendered.crop((0, 0, 2160, 40)))
    assert paper[:, :, 0].mean() > paper[:, :, 2].mean()
    assert paper.mean() > 200 and paper[:, :, 1].std() > 1
    assert rendered.convert('L').getextrema()[0] < 70


def test_newsprint_refreshes_only_drawn_social_slides(tmp_path):
    source = tmp_path/'strip.png'
    strip().save(source)
    card = tmp_path/'cta.png'
    Image.new('RGB', (80, 100), 'red').save(card)
    store = Store(tmp_path/'state')
    root = pipeline.create_run(tmp_path/'exports')
    # Use small canvases for repeated renders of the same batch.
    plain = Settings(extra_slide_mode='files', extra_slide_files=[str(card)]).model_copy(
        update={'canvas_width': 432, 'panel_grid_width': 64, 'summary_grid_width': 96})
    before = pipeline.process(source, root, plain, store)
    assert before['panel_count'] == 2
    textured = plain.model_copy(update={'newsprint': True})
    after = pipeline.process(source, root, textured, store)
    for phase in ('full-page', 'comic-crop', 'regular-carousel'):
        assert before['stages'][phase] == after['stages'][phase]
    slides = pipeline.carousel_slides(next(Path(after['carousel_output']).iterdir()))
    assert len(slides) == 4
    assert slides[2].read_bytes() == card.read_bytes()
    for slide in (slides[0], slides[1], slides[3]):
        with Image.open(slide) as image:
            assert image.mode == 'RGB'
    assert pipeline.process(source, root, textured, store)['cached']
    # Force a fresh render and verify that the simulated grain is repeatable.
    slide = next(Path(after['output']).glob('stylized-carousel*/image-1.png'))
    slide.unlink()
    assert pipeline.process(source, root, textured, store)['files'] == after['files']
    smooth = textured.model_copy(update={'pixel_grid': False})
    updated = pipeline.process(source, root, smooth, store)
    for name, digest in after['stages']['stylized-carousel']['files'].items():
        if not name.endswith('image-3.png'):
            assert updated['files'][name] != digest
    assert pipeline.process(source, root, plain, store)['files'] == before['files']


def test_summary_only_and_editor_use_the_same_newsprint(tmp_path, monkeypatch):
    def unexpected_grid(*args):
        pytest.fail('Pixel grid is disabled')

    monkeypatch.setattr(red_sun, 'process', unexpected_grid)
    source = tmp_path/'strip.png'
    strip().save(source)
    store = Store(tmp_path/'state')
    plain = Settings(export_mode='single', single_output='all-social-summaries',
                     pixel_grid=False).model_copy(update={'canvas_width': 432})
    root = pipeline.create_run(tmp_path/'exports', plain)
    before = pipeline.process(source, root, plain, store)
    settings = plain.model_copy(update={'newsprint': True})
    after = pipeline.process(source, root, settings, store)
    assert after['files'] != before['files']
    meta = pipeline.preview(source, settings, store)
    preview = pipeline.render_preview(store, meta['id'], meta['boxes'], settings)
    folder = store.root/'previews'/preview['id']
    with Image.open(Path(after['summary_output'])/'strip.png') as exported, Image.open(folder/'summary.png') as shown:
        assert exported.mode == 'RGB'
        assert np.array_equal(np.asarray(exported), np.asarray(shown))
    with Image.open(folder/'stylized.png') as image:
        assert image.getcolors(256) is None
