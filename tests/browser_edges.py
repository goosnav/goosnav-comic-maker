"""Run: PYTHONPATH=app/src uv run --locked --with playwright python tests/browser_edges.py

Uses installed Google Chrome. Set BROWSER_EXECUTABLE for another Chromium build.
"""
import json
import os
import re
import socket
import tempfile
import threading
import time
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright
import uvicorn

from comic_maker.server import create_app
from comic_maker.settings import Store


def editor_checks(page, url, source):
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.goto(url)
    page.get_by_text('Paste paths', exact=True).click()
    page.locator('#paths').fill(str(source))
    page.locator('#scan').click()
    edit = page.locator('#sources [data-edit]')
    edit.click()

    loupe = page.locator('#edge-loupe')
    summary = page.locator('#summary-preview')
    canvas = page.locator('#editor-viewport')
    expect(summary).to_have_attribute('src', re.compile(r'/summary\.png$'))
    summary.evaluate('el => el.decode()')
    expect(page.locator('.panel-entry')).to_have_count(2)
    expect(loupe).to_be_hidden()
    width = page.viewport_size['width']
    if width > 650:
        s, c = summary.bounding_box(), canvas.bounding_box()
        assert s['x'] >= c['x'] + c['width'] - 2 and s['y'] < c['y'] + c['height'] / 2
        assert s['width'] >= 150
    else:
        assert page.locator('#editor-dialog').evaluate('e => e.scrollWidth <= e.clientWidth + 2')
        page.locator('.drawer-summary summary').click()
        assert summary.bounding_box()['y'] >= canvas.bounding_box()['y'] + canvas.bounding_box()['height'] - 2
        expect(summary).to_be_visible()
    if width <= 650:
        page.locator('.editor-view-tools summary').click()
    page.locator('#fit-page').click()
    if width <= 650:
        page.keyboard.press('Escape')
    original_width = int(page.locator('#box-w').input_value())
    previous_summary = summary.get_attribute('src')
    edge = page.locator('#editor-overlay [data-index="0"][data-part="e"]')
    edge.scroll_into_view_if_needed()
    r = edge.bounding_box()
    x, y = r['x'] + r['width'] / 2, r['y'] + r['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    expect(loupe).to_be_visible()
    # Check that actual dark scan ink is present alongside the colored overlay.
    assert page.locator('#edge-loupe-canvas').evaluate("""el => {
        const data = el.getContext('2d').getImageData(0,0,el.width,el.height).data;
        let dark = 0;
        for(let i = 0; i < data.length; i += 4)
            if(data[i] < 80 && data[i] === data[i+1] && data[i] === data[i+2] && data[i+3]) dark++;
        return dark > 8;
    }""")
    anchor = page.locator('#edge-loupe-point').text_content()
    page.mouse.move(x - 12, y, steps=4)
    expect(page.locator('#edge-loupe-point')).not_to_have_text(anchor)
    changed_width = int(page.locator('#box-w').input_value())
    assert changed_width < original_width
    anchor_x, anchor_y = map(int, re.findall(r'\d+', page.locator('#edge-loupe-point').inner_text()))
    assert anchor_x == int(page.locator('#box-x').input_value()) + changed_width
    box_y = int(page.locator('#box-y').input_value())
    assert box_y <= anchor_y <= box_y + int(page.locator('#box-h').input_value())
    page.mouse.up()
    expect(loupe).to_be_hidden()
    expect(summary).not_to_have_attribute('src', previous_summary)
    page.locator('#undo').click()
    expect(page.locator('#box-w')).to_have_value(str(original_width))

    # The neighboring panel must not intercept a selected handle on a shared edge.
    neighbor = page.locator('#editor-overlay [data-index="1"][data-part="body"]')
    left = int(page.locator('#box-x').input_value())
    if width <= 650:
        page.locator('.drawer-inspector summary').click()
    page.locator('#box-w').fill(str(int(neighbor.get_attribute('x')) - left))
    page.locator('#box-w').press('Tab')
    edge.scroll_into_view_if_needed()
    assert edge.evaluate("""el => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width * 0.75, r.y + r.height / 2) === el;
    }""")
    page.locator('#undo').click()
    expect(page.locator('#box-w')).to_have_value(str(original_width))

    # Repeat at a different zoom and cancel the drag; the draft must roll back.
    if width <= 650:
        page.locator('.editor-view-tools summary').click()
    page.locator('#fit-panel').click()
    if width <= 650:
        page.keyboard.press('Escape')
    edge.scroll_into_view_if_needed()
    r = edge.bounding_box()
    x, y = r['x'] + r['width'] / 2, r['y'] + r['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 8, y)
    expect(loupe).to_be_visible()
    page.keyboard.press('Escape')
    page.mouse.up()
    expect(loupe).to_be_hidden()
    expect(page.locator('#box-w')).to_have_value(str(original_width))

    if width <= 650:
        page.locator('.editor-view-tools summary').click()
    page.locator('#fit-page').click()
    if width <= 650:
        page.keyboard.press('Escape')
    page.locator('#add-tool').click()
    scan = page.locator('#editor-image').bounding_box()
    x, y = scan['x'] + 8, scan['y'] + 8
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 22, y + 25, steps=3)
    expect(loupe).to_be_visible()
    page.mouse.up()
    expect(loupe).to_be_hidden()
    expect(page.locator('.panel-entry')).to_have_count(3)
    page.locator('#undo').click()
    expect(page.locator('.panel-entry')).to_have_count(2)
    page.locator('#box-w').fill(str(changed_width))
    page.locator('#save-boundaries').click()
    expect(page.locator('#editor-status')).to_have_text('Boundaries saved.')
    page.locator('#editor-cancel').click()
    edit.click()
    expect(page.locator('#box-w')).to_have_value(str(changed_width))
    page.locator('#editor-cancel').click()
    assert not errors, errors


def filter_checks(page):
    open_filters = page.locator('#filters-open')
    preview = page.locator('#filter-preview')
    open_filters.click()
    endpoints = page.locator('.filter-endpoint')
    expect(endpoints.first).to_contain_text('Start')
    expect(endpoints.last).to_contain_text('Finish')
    expect(page.locator('.filter-endpoint + #filter-order + .filter-endpoint')).to_be_visible()
    expect(preview).to_have_attribute('src', re.compile('.+'), timeout=20000)
    ink = page.locator('#pencil-to-ink')
    borders = page.locator('#normalize-borders')
    expect(borders).not_to_be_checked()
    expect(page.locator('#border-hint')).to_contain_text('Full pages are excluded')
    borders.check()
    expect(page.locator('#border-count')).to_contain_text('Median of ', timeout=20000)
    dither = page.locator('#dither-enabled')
    expect(ink).to_be_checked()
    expect(dither).not_to_be_checked()
    expect(page.locator('#settings-form input[type=range]')).to_have_count(0)
    page.locator('#ink-strength').press('End')
    page.locator('#dust-removal').uncheck()
    expect(page.locator('#cleanup')).to_be_disabled()
    ink.uncheck()
    expect(page.locator('#ink-options')).to_be_hidden()
    page.locator('#filter-view').select_option('page')
    expect(preview).to_have_js_property('naturalWidth', 1400, timeout=20000)
    preview.evaluate('el => el.decode()')
    assert preview.evaluate("""el => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.drawImage(el, 0, 0, 140, 100);
        const data = ctx.getImageData(0, 0, 140, 100).data;
        return data.some((v, i) => i % 4 === 0 && v - data[i+2] > 80);
    }""")
    page.locator('#filter-target').select_option('all')
    expect(page.locator('#summary-grid')).to_be_hidden()
    # Match finished color art with the same paper across the entire slide.
    page.locator('#pixel-grid').uncheck()
    page.locator('#newsprint').check()
    page.locator('#filter-view').select_option('summary')
    expect(preview).to_have_js_property('naturalWidth', 2160, timeout=20000)
    assert preview.evaluate("""async el => {
        await el.decode();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(el, 0, 0);
        const pixels = ctx.getImageData(0, 0, 250, 12).data;
        return pixels.some((v, i) => i % 4 === 0 && v < 225);
    }""")
    page.locator('#pixel-grid').check()
    for _ in range(3):
        page.get_by_role('button', name='Move Newsprint up').click()
    expect(page.locator('#summary-grid')).to_be_visible()
    for _ in range(3):
        page.get_by_role('button', name='Move Newsprint down').click()
    expect(page.locator('#summary-grid')).to_be_hidden()
    page.locator('#newsprint').uncheck()
    dither.check()
    expect(page.locator('#dither')).to_have_value('floyd')
    page.locator('#dither-strength').press('ArrowLeft')
    dither.uncheck()
    expect(page.locator('#dither-strength')).to_be_hidden()
    page.locator('#filters-save').click()
    expect(page.locator('#filters-dialog')).to_be_hidden()
    page.reload()
    expect(page.locator('#sources [data-edit]')).to_be_visible()
    expect(page.locator('#quick-ink')).not_to_be_checked()
    expect(page.locator('#quick-borders')).to_be_checked()
    open_filters.click()
    expect(borders).to_be_checked()
    borders.uncheck()
    expect(ink).not_to_be_checked()
    expect(page.locator('#filter-target')).to_have_value('all')
    expect(dither).not_to_be_checked()
    dither.check()
    expect(page.locator('#dither-strength')).to_have_value('99')
    ink.check()
    expect(page.locator('#ink-strength')).to_have_value('100')
    expect(page.locator('#dust-removal')).not_to_be_checked()
    page.locator('#filters-cancel').click()
    expect(page.locator('#quick-borders')).to_be_checked()
    page.locator('#quick-borders').uncheck()
    expect(page.locator('#quick-ink')).not_to_be_checked()
    page.locator('#quick-ink').check()
    expect(open_filters).to_be_enabled()
    open_filters.click()
    expect(ink).to_be_checked()
    expect(borders).not_to_be_checked()
    expect(dither).not_to_be_checked()
    page.locator('#filter-target').select_option('slides')
    page.locator('#filters-save').click()
    expect(page.locator('#filters-dialog')).to_be_hidden()
    open_filters.click()
    expect(preview).to_have_attribute('src', re.compile('.+'), timeout=20000)
    first = preview.get_attribute('src')
    page.locator('#newsprint').check()
    expect(preview).not_to_have_attribute('src', first, timeout=20000)
    expect(preview).to_have_attribute('src', re.compile('.+'), timeout=20000)
    preview.evaluate('el => el.decode()')
    finish = page.locator('#newsprint-style')
    tone = page.locator('#paper-tone')
    expect(finish).to_have_value('sunday')
    expect(tone).to_have_value('neutral')
    expect(page.locator('#saturation-label')).to_have_text('Bleed saturation')
    for control, value in [(finish, 'fine'), (finish, 'daily'), (tone, 'warm')]:
        previous = preview.get_attribute('src')
        control.select_option(value)
        expect(preview).not_to_have_attribute('src', previous, timeout=20000)
    zoom = page.locator('#filter-zoom')
    zoom.click()
    assert preview.evaluate('el => el.clientWidth === el.naturalWidth && el.naturalWidth === 2160')
    assert page.locator('#filters-dialog').evaluate('el => el.scrollWidth <= el.clientWidth + 2')
    zoom.click()
    panel = preview.get_attribute('src')
    page.locator('#filter-view').select_option('summary')
    expect(preview).not_to_have_attribute('src', panel, timeout=20000)
    preview.evaluate('el => el.decode()')
    page.locator('#filters-cancel').click()
    open_filters.click()
    expect(page.locator('#newsprint')).not_to_be_checked()
    page.locator('#newsprint').check()
    expect(finish).to_have_value('sunday')
    expect(tone).to_have_value('neutral')
    finish.select_option('daily')
    tone.select_option('warm')
    page.locator('#saturation').press('End')
    page.locator('#paper-grain').press('End')
    page.locator('#dither').select_option('ordered')
    expect(dither).to_be_checked()
    page.locator('#filters-save').click()
    expect(page.locator('#filters-dialog')).to_be_hidden()
    page.reload()
    expect(page.locator('#sources [data-edit]')).to_be_visible()
    open_filters.click()
    expect(page.locator('#newsprint')).to_be_checked()
    expect(finish).to_have_value('daily')
    expect(tone).to_have_value('warm')
    expect(page.locator('#saturation')).to_have_value('300')
    expect(page.locator('#paper-grain')).to_have_value('200')
    expect(page.locator('#dither')).to_have_value('ordered')
    page.keyboard.press('Escape')
    expect(page.locator('#quick-newsprint')).to_be_checked()
    page.locator('#quick-newsprint').uncheck()
    page.locator('#quick-grid').uncheck()
    expect(open_filters).to_be_enabled()
    page.reload()
    expect(page.locator('#sources [data-edit]')).to_be_visible()
    open_filters.click()
    expect(page.locator('#newsprint')).not_to_be_checked()
    expect(page.locator('#pixel-grid')).not_to_be_checked()
    expect(page.locator('#auto-color')).not_to_be_checked()
    expect(page.locator('#dither')).to_be_enabled()

    def order():
        return page.locator('#filter-order li').evaluate_all('rows => rows.map(row => row.dataset.step)')

    assert order() == ['pixel_grid', 'dither', 'color', 'newsprint']
    page.locator('#dither').select_option('floyd')
    page.locator('#pixel-grid').check()
    page.locator('#auto-color').check()
    expect(page.locator('#color-mode')).to_have_value('local')
    page.locator('#color-mode').select_option('api')
    expect(page.locator('#summary-grid')).to_be_hidden()
    page.get_by_role('button', name='Move Auto color down').press('Enter')
    assert order() == ['pixel_grid', 'dither', 'newsprint', 'color']
    page.locator('[data-step="color"] .filter-grip').drag_to(page.locator('[data-step="pixel_grid"] .filter-grip'))
    assert order() == ['color', 'pixel_grid', 'dither', 'newsprint']
    expect(page.locator('#summary-grid')).to_be_visible()
    expect(page.locator('#filter-status')).to_contain_text('Preview without color', timeout=20000)
    page.locator('#filters-save').click()
    expect(page.locator('#filters-dialog')).to_be_hidden()
    page.reload()
    expect(page.locator('#quick-color')).to_be_checked()
    open_filters.click()
    expect(page.locator('#color-mode')).to_have_value('api')
    assert order() == ['color', 'pixel_grid', 'dither', 'newsprint']
    page.get_by_role('button', name='Move Auto color down').click()
    page.locator('#filters-cancel').click()
    open_filters.click()
    assert order() == ['color', 'pixel_grid', 'dither', 'newsprint']
    page.keyboard.press('Escape')
    page.locator('#quick-color').uncheck()
    expect(open_filters).to_be_enabled()


def drive_folder_checks(page):
    field = page.locator('#drive-link')
    open_folder = page.get_by_role('button', name='Open Google Drive folder')
    page.context.route('https://drive.google.com/**', lambda route: route.fulfill(body='Drive folder'))
    for link in (
        'https://drive.google.com/drive/u/1/folders/test-folder?resourcekey=0-test',
        'https://drive.google.com/open?id=another-test-folder',
    ):
        field.fill(link)
        with page.context.expect_page() as popup:
            open_folder.click()
        tab = popup.value
        tab.wait_for_url(link)
        tab.close()
    field.fill('')
    expect(open_folder).to_be_disabled()


def color_edit_check(page, output):
    sample = Path(__file__).resolve().parents[1]/'vendor/art-bot/web/sample.png'
    if not sample.is_file():
        return
    page.locator('details.paths summary').click()
    page.locator('#paths').fill(str(sample))
    page.locator('#scan').click()
    expect(page.locator('#sources')).to_contain_text(sample.name)
    page.locator('#output').fill(str(output))
    page.locator('#export-mode').select_option('single')
    page.locator('#quick-color').check()
    page.locator('#process').click()
    expect(page.locator('#color-confirm')).to_be_visible()
    page.locator('#color-key').fill('discard-this-input')
    page.locator('[data-close="color-confirm"]').click()
    expect(page.locator('#color-key')).to_have_value('')
    page.locator('#filters-open').click()
    page.locator('#color-mode').select_option('local')
    expect(page.locator('#filter-status')).to_contain_text('Local color draft', timeout=60000)
    page.locator('#filters-save').click()
    page.locator('#process').click()
    edit = page.locator('button[data-colors]')
    edit.click(timeout=60000)
    exported = next(output.glob('*/all-full-size-pages/sample.png'))
    initial = exported.read_bytes()
    editor = page.frame_locator('#color-frame')
    expect(page.locator('#color-refine')).to_be_enabled()
    page.locator('#color-regenerate').click()
    expect(page.locator('#color-undo')).to_be_enabled(timeout=30000)
    page.locator('#color-undo').click()
    editor.locator('.layer button').first.click()
    editor.locator('#palette [title^=flash]').first.click()
    editor.locator('#recolor').click()
    page.locator('#color-apply').click()
    expect(page.locator('#jobs')).to_contain_text('Colors edited', timeout=30000)
    assert initial != exported.read_bytes()
    edit.click()
    expect(page.locator('#color-apply')).to_be_enabled()
    page.locator('#color-cancel').click()


def download_check(page, output, source):
    page.keyboard.press('Escape')
    page.locator('#output').fill(str(output))
    page.locator('#export-mode').select_option('single')
    page.locator('#quick-borders').check()
    expect(page.locator('#page-border-note')).to_be_visible()
    page.locator('#selected-outputs [value="all-social-summaries"]').check()
    expect(page.locator('#page-border-note')).to_be_hidden()
    page.locator('#selected-outputs [value="all-full-size-pages"]').uncheck()
    bank = output.parent / 'phrases.txt'
    bank.write_text('Happy Friday!')
    page.locator('.comic-additions summary').click()
    page.get_by_role('button', name='Use bundled captions').click()
    assert Path(page.locator('#lines').input_value()).is_file()
    page.locator('#lines').fill(str(bank))
    page.locator('#caption-filenames').check()
    page.locator('#process').click()
    row = page.locator('.result-row')
    expect(row.get_by_role('button', name='Edit panels')).to_be_visible()
    expect(row.get_by_role('button', name='Open comic')).to_be_visible(timeout=20000)
    with page.expect_download() as download:
        row.get_by_role('link', name='Download').click()
    assert download.value.suggested_filename == 'Happy Friday!.png'
    with Image.open(download.value.path()) as exported:
        assert exported.size == (2160, 2700)


def maker_checks(page, work, source):
    errors, requests = [], []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('request', lambda req: requests.append(req.url) if '/api/cards/color/' in req.url else None)
    cards = page.frame_locator('#cards-panel')
    book = page.frame_locator('#book-panel')

    def select(name):
        tab = page.locator(f'[data-maker={name}]')
        tab.click()
        expect(tab).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('[data-maker][aria-pressed=true]')).to_have_count(1)
        expect(page.locator(f'#{name}-panel')).to_be_visible()

    def download(panel, action):
        with page.expect_download(timeout=60000) as event:
            panel.locator(f'[data-act={action}]:visible').first.click()
        return event.value.path()

    def save_book(action, suffix):
        path = work/'book-downloads'/('Retained title' + suffix)
        book.locator(f'[data-act={action}]:visible').first.click()
        expect(book.locator('[data-part=status]')).to_have_text('Saved to ' + str(path), timeout=60000)
        expect(book.locator('[data-act=openDownloads]')).to_be_visible()
        return path.read_bytes()

    expect(page.locator('.maker-frame[src]')).to_have_count(0)
    select('cards')
    expect(cards.locator('[data-part=auto-color]')).not_to_be_checked()
    select('book')
    folder = work/'book-scans'
    folder.mkdir()
    (folder/'strip.png').write_bytes(source.read_bytes())
    book.locator('[data-setup=folder]').set_input_files(folder)
    book.locator('[data-act=begin]').click()
    expect(book.locator('[data-part=status]')).to_contain_text('1 artwork source', timeout=20000)
    book.locator('[data-page-id=title]').click()
    book.locator('[data-setting=title]:visible').fill('Retained title')
    select('cards')
    select('book')
    expect(book.locator('[data-setting=title]:visible')).to_have_value('Retained title')
    book.locator('[data-act=project]').click()
    project_bytes = save_book('save', '.gsbook')
    assert project_bytes.startswith(b'GOOSNAV BOOK 1\n') and project_bytes.endswith(source.read_bytes())
    for action, suffix in [('full', '.pdf'), ('interior', '-inside.pdf'), ('wrap', '-cover.pdf')]:
        book.locator('[data-act=export]').click()
        options = book.locator('.bk-print-options')
        if action != 'full' and options.get_attribute('open') is None:
            options.locator('summary').click()
        pdf = save_book(action, suffix)
        assert pdf.startswith(b'%PDF-') and pdf.endswith(b'%%EOF\n')
        if action == 'full':
            assert pdf.count(b'/Type /Page ') == 5 and pdf.count(b'/MediaBox [0 0 648 432]') == 5

    select('cards')
    has_engine = (Path(__file__).resolve().parents[1]/'vendor/art-bot/artbot/strip.py').is_file()
    if has_engine:
        cards.locator('[data-part=auto-color]').check()
    with page.expect_file_chooser() as chooser:
        cards.locator('[data-act=files]').click()
    chooser.value.set_files(source)
    expect(cards.locator('.ck-row')).to_have_count(2)
    if has_engine:
        expect(cards.locator('[data-part=status]')).to_contain_text('2 drawings colored', timeout=60000)
        cards.locator('[data-act=remove-color]').click()
        cards.locator('[data-act=undo-color]').click()
        cards.locator('[data-act=edit-colors]').click()
        editor = page.frame_locator('#color-frame')
        page.locator('#color-refine').click()
        expect(editor.locator('#working')).to_be_hidden(timeout=30000)
        if editor.locator('#passDialog').is_visible():
            editor.locator('#keepPass').click()
        else:
            expect(editor.locator('#status')).to_contain_text('Draft kept')
        page.locator('#color-bucket').click()
        page.locator('#color-swatch').fill('#22b748')
        area = editor.locator('#canvas').bounding_box()
        x, y = area['x'] + area['width']*.5, area['y'] + area['height']*.5
        page.mouse.click(x, y)
        editor.locator('#accept').click()
        page.locator('#color-brush').click()
        page.locator('#color-swatch').fill('#e73239')
        page.locator('#color-size').fill('24')
        expect(editor.locator('#size')).to_have_value('24')
        page.mouse.move(x-12, y)
        page.mouse.down()
        page.mouse.move(x+12, y, steps=6)
        page.mouse.up()
        expect(editor.locator('#status')).to_contain_text('Painted under the ink')
        page.locator('#color-apply').click()
        expect(cards.locator('[data-part=status]')).to_contain_text('Color edits saved')
        for mode in ('openai', 'luna'):
            cards.locator('[data-part=color-mode]').select_option(mode)
            cards.locator('[data-act=color-card]').click()
            page.locator('#color-key').fill('cancel-me')
            page.locator('[data-close=color-confirm]').click()
            expect(page.locator('#color-key')).to_have_value('')
        assert len(requests) == 2 and all(url.endswith('/local') for url in requests)
    project = download(cards, 'save')
    raw = project.read_bytes()
    assert b'cancel-me' not in raw and raw.startswith(b'GOOSKLERF DECK 1\n')
    deck = json.loads(raw[21:21+int.from_bytes(raw[17:21], 'little')])
    assert all(('project' in entry.get('colorSource', {})) == has_engine for entry in deck['entries'])
    with page.expect_file_chooser() as chooser:
        cards.locator('[data-act=open]:visible').first.click()
    chooser.value.set_files(project)
    cards.get_by_role('dialog', name='Open card project').get_by_role('button', name='Open project', exact=True).click()
    expect(cards.locator('.ck-preview canvas')).to_be_visible()
    if has_engine:
        cards.locator('[data-act=edit-colors]').click()
        expect(editor.locator('.layer').filter(has_text='Brush')).to_be_visible()
        page.locator('#color-cancel').click()
    cards.locator('[data-act=export]').click()
    with Image.open(download(cards, 'png')) as card:
        assert card.size == (4676, 6360)
    select('comic')
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as playwright:
        work = Path(directory)
        image = Image.new('L', (1400, 1000), 'white')
        pen = ImageDraw.Draw(image)
        for x in (95, 735):
            pen.rectangle((x, 125, x+520, 815), outline=30, width=8)
            pen.ellipse((x+80, 300, x+365, 560), outline=20, width=5)
        image = image.convert('RGB')
        ImageDraw.Draw(image).rectangle((275, 400, 360, 465), fill=(237, 130, 87))
        image = image.rotate(2, fillcolor='white')
        browser = playwright.chromium.launch(channel='chrome', executable_path=os.getenv('BROWSER_EXECUTABLE'))
        try:
            for w, h in [(1440, 900), (834, 768), (390, 844)]:
                source = work/f'comic-{w}.png'
                image.save(source)
                with socket.socket() as sock:
                    sock.bind(('127.0.0.1', 0))
                    app = create_app(Store(work/f'state-{w}'), 'test', book_downloads=work/'book-downloads')
                    server = uvicorn.Server(uvicorn.Config(app, log_level='warning'))
                    thread = threading.Thread(target=server.run, kwargs={'sockets': [sock]}, daemon=True)
                    thread.start()
                    try:
                        until = time.monotonic() + 10
                        while not server.started and time.monotonic() < until:
                            time.sleep(.02)
                        assert server.started
                        page = browser.new_page(viewport={'width': w, 'height': h})
                        editor_checks(page, f'http://127.0.0.1:{sock.getsockname()[1]}', source)
                        filter_checks(page)
                        if w == 1440:
                            drive_folder_checks(page)
                            color_edit_check(page, work/'color-test')
                            maker_checks(page, work, source)
                        if w == 390:
                            download_check(page, work/'downloads-test', source)
                        page.close()
                        print(f'Passed at {w} × {h}')
                    finally:
                        server.should_exit = True
                        thread.join(15)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
