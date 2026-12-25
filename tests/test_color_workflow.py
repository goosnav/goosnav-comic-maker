"""The optional worker should never be needed for existing jobs or API previews."""
from base64 import b64encode
from hashlib import sha256
import json
from pathlib import Path
import time

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
import pytest

from comic_maker import coloring, imaging, pipeline
from comic_maker.jobs import load_job
from comic_maker.server import create_app
from comic_maker.settings import Settings, Store

HEADERS = {'X-Session': 'test'}
KEY = 'test-only-batch-authorization'


def wait(client, job):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        current = client.get('/api/jobs/'+job['id']).json()
        if current['status'] not in ('running', 'queued'):
            return current
        time.sleep(.05)
    pytest.fail('Batch timed out')


def drawing(source):
    image = Image.new('1', (520,300), 'white')
    draw = ImageDraw.Draw(image)
    for x in (15,275):
        draw.rectangle((x,20,x+225,260), outline='black', width=5)
        draw.ellipse((x+40,60,x+170,180), outline='black', width=5)
    image.save(source, dpi=(600,600))


def test_no_submodule_and_old_preferences(tmp_path, monkeypatch):
    store = Store(tmp_path/'state')
    old = {'pixel_grid': False, 'dither': 'floyd'}
    store.settings_path.write_text(json.dumps(old))
    assert store.settings().dither == 'none'
    assert load_job(json.dumps({'settings': old}))['settings']['dither'] == 'none'
    assert store.save({'dither':'floyd'}).dither == 'floyd'
    assert store.settings().dither == 'floyd'
    monkeypatch.setattr(coloring, 'ART_BOT', tmp_path/'not-installed')
    source = tmp_path/'scan.png'
    drawing(source)
    with TestClient(create_app(store, 'test'), headers=HEADERS) as client:
        state = client.get('/api/state').json()
        assert not state['settings']['auto_color'] and 'submodule' in state['color_setup']
        for invalid in ([], ['unknown'], ['color', 'color', 'newsprint', 'dither']):
            assert client.post('/api/settings', json={'filter_order':invalid}).status_code == 400
        row = client.post('/api/scan', json={'paths':[str(source)]}).json()['sources'][0]
        body = {'ids':[row['id']], 'output':str(tmp_path/'out'),
                'settings':{'export_mode':'single','auto_color':True}}
        assert 'submodule' in client.post('/api/jobs',json=body).json()['error']
        body['settings']['auto_color'] = False
        job = wait(client, client.post('/api/jobs',json=body).json())
        assert job['status'] == 'complete'
        with Image.open(Path(job['full_size_page_output'])/source.name) as page:
            assert page.mode == '1'
        assert not (store.root/'colors').exists()


def test_approval_recovery_and_isolated_color_edit(tmp_path, monkeypatch):
    store = Store(tmp_path/'state')
    paths = [tmp_path/f'{i}.png' for i in range(2)]
    for source in paths:
        drawing(source)
    originals = [pipeline.digest(p) for p in paths]
    ads = tmp_path/'ads'
    ads.mkdir()
    ad = ads/'ad.png'
    extra = tmp_path/'extra.png'
    bank = tmp_path/'lines.txt'
    Image.new('RGB', (60,80), 'blue').save(ad)
    Image.new('RGB', (60,80), 'green').save(extra)
    bank.write_text('Original caption')
    calls = []
    def worker(source, dest, mode, api_key):
        assert mode == 'api' and api_key == KEY
        calls.append(mode)
        if len(calls) == 1:
            raise ValueError('No regions')
        raw = source.read_bytes()
        with Image.open(source) as page:
            Image.new('RGB',page.size,'red').save(dest/'composite.png')
            project = {'version':1, 'layers':[], 'width':page.width, 'height':page.height,
                       'hash':sha256(raw).hexdigest(), 'image':'data:image/png;base64,' + b64encode(raw).decode()}
            (dest/'draft.artbot').write_text(json.dumps(project))
    monkeypatch.setattr(coloring, 'require_engine', lambda: None)
    monkeypatch.setattr(coloring, 'run_worker', worker)
    values = dict(auto_color=True, color_mode='api', ad_enabled=True, ad_folder=str(ads),
                  extra_slide_mode='files', extra_slide_files=[str(extra)], lines_file=str(bank))
    with TestClient(create_app(store, 'test'), headers=HEADERS) as client:
        rows = client.post('/api/scan',json={'paths':list(map(str,paths))}).json()['sources']
        ids = [row['id'] for row in rows]
        meta = client.post('/api/preview', json={'id':ids[1],'settings':values}).json()
        proof = client.post('/api/preview/filter', json={'settings':values,'preview':meta['id'],'boxes':meta['boxes']})
        assert proof.headers['X-Color-Preview'] == 'pending'
        body = {'ids':ids, 'output':str(tmp_path/'out'), 'settings':values, 'color_key':KEY}
        assert client.post('/api/jobs', json=body).status_code == 400
        assert not calls
        job = wait(client, client.post('/api/jobs', json={**body,'color_consent':True}).json())
        assert [item['status'] for item in job['items']] == ['failed', 'complete']
        assert client.post(f"/api/jobs/{job['id']}/resume",json={}).status_code == 400
        assert KEY not in client.get('/api/state').text
        base = f"/api/colors/{job['id']}/"
        failed = client.get(base+ids[0])
        assert failed.headers['content-type'] == 'image/png'
        before = job['items'][1]['result']
        # A subsequent batch has changed the global panel correction and the ad bank.
        client.post('/api/corrections/'+ids[1], json={'preview':meta['id'],'boxes':meta['boxes'][:1]}).raise_for_status()
        old_ad, old_extra = ad.read_bytes(), extra.read_bytes()
        ad.unlink()
        extra.unlink()
        bank.unlink()
        draft = client.get(base+ids[1])
        change = {'version':draft.headers['X-Color-Version'], 'project':draft.json()}
        def submit(i, data, size=(520,300)):
            rendered = imaging.image_bytes(Image.new('RGB',size,'yellow'))
            return client.post(base+ids[i], content=json.dumps(data).encode()+b'\n'+rendered,
                               headers={'Content-Type':'application/octet-stream'})
        assert submit(1,change,(12,12)).status_code == 400
        assert submit(1,change).status_code == 200
        updated = wait(client, job)
        assert updated['status'] == 'partial'
        assert updated['items'][0] == job['items'][0]
        after = updated['items'][1]['result']
        assert after['color_edited'] and after['boxes'] == before['boxes']
        assert all(after['stages'][s]['files'] != stage['files'] for s,stage in before['stages'].items())
        assert submit(1,change).status_code == 400  # stale editor
        folder = next(Path(after['output']).glob('stylized-carousel-*'))
        slot = after['panel_count'] + 1
        assert (folder/f'image-{slot}.png').read_bytes() == old_ad
        assert (folder/f'image-{slot+1}.png').read_bytes() == old_extra
        assert next(folder.glob('*.txt')).read_text() == 'Original caption\n'
        with Image.open(Path(job['full_size_page_output'])/'1.png') as page:
            assert page.getpixel((25,25)) == (255,255,0)
        # A failed strip can be painted manually, without retrying the API.
        ad.write_bytes(old_ad)
        extra.write_bytes(old_extra)
        bank.write_text('New caption')
        blank = {'version':1, 'layers':[], 'hash':sha256(failed.content).hexdigest(), 'width':520, 'height':300}
        assert submit(0, {'version':None,'project':blank}).status_code == 200
        repaired = wait(client, job)
        assert repaired['status'] == 'complete' and repaired['items'][1] == updated['items'][1]
        assert len(calls) == 2
        assert [pipeline.digest(p) for p in paths] == originals
        assert not list(Path(job['output']).rglob('*.artbot'))
        assert all(KEY.encode() not in path.read_bytes() for path in tmp_path.rglob('*') if path.is_file())


def test_legacy_color_drafts_only_change_with_active_source_filters(tmp_path):
    store = Store(tmp_path/'state')
    output, source = tmp_path/'out', tmp_path/'scan.png'
    legacy = {'auto_color': True, 'ink_strength': 63, 'cleanup': 17, 'dither': 'floyd'}

    def draft(**changes):
        settings = Settings(**{**legacy, **changes})
        return coloring.Draft(store, output, source, settings).root

    old_inputs = [63, 17, 'local', ['pixel_grid', 'dither'], 512, 'floyd']
    old_key = json.dumps([str(output.resolve()), str(source.resolve()), old_inputs])
    assert draft() == store.root/'colors'/sha256(old_key.encode()).hexdigest()
    assert draft(pencil_to_ink=False) == draft(pencil_to_ink=False, cleanup=0, ink_strength=0)
    assert draft(dust_removal=False) == draft(cleanup=0)
    assert draft(dither_enabled=False) == draft(dither_strength=0) == draft(dither='none')
    assert len({draft(), draft(pencil_to_ink=False), draft(dust_removal=False),
                draft(dither_strength=45), draft(dither_enabled=False)}) == 5


def test_reusing_export_folder_does_not_reuse_draft(tmp_path):
    store = Store(tmp_path/'data')
    values = Settings(auto_color=True)
    first = pipeline.create_run(tmp_path/'exports', values)
    initial = coloring.Draft(store, first, 'source', values)
    first.rename(tmp_path/'moved')
    second = pipeline.create_run(tmp_path/'exports', values)
    assert first == second
    assert initial.root != coloring.Draft(store, second, 'source', values).root
