from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import imaging, newsprint, pipeline, red_sun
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
    # The blank margin carries grain but stays neutral even with colored edges.
    paper = np.asarray(rendered.crop((0, 0, 2160, 40)))
    assert np.array_equal(paper.min(2), paper.max(2))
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


def test_press_controls_and_original_impression():
    # A solid stroke isolates both registration fringes from the paper.
    frame = Image.new('L', (1280, 128), 'white')
    ImageDraw.Draw(frame).rectangle((635, 0, 645, 127), fill=0)
    original = np.asarray(newsprint.process(frame, style='original', paper_tone='warm'))
    # Reference measurements from the original release. Allow rounding across
    # OpenCV builds instead of pinning the exact bytes of the noise field.
    np.testing.assert_allclose(original[:, :500].mean((0, 1)), [243, 234, 222], atol=1)
    np.testing.assert_allclose(original[:, [634, 646]].mean(0),
                               [[124, 170, 168], [208, 170, 113]], atol=3)
    assert np.array_equal(original, np.asarray(newsprint.process(
        frame, style='original', paper_tone='warm', grain=0, bleed=200)))
    stock = np.asarray(newsprint.process(frame, style='stock', paper_tone='warm', saturation=135))
    np.testing.assert_allclose(stock[:, [634, 646]].mean(0),
                               [[201, 156, 82], [112, 179, 171]], atol=3)

    press = np.asarray(newsprint.process(frame, style='press', paper_tone='warm'))
    smooth = np.asarray(newsprint.process(frame, style='press', paper_tone='warm', grain=0))
    registered = np.asarray(newsprint.process(frame, style='press', paper_tone='warm', bleed=0))
    paper = np.s_[:, :500, 1]
    assert press[paper].std() > original[paper].std()
    assert smooth[paper].std() < press[paper].std()
    assert np.array_equal(registered[paper], press[paper])
    # The close-up has yellow to the left and cyan to the right of the ink.
    # Measure the average stripe to avoid treating isolated pores as color.
    def fringes(pixels):
        stripe = pixels.mean(0)
        return ((stripe[620:635, 0] - stripe[620:635, 2]).max(),
                (stripe[646:661, 1] - stripe[646:661, 0]).max())

    assert all(a > b + 10 for a, b in zip(fringes(press), fringes(registered)))


def test_grid_dithering_is_optional_and_keeps_binary_slides():
    ramp = Image.fromarray(np.tile(np.arange(256, dtype=np.uint8), (64, 1)))
    settings = Settings(panel_grid_width=64).model_copy(update={'canvas_width': 128})
    baseline = imaging.panel_canvas(ramp, settings, True)
    results = []
    for method in ('none', 'ordered', 'floyd'):
        changed = settings.model_copy(update={'dither': method})
        slide = imaging.panel_canvas(ramp, changed, True)
        assert slide.mode == '1'
        results.append(slide.tobytes())
    assert results[0] == baseline.tobytes()
    assert len(set(results)) == 3


def test_filter_changes_refresh_cached_summary(tmp_path):
    source = tmp_path/'strip.png'
    strip().save(source)
    store = Store(tmp_path/'state')
    settings = Settings(export_mode='single', single_output='all-social-summaries',
                        summary_grid_width=64, newsprint=True).model_copy(update={'canvas_width': 432})
    root = pipeline.create_run(tmp_path/'exports', settings)
    previous = pipeline.process(source, root, settings, store)
    for change in ({'paper_seed': 38}, {'paper_tone': 'warm'}, {'newsprint_style': 'daily'},
                   {'newsprint_style': 'fine'}, {'saturation': 170}, {'paper_grain': 160}, {'color_bleed': 0}, {'dither': 'ordered'},
                   {'newsprint_style': 'original'}):
        settings = settings.model_copy(update=change)
        updated = pipeline.process(source, root, settings, store)
        assert updated['files'] != previous['files'], change
        previous = updated


def test_sunday_grain_varies_between_runs_and_saturation_controls_color():
    frame = strip()
    first = np.asarray(newsprint.process(frame, paper_seed=14))
    assert np.array_equal(first, np.asarray(newsprint.process(frame, paper_seed=14)))
    other = np.asarray(newsprint.process(frame, paper_seed=15))
    assert not np.array_equal(first[:30], other[:30])
    gray = np.asarray(newsprint.process(frame, paper_seed=14, saturation=0))
    assert np.array_equal(gray.min(2), gray.max(2))
    vivid = np.asarray(newsprint.process(frame, paper_seed=14, saturation=200))
    assert np.ptp(vivid, axis=2).mean() > np.ptp(first, axis=2).mean()


@pytest.mark.parametrize('style', ['sunday', 'fine', 'daily', 'stock', 'press', 'original'])
def test_neutral_paper_limits_color_to_bleeding_edges(style):
    frame = Image.new('L', (1280, 128), 'white')
    ImageDraw.Draw(frame).rectangle((500, 0, 780, 127), fill=0)
    vivid = np.asarray(newsprint.process(frame, style=style, paper_tone='neutral', saturation=300))
    assert not np.ptp(vivid[:, :450], axis=2).any()
    assert not np.ptp(vivid[:, 550:730], axis=2).any()
    assert np.ptp(vivid[:, 480:520], axis=2).max() > 20
    muted = np.asarray(newsprint.process(frame, style=style, paper_tone='neutral', saturation=0))
    assert not np.ptp(muted, axis=2).any()
    if style != 'original':
        aligned = np.asarray(newsprint.process(frame, style=style, paper_tone='neutral', bleed=0))
        assert not np.ptp(aligned, axis=2).any()


@pytest.mark.parametrize('style', ['sunday', 'fine', 'daily'])
def test_new_warm_paper_keeps_its_tone_when_boosting_bleed(style):
    frame = strip()
    normal = np.asarray(newsprint.process(frame, style=style, paper_tone='warm'))
    boosted = np.asarray(newsprint.process(frame, style=style, paper_tone='warm', saturation=250))
    assert normal[:20, :, 0].mean() > normal[:20, :, 2].mean()
    assert np.array_equal(normal[:20], boosted[:20])
    assert not np.array_equal(normal, boosted)


def test_old_preferences_move_once_to_sunday_and_allow_reselecting_older_grains(tmp_path):
    store = Store(tmp_path)
    store.settings_path.write_text('{"newsprint_style":"stock","paper_grain":127}')
    settings = store.settings()
    assert (settings.newsprint_style, settings.paper_tone, settings.paper_grain) == ('sunday', 'neutral', 127)
    store.save({'newsprint_style': 'stock', 'paper_tone': 'warm'})
    assert store.settings().newsprint_style == 'stock'
    assert store.settings().paper_tone == 'warm'
