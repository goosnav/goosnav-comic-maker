"""Verify the same printed stroke across comics, including a later crop repair."""
import time
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from comic_maker import detection, pipeline
from comic_maker.jobs import Jobs
from comic_maker.settings import Settings, Store


def _wait(jobs, identifier):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        job = jobs.get(identifier)
        if job['status'] not in ('queued', 'running'):
            assert job['status'] == 'complete', job
            return job
        time.sleep(.02)
    pytest.fail('Comic batch timed out')


def _strokes(path):
    # Intersect the vertical borders, away from corners and antialiased fringes.
    with Image.open(path) as image:
        y = image.height // 2
        ink = np.asarray(image.crop((0, y, image.width, y + 1)).convert('L'))[0] < 128
    edges = np.flatnonzero(np.diff(np.r_[False, ink, False]))
    return (edges[1::2] - edges[::2]).tolist()


def _check_slides(folder, panel, summary):
    for carousel in (folder/'regular-carousel', next(folder.glob('stylized-carousel-*'))):
        for slide in ('image-1.png', 'image-2.png'):
            assert _strokes(carousel/slide) == pytest.approx([panel] * 2, abs=2)
        assert _strokes(carousel/'image-3.png') == pytest.approx([summary] * 4, abs=2)


def _draw(path, widths, width=1150):
    scan = Image.new('1', (width, 610), 'white')
    for x, stroke in zip((50, 600), widths):
        ImageDraw.Draw(scan).rectangle((x, 55, x + 499, 554), outline='black', width=stroke)
    scan.save(path, dpi=(600, 600))


def test_summary_only_toggle_and_cache(tmp_path):
    source = tmp_path/'ink.png'
    _draw(source, (2, 6))
    store = Store(tmp_path/'state')
    original = Settings(pixel_grid=False, layout='as-drawn', export_mode='single',
                        single_output='all-social-summaries')
    root = pipeline.create_run(tmp_path/'out', original)
    summary = root/'all-social-summaries'/source.name
    pipeline.process(source, root, original, store)
    before = pipeline.digest(summary)
    assert _strokes(summary) == pytest.approx([4, 4, 12, 12], abs=1)
    enabled = original.model_copy(update={'normalize_borders': True})
    pipeline.process(source, root, enabled, store)
    assert _strokes(summary) == pytest.approx([8] * 4, abs=1)
    assert pipeline.process(source, root, enabled, store)['cached']
    pipeline.process(source, root, original, store)
    assert pipeline.digest(summary) == before


def test_batch_median_and_repaired_frame_after_restart(tmp_path, monkeypatch):
    sources = [tmp_path/'first.png', tmp_path/'second.png']
    _draw(sources[0], (2, 6))
    _draw(sources[1], (11, 2), width=1151)

    analyze = detection.analyze

    def miss_one_edge(image):
        result = analyze(image)
        if image.width == 1151:
            result.boxes[1].x += 20
            result.boxes[1].w -= 20
            result.warnings.append('Check the right panel.')
        return result

    monkeypatch.setattr(detection, 'analyze', miss_one_edge)
    store = Store(tmp_path/'state')
    settings = Settings(normalize_borders=True, pixel_grid=False, layout='as-drawn')
    jobs = Jobs(store)
    try:
        ids = [row['id'] for row in jobs.register(sources)]
        job = _wait(jobs, jobs.start(ids, tmp_path/'exports', settings)['id'])
        assert job['items'][1]['status'] == 'warning'
        # Three complete frames of 2, 6 and 11 pixels. A clipped fourth
        # frame cannot lower the batch median to 4.
        targets = job['border_targets']
        assert targets['count'] == 3
        assert targets['panel'] == pytest.approx(24, abs=1)
        assert targets['summary'] == pytest.approx(12, abs=1)
        assert targets['print'] == pytest.approx(.72, abs=.01)
        first, second = (Path(item['result']['output']) for item in job['items'])
        _check_slides(first, targets['panel'], targets['summary'])
        assert _strokes(second/'print/full-page.png') == [11, 11, 2, 2]
        assert len(_strokes(second/'regular-carousel/image-2.png')) == 1
        untouched = first/'regular-carousel/image-1.png'
        before = (pipeline.digest(untouched), untouched.stat().st_mtime_ns)
    finally:
        jobs.close()

    jobs = Jobs(store)
    try:
        meta = pipeline.preview(sources[1], settings, store)
        meta['boxes'][1] = dict(x=590, y=45, w=520, h=520)
        proof = pipeline.render_preview(store, meta['id'], meta['boxes'], settings,
                                        selected=1, border_targets=targets)
        assert _strokes(store.root/'previews'/proof['id']/'crop.png') == [6, 6]
        pipeline.save_correction(sources[1], store, meta['id'], meta['boxes'])
        jobs.regenerate(job['id'], ids[1])
        corrected = _wait(jobs, job['id'])
        assert corrected['items'][1]['status'] == 'complete'
        assert corrected['border_targets'] == targets
        _check_slides(second, targets['panel'], targets['summary'])
        assert _strokes(second/'print/comic.png') == [6] * 4
        assert _strokes(second/'print/full-page.png') == [11, 11, 2, 2]
        assert before == (pipeline.digest(untouched), untouched.stat().st_mtime_ns)
    finally:
        jobs.close()


def test_full_pages_skip_the_border_pass(tmp_path, monkeypatch):
    from comic_maker import borders

    source = tmp_path/'art.png'
    _draw(source, (2, 9))
    store = Store(tmp_path/'state')
    settings = Settings(normalize_borders=True, export_mode='single', single_output='all-full-size-pages')
    monkeypatch.setattr(borders, 'samples', lambda *_: pytest.fail('No panel measurement for full pages'))
    assert pipeline.batch_borders([source], settings, store) is None
    root = pipeline.create_run(tmp_path/'out', settings)
    pipeline.process(source, root, settings, store)
    assert _strokes(root/'all-full-size-pages'/source.name) == [2, 2, 9, 9]


def test_paper_cannot_be_mistaken_for_a_frame_and_print_neighbors_stay_separate():
    from comic_maker import borders, imaging
    from comic_maker.detector_base import Box

    page = Image.new('1', (250, 140), 'white')
    boxes = [Box(x, 20, 100, 100) for x in (25, 125)]
    for b in boxes:
        ImageDraw.Draw(page).rectangle((b.x, b.y, b.x+99, b.y+99), outline='black', width=2)
    painted = page.convert('RGB')
    ImageDraw.Draw(painted).rectangle((70, 70, 90, 90), fill='red')
    result = borders.print_crop(painted, (0, 0, *page.size), boxes, None, 6, (72, 72), page)
    assert result.getpixel((80, 80)) == (255, 0, 0)
    assert result.getpixel((60, 16)) == (0, 0, 0)
    assert result.getpixel((23, 55)) == (255, 255, 255)
    # A false rim added by an effect must not turn a blank panel into a vote.
    blank = Image.new('1', page.size, 'white')
    untouched = imaging.panel_piece(painted, boxes[0], Settings(), 30, blank)
    assert untouched == imaging.crop_panel(painted, boxes[0])


def test_measurement_uses_saved_crops_and_rechecks_changes(tmp_path):
    source = tmp_path/'art.png'
    _draw(source, (2, 9))
    store = Store(tmp_path/'state')
    settings = Settings(normalize_borders=True)
    meta = pipeline.preview(source, settings, store)
    first = pipeline.batch_borders([source], settings, store)
    assert first['count'] == 2
    pipeline.save_correction(source, store, meta['id'], meta['boxes'][:1])
    corrected = pipeline.batch_borders([source], settings, store)
    assert corrected['count'] == 1 and corrected['panel'] < first['panel']


def test_three_single_panel_comics_share_one_batch_target_and_editor_preview(tmp_path):
    from fastapi.testclient import TestClient
    from comic_maker.server import create_app

    sources = []
    for width in (2, 6, 11):
        source = tmp_path/f'{width:02d}.png'
        scan = Image.new('1', (610, 610), 'white')
        ImageDraw.Draw(scan).rectangle((55, 55, 554, 554), outline='black', width=width)
        scan.save(source)
        sources.append(str(source))

    store = Store(tmp_path/'state')
    settings = dict(normalize_borders=True, pixel_grid=False, export_mode='single',
                    selected_outputs=['all-social-carousels'])
    with TestClient(create_app(store, 'test'), headers={'X-Session': 'test'}) as client:
        rows = client.post('/api/scan', json={'paths': sources}).json()['sources']
        ids = [r['id'] for r in rows]
        meta = client.post('/api/preview', json={'id':ids[0], 'settings': settings}).json()
        body = dict(preview=meta['id'], boxes=meta['boxes'], settings=settings)
        single = client.post('/api/preview/render', json=body).json()
        batch = client.post('/api/preview/render', json={**body, 'peers': ids[1:]}).json()
        assert _strokes(store.root/'previews'/single['id']/'crop.png') == [2, 2]
        assert _strokes(store.root/'previews'/batch['id']/'crop.png') == [6, 6]
        response = client.post('/api/preview/filter', json={**body, 'ids': ids})
        assert response.headers['X-Border-Count'] == '3'
        job = client.post('/api/jobs', json=dict(ids=ids, settings=settings, output=str(tmp_path/'out'))).json()
        deadline = time.monotonic() + 20
        while job['status'] in ('queued', 'running') and time.monotonic() < deadline:
            time.sleep(.05)
            job = client.get('/api/jobs/'+job['id']).json()
        assert job['status'] == 'complete'
        paths = sorted(Path(job['carousel_output']).glob('*/image-1.png'))
        assert len(paths) == 3
        with Image.open(paths[0]) as exported, Image.open(BytesIO(response.content)) as preview:
            assert exported == preview
        for path in paths:
            assert _strokes(path) == pytest.approx([24, 24], abs=1)


def test_shared_summary_preserves_both_original_dividers():
    from comic_maker import borders, imaging

    page = Image.new('RGB', (700, 820), 'white')
    pen = ImageDraw.Draw(page)
    pen.rectangle((50, 110, 650, 710), outline='black', width=3)
    pen.line((326, 110, 326, 710), fill='black', width=3)
    pen.line((50, 433, 650, 433), fill='black', width=3)
    grid = detection.analyze(page)
    assert grid.shared_frame is not None
    settings = Settings(normalize_borders=True, pixel_grid=False)
    framed = imaging.panel_piece(page, grid.shared_frame, settings, target=24)
    original = imaging.crop_panel(page, grid.shared_frame)
    pad = (framed.width - original.width) // 2
    assert pad > 0
    # The outer line grows into the detector's paper margin. Both
    # dividers and all four interiors must still match the source.
    interior = (50-grid.shared_frame.x, 110-grid.shared_frame.y, 651-grid.shared_frame.x, 711-grid.shared_frame.y)
    assert framed.crop(tuple(v+pad for v in interior)) == original.crop(interior)
    summary, layout = imaging.summary_canvas(page, grid.boxes, settings, False, grid.shared_frame, target=24)
    assert layout == 'original crop' and summary == imaging.panel_canvas(framed, settings)
    assert len(borders.samples(page, grid.boxes, grid.shared_frame, settings, (600, 600))) == 4
