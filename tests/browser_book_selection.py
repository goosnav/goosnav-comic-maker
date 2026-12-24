"""Run with PYTHONPATH=app/src uv run --locked --with playwright python tests/browser_book_selection.py."""
import json
import os
import sys
from pathlib import Path
import socket
import tempfile
import threading
import time

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright
import uvicorn

from comic_maker.server import create_app
from comic_maker.settings import Store


def selection_checks(book, work):
    """Exercise the Book Maker page or iframe with a fresh, empty book."""
    source = work / 'two-drawings.png'
    sheet = Image.new('L', (1200, 800), 255)
    pen = ImageDraw.Draw(sheet)
    pen.ellipse((125, 290, 285, 450), outline=0, width=10)
    pen.polygon([(850, 225), (965, 440), (790, 440)], outline=0, width=10)
    sheet.save(source)
    book.locator('[data-act=drawings]').click()
    book.locator('[data-input=files]').set_input_files(source)
    sources = book.locator('[data-source-id]')
    expect(sources).to_have_count(2)
    expect(sources.first).to_have_attribute('aria-current', 'true')
    marker = book.locator('[data-part=paper] .bk-highlight')
    proof = book.locator('[data-part=paper] canvas')
    expect(marker).to_be_visible()
    first = marker.get_attribute('style')
    first_id = sources.first.get_attribute('data-source-id')
    second_id = sources.last.get_attribute('data-source-id')
    expect(book.locator('[data-part=item] option')).to_have_count(2)

    sources.last.press('Enter')
    expect(marker).not_to_have_attribute('style', first)
    second = marker.get_attribute('style')
    expect(book.locator('[data-part=item]')).to_have_value(second_id)
    book.locator('[data-act=zoom]').click()
    expect(book.locator('[data-part=zoomBody] .bk-highlight')).to_have_attribute('style', second)
    book.locator('[data-dialog=zoom] [data-act=close]').click()
    book.locator('[data-part=item]').select_option(first_id)
    expect(sources.first).to_have_attribute('aria-current', 'true')
    expect(marker).to_have_attribute('style', first)

    highlighted = proof.evaluate('c => c.toDataURL()')
    book.locator('[data-view=isolate]').click()
    expect(marker).to_have_count(0)
    expect(book.locator('[data-act=paint]')).to_be_hidden()
    expect(proof).to_be_visible()
    assert abs(proof.evaluate('c => c.width / c.height') - 1) < .05
    book.locator('[data-view=print]').click()
    expect(marker).to_have_count(0)
    expect(proof).to_be_visible()
    assert proof.evaluate('c => c.toDataURL()') == highlighted
    book.locator('[data-view=highlight]').click()
    book.locator('[data-list=pages]').click()
    book.locator('[data-part=item]').select_option(second_id)
    expect(marker).to_have_attribute('style', second)
    expect(book.locator('.bk-mini .bk-highlight')).to_have_count(0)
    book.locator('[data-act=removeArt]').click()
    expect(book.locator('[data-part=item] option')).to_have_count(1)
    expect(book.locator('[data-part=item]')).to_have_value(first_id)
    book.locator('[data-act=undoDrawing]').click()
    expect(book.locator('[data-part=item]')).to_have_value(second_id)
    expect(marker).to_have_attribute('style', second)

    book.locator('[data-tab=cover]').click()
    cover = book.locator('[data-setting=coverArtId]')
    cover.select_option(first_id)
    book.locator('[data-list=sources]').click()
    delete = book.get_by_role('button', name='Delete ' + source.name)
    delete.first.press('Enter')
    expect(sources).to_have_count(1)
    expect(cover).to_have_value('')
    expect(sources.first).to_have_attribute('data-source-id', second_id)
    expect(marker).to_be_visible()
    delete.click()
    expect(sources).to_have_count(0)
    expect(marker).to_have_count(0)
    expect(book.locator('[data-part=drawingView]')).to_be_hidden()
    book.locator('[data-act=undoDrawing]').press('Control+z')
    expect(sources).to_have_count(1)
    expect(marker).to_be_visible()
    book.locator('[data-act=undoDrawing]').click()
    expect(cover).to_have_value(first_id)
    expect(marker).to_have_attribute('style', first)
    expect(sources).to_have_count(2)
    expect(book.locator('[data-act=undoDrawing]')).to_be_hidden()
    assert book.locator('.bk-studio').evaluate('el => el.scrollWidth <= el.clientWidth + 1')


def draft_checks(page, work):
    def saved(ids):
        until = time.monotonic() + 5
        while time.monotonic() < until:
            draft = page.evaluate("""async () => {
                const {readRecord} = await import('/makers/src/storage.mjs');
                return (await readRecord('goosnav:book-maker:1'))?.book;
            }""")
            if draft and [item['id'] for item in draft['items']] == ids:
                return draft
            time.sleep(.05)
        raise AssertionError('Drawing list did not persist')

    # Remove one sibling and wait for the asynchronous draft before reopening.
    sources = page.locator('[data-source-id]')
    remaining = sources.last.get_attribute('data-source-id')
    saved([sources.first.get_attribute('data-source-id'), remaining])
    page.locator('.bk-delete').first.click()
    draft = saved([remaining])
    assert len(draft['files']) == 1 and not draft['settings']['coverArtId']
    page.reload()
    page.locator('[data-act=begin]').click()
    page.locator('[data-list=sources]').click()
    expect(sources).to_have_count(1)
    expect(sources).to_have_attribute('data-source-id', remaining)
    page.locator('[data-act=project]').click()
    page.locator('[data-act=save]').click()
    recovery = page.locator('[data-dialog=saveError]')
    expect(recovery).to_contain_text('Reconnect two-drawings.png')
    expect(recovery.locator('[data-act=relink]')).to_be_visible()
    recovery.get_by_role('button', name='Close', exact=True).click()
    page.locator('[data-act=drawings]').click()
    page.locator('[data-input=files]').set_input_files(work / 'two-drawings.png')
    expect(page.locator('[data-part=paper] .bk-highlight')).to_be_visible()
    expect(sources).to_have_count(1)
    page.locator('.bk-delete').click()
    assert not saved([])['files']



def project_checks(page, work):
    """Exercise the drawing filter, legacy re-detection and real save paths."""
    page.locator('[data-maker=book]').click()
    book = page.frame_locator('#book-panel')
    source = work/'blue.png'
    sheet = Image.new('RGB', (1100, 850), 'white')
    pen = ImageDraw.Draw(sheet)
    for x in (75, 379, 683):
        for y in (110, 414):
            pen.rectangle((x, y, x+299, y+299), outline='blue', width=4)
            pen.ellipse((x+60, y+60, x+200, y+200), outline='blue', width=6)
    tilted = sheet.rotate(4, resample=Image.Resampling.BICUBIC, fillcolor='white')
    ImageDraw.Draw(tilted).line((40, 840, 1010, 842), fill='gray', width=2)
    tilted.save(work/'tilted.png')
    pen.line((40, 840, 1010, 842), fill='gray', width=2)
    sheet.save(source)
    def button(action):
        return book.locator(f'[data-act={action}]:visible').first
    def colors(canvas):
        expect(canvas).to_be_visible()
        return canvas.evaluate("""c => {
          const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
          let blue=0,black=0;
          for(let i=0;i<pixels.length;i+=4) {
            if(pixels[i+3]<96)continue;
            if(pixels[i+2]-pixels[i]>30)blue++;
            if(Math.max(pixels[i],pixels[i+1],pixels[i+2])<80)black++;
          }
          return [blue,black];
        }""")
    expect(book.locator('[data-setup=template]')).to_have_value('Digest (zine)')
    button('begin').click()
    button('drawings').click()
    book.locator('[data-input=files]').set_input_files(source)
    sources = book.locator('[data-source-id]')
    expect(sources).to_have_count(6)
    book.locator('[data-view=isolate]').click()
    proof = book.locator('[data-part=paper] canvas')
    blue, black = colors(proof)
    assert blue == 0 and black > 300
    button('edit').click()
    blue, black = colors(book.locator('.book-drawing-dialog [data-surface]'))
    assert blue == 0 and black > 300
    book.locator('.book-drawing-dialog [data-cancel]').click()
    color = book.locator('[data-part=drawingColor]')
    color.select_option('original')
    assert colors(proof)[0] > 300
    color.select_option('auto')
    book.locator('[data-tab=book]').click()
    expect(book.locator('[data-part=preset]')).to_have_value('Digest (zine)')
    process = book.locator('[data-setting=processInk]')
    process.uncheck()
    book.locator('[data-tab=page]').click()
    assert colors(proof)[0] > 300
    book.locator('[data-tab=book]').click()
    process.check()
    book.locator('[data-tab=page]').click()
    assert colors(proof)[0] == 0

    status = book.locator('[data-part=status]')
    button('project').click()
    button('save').click()
    project = work/'downloads/Untitled collection.gsbook'
    expect(status).to_have_text('Saved to '+str(project))
    data = project.read_bytes()
    signature = b'GOOSNAV BOOK 1\n'
    assert data.startswith(signature)
    start = len(signature)+4
    end = start+int.from_bytes(data[len(signature):start], 'little')
    manifest = json.loads(data[start:end])
    assert len(manifest['items']) == 6 and len(manifest['files']) == 1
    assert data[end:] == source.read_bytes()

    # Reopen an earlier project where all six frames were one drawing.
    item = manifest['items'][0]
    item['crop'] = item['region'] = dict(x=0, y=0, w=1, h=1)
    manifest['items'] = [item]
    manifest['settings']['coverArtId'] = item['id']
    raw = json.dumps(manifest).encode()
    legacy = work/'legacy.gsbook'
    legacy.write_bytes(signature+len(raw).to_bytes(4, 'little')+raw+data[end:])
    button('project').click()
    book.locator('[data-input=open]').set_input_files(legacy)
    book.get_by_role('button', name='Replace book').click()
    expect(status).to_contain_text('Opened')
    book.locator('[data-list=sources]').click()
    expect(sources).to_have_count(1)
    button('findDrawings').click()
    prompt = book.get_by_role('dialog', name='Replace drawings?')
    expect(prompt).to_contain_text('Found 6')
    prompt.get_by_role('button', name='Cancel').click()
    expect(sources).to_have_count(1)
    button('findDrawings').click()
    prompt.get_by_role('button', name='Replace drawings').click()
    expect(sources).to_have_count(6)
    expect(book.locator('[data-setting=coverArtId]')).to_have_value('')
    button('undoDrawing').click()
    expect(sources).to_have_count(1)
    expect(book.locator('[data-setting=coverArtId]')).to_have_value(item['id'])
    button('drawings').click()
    book.locator('[data-input=files]').set_input_files(work/'tilted.png')
    expect(sources.filter(has_text='tilted.png')).to_have_count(6)
    expect(sources).to_have_count(7)

    # The full PDF has two more pages than the page rail, all at trim size.
    book.locator('[data-list=pages]').click()
    page_count = book.locator('[data-page-id]').count()+2
    button('export').click()
    button('full').click()
    pdf = project.with_suffix('.pdf')
    expect(status).to_have_text('Saved to '+str(pdf), timeout=30000)
    assert pdf.read_bytes().count(b'/MediaBox [0 0 648 432]') == page_count

    # A refused local write must provide an actionable, retrievable file.
    page.route('**/api/book/save?*', lambda route: route.fulfill(status=400, json={'error':'No disk space'}))
    for menu, action, prefix in [('project','save',signature), ('export','full',b'%PDF-')]:
        button(menu).click()
        button(action).click()
        fallback = book.locator('[data-dialog=download]')
        expect(fallback).to_contain_text('No disk space', timeout=30000)
        expect(status).not_to_contain_text('Saved to')
        with page.expect_download(timeout=8000) as event:
            fallback.locator('a').click()
        result = event.value.path().read_bytes()
        assert result.startswith(prefix)
        if action == 'save':
            assert result.endswith((work/'tilted.png').read_bytes())
        else:
            assert result == pdf.read_bytes()
        fallback.get_by_role('button', name='Close', exact=True).click()


def page_checks(page, work):
    """Delete a panel and a page, restore, save, reopen, and check actual folios."""
    import re
    import zlib

    source = work / 'three panels with a long descriptive name on graph paper.png'
    sheet = Image.new('RGB', (1200, 800), (247, 226, 186))
    pen = ImageDraw.Draw(sheet)
    for x in (60, 430, 800):
        pen.rectangle((x, 220, x+340, 560), outline='black', width=6)
        pen.ellipse((x+60, 280, x+210, 470), outline='black', width=5)
    sheet.save(source)
    page.locator('[data-act=begin]').click()
    def button(name):
        return page.locator(f'[data-act={name}]:visible').first
    def trash(n):
        return page.get_by_role('button', name=f'Delete page {n}', exact=True)
    button('comics').click()
    page.locator('[data-input=files]').set_input_files(source)
    rail = page.locator('[data-page-id]')
    expect(rail).to_have_count(3)
    expect(page.locator('[data-part=panel] option')).to_have_count(3)
    proof = page.locator('[data-part=paper] canvas')
    def paper_color():
        expect(proof).to_be_visible()
        return proof.evaluate("""c=>{
          const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
          let count=0;
          for(let i=0;i<pixels.length;i+=4)if(pixels[i]-pixels[i+2]>35)count++;
          return count;
        }""")
    assert paper_color() == 0
    color = page.locator('[data-part=comicColor]')
    color.select_option('original')
    assert paper_color() > 5000
    color.select_option('book')
    assert paper_color() == 0
    panel = page.locator('[data-part=panel]')
    box = proof.bounding_box()
    proof.click(position={'x':box['width']*.8, 'y':box['height']*.5})
    expect(panel).to_have_value('2')
    expect(button('removeArt')).to_have_text('Delete panel 3')
    button('edit').click()
    expect(page.locator('.book-source-dialog [data-list]')).to_have_value('2')
    page.locator('.book-source-dialog [data-cancel]').click()
    panel.select_option('1')
    button('removeArt').click()
    expect(page.locator('[data-part=panel] option')).to_have_count(2)
    expect(rail).to_have_count(3)
    button('undoDrawing').press('Control+z')
    expect(panel).to_have_value('1')
    page.locator('[data-part=layout]').select_option('per-panel')
    expect(rail).to_have_count(5)
    trash(4).click()
    expect(rail).to_have_count(4)
    expect(rail.last).to_have_attribute('aria-current', 'true')
    trash(1).press('Enter')
    expect(rail).to_have_count(3)
    expect(rail.first).to_contain_text('1 · Copyright')
    button('undoDrawing').click()
    expect(rail).to_have_count(4)
    expect(rail.first).to_contain_text('Title page')
    button('undoDrawing').click()
    expect(rail).to_have_count(5)
    trash(4).click()
    trash(1).click()
    page.locator('[data-tab=book]').click()
    page.locator('[data-setting=numberStart]').fill('7')
    page.locator('[data-setting=numberStart]').press('Tab')
    button('project').click()
    button('save').click()
    status = page.locator('[data-part=status]')
    expect(status).to_contain_text('Saved to ')
    path = Path(status.inner_text().removeprefix('Saved to '))
    button('project').click()
    page.locator('[data-input=open]').set_input_files(path)
    page.get_by_role('button', name='Replace book').click()
    expect(status).to_contain_text('Opened')
    expect(rail).to_have_count(3)
    expect(page.locator('[data-setting=numberStart]')).to_have_value('7')
    button('export').click()
    button('full').click()
    expect(status).to_contain_text('Saved to ', timeout=30000)
    data = Path(status.inner_text().removeprefix('Saved to ')).read_bytes()
    assert data.count(b'/MediaBox [0 0 648 432]') == 5
    assert data.count(b'/Subtype /Image') == 2
    assert data.count(b'/ColorSpace /DeviceGray') == 2
    # Only the two surviving art pages print numbers. The copyright page counts.
    printed = []
    for stream in re.finditer(rb'<< /Filter /FlateDecode /Length (\d+) >>\nstream\n', data):
        content = zlib.decompress(data[stream.end():stream.end()+int(stream[1])])
        for label in re.findall(rb'/ActualText <FEFF([0-9A-Fa-f]+)>', content):
            value = bytes.fromhex(label.decode()).decode('utf-16-be')
            if value.isdigit():
                printed.append(value)
    assert printed == ['8','9'], printed
    # A single intentional color late in the image must survive the
    # grayscale encoder's fallback, including after its first block.
    space = page.evaluate("""async () => {
      const {embedCanvas}=await import('/makers/src/book/press-pdf.js');
      const c=document.createElement('canvas');
      c.width=64; c.height=128;
      const ctx=c.getContext('2d');
      ctx.fillStyle='red'; ctx.fillRect(63,127,1,1);
      return embedCanvas({stream:dict=>dict},c,'#ffffff');
    }""")
    assert '/DeviceRGB' in space
    assert page.locator('.bk-studio').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    for _ in range(3):
        trash(1).click()
    expect(rail).to_have_count(0)
    button('undoDrawing').click()
    expect(rail).to_have_count(1)


def main():
    with tempfile.TemporaryDirectory() as directory, socket.socket() as sock, sync_playwright() as playwright:
        work = Path(directory)
        sock.bind(('127.0.0.1', 0))
        app = create_app(Store(work / 'state'), 'test', book_downloads=work / 'downloads')
        server = uvicorn.Server(uvicorn.Config(app, log_level='warning'))
        thread = threading.Thread(target=server.run, kwargs={'sockets': [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started and time.monotonic() < deadline:
                time.sleep(.02)
            assert server.started
            if '--webkit' in sys.argv:
                browser = playwright.webkit.launch()
            else:
                browser = playwright.chromium.launch(channel='chrome', executable_path=os.getenv('BROWSER_EXECUTABLE'))
            url = f'http://127.0.0.1:{sock.getsockname()[1]}/makers/book/'
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('console', lambda msg: errors.append(msg.text) if 'Content Security Policy' in msg.text else None)
            page.goto(f'http://127.0.0.1:{sock.getsockname()[1]}/')
            project_checks(page, work)
            assert not errors, errors
            page.close()
            print('Passed drawing processing, project recovery and download fallback')
            for width, height in [(1440, 900), (390, 844)]:
                page = browser.new_page(viewport={'width': width, 'height': height})
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(url)
                page_checks(page, work)
                assert not errors, errors
                page.close()
                print(f'Passed deletion and exported folios at {width} × {height}')
                page = browser.new_page(viewport={'width': width, 'height': height})
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(url)
                page.locator('[data-act=begin]').click()
                selection_checks(page, work)
                draft_checks(page, work)
                assert not errors, errors
                page.close()
                print(f'Passed book drawing controls at {width} × {height}')
            browser.close()
        finally:
            server.should_exit = True
            thread.join(15)


if __name__ == '__main__':
    main()
