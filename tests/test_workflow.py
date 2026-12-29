from pathlib import Path
from io import BytesIO
import json
import time
import threading
from zipfile import ZipFile
import pytest
import numpy as np
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
from comic_maker import imaging, pipeline, detection, red_sun
from comic_maker.settings import Settings, Store
from comic_maker.detector_base import Box
from comic_maker.jobs import Jobs, Cancelled, load_job
from comic_maker.server import create_app


def drawing(path, gray=105):
    image=Image.new('RGB',(1200,800),(246,246,246));d=ImageDraw.Draw(image)
    for x in (100,650):
        d.rectangle((x,120,x+430,680),outline=(gray,)*3,width=5)
        d.ellipse((x+70,260,x+240,440),outline=(gray,)*3,width=5)
        d.text((x+40,180),'HELLO, COMIC!',fill=(gray,)*3)
    image.save(path,dpi=(600,600))
    return image


def wait_job(jobs,identifier):
    until=time.monotonic()+30
    while time.monotonic()<until:
        job=jobs.get(identifier)
        if job['status'] not in ('queued','running'):return job
        time.sleep(.02)
    raise AssertionError('Job did not finish')


def test_exports_resolution_dpi_modes_source_and_collection(tmp_path):
    source=tmp_path/'scan.png';drawing(source);before=pipeline.digest(source)
    store=Store(tmp_path/'state');root=pipeline.create_run(tmp_path/'exports')
    result=pipeline.process(source,root,Settings(),store)
    assert result['schema_version']==2 and result['recipe_version']==2 and result['status']=='complete'
    assert result['panel_count']==2 and len(result['files'])==10
    assert set(result['stages'])=={'full-page','comic-crop','regular-carousel','stylized-carousel'}
    for ext in ('png','tif'):
        with Image.open(root/'scan'/'print'/f'full-page.{ext}') as image:
            assert image.mode=='1' and image.size==(1200,800)
            assert image.info['dpi']==pytest.approx((600,600),abs=.03)
        with Image.open(root/'scan'/'print'/f'comic.{ext}') as image:
            assert image.width<1200 and image.height<800
    for phase in pipeline.SOCIAL_PHASES:
        names=sorted((next(root.joinpath('scan').glob('stylized-carousel-*')) if phase=='stylized-carousel' else root/'scan'/phase).glob('*.png'))
        assert [p.name for p in names]==['image-1.png','image-2.png','image-3.png']
        for p in names:
            with Image.open(p) as image:
                assert image.size==(2160,2700)
                if phase=='stylized-carousel':assert image.mode=='1'
    with Image.open(root/'scan'/'regular-carousel'/'image-1.png') as image:
        assert image.mode=='L' and len(image.getcolors(256))>2
    assert len(result['social_files'])==3
    for name in result['social_files']:
        assert '--stylized-carousel--' in name
        assert pipeline.digest(root/'all-social'/name)==result['social_files'][name]
    for phase, (folder, stem, prefix) in pipeline.PRINT_COLLECTIONS.items():
        assert result[prefix+'_output']==str(root/folder)
        assert len(result[prefix+'_files'])==2
        for ext in ('png','tif'):
            name=f'scan--{stem}.{ext}'
            assert pipeline.digest(root/folder/name)==pipeline.digest(root/'scan/print'/f'{stem}.{ext}')
            assert result[prefix+'_files'][name]==pipeline.digest(root/folder/name)
    assert pipeline.digest(source)==before


def test_enlargement_preserves_physical_size_and_has_separate_limit(tmp_path):
    source=tmp_path/'scan.png';drawing(source)
    result=pipeline.process(source,pipeline.create_run(tmp_path/'out'),Settings(master_scale=2),Store(tmp_path/'state'))
    with Image.open(Path(result['output'])/'print/full-page.tif') as image:
        assert image.size==(2400,1600)
        assert image.info['dpi']==pytest.approx((1200,1200),abs=.03)
    huge=Image.new('1',(6602,5088),1);huge.save(tmp_path/'large.png')
    imaging.validate_enlargement(tmp_path/'large.png',2)
    with pytest.raises(ValueError,match='200 megapixels'):imaging.validate_enlargement(tmp_path/'large.png',3)
    jobs=Jobs(Store(tmp_path/'limit-state'))
    try:
        row=jobs.register([tmp_path/'large.png'])[0]
        with pytest.raises(ValueError,match='200 megapixels'):jobs.start([row['id']],tmp_path/'oversized',Settings(master_scale=3))
        assert not (tmp_path/'oversized').exists() and jobs.list()==[]
    finally:jobs.close()


def test_missing_dpi_defaults_to_600(tmp_path):
    Image.new('RGB',(20,20),'white').save(tmp_path/'scan.png')
    assert imaging.source_dpi(imaging.load(tmp_path/'scan.png'))==(600,600)


def test_red_sun_is_reused_exactly_and_has_no_gray(tmp_path):
    image=drawing(tmp_path/'scan.png');clean=imaging.ink(image,Settings())
    for grid in (512,1024,None):
        out=red_sun.process(clean,grid)
        assert out.width==(grid or clean.width)
        assert out.mode=='1'
    image=Image.new('L',(1200,800),255);d=ImageDraw.Draw(image);d.line((0,0,1199,799),fill=0,width=8)
    from importlib.util import spec_from_file_location,module_from_spec
    import sys
    source=Path(__file__).resolve().parents[2]/'red-sun/app/src/red_sun/core.py'
    if source.exists():
        spec=spec_from_file_location('red_sun_reference',source);reference=module_from_spec(spec);sys.modules[spec.name]=reference;spec.loader.exec_module(reference)
        for grid in (512,1024,None):
            expected=reference.process(image,reference.Settings(mode='bw',grid_width=grid,min_output_width=0)).image
            actual=red_sun.process(image,grid)
            assert actual.size==expected.size and actual.tobytes()==expected.tobytes()


def test_panel_and_summary_grids_are_independent(monkeypatch):
    image=Image.new('1',(1600,1200),1);calls=[]
    original=red_sun.process
    def record(image,grid,dither):calls.append((image.size,grid));return original(image,grid,dither)
    monkeypatch.setattr(red_sun,'process',record)
    boxes=[Box(0,0,700,900),Box(800,0,700,900)]
    imaging.panel_canvas(imaging.crop_panel(image,boxes[0]),Settings(),True)
    imaging.summary_canvas(image,boxes,Settings(),True)
    assert [grid for _,grid in calls]==[512,1024,1024]
    assert all(size==(700,900) for size,_ in calls)


def test_saved_corrections_are_explicit_drafts_invalidate_and_preserve_order(tmp_path):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state')
    meta=pipeline.preview(source,Settings(),store)
    boxes=[{'x':640,'y':110,'w':450,'h':580},{'x':90,'y':110,'w':450,'h':580}]
    assert pipeline.preview(source,Settings(),store,boxes)['boxes']==boxes
    assert not pipeline.correction(source,store)
    pipeline.save_correction(source,store,meta['id'],boxes)
    assert pipeline.preview(source,Settings(),Store(tmp_path/'state'))['boxes']==boxes
    drawing(source,gray=70)
    assert not pipeline.correction(source,store)
    with pytest.raises(ValueError,match='changed'):pipeline.save_correction(source,store,meta['id'],boxes)
    assert pipeline.preview(source,Settings(),store)['boxes']!=boxes


def test_corrections_follow_fingerprint_and_coordinate_version(tmp_path):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state')
    meta=pipeline.preview(source,Settings(),store);boxes=[meta['boxes'][0]]
    pipeline.save_correction(source,store,meta['id'],boxes)
    moved=tmp_path/'renamed.png';moved.write_bytes(source.read_bytes())
    assert pipeline.correction(moved,store)['boxes']==boxes
    records=store.read('corrections.json',{});key=f'{pipeline.COORDINATE_VERSION}:{pipeline.digest(source)}'
    records[key]['coordinate_version']=0
    from comic_maker.settings import atomic_json
    atomic_json(store.root/'corrections.json',records)
    assert pipeline.correction(source,store)=={}


def test_preview_drag_does_not_repeat_cleanup(tmp_path,monkeypatch):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state')
    meta=pipeline.preview(source,Settings(),store)
    monkeypatch.setattr(imaging,'ink',lambda *_:pytest.fail('Cleanup must be cached'))
    assert pipeline.preview(source,Settings(),store)['id']==meta['id']
    rendered=pipeline.render_preview(store,meta['id'],meta['boxes'],Settings(),1)
    assert (store.root/'previews'/rendered['id']/'crop.png').exists()
    with Image.open(store.root/'previews'/rendered['id']/'stylized.png') as image:
        assert len(image.getcolors(256))==2


def test_regeneration_reuses_page_updates_collected_files_and_removes_old_slides(tmp_path):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state');jobs=Jobs(store)
    try:
        row=jobs.register([source])[0];job=jobs.start([row['id']],tmp_path/'out',Settings())
        job=wait_job(jobs,job['id']);result=job['items'][0]['result'];target=Path(result['output'])
        page=target/'print/full-page.png';before=(pipeline.digest(page),page.stat().st_mtime_ns)
        collected_page=Path(job['processed_page_output'])/'scan--full-page.png'
        page_copy_before=(pipeline.digest(collected_page),collected_page.stat().st_mtime_ns)
        crop_copy=Path(job['book_print_output'])/'scan--comic.png';crop_before=pipeline.digest(crop_copy)
        meta=pipeline.preview(source,Settings(),store)
        pipeline.save_correction(source,store,meta['id'],[{'x':90,'y':110,'w':450,'h':580}])
        jobs.regenerate(job['id'],row['id'],'stack');updated=wait_job(jobs,job['id'])
        assert updated['status']=='complete' and updated['output']==job['output']
        assert updated['items'][0]['result']['panel_count']==1
        assert before==(pipeline.digest(page),page.stat().st_mtime_ns)
        assert page_copy_before==(pipeline.digest(collected_page),collected_page.stat().st_mtime_ns)
        assert pipeline.digest(crop_copy)!=crop_before
        assert pipeline.digest(crop_copy)==pipeline.digest(target/'print/comic.png')
        assert not (target/'regular-carousel/image-3.png').exists()
        assert len(list(Path(job['social_output']).glob('*.png')))==1
        for path in Path(job['social_output']).glob('*.png'):
            assert pipeline.digest(path)==updated['items'][0]['result']['social_files'][path.name]
    finally:jobs.close()


def test_stage_hashes_repair_only_damaged_files(tmp_path):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state');root=pipeline.create_run(tmp_path/'out')
    first=pipeline.process(source,root,Settings(),store)
    assert pipeline.process(source,root,Settings(),store)['cached']
    page=root/'scan/print/full-page.png';mtime=page.stat().st_mtime_ns
    damaged=next(root.joinpath('scan').glob('stylized-carousel-*'))/'image-1.png';damaged.write_bytes(b'broken')
    repaired=pipeline.process(source,root,Settings(),store)
    assert not repaired['cached'] and page.stat().st_mtime_ns==mtime
    with Image.open(damaged) as image:assert image.size==(2160,2700)
    social=root/'all-social'/next(iter(repaired['social_files']));social.write_bytes(b'broken')
    old_copy=root/'all-social/scan--regular-carousel--01-panel.png'
    old_copy.write_bytes((root/'scan/regular-carousel/image-1.png').read_bytes())
    assert pipeline.process(source,root,Settings(),store)['cached']
    assert pipeline.digest(social)==repaired['social_files'][social.name]
    assert not old_copy.exists()
    assert pipeline.process(source,root,Settings(),store)['layout']==first['layout']
    for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
        copied=root/folder/f'scan--{stem}.tif';copied.write_bytes(b'broken')
    assert pipeline.process(source,root,Settings(),store)['cached']
    for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
        assert pipeline.digest(root/folder/f'scan--{stem}.tif')==pipeline.digest(root/'scan/print'/f'{stem}.tif')


def test_uncertain_comic_exports_and_is_flagged(tmp_path):
    source=tmp_path/'uncertain.png';Image.new('RGB',(320,200),'white').save(source)
    result=pipeline.process(source,pipeline.create_run(tmp_path/'out'),Settings(),Store(tmp_path/'state'))
    assert result['status']=='complete' and result['needs_review'] and result['warnings']
    assert result['panel_count']==1 and len(result['social_files'])==1


def test_duplicate_names_get_distinct_collected_copies(tmp_path):
    sources=[]
    for directory in ('first','second'):
        folder=tmp_path/directory;folder.mkdir();source=folder/'Comic A.png';drawing(source);sources.append(source)
    jobs=Jobs(Store(tmp_path/'state'))
    try:
        rows=jobs.register(sources);job=jobs.start([r['id'] for r in rows],tmp_path/'out',Settings())
        completed=wait_job(jobs,job['id'])
        assert completed['status']=='complete'
        assert [i['folder'] for i in completed['items']]==['Comic A','Comic A-2']
        social=Path(job['social_output']);assert len(list(social.glob('*.png')))==6
        for item in completed['items']:
            for name,value in item['result']['social_files'].items():assert pipeline.digest(social/name)==value
        for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
            assert len(list((Path(job['output'])/folder).iterdir()))==4
        # Regenerating an older run backfills every comic's print collections.
        import shutil
        untouched=Path(completed['items'][1]['result']['output'])/'print/full-page.png'
        untouched_mtime=untouched.stat().st_mtime_ns
        for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
            shutil.rmtree(Path(job['output'])/folder)
            completed.pop(prefix+'_output',None)
        completed.pop('collection_version', None)
        old_copy=social/'Comic A--regular-carousel--01-panel.png'
        old_copy.write_bytes((Path(completed['items'][0]['result']['output'])/'regular-carousel/image-1.png').read_bytes())
        jobs.save(completed);jobs.close()
        jobs=Jobs(Store(tmp_path/'state'))
        reopened=jobs.get(job['id'])
        assert reopened['collection_version']==2 and not old_copy.exists()
        assert untouched.stat().st_mtime_ns==untouched_mtime
        for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
            assert len(list((Path(job['output'])/folder).iterdir()))==4
            assert reopened[prefix+'_output']==str(Path(job['output'])/folder)
        jobs.regenerate(job['id'],rows[0]['id']);updated=wait_job(jobs,job['id'])
        assert updated['status']=='complete' and untouched.stat().st_mtime_ns==untouched_mtime
        for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
            assert len(list((Path(job['output'])/folder).iterdir()))==4
            for item in updated['items']:
                for name,value in item['result'][prefix+'_files'].items():
                    assert pipeline.digest(Path(updated[prefix+'_output'])/name)==value
    finally:jobs.close()


def test_failed_regeneration_keeps_previous_phase(tmp_path,monkeypatch):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state');root=pipeline.create_run(tmp_path/'out')
    first=pipeline.process(source,root,Settings(),store)
    original=imaging.panel_canvas
    def fail(piece,settings,styled=False):
        if styled:raise OSError('disk failure')
        return original(piece,settings,styled)
    monkeypatch.setattr(imaging,'panel_canvas',fail)
    with pytest.raises(OSError):pipeline.process(source,root,Settings(panel_grid_width=256),store)
    for name,value in first['stages']['stylized-carousel']['files'].items():assert pipeline.digest(root/'scan'/name)==value
    new_root=pipeline.create_run(tmp_path/'out')
    with pytest.raises(OSError):pipeline.process(source,new_root,Settings(),store)
    partial=json.loads((new_root/'scan/manifest.json').read_text())
    for folder, stem, prefix in pipeline.PRINT_COLLECTIONS.values():
        assert len(partial[prefix+'_files'])==2
        assert len(list((new_root/folder).iterdir()))==2


def test_run_names_discovery_and_duplicate_names(tmp_path):
    for directory in ['one','two']:
        (tmp_path/directory).mkdir();drawing(tmp_path/directory/'scan.png')
    paths=[tmp_path/'one/scan.png',tmp_path/'two/scan.png']
    assert pipeline.allocate_names(paths)==['scan','scan-2']
    assert pipeline.allocate_names([Path('all-social.png'),Path('ALL-SOCIAL.png')])==['all-social-2','ALL-SOCIAL-3']
    assert pipeline.allocate_names([Path('all-book-prints.png'),Path('all-processed-pages.png')])==['all-book-prints-2','all-processed-pages-2']
    root=pipeline.create_run(tmp_path);drawing(root/'export.png')
    assert pipeline.create_run(tmp_path).name=='comic-maker-run-002'
    discovered,_=pipeline.discover([str(tmp_path)],Settings())
    assert discovered==paths
    assert pipeline.discover([str(tmp_path)],Settings(recursive=False))[0]==[]


def test_bad_file_does_not_block_batch_and_restart(tmp_path):
    good=tmp_path/'good.png';drawing(good);bad=tmp_path/'bad.png';bad.write_text('bad')
    store=Store(tmp_path/'state');jobs=Jobs(store)
    rows=jobs.register([bad,good]);job=jobs.start([r['id'] for r in rows],tmp_path/'out',Settings())
    result=wait_job(jobs,job['id']);jobs.close()
    assert result['status']=='partial' and [i['status'] for i in result['items']]==['failed','complete']
    jobs=Jobs(store);assert jobs.get(job['id'])['items'][1]['result']['panel_count']==2;jobs.close()


def test_cancel_resume_preserves_completed_stages(tmp_path,monkeypatch):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state');jobs=Jobs(store)
    entered=threading.Event();release=threading.Event();original=imaging.panel_canvas
    def block(*args):entered.set();release.wait(10);return original(*args)
    monkeypatch.setattr(imaging,'panel_canvas',block)
    row=jobs.register([source])[0];job=jobs.start([row['id']],tmp_path/'out',Settings())
    assert entered.wait(10);jobs.cancel(job['id']);release.set()
    assert wait_job(jobs,job['id'])['status']=='cancelled'
    page=Path(job['output'])/'scan/print/full-page.png';mtime=page.stat().st_mtime_ns
    jobs.resume(job['id']);assert wait_job(jobs,job['id'])['status']=='complete'
    assert page.stat().st_mtime_ns==mtime;jobs.close()


def test_interrupted_queue_recovers_without_creating_another_run(tmp_path):
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state');jobs=Jobs(store)
    row=jobs.register([source])[0];root=pipeline.create_run(tmp_path/'out')
    job={'id':'interrupted','schema_version':2,'created':1,'status':'running','output':str(root),'social_output':str(root/'all-social'),'settings':Settings().model_dump(),'cancel_requested':False,'items':[{'id':row['id'],'source':str(source),'name':source.name,'folder':'scan','status':'running','stage':'Reading scan'}]}
    jobs.save(job);jobs.close();jobs=Jobs(store)
    assert wait_job(jobs,'interrupted')['status']=='complete'
    assert len(list((tmp_path/'out').glob('comic-maker-run-*')))==1;jobs.close()


def test_old_batches_keep_the_original_impression():
    old = load_job(json.dumps({'settings': {'newsprint': True}}))
    assert Settings.model_validate(old['settings']).newsprint_style == 'original'
    assert old['settings']['paper_tone'] == 'warm'
    stock = load_job(json.dumps({'settings': {'newsprint': True, 'newsprint_style': 'stock'}}))
    assert stock['settings']['newsprint_style'] == 'stock'
    assert stock['settings']['paper_tone'] == 'warm'
    current = Settings(newsprint=True)
    assert load_job(json.dumps({'settings': current.model_dump()}))['settings'] == current.model_dump()


def test_filter_preview_renders_full_slides_without_saving_drafts(tmp_path):
    source = tmp_path/'scan.png'
    drawing(source)
    store = Store(tmp_path/'state')
    headers = {'x-session': 'test-session'}
    with TestClient(create_app(store, 'test-session')) as client:
        imported = client.post('/api/scan', headers=headers, json={'paths': [str(source)]}).json()['sources'][0]
        meta = client.post('/api/preview', headers=headers, json={'id': imported['id']}).json()
        before = set(store.root.rglob('*'))
        body = {'preview': meta['id'], 'boxes': meta['boxes'], 'settings': {'newsprint': True, 'dither': 'ordered'}}
        assert client.post('/api/preview/filter', json=body).status_code == 403
        slides = []
        for summary in (False, True):
            response = client.post('/api/preview/filter', headers=headers, json={**body, 'summary': summary})
            assert response.headers['content-type'] == 'image/png'
            assert 'blob:' in response.headers['content-security-policy']
            with Image.open(BytesIO(response.content)) as image:
                assert image.size == (2160, 2700) and image.mode == 'RGB'
            slides.append(response.content)
        assert slides[0] != slides[1]
        assert set(store.root.rglob('*')) == before
        assert not store.settings().newsprint
        assert client.post('/api/preview/filter', headers=headers, json={**body, 'boxes': []}).status_code == 400


def test_http_correction_preview_regeneration_and_guards(tmp_path,monkeypatch):
    source=tmp_path/'scan.png';drawing(source);app=create_app(Store(tmp_path/'state'),'test-session')
    with TestClient(app) as client:
        headers={'x-session':'test-session'}
        assert client.get('/').status_code==200
        assert client.post('/api/settings',json={}).status_code==403
        assert client.post('/api/settings',headers={**headers,'origin':'https://evil.test'},json={}).status_code==403
        assert client.get('/api/state',headers={'host':'evil.test'}).status_code==403
        assert client.post('/api/settings',headers=headers,json={'panel_grid_width':1}).status_code==400
        imported=client.post('/api/scan',headers=headers,json={'paths':[str(source)]}).json()['sources'][0]
        meta=client.post('/api/preview',headers=headers,json={'id':imported['id']}).json()
        assert client.get('/api/corrections/'+imported['id']).json()=={}
        boxes=[meta['boxes'][0]]
        assert client.post('/api/corrections/'+imported['id'],headers=headers,json={'preview':meta['id'],'boxes':boxes}).status_code==200
        job=client.post('/api/jobs',headers=headers,json={'ids':[imported['id']],'output':str(tmp_path/'out')}).json()
        result=wait_job(app.state.jobs,job['id']);assert result['items'][0]['result']['panel_count']==1
        opened=[]
        monkeypatch.setattr('comic_maker.server.subprocess.Popen',lambda command,**kwargs:opened.append(command[-1]))
        for collection,key in [('book-prints','book_print_output'),('processed-pages','processed_page_output')]:
            assert client.post('/api/open-output',headers=headers,json={'job':job['id'],'collection':collection}).status_code==200
            assert opened[-1]==job[key]
        artifact=f'/api/artifact/{job["id"]}/{imported["id"]}/print/full-page.tif'
        assert client.get(artifact).status_code==200
        download = client.get(f'/api/download/{job["id"]}/{imported["id"]}')
        assert download.headers['content-disposition'] == 'attachment; filename="scan.zip"'
        with ZipFile(BytesIO(download.content)) as exported:
            assert set(exported.namelist()) == set(result['items'][0]['result']['files'])
            assert exported.read('print/full-page.tif') == client.get(artifact).content
        assert client.get(f'/api/download/{job["id"]}/unknown').status_code == 404
        summary = client.post('/api/jobs', headers=headers, json={
            'ids': [imported['id']], 'output': str(tmp_path/'out'),
            'settings': {'export_mode': 'single', 'single_output': 'all-social-summaries'},
        }).json()
        assert wait_job(app.state.jobs, summary['id'])['status'] == 'complete'
        single = client.get(f'/api/download/{summary["id"]}/{imported["id"]}')
        assert single.headers['content-disposition'] == 'attachment; filename="scan.png"'
        assert single.content == (Path(summary['summary_output'])/'scan.png').read_bytes()
        assert client.get(f'/api/artifact/{job["id"]}/{imported["id"]}/../../secret').status_code==404
        assert client.post('/api/jobs/'+job['id']+'/regenerate',headers=headers,json={'source':imported['id'],'layout':'stack'}).status_code==200
        assert wait_job(app.state.jobs,job['id'])['status']=='complete'
        assert client.get('/api/state').json()['session']['output']==str(tmp_path/'out')


def test_old_settings_and_exports_remain_compatible(tmp_path):
    store=Store(tmp_path/'state');store.settings_path.write_text(json.dumps({'style':'paint','ink_strength':60,'cleanup':10,'canvas_width':1080,'colorize':True,'provider':'gemini'}))
    assert store.settings().canvas_width==2160 and store.settings().ink_strength==60
    saved=store.save({}).model_dump();assert 'colorize' not in saved and 'style' not in saved
    jobs=Jobs(store);jobs.save({'id':'old','created':1,'status':'complete','settings':{'style':'paint'},'output':str(tmp_path/'legacy'),'items':[]})
    with pytest.raises(ValueError,match='older exports'):jobs.regenerate('old','scan')
    assert jobs.get('old')['status']=='complete';jobs.close()


def test_invalid_boxes_and_source_safety(tmp_path):
    for boxes in ([],[{'x':-1,'y':0,'w':10,'h':10}],[{'x':0,'y':0,'w':7,'h':10}]):
        with pytest.raises(ValueError):detection.validate_boxes(boxes,(100,100))
    source=tmp_path/'scan.png';drawing(source)
    with pytest.raises(ValueError):pipeline.validate_output(tmp_path,[source])


@pytest.mark.parametrize('name,count',[('09.08.2026 COMICS',4),('09.15.2026 COMICS 1',1),('09.15.2026 COMICS 2',3),('09.15.2026 COMICS',2),('09.20.2026 COMICS 1',4),('09.20.2026 COMICS 2',4),('09.20.2026 COMICS',3)])
def test_supplied_raw_scan_panel_counts(name,count):
    source=Path(__file__).resolve().parents[1]/'examples/raw_comics'/f'{name}.tiff'
    if not source.exists():pytest.skip('Private artist fixtures not present')
    result=detection.analyze(imaging.load(source))
    assert len(result.boxes)==count and not result.warnings


def test_stylized_folders_are_stamped_numbered_captioned_and_collected(tmp_path):
    lines=tmp_path/'lines.txt';lines.write_text('\nfirst line\n  second line  \n\nthird line\n')
    store=Store(tmp_path/'state');root=pipeline.create_run(tmp_path/'out');settings=Settings(lines_file=str(lines))
    for number in (1,2):
        source=tmp_path/f'scan{number}.png';drawing(source)
        pipeline.process(source,root,settings,store,number=number,stamp='2026-10-17_1032')
        folder=root/f'scan{number}'/f'stylized-carousel-2026-10-17_1032-{number:02d}'
        assert (folder/'image-1.png').is_file() and not (root/f'scan{number}/stylized-carousel').exists()
        assert (folder/(folder.name+'.txt')).read_text().strip() in ('first line','second line','third line')
        assert not [p for p in folder.iterdir() if p.is_dir()]
        assert pipeline.process(source,root,settings,store,number=number,stamp='other')['cached']
        copy=root/'all-social-carousels'/folder.name
        assert sorted(p.name for p in copy.iterdir())==sorted(p.name for p in folder.iterdir())
        assert pipeline.digest(copy/(copy.name+'.txt'))==pipeline.digest(folder/(folder.name+'.txt'))
    assert len(list((root/'all-social').glob('*.png')))==6
    plain=pipeline.process(tmp_path/'scan1.png',pipeline.create_run(tmp_path/'out'),Settings(),store)
    assert not list(Path(plain['output']).glob('stylized-carousel*/*.txt'))
    with pytest.raises(ValueError):pipeline.read_lines(tmp_path/'missing.txt')


def test_random_ad_image_is_added_before_the_summary(tmp_path):
    ads=tmp_path/'ads';ads.mkdir()
    Image.new('RGBA',(300,200),(255,0,0,128)).save(ads/'a.png')
    Image.new('RGB',(300,200),(0,255,0)).save(ads/'b.JPG')
    Image.new('P',(300,200)).save(ads/'c.gif');Image.new('RGB',(300,200)).save(ads/'d.tif');Image.new('RGB',(300,200)).save(ads/'e.webp')
    Image.new('I;16',(300,200),40000).save(ads/'f.tif');(ads/'notes.txt').write_text('skip');(ads/'.hidden.png').write_bytes(b'x')
    for _ in range(12):
        write=tmp_path/'ad.png';pipeline.write_ad(ads,write)
        with Image.open(write) as image:assert image.format=='PNG' and image.size==(300,200)
    source=tmp_path/'scan.png';drawing(source);store=Store(tmp_path/'state');root=pipeline.create_run(tmp_path/'out')
    result=pipeline.process(source,root,Settings(ad_enabled=True,ad_folder=str(ads)),store)
    folder=next(root.joinpath('scan').glob('stylized-carousel-*'))
    assert sorted(p.name for p in folder.glob('*.png'))==['image-1.png','image-2.png','image-3.png','image-4.png']
    assert (root/'all-social-carousels'/folder.name/'image-3.png').is_file() and len(result['social_files'])==4
    assert not (root/'scan/regular-carousel/image-4.png').exists()
    with pytest.raises(ValueError):pipeline.ad_images(tmp_path/'empty')
    with pytest.raises(ValueError):pipeline.ad_images('')


def test_destination_defaults_inside_the_source_folder(tmp_path):
    from comic_maker.server import derived_output
    folder=tmp_path/'Comics';folder.mkdir();scan=folder/'a.png';drawing(scan)
    assert derived_output([str(folder)+'/'])==str(folder) and derived_output([str(scan)])==str(folder)
    assert derived_output([])is None and derived_output([str(tmp_path/'missing')])is None
    with TestClient(create_app(Store(tmp_path/'state'),'t')) as client:
        client.post('/api/scan',headers={'x-session':'t'},json={'paths':[str(folder)],'destination':str(tmp_path),'manual':False})
        assert client.get('/api/state').json()['default_output']==str(folder)


def test_folder_shortcuts_resolve_the_current_local_path(tmp_path, monkeypatch):
    first = tmp_path/'First comics'
    current = tmp_path/'Comics · new'
    first.mkdir()
    current.mkdir()
    caption = current/'Caption lines.txt'
    caption.write_text('Hello\n')
    opened = []
    monkeypatch.setattr('comic_maker.server.subprocess.Popen', lambda argv, **_: opened.append(argv[1:]))
    headers = {'x-session': 'test'}
    with TestClient(create_app(Store(tmp_path/'state'), 'test')) as client:
        url = '/api/open-folder'
        assert client.post(url, json={'path': str(current)}).status_code == 403
        for body, folder in [
            ({'path': str(first)}, first),
            ({'path': str(current)}, current),
            ({'path': current.as_uri()}, current),
            ({'path': str(caption), 'mode': 'parent'}, current),
            ({'path': caption.as_uri(), 'mode': 'parent'}, current),
            ({'path': str(caption), 'mode': 'source'}, current),
        ]:
            response = client.post(url, headers=headers, json=body)
            assert response.json() == {'ok': True}
            assert opened[-1] == [str(folder)]
        for path in ('', str(current/'missing'), str(caption), 'file://example.invalid/folder'):
            assert client.post(url, headers=headers, json={'path': path}).status_code == 400
        assert len(opened) == 6

        # Reselecting the first folder follows the picker without moving the
        # batch's default destination or changing its additive import list.
        paths = [str(first), str(current)]
        assert client.post('/api/scan', headers=headers, json={'paths': paths, 'source_path': paths[0]}).is_success
        reloaded = client.get('/api/state').json()
        assert reloaded['session']['paths'] == paths
        assert reloaded['session']['source_path'] == reloaded['default_output'] == str(first)


def test_running_comic_maker_serves_the_page_and_scripts_it_started_with(tmp_path, monkeypatch):
    static = tmp_path / 'static'
    static.mkdir()
    (tmp_path / 'makers').mkdir()
    index = static / 'index.html'
    script = static / 'app.js'
    index.write_text('<h1>Original Comic Maker page</h1>')
    script.write_text('const revision = "original";')
    monkeypatch.setattr('comic_maker.server.STATIC', static)

    with TestClient(create_app(Store(tmp_path / 'first'))) as client:
        index.write_text('<h1>Updated Comic Maker page</h1>')
        script.write_text('const revision = "updated";')
        assert 'Original Comic Maker page' in client.get('/').text
        assert 'Original Comic Maker page' in client.get('/history').text
        asset = client.get('/static/app.js')
        assert asset.text == 'const revision = "original";'
        assert asset.headers['content-type'].startswith('text/javascript')
        assert client.head('/static/app.js').headers['content-length'] == str(len(asset.content))

    with TestClient(create_app(Store(tmp_path / 'second'))) as client:
        assert 'Updated Comic Maker page' in client.get('/').text
        assert client.get('/static/app.js').text == 'const revision = "updated";'


def test_shared_square_preserves_page_geometry_and_reading_order(tmp_path):
    source = tmp_path/'grid.png'
    page = Image.new('RGB', (700, 820), 'white')
    pen = ImageDraw.Draw(page)
    pen.rectangle((50, 110, 650, 710), outline='black', width=3)
    pen.line((326, 110, 326, 710), fill='black', width=3)
    pen.line((50, 433, 650, 433), fill='black', width=3)
    for i, (x, y) in enumerate([(80,140),(380,140),(80,480),(380,480)], 1):
        pen.rectangle((x, y, x+i*7, y+40), fill='black')
    page.save(source)
    settings = Settings(layout='stack')
    result = pipeline.process(source, tmp_path/'out', settings, Store(tmp_path/'store'))
    assert result['panel_count'] == 4 and result['layout'] == 'original crop'
    a = detection.analyze(page)
    for box, point in zip(a.boxes, [(80,140),(380,140),(80,480),(380,480)]):
        assert box.x <= point[0] < box.x+box.w and box.y <= point[1] < box.y+box.h
    with Image.open(Path(result['output'])/result['summary_file']) as summary:
        expected = imaging.panel_canvas(imaging.crop_panel(imaging.ink(page, settings), a.shared_frame), settings)
        assert np.array_equal(np.asarray(summary), np.asarray(expected))


def test_spaced_square_uses_existing_layout():
    page = Image.new('RGB', (700, 820), 'white')
    pen = ImageDraw.Draw(page)
    for x in (50, 360):
        for y in (110, 420):
            pen.rectangle((x, y, x+290, y+290), outline='black', width=3)
    analysis = detection.analyze(page)
    assert len(analysis.boxes) == 4 and analysis.shared_frame is None


def test_single_panel_then_ad_only(tmp_path):
    ads = tmp_path/'ads'
    ads.mkdir()
    Image.new('RGB', (72, 72), 'red').save(ads/'ad.png')
    page = Image.new('RGB', (700, 820), 'white')
    draw = ImageDraw.Draw(page)
    draw.rectangle((50, 110, 650, 710), outline='black', width=2)
    draw.line((326, 330, 326, 710), fill='black', width=2)
    page.save(tmp_path/'single.png')
    result = pipeline.process(tmp_path/'single.png', tmp_path/'out', Settings(ad_enabled=True, ad_folder=str(ads)), Store(tmp_path/'state'))
    assert result['panel_count'] == 1
    target = Path(result['output'])
    styled = next(target.glob('stylized-carousel*'))
    assert [p.name for p in pipeline.carousel_slides(styled)] == ['image-1.png', 'image-2.png']
    assert pipeline.digest(styled/'image-2.png') == pipeline.digest(ads/'ad.png')
    assert [p.name for p in pipeline.carousel_slides(target/'regular-carousel')] == ['image-1.png']
    assert result['summary_file'] == 'regular-carousel/image-1.png'


def test_selected_extra_slides_reach_drive_in_order_and_can_be_disabled(tmp_path):
    from comic_maker.drive import carousel_exports
    source = tmp_path/'comic.png'
    drawing(source)
    paths = []
    for name, color in [('patreon', 'red'), ('thanks', 'blue'), ('ads', 'green')]:
        folder = tmp_path/name
        folder.mkdir()
        path = folder/'card.png'
        Image.new('RGB', (80, 100), color).save(path)
        paths.append(path)
    settings = Settings(export_mode='single', single_output='all-social-carousels',
                        ad_enabled=True, ad_folder=str(paths[2].parent),
                        extra_slide_mode='files', extra_slide_files=[str(path) for path in paths[:2]])
    root = pipeline.create_run(tmp_path/'exports', settings)
    store = Store(tmp_path/'state')
    result = pipeline.process(source, root, settings, store)
    job = {'output': str(root), 'carousel_output': result['carousel_output'],
           'items': [{'status': 'complete', 'result': result}]}
    _, slides = carousel_exports(job)[0]
    assert [p.name for p in slides] == [f'image-{n}.png' for n in range(1, 7)]
    assert [p.read_bytes() for p in slides[2:5]] == [p.read_bytes() for p in (paths[2], paths[0], paths[1])]
    assert result['summary_file'].endswith('/image-6.png')
    summary = slides[-1].read_bytes()

    off = settings.model_copy(update={'extra_slide_mode': 'off'})
    result = pipeline.process(source, root, off, store)
    assert result['summary_file'].endswith('/image-4.png')
    assert pipeline.carousel_slides(slides[0].parent) == slides[:4]
    assert slides[3].read_bytes() == summary


def test_random_extra_slides_are_distinct_and_repeatable_without_an_ad(tmp_path):
    folder = tmp_path/'cards'
    folder.mkdir()
    for i in range(6):
        Image.new('RGB', (40, 50), (i*40, 0, 0)).save(folder/f'{i}.bmp')
    source = tmp_path/'comic.png'
    drawing(source)
    settings = Settings(export_mode='single', single_output='all-social-carousels',
                        extra_slide_mode='folder', extra_slide_folder=str(folder), extra_slide_count=5)
    root = pipeline.create_run(tmp_path/'exports', settings)
    store = Store(tmp_path/'state')
    result = pipeline.process(source, root, settings, store)
    assert result['summary_file'].endswith('/image-8.png')
    slides = pipeline.carousel_slides(next(Path(result['carousel_output']).iterdir()))
    colors = []
    for path in slides[2:7]:
        with Image.open(path) as image:
            assert image.format == 'PNG'
            colors.append(image.getpixel((0, 0)))
    assert len(set(colors)) == 5
    assert pipeline.process(source, root, settings, store)['cached']
    (Path(result['output'])/result['summary_file']).unlink()
    regenerated = pipeline.process(source, root, settings, store)
    assert regenerated['files'] == result['files']


def test_extra_slide_options_validate_only_active_carousels(tmp_path):
    (tmp_path/'one.png').touch()
    settings = Settings(extra_slide_mode='folder', extra_slide_folder=str(tmp_path), extra_slide_count=2)
    with pytest.raises(ValueError, match='at least 2'):
        pipeline.validate_carousel_settings(settings)
    pipeline.validate_carousel_settings(settings.model_copy(update={'extra_slide_mode': 'off'}))
    pipeline.validate_carousel_settings(settings.model_copy(update={'export_mode': 'single', 'single_output': 'all-social-summaries'}))
    with pytest.raises(ValueError, match='at least one'):
        pipeline.validate_carousel_settings(Settings(extra_slide_mode='files'))
    with pytest.raises(ValueError, match='supported extra image'):
        pipeline.validate_carousel_settings(Settings(extra_slide_mode='files', extra_slide_files=[str(tmp_path/'missing.png')]))
    with pytest.raises(ValueError):
        Settings(extra_slide_mode='files', extra_slide_files=['slide.png'] * 6)


def test_manual_boxes_follow_deskew_upgrade_and_stale_previews_cannot_overwrite(tmp_path):
    from comic_maker.settings import atomic_json
    source = tmp_path/'scan.png'
    drawing(source)
    store = Store(tmp_path/'state')
    sha = pipeline.digest(source)
    boxes = [{'x': 400, 'y': 100, 'w': 100, 'h': 100}]
    record = {'source_sha256': sha, 'coordinate_version': 1, 'boxes': boxes}
    atomic_json(store.root/'corrections.json', {f'1:{sha}': record})
    meta = {**record, 'size': [1200, 800], 'angle': -3., 'source': str(source)}
    atomic_json(store.root/'previews/legacy/meta.json', meta)
    assert pipeline.correction(source, store, sha, angle=-3., size=meta['size'])['boxes'] == boxes
    saved = pipeline.correction(source, store, sha, angle=0., size=meta['size'])
    # The top-left panel moves left and down when the new page rotates counterclockwise.
    box = saved['boxes'][0]
    assert box['x'] < boxes[0]['x'] and box['y'] > boxes[0]['y']
    assert box['w'] > 100 and box['h'] > 100
    with pytest.raises(ValueError, match='Reopen'):
        pipeline.save_correction(source, store, 'legacy', boxes)
    assert store.read('corrections.json', {}) == {f'1:{sha}': record}


def test_drive_reconnect_preserves_dedicated_client_and_recovers_from_cancel(tmp_path, monkeypatch):
    import configparser
    from comic_maker.drive import Drive
    drive = Drive(tmp_path)
    original = '[comic-maker]\ntype = drive\nclient_id = example\nclient_secret = fake\nscope = drive\ntoken = old\n'
    drive.config.write_text(original)

    def cancel(*args, config, timeout):
        assert args == ('config', 'update', 'comic-maker', 'config_is_local=true')
        profile = configparser.ConfigParser()
        profile.read(config)
        assert profile['comic-maker']['client_id'] == 'example'
        assert profile['comic-maker']['client_secret'] == 'fake'
        assert 'token' not in profile['comic-maker']
        raise ValueError('cancelled')

    monkeypatch.setattr(drive, 'run', cancel)
    with pytest.raises(ValueError, match='cancelled'):
        drive.connect()
    assert drive.config.read_text() == original

    def authorize(*args, config, timeout):
        with config.open('a') as output:
            output.write('token = new\n')

    monkeypatch.setattr(drive, 'run', authorize)
    drive.connect()
    assert 'client_id = example' in drive.config.read_text()
    assert 'token = new' in drive.config.read_text()


def test_drive_shared_profile_cannot_upload_or_reconnect_to_shared_client(tmp_path, monkeypatch):
    from comic_maker.drive import Drive
    drive = Drive(tmp_path)
    drive.config.write_text('[comic-maker]\ntype = drive\ntoken = old-shared-token\n')
    monkeypatch.setattr(drive, 'binary', lambda: pytest.fail('Shared client must never run'))
    assert not drive.status()['connected']
    with pytest.raises(ValueError, match='dedicated'):
        drive.run('lsjson', 'comic-maker:')
    with pytest.raises(ValueError, match='drive-client.json'):
        drive.connect()
    assert 'old-shared-token' in drive.config.read_text()


def test_drive_quota_pause_resumes_after_minute_and_preserves_slide_order(tmp_path, monkeypatch):
    import hashlib
    from comic_maker.drive import Drive, TransferError
    drive = Drive(tmp_path)
    slides = [tmp_path/f'image-{i}.png' for i in (1, 2)]
    for slide in slides:
        slide.write_bytes(slide.name.encode())
    writes, delays = [], []
    monkeypatch.setattr(time, 'sleep', delays.append)

    def run(cmd, *args, **kwargs):
        if cmd == 'lsjson':
            if args[0] == 'comic-maker:':
                if sum(delays) < 60:
                    raise TransferError('Temporary quota limit', retryable=True)
                return '[]'
            return json.dumps([dict(Name=p.name, IsDir=False, Hashes={'md5': hashlib.md5(p.read_bytes()).hexdigest()},
                                    ModTime=f'2026-12-01T19:00:0{i}Z') for i,p in enumerate(writes)])
        if cmd == 'copyto':
            writes.append(Path(args[0]))
        return ''

    monkeypatch.setattr(drive, 'run', run)
    assert drive.upload(('example',''), [('comic',slides)], lambda *_: None, lambda *_: None) == 2
    assert writes == slides and sum(delays) >= 60


def test_caption_names_are_safe_and_drawn_without_replacement(tmp_path):
    bank = tmp_path/'bank.txt'
    settings = Settings(caption_filenames=True, lines_file=str(bank))
    bank.write_text('Hello!\nhello!\n../A:B?\nA B\nHello! (2)\n' + '🍕'*100)
    names = [c['stem'] for c in pipeline.allocate_captions(settings, 12)]
    assert len(set(n.casefold() for n in names)) == 12
    assert {'Hello!', 'Hello! (2)', 'A B'} <= set(names[:4])
    assert all(len(n.encode()) < 200 and '/' not in n for n in names)
    bank.write_text('///\n...')
    with pytest.raises(ValueError, match='no usable'):
        pipeline.allocate_captions(settings, 1)
    with pytest.raises(ValueError):
        Settings(export_mode='single', selected_outputs=[])


def test_selected_folders_caption_download_and_regeneration(tmp_path):
    bank = tmp_path/'bank.txt'
    bank.write_text('Good morning!\nGood morning!')
    sources = [tmp_path/f'{i}.png' for i in range(2)]
    for path in sources:
        drawing(path)
    app = create_app(Store(tmp_path/'state'), 'test-session')
    with TestClient(app) as client:
        jobs = app.state.jobs
        ids = [item['id'] for item in jobs.register(sources)]
        folders = ['all-full-size-pages', 'all-social-summaries', 'all-social-carousels', 'all-social']
        settings = Settings(export_mode='single', selected_outputs=folders,
                            lines_file=str(bank), caption_filenames=True)
        job = jobs.start(ids, tmp_path/'out', settings)
        root = Path(job['output'])
        assert wait_job(jobs, job['id'])['status'] == 'complete'
        assert {p.name for p in root.iterdir() if p.is_dir()} == set(folders)
        for i, stem in enumerate(['Good morning!', 'Good morning! (2)']):
            summary = root/'all-social-summaries'/(stem+'.png')
            assert summary.read_bytes() == (root/'all-social'/(stem+' - 3.png')).read_bytes()
            carousel = sorted((root/'all-social-carousels').iterdir())[i]
            assert (carousel/'image-3.png').read_bytes() == summary.read_bytes()
            assert (carousel/(carousel.name+'.txt')).read_text().strip() == 'Good morning!'
            response = client.get(f'/api/download/{job["id"]}/{ids[i]}')
            with ZipFile(BytesIO(response.content)) as archive:
                for folder in folders[:2]:
                    name = folder+'/'+stem+'.png'
                    assert archive.read(name) == (root/name).read_bytes()
        bank.unlink()
        jobs.regenerate(job['id'], ids[1], 'stack')
        assert wait_job(jobs, job['id'])['status'] == 'complete'
        assert sorted(p.stem for p in (root/'all-social-summaries').glob('*.png')) == ['Good morning!', 'Good morning! (2)']
