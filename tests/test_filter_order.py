from io import BytesIO
from itertools import permutations

import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import imaging, newsprint, red_sun
from comic_maker.detector_base import Box
from comic_maker.settings import FILTER_ORDER, Settings


BOXES = [Box(0, 0, 96, 128), Box(96, 0, 96, 128)]


def strip():
    page = Image.new('1', (192, 128), 'white')
    pen = ImageDraw.Draw(page)
    for box in BOXES:
        pen.ellipse((box.x + 10, 12, box.x + 84, 110), outline='black', width=3)
    return page


def test_one_bicubic_grid_preserves_scan_coordinates_before_color():
    page = strip()
    settings = Settings(auto_color=True, panel_grid_width=48, newsprint=True)
    prepared = imaging.before_color(page, BOXES, settings)
    grid = page.convert('L').resize((96, 64), Image.Resampling.BICUBIC)
    expected = red_sun.process(grid).resize(page.size, Image.Resampling.NEAREST)
    assert prepared.mode == '1' and prepared.size == page.size
    assert prepared.tobytes() == expected.tobytes() != page.tobytes()
    assert imaging.filter_steps(settings) == ['newsprint']
    assert imaging.before_color(page, BOXES, Settings()) is page


@pytest.mark.parametrize('method', ['ordered', 'floyd'])
def test_color_survives_every_filter_order(method):
    for order in permutations(FILTER_ORDER):
        settings = Settings(auto_color=True, filter_order=order, dither=method, newsprint=True,
                            panel_grid_width=48, summary_grid_width=64).model_copy(update={'canvas_width': 160})
        page = imaging.before_color(strip(), BOXES, settings).convert('RGB')
        # Simulate a single correction on the draft, between the two passes.
        ImageDraw.Draw(page).rectangle((29, 36, 66, 80), fill=(231, 92, 139))
        panel = imaging.panel_canvas(imaging.crop_panel(page, BOXES[0]), settings, True)
        summary, _ = imaging.summary_canvas(page, BOXES, settings, True)
        for image in (panel, summary):
            assert image.size == (160, 200) and image.mode == 'RGB', order
            patch = np.asarray(image).astype(np.int16)
            assert (patch[:, :, 0] - patch[:, :, 1]).max() > 90, order


def test_dithering_is_independent_and_can_screen_the_paper():
    page = strip()
    settings = Settings(pixel_grid=False).model_copy(update={'canvas_width': 160})
    outputs = set()
    for method in ('none', 'ordered', 'floyd'):
        slide = imaging.panel_canvas(page, settings.model_copy(update={'dither': method}), True)
        outputs.add(slide.convert('L').tobytes())
    assert len(outputs) == 3
    first = settings.model_copy(update={'dither': 'ordered', 'newsprint': True})
    last = first.model_copy(update={'filter_order': ['newsprint', 'color', 'pixel_grid', 'dither']})
    assert imaging.panel_canvas(page, first, True).tobytes() != imaging.panel_canvas(page, last, True).tobytes()


def test_all_exports_keeps_source_grid_and_screens_the_finished_paper():
    settings = Settings(filter_all=True, newsprint=True, dither='ordered', panel_grid_width=48,
                        filter_order=['pixel_grid', 'color', 'newsprint', 'dither']).model_copy(
                            update={'canvas_width': 160})
    assert imaging.filter_steps(settings, before=True) == ['pixel_grid']
    assert imaging.print_steps(settings) == ['newsprint', 'dither']
    page = imaging.before_color(strip(), BOXES, settings)
    assert page.mode == '1' and page.size == strip().size
    no_screen = settings.model_copy(update={'dither_enabled': False})
    for render in (lambda s: imaging.finish_print(page, BOXES, s),
                   lambda s: imaging.panel_canvas(page, s),
                   lambda s: imaging.summary_canvas(page, BOXES, s, True)[0]):
        assert render(settings) == red_sun.screen(render(no_screen), 'ordered', 100)

    # A saved scope must not change an explicit pre-Art Bot paper pass.
    auto = settings.model_copy(update={'auto_color': True,
                                       'filter_order': ['pixel_grid', 'newsprint', 'color', 'dither']})
    assert imaging.filter_steps(auto, before=True) == ['pixel_grid', 'newsprint']
    assert imaging.filter_steps(auto) == ['dither']
    assert imaging.print_steps(auto) == []


def test_large_prefilter_bounds_paper_memory_and_keeps_thin_ink(monkeypatch):
    page = Image.new('1', (3600, 120), 'white')
    ImageDraw.Draw(page).line((100, 10, 100, 100), fill='black')
    settings = Settings(auto_color=True, pixel_grid=False, newsprint=True,
                        filter_order=['newsprint', 'color', 'pixel_grid', 'dither'])
    def paper(sheet, **options):
        assert max(sheet.size) <= 2700
        return Image.new('RGB', sheet.size, 'white')
    monkeypatch.setattr(newsprint, 'process', paper)
    result = imaging.before_color(page, [], settings)
    assert result.size == page.size and result.getpixel((100, 70)) == (0, 0, 0)


@pytest.mark.parametrize('fmt', ['JPEG', 'GIF'])
def test_original_format_exports_retain_color(fmt):
    page = Image.new('RGB', (50, 50), (200, 50, 70))
    with Image.open(BytesIO(imaging.image_bytes(page, fmt))) as saved:
        r, g, b = saved.convert('RGB').getpixel((25, 25))
        assert r - g > 140 and r - b > 120
