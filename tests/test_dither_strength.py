import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import imaging
from comic_maker.settings import Settings


@pytest.mark.parametrize('method', ['ordered', 'floyd'])
@pytest.mark.parametrize('grid', [False, True])
@pytest.mark.parametrize('pencil', [False, True])
def test_dither_amount_blends_with_unscreened_art_and_off_bypasses_it(method, grid, pencil):
    page = Image.new('RGB', (128, 96), 'white' if pencil else (229, 103, 68))
    ImageDraw.Draw(page).ellipse((10, 7, 110, 85), outline='black', width=3)
    settings = Settings(pencil_to_ink=pencil, pixel_grid=grid, panel_grid_width=51,
                        dither=method, filter_all=True).model_copy(update={'canvas_width': 160})
    clean = imaging.ink(page, settings)

    def render(**options):
        return imaging.before_color(clean, [], settings.model_copy(update=options))

    off = render(dither='none')
    assert render(dither_strength=0) == render(dither_enabled=False) == off
    full = render()
    half = render(dither_strength=50)
    assert full != off
    mode = 'L' if pencil else 'RGB'
    assert half == Image.blend(off.convert(mode), full.convert(mode), .5)

    # A slide-only screen must also retain intermediate tones on the canvas.
    slide_settings = settings.model_copy(update={'filter_all': False, 'dither_strength': 50})
    slide = imaging.panel_canvas(clean, slide_settings, True)
    assert slide.mode == mode
    if pencil:
        assert len(np.unique(slide)) > 2
    else:
        r, g, b = slide.getpixel((80, 100))
        assert r > g > b


def test_dust_removal_has_no_effect_on_bypassed_art():
    page = Image.new('RGB', (100, 100), (241, 247, 235))
    page.putpixel((50, 50), (40, 15, 20))
    assert imaging.ink(page, Settings()).getpixel((50, 50)) == 255
    assert imaging.ink(page, Settings(dust_removal=False)).getpixel((50, 50)) == 0
    assert imaging.ink(page, Settings(pencil_to_ink=False)) == page
