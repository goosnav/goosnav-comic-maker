"""Run: PYTHONPATH=app/src uv run --locked --with playwright python tests/browser_edges.py

Uses installed Google Chrome. Set BROWSER_EXECUTABLE for another Chromium build.
"""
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
    page.locator('#selected-outputs [value="all-social-summaries"]').check()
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


def main():
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as playwright:
        work = Path(directory)
        image = Image.new('L', (1400, 1000), 'white')
        pen = ImageDraw.Draw(image)
        for x in (95, 735):
            pen.rectangle((x, 125, x+520, 815), outline=30, width=8)
            pen.ellipse((x+80, 300, x+365, 560), outline=20, width=5)
        image = image.rotate(2, fillcolor=255)
        browser = playwright.chromium.launch(channel='chrome', executable_path=os.getenv('BROWSER_EXECUTABLE'))
        try:
            for w, h in [(1440, 900), (834, 768), (390, 844)]:
                source = work/f'comic-{w}.png'
                image.save(source)
                with socket.socket() as sock:
                    sock.bind(('127.0.0.1', 0))
                    app = create_app(Store(work/f'state-{w}'), 'test')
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
                            color_edit_check(page, work/'color-test')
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
