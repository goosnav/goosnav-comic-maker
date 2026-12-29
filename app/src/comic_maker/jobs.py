"""Durable queue. A single worker bounds memory for full-resolution scans."""
from __future__ import annotations
import json
import sqlite3
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from . import coloring, pipeline, imaging
from .drive import Drive, carousel_exports, folder_link
from .settings import Settings, atomic_json, migrate_dither

class Cancelled(Exception):
    pass

def load_job(data):
    job = json.loads(data)
    # Retrying or editing an old batch must preserve its original impression.
    settings = job.get('settings') or {}
    migrate_dither(settings)
    if settings.get('newsprint'):
        settings.setdefault('newsprint_style', 'original')
        settings.setdefault('paper_tone', 'warm')
    return job

class Jobs:
    def __init__(self,store):
        self.store=store
        self.lock=threading.RLock()
        self.image_lock=threading.Lock()
        self.pool=ThreadPoolExecutor(max_workers=1,thread_name_prefix='comic')
        self.drive = Drive(store.root)
        self.db=sqlite3.connect(store.root/'jobs.sqlite',check_same_thread=False)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
        self.db.execute('CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, path TEXT NOT NULL)')
        self.db.commit()
        for job in reversed(self.list()):
            if job.get('drive_upload', {}).get('status') in ('queued', 'running'):
                job['drive_upload'].update(status='failed', message='Upload interrupted. Use the same Drive link to continue.')
                self.save(job)
            if job.get('schema_version') == 2 and job['status'] not in ('running','queued'):
                root = Path(job['output'])
                settings = Settings.model_validate(job['settings'])
                if settings.auto_color and coloring.run_marker(root) != job['id']:
                    continue
                if root.is_dir() and (job.get('collection_version') != 2 or
                    any(not (root/folder).is_dir() for folder in pipeline.collection_folders(settings))):
                    try:
                        self.refresh_collections(job)
                    except OSError as exc:
                        job['collection_error'] = f'Could not collect exports: {exc}'
                        self.save(job)
            if job['status'] in ('running','queued'):
                if job.get('schema_version') != 2:
                    job['status'] = 'partial'
                    for item in job['items']:
                        if item['status'] in ('running','queued'):
                            item['status'] = 'failed'; item['error'] = 'Import this comic for the new export workflow'
                    self.save(job)
                    continue
                for item in job['items']:
                    if item['status']=='running': item['status']='queued'
                job['status']='queued';self.save(job);self.pool.submit(self.run,job['id'])

    def refresh_collections(self, job):
        """Upgrade existing run collections from exports without reopening scans."""
        root = Path(job['output'])
        settings = Settings.model_validate(job['settings'])
        for folder in pipeline.collection_folders(settings):
            (root/folder).mkdir(exist_ok=True)
        job.update(pipeline.export_paths(root, settings))
        for item in job['items']:
            result = item.get('result', {})
            if result.get('schema_version') != 2:
                continue
            target = Path(result['output'])
            result.update(pipeline.collect_prints(root, item['folder'], metadata=result, settings=settings, target=target))
            result['social_files'] = pipeline.collect_social(root, item['folder'], settings=settings, target=target, metadata=result)
            atomic_json(target/'manifest.json', result)
        job['collection_version'] = 2
        job.pop('collection_error', None)
        self.save(job)
        atomic_json(pipeline.working_root(root, settings, self.store)/f'batch-{job["id"]}.json', job)

    def save(self,job):
        with self.lock:
            self.db.execute('INSERT OR REPLACE INTO jobs VALUES (?,?)',(job['id'],json.dumps(job)))
            self.db.commit()

    def get(self,identifier):
        with self.lock:
            row=self.db.execute('SELECT data FROM jobs WHERE id=?',(identifier,)).fetchone()
        if not row: raise ValueError('Batch not found')
        return load_job(row[0])

    def list(self):
        with self.lock:
            rows=self.db.execute('SELECT data FROM jobs ORDER BY rowid DESC LIMIT 100').fetchall()
        return sorted([load_job(r[0]) for r in rows],key=lambda j:j['created'],reverse=True)

    def register(self,paths):
        result=[]
        with self.lock:
            for path in paths:
                identifier=pipeline.source_id(path)
                self.db.execute('INSERT OR REPLACE INTO sources VALUES (?,?)',(identifier,str(path)))
                result.append({'id':identifier,'path':str(path),'name':path.name,'bytes':path.stat().st_size})
            self.db.commit()
        return result

    def source(self,identifier):
        with self.lock:
            row=self.db.execute('SELECT path FROM sources WHERE id=?',(identifier,)).fetchone()
        if not row: raise ValueError('Import this source first')
        return Path(row[0])

    def start(self, identifiers, output, settings, api_key=None):
        if not identifiers:
            raise ValueError('Choose at least one comic')
        if settings.auto_color:
            coloring.require_engine()
        paths = [self.source(i) for i in dict.fromkeys(identifiers)]
        for path in paths:
            try:
                imaging.validate_enlargement(path, pipeline.print_scale(settings))
            except OSError:
                pass  # An unreadable comic fails in the queue without blocking the others.
        pipeline.validate_carousel_settings(settings)
        captions = pipeline.allocate_captions(settings, len(paths))
        run_id = uuid.uuid4().hex[:16]
        target = pipeline.create_run(output, settings, run_id=run_id)
        names = pipeline.allocate_names(paths)
        job = {'id': run_id, 'schema_version': 2, 'created': time.time(), 'stamp': time.strftime('%Y-%m-%d_%H%M'), 'status': 'queued',
               'output': str(target), **pipeline.export_paths(target, settings), 'settings': settings.model_dump(),
               'cancel_requested': False, 'items': [
                   {'id': pipeline.source_id(p), 'source': str(p), 'name': p.name, 'folder': name, 'caption': caption,
                    'status': 'queued', 'stage': 'Waiting'} for p,name,caption in zip(paths,names,captions)]}
        self.save(job)
        # Consent and any key belong to this invocation, never to the saved queue.
        self.pool.submit(self.run, job['id'], api_key)
        return job

    def regenerate(self, identifier, source_identifier, layout=None, *, color_only=False):
        with self.lock:
            job = self.get(identifier)
            self.check_upload(job)
            if job.get('schema_version') != 2:
                raise ValueError('Import this comic to create a new run; older exports remain unchanged')
            if job['status'] in ('queued','running'):
                raise ValueError('Wait for this batch to finish before updating its exports')
            item = next((i for i in job['items'] if i['id'] == source_identifier), None)
            if not item:
                raise ValueError('Comic not found in this batch')
            if layout is not None:
                item['layout'] = Settings(layout=layout).layout
            item['status'] = 'queued'
            item['stage'] = 'Waiting'
            item.pop('boxes', None)
            if color_only:
                item['color_only'] = True
            else:
                item.pop('color_only', None)
            job['cancel_requested'] = False
            job['status'] = 'queued'
            job.update(pipeline.export_paths(Path(job['output']), Settings.model_validate(job['settings'])))
            self.save(job)
        self.pool.submit(self.run, identifier, only=source_identifier)
        return job

    def cancel(self,identifier):
        with self.lock:
            job=self.get(identifier);job['cancel_requested']=True;self.save(job)
        return job

    def resume(self,identifier,api_key=None):
        with self.lock:
            job=self.get(identifier)
            self.check_upload(job)
            if job.get('schema_version') != 2: raise ValueError('Import the originals for the new export workflow')
            if job['status'] in ('running','queued'): raise ValueError('Batch is already running')
            job['cancel_requested']=False;job['status']='queued'
            job.update(pipeline.export_paths(Path(job['output']), Settings.model_validate(job['settings'])))
            for item in job['items']:
                if item['status'] in ('failed','cancelled','partial'): item['status']='queued';item['stage']='Waiting'
            self.save(job)
        self.pool.submit(self.run,identifier,api_key)
        return job

    def check_upload(self, job):
        if job.get('drive_upload', {}).get('status') in ('queued', 'running'):
            raise ValueError('Wait for the Drive upload to finish.')

    def queue_upload(self, identifier, link):
        destination = folder_link(link)
        with self.lock:
            job = self.get(identifier)
            if job['status'] in ('running', 'queued'):
                raise ValueError('Wait for this batch to finish exporting.')
            self.drive.binary()
            if not self.drive.lock.acquire(blocking=False):
                raise ValueError('Wait for the current Drive operation to finish.')
            try:
                if not self.drive.status()['connected']:
                    raise ValueError('Connect the dedicated Google Drive client before uploading.')
                carousels = carousel_exports(job)
                log_path = self.drive_log(job['id'])
                log_path.parent.mkdir(parents=True, exist_ok=True)
                log_path.touch(mode=0o600)
                job['drive_upload'] = {'status': 'queued', 'message': 'Drive upload queued.', 'has_log': True}
                self.save(job)
                self.pool.submit(self.run_upload, identifier, destination, carousels, log_path)
            except Exception:
                self.drive.lock.release()
                raise
        return job['drive_upload']

    def drive_log(self, identifier):
        return self.store.root/'drive-uploads'/f'{identifier}.log'

    def run_upload(self, identifier, destination, carousels, log_path):
        def log(message):
            timestamp = datetime.now().astimezone().isoformat(timespec='seconds')
            try:
                with log_path.open('a', encoding='utf-8') as file:
                    file.write(f'[{timestamp}] {message}\n')
            except OSError:
                # A log write failure must not turn a successful transfer into an upload failure.
                pass

        def save(status, message):
            with self.lock:
                job = self.get(identifier)
                job['drive_upload'].update(status=status, message=message)
                self.save(job)

        try:
            log(f'Starting upload for batch {identifier} with {len(carousels)} carousels')
            save('running', 'Checking the destination and any existing slides…')
            total = self.drive.upload(destination, carousels, lambda done, count, file:
                save('running', f'{done} of {count} files ready on Drive · {file}'), log)
            count = len(carousels)
            message = f'Drive upload complete · {count} carousel{"s" if count != 1 else ""}, {total} files.'
            log(message)
            save('complete', message)
        except ValueError as exc:
            log(f'Upload stopped: {exc}')
            save('failed', str(exc))
        except Exception as exc:
            log(f'Upload stopped: {type(exc).__name__}: {exc}')
            save('failed', 'The upload stopped. Open the upload log for details.')
        finally:
            self.drive.lock.release()

    def run(self,identifier,api_key=None,only=None):
        job=self.get(identifier);settings=Settings.model_validate(job['settings'])
        if settings.auto_color and coloring.run_marker(job['output']) != identifier:
            for item in job['items']:
                if item['status'] == 'queued':
                    item.update(status='failed', stage='Export folder moved', error='Restore the original run folder and retry.')
            job['status'] = 'partial'
            self.save(job)
            return
        job.update(pipeline.export_paths(Path(job['output']), settings))
        def check():
            if self.get(identifier)['cancel_requested']: raise Cancelled('Stopped after current operation')
        def persist():
            with self.lock:
                current=self.get(identifier)
                job['cancel_requested']=current['cancel_requested']
                self.save(job)
        job['status']='running';persist()
        try:
            # Freeze a multi-comic batch's median before the first export.
            # A retry or corrected crop must still match the other slides.
            if pipeline.uses_borders(settings) and len(job['items']) > 1 and 'border_targets' not in job:
                def measuring(index):
                    check()
                    job['border_progress'] = index + 1
                    persist()
                job['border_targets'] = pipeline.batch_borders(
                    [Path(i['source']) for i in job['items']], settings, self.store,
                    progress=measuring, lock=self.image_lock)
                job.pop('border_progress', None)
                persist()
            for number,item in enumerate(job['items'],1):
                if (only and item['id'] != only) or item['status'] in ('failed','partial','cancelled'):
                    continue
                try:
                    if item['status'] in ('complete','warning'):
                        result = item.get('result', {})
                        if result.get('schema_version') == 2:
                            target = Path(result['output'])
                            result.update(pipeline.collect_prints(Path(job['output']), item['folder'], check, metadata=result, settings=settings, target=target))
                            result['social_files'] = pipeline.collect_social(Path(job['output']), item['folder'], check, settings, target, result)
                            atomic_json(Path(result['output'])/'manifest.json', result)
                        persist()
                        continue
                    check();item['status']='running';persist()
                    def event(stage):
                        item['stage']=stage;persist()
                    with self.image_lock:
                        item_settings = settings.model_copy(update={'layout':item.get('layout', settings.layout)})
                        result=pipeline.process(Path(item['source']), Path(job['output']), item_settings, self.store,
                            event, check, comic_name=item.get('folder'), number=number, stamp=job.get('stamp'),
                            caption=item.get('caption'), api_key=api_key, job_id=identifier,
                            color_only=item.get('color_only', False), border_targets=job.get('border_targets'))
                    if not job.get('border_targets', {}).get('count') and result.get('border_targets'):
                        job['border_targets'] = result['border_targets']
                    item.pop('color_only', None)
                    item['result']=result
                    item.pop('error', None)
                    item['status']='partial' if result['status']=='partial' else 'warning' if result['warnings'] else 'complete'
                    item['stage']='Already exported' if result.get('cached') else 'Exported'
                except Cancelled:
                    if item['status'] not in ('complete','warning'):
                        item['status']='cancelled';item['stage']='Stopped'
                    persist();break
                except Exception as exc:
                    item['status']='failed';item['stage']='Could not export';item['error']=f'{type(exc).__name__}: {exc}'
                    manifest = pipeline.working_root(Path(job['output']), settings, self.store)/item.get('folder', pipeline.folder_name(Path(item['source']).stem))/'manifest.json'
                    if manifest.exists():
                        try:
                            item['result'] = json.loads(manifest.read_text())
                            item['status'] = 'partial'
                        except (OSError,ValueError):
                            pass
                persist()
            for item in job['items']:
                if item['status']=='queued' and self.get(identifier)['cancel_requested']:
                    item['status']='cancelled';item['stage']='Stopped'
            job['status']='cancelled' if self.get(identifier)['cancel_requested'] else 'partial' if any(i['status'] in ('failed','partial','cancelled') for i in job['items']) else 'complete'
            if job['status'] == 'complete':
                job['collection_version'] = 2
                job.pop('collection_error', None)
        except Cancelled:
            # Stopped during the measurement pass, before any export began.
            job['status'] = 'cancelled'
            for item in job['items']:
                if item['status'] == 'queued':
                    item.update(status='cancelled', stage='Stopped')
        finally:
            job.pop('border_progress', None)
            if job['status']=='running': job['status']='partial'
            persist()
            # Readable batch report alongside individual manifests, with no credentials.
            try: atomic_json(pipeline.working_root(Path(job['output']), settings, self.store)/f'batch-{identifier}.json',job)
            except OSError: pass  # SQLite still retains the complete diagnostic record.

    def close(self):
        self.pool.shutdown(wait=True)
        self.db.close()
