"""Optional Art Bot adapter. Drafts are private to one comic in one export run."""
from __future__ import annotations

from base64 import b64encode
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

from PIL import Image

from . import imaging
from .settings import atomic_bytes, atomic_json

ART_BOT = Path(__file__).resolve().parents[3] / 'vendor/art-bot'
INSTALL = 'Run git submodule update --init vendor/art-bot and reopen Comic Maker, or turn off Auto color.'


def require_engine():
    if not (ART_BOT/'artbot/strip.py').is_file():
        raise ValueError(INSTALL)


def run_marker(output):
    try:
        with (Path(output)/'.comic-maker-export').open(encoding='ascii') as file:
            return file.read(17)
    except (OSError, UnicodeError):
        return ''


def run_worker(source, destination, mode, api_key=None, *, card=False):
    """A key, including the empty string for replay, authorizes only this invocation."""
    require_engine()
    uv = shutil.which('uv')
    if not uv:
        raise ValueError('Auto color needs uv. Start Comic Maker with the launcher.')
    env = os.environ.copy()
    for key in ('VIRTUAL_ENV', 'PYTHONPATH', 'UV_PROJECT_ENVIRONMENT', 'OPENAI_API_KEY', 'ARTBOT_OPENAI'):
        env.pop(key, None)
    command = [uv, 'run', '--locked', '--no-dev', 'python', str(Path(__file__).with_name('artbot_worker.py')),
               str(source.resolve()), str(destination.resolve()), mode]
    if card:
        command.append('--card')
    if mode in ('api', 'luna') and api_key is not None:
        env['OPENAI_API_KEY'] = api_key
        command.append('--consent')
    try:
        result = subprocess.run(command, cwd=ART_BOT, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=1200)
    except subprocess.TimeoutExpired:
        if card:
            raise ValueError('Art Bot timed out. The drawing is unchanged. Check API usage before retrying.') from None
        raise ValueError('Art Bot timed out. Use Edit colors to finish this comic.') from None
    if result.returncode:
        # Only display the worker's own messages, never uv diagnostics or tracebacks.
        lines = result.stderr.decode(errors='replace').splitlines()
        if lines and lines[-1].startswith('Art Bot: '):
            message = lines[-1]
            if api_key:
                message = message.replace(api_key, '[hidden]')
            raise ValueError(message)
        raise ValueError('Art Bot could not start. Check disk space and run uv sync --locked --no-dev in vendor/art-bot.')


def prepared_page(clean, boxes, settings):
    if clean.width * clean.height > 67_108_864:
        raise ValueError('Art Bot supports up to 67 megapixels. Use a smaller scan or turn off Auto color.')
    return imaging.before_color(clean, boxes, settings)


def load_composite(path, size):
    with Image.open(path, formats=['PNG']) as image:
        if image.size != tuple(size) or getattr(image, 'n_frames', 1) != 1:
            raise ValueError('The color layer does not match this page.')
        return image.convert('RGB')


class Draft:
    def __init__(self, store, output, source, settings, job_id=None):
        # Keep project files out of the exported folders, ZIPs and Drive uploads.
        run = run_marker(output)
        if job_id and run != job_id:
            raise ValueError('The original export folder was moved or replaced. Restore it before editing.')
        steps = imaging.filter_steps(settings, before=True)
        inputs = [*settings.ink_recipe, settings.color_mode, steps]
        if 'pixel_grid' in steps:
            inputs.append(settings.panel_grid_width)
        if 'dither' in steps:
            inputs.append(settings.dither)
            if settings.dither_strength != 100:
                inputs.append(settings.dither_strength)
        if 'newsprint' in steps:
            inputs.extend([settings.newsprint_style, settings.paper_seed, settings.paper_tone,
                           settings.paper_grain, settings.color_bleed, settings.saturation])
        key = json.dumps([run or str(Path(output).resolve()), str(Path(source).resolve()), inputs])
        self.root = store.root/'colors'/hashlib.sha256(key.encode()).hexdigest()
        self.input = self.root/'input.png'
        self.index = self.root/'current.json'
        self.meta = json.loads(self.index.read_text()) if self.index.is_file() else {}
        self.version = self.meta.get('version')

    @property
    def current(self):
        return self.root/self.version

    def publish(self, folder, *, edited):
        # Switch the project and the render together. A failed save leaves the old pair available.
        version = uuid.uuid4().hex
        folder.rename(self.root/version)
        self.meta.update(version=version, edited=edited)
        atomic_json(self.index, self.meta)
        if self.version:
            shutil.rmtree(self.current, ignore_errors=True)
        self.version = version

    def render(self, sha, clean, boxes, settings, api_key):
        if self.meta and self.meta['source'] != sha:
            raise ValueError('The scan changed. Import it as a new batch to keep the previous colors.')
        if self.version:
            return load_composite(self.current/'composite.png', clean.size)
        if not self.meta:
            prepared = prepared_page(clean, boxes, settings)
            data = imaging.image_bytes(prepared)
            atomic_bytes(self.input, data)
            self.meta = {'source': sha, 'hash': hashlib.sha256(data).hexdigest(), 'size': list(clean.size)}
            atomic_json(self.index, self.meta)
            del prepared, data
        with tempfile.TemporaryDirectory(dir=self.root) as temporary:
            folder = Path(temporary)
            run_worker(self.input, folder, settings.color_mode, api_key)
            page = load_composite(folder/'composite.png', clean.size)
            if not (folder/'draft.artbot').is_file():
                raise ValueError('Art Bot did not return an editable draft.')
            self.publish(folder, edited=False)
            return page

    def edit(self, version, project, png):
        if not self.meta or version != self.version:
            raise ValueError('The color draft changed. Reopen Edit colors.')
        if (not isinstance(project, dict) or project.get('version') != 1 or
                not isinstance(project.get('layers'), list) or project.get('hash') != self.meta['hash'] or
                [project.get('width'), project.get('height')] != self.meta['size']):
            raise ValueError('This project belongs to another page.')
        raw = self.input.read_bytes()
        if hashlib.sha256(raw).hexdigest() != self.meta['hash']:
            raise ValueError('The original Art Bot drawing has changed.')
        project['image'] = 'data:image/png;base64,' + b64encode(raw).decode()
        page = load_composite(io.BytesIO(png), self.meta['size'])
        with tempfile.TemporaryDirectory(dir=self.root) as temporary:
            folder = Path(temporary)
            imaging.save(page, folder/'composite.png')
            with (folder/'draft.artbot').open('w', encoding='utf-8') as file:
                json.dump(project, file, separators=(',', ':'), allow_nan=False)
            self.publish(folder, edited=True)


def proof(clean, boxes, settings, directory):
    """One replaceable local proof per scan. Never invoke the paid engine from a preview."""
    if not settings.auto_color:
        if settings.filter_all:
            clean = imaging.before_color(clean, boxes, settings)
        return clean, 'off'
    prepared = prepared_page(clean, boxes, settings)
    if settings.color_mode == 'api':
        return prepared, 'pending'
    data = imaging.image_bytes(prepared)
    key = hashlib.sha256(data).hexdigest()
    cache = directory/'color.png'
    marker = directory/'color.sha256'
    try:
        if not cache.exists() or not marker.exists() or marker.read_text() != key:
            with tempfile.TemporaryDirectory(dir=directory) as temporary:
                folder = Path(temporary)
                source = folder/'input.png'
                source.write_bytes(data)
                run_worker(source, folder, 'local')
                marker.unlink(missing_ok=True)
                os.replace(folder/'composite.png', cache)
                atomic_bytes(marker, key.encode())
        return load_composite(cache, prepared.size), 'local'
    except (ValueError, OSError):
        return prepared, 'error'
