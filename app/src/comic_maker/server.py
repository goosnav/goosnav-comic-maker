"""Loopback GUI adapter. Image and job behavior live in shared services."""
from __future__ import annotations
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from html import escape
from io import BytesIO
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import url2pathname
from zipfile import ZipFile
from fastapi import Body, FastAPI, Request, HTTPException
from fastapi.responses import HTMLResponse, JSONResponse, FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from . import coloring, pipeline, imaging, __version__
from .book_downloads import save_book
from .drive import folder_link
from .settings import Store, Settings, atomic_json
from .jobs import Jobs

STATIC=Path(__file__).resolve().parents[2]/'static'


class DeskFiles(StaticFiles):
    """Serve the Comic Maker page and its scripts from this server's revision."""

    def __init__(self, directory):
        super().__init__(directory=directory)
        types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css'}
        self.bundle = {
            path.name: (path.read_bytes(), types[path.suffix])
            for path in directory.iterdir() if path.is_file() and path.suffix in types
        }

    async def get_response(self, path, scope):
        if path in self.bundle and scope['method'] in ('GET', 'HEAD'):
            data, content_type = self.bundle[path]
            if scope['method'] == 'HEAD':
                return Response(media_type=content_type, headers={'Content-Length': str(len(data))})
            return Response(data, media_type=content_type)
        return await super().get_response(path, scope)


def dialog(kind):
    if kind not in ('folder','files','output'): raise ValueError('Unknown picker')
    if sys.platform=='darwin':
        command='choose file with multiple selections allowed' if kind=='files' else 'choose folder' + (' with multiple selections allowed' if kind=='folder' else '')
        script=f'''set chosen to {command}
if class of chosen is not list then set chosen to {{chosen}}
set paths to ""
repeat with itemPath in chosen
set paths to paths & POSIX path of itemPath & linefeed
end repeat
return paths'''
        result=subprocess.run(['osascript','-e',script],capture_output=True,text=True,timeout=180)
    elif sys.platform=='win32':
        script='Add-Type -AssemblyName System.Windows.Forms; '
        if kind=='files':
            script+='$d=New-Object System.Windows.Forms.OpenFileDialog; $d.Multiselect=$true; if($d.ShowDialog() -eq "OK"){ $d.FileNames }'
        else:
            script+='$d=New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq "OK"){ $d.SelectedPath }'
        result=subprocess.run(['powershell','-NoProfile','-STA','-Command',script],capture_output=True,text=True,timeout=180)
    elif shutil.which('zenity'):
        result=subprocess.run(['zenity','--file-selection',*(['--multiple','--separator=\n'] if kind=='files' else ['--directory'])],capture_output=True,text=True,timeout=180)
    else:
        raise ValueError('No native picker is installed. Paste a folder path in the source field.')
    return [p for p in result.stdout.strip().splitlines() if p]

def derived_output(paths):
    """Exports go inside the chosen folder (or beside-the-file's own folder)."""
    first=Path(paths[0]).expanduser() if paths and isinstance(paths[0],str) else None
    return str(first if first.is_dir() else first.parent) if first and first.exists() else None


def open_in_file_manager(path):
    command = 'open' if sys.platform == 'darwin' else 'explorer' if sys.platform == 'win32' else 'xdg-open'
    subprocess.Popen([command, str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {'ok': True}


def color_authorization(body, settings):
    if not settings.auto_color or settings.color_mode != 'api':
        return None
    return paid_key(body.get('color_consent') is True, body.get('color_key'))


def paid_key(consent, supplied_key):
    if not consent:
        raise ValueError('Confirm OpenAI color for this batch first.')
    key = supplied_key or os.environ.get('OPENAI_API_KEY', '')
    if not isinstance(key, str) or len(key) > 2050 or '\0' in key:
        raise ValueError('Invalid API key.')
    return key.strip()

def create_app(store=None,token=None, *, book_downloads=None):
    store=store or Store();token=token or secrets.token_urlsafe(32)
    desk = DeskFiles(STATIC)
    template = desk.bundle['index.html'][0].decode('utf-8')
    downloads = Path(book_downloads) if book_downloads is not None else Path.home()/'Downloads'
    web = coloring.ART_BOT/'web'
    has_editor = (web/'index.html').is_file()
    jobs=Jobs(store)
    @asynccontextmanager
    async def lifespan(app):
        yield
        jobs.close()
    app=FastAPI(title='Goosnav Comic Maker',lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
    app.state.store=store;app.state.jobs=jobs;app.state.token=token;app.state.stop=None

    @app.middleware('http')
    async def guard(request: Request, call_next):
        if request.url.hostname not in ('127.0.0.1','localhost','::1','testserver'):
            return JSONResponse({'error':'Local access only'},status_code=403)
        origin=request.headers.get('origin')
        expected=f'{request.url.scheme}://{request.url.netloc}'
        if origin and origin!=expected:
            return JSONResponse({'error':'Foreign origin refused'},status_code=403)
        if request.method not in ('GET','HEAD') and not secrets.compare_digest(request.headers.get('x-session',''),token):
            return JSONResponse({'error':'Reopen the app to refresh your session'},status_code=403)
        response=await call_next(request)
        response.headers['Cache-Control']='no-store'
        response.headers['X-Content-Type-Options']='nosniff'
        response.headers['Referrer-Policy']='no-referrer'
        ancestors = "'self'" if request.url.path.startswith(('/art-bot/', '/makers/')) else "'none'"
        # The Center project readers fetch embedded images from their own data URLs.
        connect = "'self' data: blob:" if request.url.path.startswith('/makers/') else "'self'"
        response.headers['Content-Security-Policy']=f"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src {connect}; frame-ancestors {ancestors}"
        return response

    @app.exception_handler(ValueError)
    async def value_error(request,exc): return JSONResponse({'error':str(exc)},status_code=400)

    @app.exception_handler(ValidationError)
    async def invalid_settings(request,exc):
        return JSONResponse({'error':'Invalid settings: '+str(exc)},status_code=400)

    @app.exception_handler(KeyError)
    async def missing_field(request,exc): return JSONResponse({'error':f'Missing request field: {exc}'},status_code=400)

    @app.exception_handler(OSError)
    async def file_error(request,exc): return JSONResponse({'error':f'Could not access the file or folder: {exc}'},status_code=400)

    @app.get('/',response_class=HTMLResponse)
    @app.get('/history',response_class=HTMLResponse)
    def index(request: Request):
        page = 'history' if request.url.path == '/history' else 'main'
        assets = escape(str(STATIC.parents[1]/'assets'), quote=True)
        return template.replace('__SESSION__',token).replace('__PAGE__',page).replace('__STOCK__',assets)

    @app.get('/makers/book/', response_class=HTMLResponse)
    def book_maker():
        html = (STATIC.with_name('makers')/'book/index.html').read_text()
        return html.replace('__SESSION__', escape(token, quote=True))

    @app.post('/api/book/save')
    async def save_book_download(request: Request, name: str, size: int):
        return await save_book(request, downloads, name, size)

    @app.post('/api/book/open-downloads')
    def open_book_downloads():
        if not downloads.is_dir():
            raise ValueError('The Downloads folder is unavailable.')
        return open_in_file_manager(downloads)

    @app.get('/health/ready')
    def health(): return {'ok':True,'version':__version__}

    @app.get('/api/state')
    def state():
        session=store.read('session.json',{})
        return {'version':__version__,'settings':store.settings().model_dump(),
                'color_key_available':bool(os.environ.get('OPENAI_API_KEY','').strip()),
                'color_setup':None if has_editor else coloring.INSTALL,
                'session':session,'jobs':jobs.list(),'default_output':derived_output(session.get('paths',[])) or str(Path.home()/'Pictures/Goosnav Exports')}

    @app.post('/api/settings')
    def settings(body:dict): return store.save(body).model_dump()

    @app.post('/api/dialog')
    def choose(body:dict): return {'paths':dialog(body.get('kind','folder'))}

    @app.post('/api/open-folder')
    def open_selected_folder(body: dict):
        value = body.get('path')
        if not isinstance(value, str) or not value.strip() or '\0' in value:
            raise ValueError('Choose a file or folder first.')
        if value.lower().startswith('file:'):
            link = urlsplit(value)
            if link.netloc.lower() not in ('', 'localhost'):
                raise ValueError('Use a file link on this computer or paste the mounted folder path.')
            path = Path(url2pathname(link.path))
            if not path.is_absolute() or '\0' in str(path) or link.query or link.fragment:
                raise ValueError('Paste the full file link or folder path.')
        else:
            path = Path(os.path.expanduser(value)).absolute()
        mode = body.get('mode')
        if mode == 'parent' or (mode == 'source' and path.is_file()):
            path = path.parent
        if not path.is_dir():
            raise ValueError(f'Could not open the folder at {path}.')
        return open_in_file_manager(path)

    @app.post('/api/scan')
    def scan(body:dict):
        values=Settings.model_validate(body.get('settings',store.settings().model_dump()))
        paths=body.get('paths',[])
        if not isinstance(paths,list) or not all(isinstance(p,str) for p in paths): raise ValueError('Supply a list of folder or file paths')
        files,warnings=pipeline.discover(paths,values,body.get('output'))
        sources=jobs.register(files)
        previous_session=store.read('session.json',{})
        current_source = body.get('source_path')
        atomic_json(store.root/'session.json', {
            'paths': paths,
            'source_path': current_source if current_source in paths else (paths[-1] if paths else ''),
            'sources': sources,
            'output': body.get('destination', body.get('output', previous_session.get('output', ''))),
            'output_manual': bool(body.get('manual')),
        })
        return {'sources':sources,'warnings':warnings,'default_output':derived_output(paths)}

    @app.get('/api/source/{identifier}')
    def source_image(identifier:str):
        path=jobs.source(identifier)
        cache=store.root/'thumbnails'/f'{identifier}-{path.stat().st_mtime_ns}.png'
        if not cache.exists():
            with jobs.image_lock: imaging.save(imaging.thumbnail(imaging.load(path),1600),cache)
        return FileResponse(cache)

    @app.post('/api/preview')
    def preview(body:dict):
        settings=Settings.model_validate(body.get('settings',{}))
        with jobs.image_lock:
            return pipeline.preview(jobs.source(body['id']),settings,store,body.get('boxes'))

    @app.get('/api/preview/{identifier}/{name}')
    def preview_file(identifier:str,name:str):
        if not identifier.isalnum() or name not in ('source.png','page.png','summary.png','crop.png','regular.png','stylized.png'): raise HTTPException(404)
        path=store.root/'previews'/identifier/name
        if not path.is_file(): raise HTTPException(404)
        return FileResponse(path)

    @app.post('/api/jobs')
    def start(body:dict):
        settings=Settings.model_validate(body.get('settings',{}))
        key = color_authorization(body, settings)
        if not str(body.get('output','')).strip(): raise ValueError('Choose an export folder')
        job=jobs.start(body.get('ids',[]),body['output'],settings,api_key=key)
        store.save(settings.model_dump())
        session=store.read('session.json',{});session['output']=str(Path(body['output']).expanduser().resolve());session['output_manual']=bool(body.get('manual'))
        atomic_json(store.root/'session.json',session)
        return job

    @app.get('/api/corrections/{identifier}')
    def read_correction(identifier:str):
        return pipeline.correction(jobs.source(identifier), store)

    @app.post('/api/corrections/{identifier}')
    def save_correction(identifier:str, body:dict):
        with jobs.image_lock:
            return pipeline.save_correction(jobs.source(identifier), store, body['preview'], body['boxes'])

    @app.post('/api/preview/filter')
    def filter_preview(body:dict):
        settings = Settings.model_validate(body.get('settings', {}))
        data = BytesIO()
        targets = None
        if pipeline.uses_borders(settings) and not body.get('page') and body.get('ids'):
            paths = [jobs.source(i) for i in dict.fromkeys(body['ids'])]
            targets = pipeline.batch_borders(paths, settings, store, lock=jobs.image_lock)
        with jobs.image_lock:
            slide, status = pipeline.filter_preview(store, body['preview'], body['boxes'], settings,
                                                    summary=body.get('summary', False), page=body.get('page', False),
                                                    border_targets=targets)
            slide.save(data, format='PNG', compress_level=1)
        headers = {'X-Color-Preview': status}
        if targets:
            headers['X-Border-Count'] = str(targets['count'])
        return Response(data.getvalue(), media_type='image/png', headers=headers)

    @app.post('/api/preview/render')
    def render_preview(body:dict):
        settings = Settings.model_validate(body.get('settings',{}))
        peers = ()
        if pipeline.uses_borders(settings) and not body.get('job') and body.get('peers'):
            others = [jobs.source(i) for i in dict.fromkeys(body['peers'])]
            peers = pipeline.border_votes(others, settings, store, lock=jobs.image_lock)
        with jobs.image_lock:
            draft = None
            if settings.auto_color and body.get('job'):
                meta = pipeline.preview_meta(store, body['preview'])
                draft = color_draft(body['job'], pipeline.source_id(Path(meta['source'])))
            targets = jobs.get(body['job']).get('border_targets') if settings.normalize_borders and body.get('job') else None
            return pipeline.render_preview(store, body['preview'], body['boxes'], settings,
                                           body.get('selected',0), draft, targets, peers)

    @app.post('/api/jobs/{identifier}/regenerate')
    def regenerate(identifier:str, body:dict):
        return jobs.regenerate(identifier, body['source'], body.get('layout'))

    @app.post('/api/cards/color/{mode}')
    async def color_card(mode: str, request: Request):
        from . import card_color
        if mode not in ('local', 'openai', 'luna'):
            raise ValueError('Unknown card color mode.')
        key = None
        if mode != 'local':
            key = paid_key(request.headers.get('x-color-consent') == 'true', request.headers.get('x-color-key'))
        if request.headers.get('content-type') != 'image/png':
            raise ValueError('Supply a PNG drawing.')
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > card_color.MAX_BYTES:
                raise ValueError('Card drawings can be up to 32 MiB.')
            data.extend(chunk)

        def render():
            with jobs.image_lock:
                return card_color.render(bytes(data), mode, key)
        # A binary pair avoids a second base64 expansion of the editable scan.
        png, project = await run_in_threadpool(render)
        return Response(png + project, media_type='application/octet-stream',
                        headers={'X-Image-Bytes':str(len(png))})

    def color_draft(job_id, source_id):
        job = jobs.get(job_id)
        settings = Settings.model_validate(job['settings'])
        item = next((i for i in job['items'] if i['id'] == source_id), None)
        if not item or not settings.auto_color:
            raise ValueError('No color draft in this batch.')
        if job['status'] in ('running', 'queued'):
            raise ValueError('Wait for this batch to finish.')
        return coloring.Draft(store, job['output'], item['source'], settings, job_id)

    @app.get('/api/colors/{job_id}/{source_id}')
    def open_colors(job_id:str, source_id:str):
        coloring.require_engine()
        draft = color_draft(job_id, source_id)
        if not draft.meta:
            raise ValueError('No drawing to edit. Fix the source file and retry.')
        if draft.version:
            return FileResponse(draft.current/'draft.artbot', media_type='application/json',
                                headers={'X-Color-Version':draft.version})
        # Even when the engine fails, the user can still paint the prepared scan.
        return FileResponse(draft.input, media_type='image/png')

    @app.post('/api/colors/{job_id}/{source_id}')
    def save_colors(job_id:str, source_id:str, data:bytes = Body(media_type='application/octet-stream')):
        # A JSON line and binary PNG avoid base64 expansion on full-resolution pages.
        header, _, png = data.partition(b'\n')
        change = json.loads(header)
        if not isinstance(change, dict) or not png:
            raise ValueError('Missing color project or rendered page.')
        with jobs.image_lock, jobs.lock:
            draft = color_draft(job_id, source_id)
            jobs.check_upload(jobs.get(job_id))
            if draft.meta.get('source') != pipeline.digest(jobs.source(source_id)):
                raise ValueError('The scan changed. Save an editable project before closing.')
            draft.edit(change['version'], change['project'], png)
            return jobs.regenerate(job_id, source_id, color_only=True)

    @app.get('/api/jobs')
    def list_jobs(): return jobs.list()

    @app.get('/api/jobs/{identifier}')
    def get_job(identifier:str): return jobs.get(identifier)

    @app.get('/api/drive')
    def drive_status():
        saved = store.read('drive-destination.json', {})
        return {**jobs.drive.status(), 'link': saved.get('link', '')}

    @app.post('/api/drive/destination')
    def save_drive_destination(body: dict):
        link = body.get('link')
        if link != '':
            folder_link(link)
        atomic_json(store.root/'drive-destination.json', {'link': link.strip()}, private=True)
        return {'ok': True}

    @app.post('/api/drive/connect')
    def connect_drive():
        jobs.drive.connect()
        return jobs.drive.status()

    @app.post('/api/jobs/{identifier}/upload-drive')
    def upload_drive(identifier: str, body: dict):
        link = body.get('link')
        folder_link(link)
        save_drive_destination({'link': link})
        return jobs.queue_upload(identifier, link)

    @app.get('/api/jobs/{identifier}/drive-log')
    def drive_log(identifier: str):
        job = jobs.get(identifier)
        path = jobs.drive_log(job['id'])
        if not path.is_file():
            raise HTTPException(404)
        return FileResponse(path, media_type='text/plain')

    @app.post('/api/jobs/{identifier}/{action}')
    def job_action(identifier:str,action:str,body:dict | None = None):
        if action=='cancel': return jobs.cancel(identifier)
        if action=='resume':
            settings = Settings.model_validate(jobs.get(identifier)['settings'])
            return jobs.resume(identifier, color_authorization(body or {}, settings))
        raise ValueError('Unknown batch action')

    @app.get('/api/artifact/{job_id}/{source_id}/{name:path}')
    def artifact(job_id:str,source_id:str,name:str):
        job=jobs.get(job_id)
        item=next((i for i in job['items'] if i['id']==source_id),None)
        result=(item or {}).get('result',{})
        if name not in result.get('files',{}): raise HTTPException(404)
        root=Path(result['output']).resolve();path=(root/name).resolve()
        if not path.is_relative_to(root) or not path.is_file(): raise HTTPException(404)
        return FileResponse(path)

    @app.get('/api/download/{job_id}/{source_id}')
    def download_comic(job_id: str, source_id: str):
        with jobs.image_lock:
            job = jobs.get(job_id)
            item = next((item for item in job['items'] if item['id'] == source_id), None)
            if item is None or item['status'] not in ('complete', 'warning'):
                raise HTTPException(404, 'This comic has no finished export.')
            result = item['result']
            root = Path(result['output'])
            mode = job['settings'].get('export_mode')
            groups = [(root, result.get('files', {}))]
            if mode == 'single':
                groups = []
                for key, names in [('summary_output', 'summary_files'), ('social_output', 'social_files'),
                                   ('full_size_page_output', 'full_size_page_files'),
                                   ('processed_page_output', 'processed_page_files'),
                                   ('book_print_output', 'book_print_files')]:
                    if key in result:
                        # Older summary-only runs stored hashes under social_files.
                        groups.append((Path(result[key]), result.get(names) or result['social_files']))
                if 'carousel_output' in result:
                    groups.append((root, [n for n in result['files'] if n.startswith('stylized-carousel')]))
            elif mode == 'minimal' and result.get('full_size_page_files'):
                slides = [name for name in result['files'] if Path(name).parts[:1] != ('print',)]
                groups = [(root, slides), (Path(result['full_size_page_output']), result['full_size_page_files'])]
            files = {}
            for folder, names in groups:
                folder = folder.resolve()
                for name in names:
                    path = (folder / name).resolve()
                    if not path.is_relative_to(folder) or not path.is_file():
                        raise HTTPException(404, 'An export file is missing.')
                    if mode == 'single' and len(groups) > 1 and folder != root.resolve():
                        name = f'{folder.name}/{name}'
                    files[name] = path
            if not files:
                raise HTTPException(404, 'This comic has no export files.')
            stem = item.get('folder') or Path(item['name']).stem
            if len(files) == 1:
                path = next(iter(files.values()))
                return FileResponse(path, filename=path.name if result.get("caption_name") else stem + path.suffix)

            fd, temporary = tempfile.mkstemp(suffix='.zip')
            os.close(fd)
            archive = Path(temporary)
            try:
                with ZipFile(archive, 'w') as zipped:
                    for name, path in files.items():
                        zipped.write(path, name)
            except BaseException:
                archive.unlink(missing_ok=True)
                raise
            return FileResponse(archive, media_type='application/zip', filename=stem + '.zip',
                                background=BackgroundTask(archive.unlink, missing_ok=True))

    @app.post('/api/open-output')
    def open_output(body:dict):
        job=jobs.get(body['job'])
        path=job.get('social_output', job['output']) if body.get('social') else job['output']
        if body.get('collection'):
            key = {'book-prints':'book_print_output', 'processed-pages':'processed_page_output', 'full-size-pages':'full_size_page_output', 'social-carousels':'carousel_output', 'summaries':'summary_output'}.get(body['collection'])
            if not key or key not in job:
                raise ValueError('Collection not found in this batch')
            path = job[key]
        if body.get('source'):
            item=next((i for i in job['items'] if i['id']==body['source']),None)
            result = (item or {}).get('result',{})
            path = result.get('public_output', result.get('output', path))
        return open_in_file_manager(path)

    @app.post('/api/quit')
    def quit_app():
        if jobs.drive.lock.locked():
            raise ValueError('Wait for the Google Drive operation to finish before quitting.')
        for job in jobs.list():
            if job['status'] in ('running','queued'): jobs.cancel(job['id'])
        if app.state.stop: app.state.stop()
        return {'ok':True}

    # Use the pinned Art Bot editor with its browser tools. Only swap its sample
    # startup for our draft loader. Never mount the repository or its runtime.
    if has_editor:
        @app.get('/art-bot/editor.js')
        def embedded_editor():
            script = (web/'editor.js').read_text()
            startup = 'await s.connect()\n  await s.startFiles()'
            if startup not in script:
                raise ValueError('Update the Art Bot submodule to the pinned revision.')
            script = script.replace(startup, 'await openComic(s)')
            return Response("import {openComic} from '/static/artbot-bridge.js'\n" + script,
                            media_type='text/javascript')

        app.mount('/art-bot', StaticFiles(directory=web, html=True), name='art-bot')
    app.mount('/makers',StaticFiles(directory=STATIC.with_name('makers'), html=True),name='makers')
    app.mount('/static', desk, name='static')
    return app
