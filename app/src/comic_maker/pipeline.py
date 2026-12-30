"""One application service for preview, CLI and queued production jobs."""
from __future__ import annotations
import fnmatch
import hashlib
import json
import math
import os
import random
import re
import shutil
import tempfile
import unicodedata
import time
import uuid
from contextlib import nullcontext
from functools import lru_cache
from pathlib import Path
import numpy as np
from PIL import Image, ImageOps
from . import borders, coloring, imaging, detection, __version__
from .settings import FILTER_ORDER, Settings, Store, atomic_json, atomic_bytes
from .detector_base import Box

SUPPORTED={'.png','.jpg','.jpeg','.tif','.tiff','.bmp','.webp','.gif'}

def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
    return h.hexdigest()

def discover(paths, settings: Settings, export_root=None):
    files=set();warnings=[]
    excluded=Path(export_root).expanduser().resolve() if export_root else None
    def add(p):
        if p.suffix.lower() in SUPPORTED and fnmatch.fnmatch(p.name.lower(),(settings.pattern or '*').lower()):
            real=p.resolve()
            if not excluded or not real.is_relative_to(excluded): files.add(real)
    for value in paths:
        path=Path(value).expanduser().resolve()
        if path.is_file(): add(path)
        elif path.is_dir():
            for root,dirs,names in os.walk(path,followlinks=False):
                dirs[:]=sorted(d for d in dirs if not d.startswith('.') and not d.startswith(('carousel-export-','red-sun-run-')) and not (Path(root)/d/'.comic-maker-export').exists() and (not excluded or not (Path(root)/d).resolve().is_relative_to(excluded)))
                if (Path(root)/'.comic-maker-export').exists():
                    dirs[:]=[];continue
                for name in sorted(names):
                    if not name.startswith('.'): add(Path(root)/name)
                if not settings.recursive: dirs[:]=[]
        else: warnings.append(f'Not found or not readable: {path}')
    return sorted(files),warnings

def source_id(path):
    return hashlib.sha256(str(path.resolve()).encode()).hexdigest()[:20]

def validate_output(export_root, sources):
    target=Path(export_root).expanduser().resolve()
    if target.is_file(): raise ValueError('Choose an export folder, not a file')
    if any(Path(p).resolve().is_relative_to(target) for p in sources):
        raise ValueError('Choose a separate export folder that does not contain your originals')
    return target

COORDINATE_VERSION = 2
SCHEMA_VERSION = 2
SOCIAL_PHASES = ('regular-carousel', 'stylized-carousel')
PRINT_COLLECTIONS = {
    'comic-crop': ('all-book-prints', 'comic', 'book_print'),
    'full-page': ('all-processed-pages', 'full-page', 'processed_page'),
}
COLLECTION_FOLDERS = {'all-social', 'all-social-carousels', 'all-full-size-pages', *(value[0] for value in PRINT_COLLECTIONS.values())}
COLLECTION_OUTPUTS = {'all-social': 'social_output', 'all-social-carousels': 'carousel_output',
                      'all-social-summaries': 'summary_output',
                      'all-full-size-pages': 'full_size_page_output', 'all-book-prints': 'book_print_output',
                      'all-processed-pages': 'processed_page_output'}

def collection_folders(settings=None):
    settings = settings or Settings()
    if settings.export_mode == 'minimal':
        return {'all-social-carousels', 'all-full-size-pages'}
    if settings.export_mode == 'single':
        return set(settings.selected_outputs or [settings.single_output])
    return COLLECTION_FOLDERS

def export_paths(root, settings=None):
    return {key: str(root/folder) for folder, key in COLLECTION_OUTPUTS.items() if folder in collection_folders(settings)}

def working_root(root, settings, store):
    # Compact exports keep queue and editor files in application storage.
    if settings.export_mode == 'full':
        return root
    key = coloring.run_marker(root) if settings.auto_color else ''
    return store.root/'runs'/fingerprint(key or str(root.resolve()))[:24]

def export_phases(settings):
    if settings.export_mode == 'full':
        return {'full-page', 'comic-crop', *SOCIAL_PHASES}
    folders = collection_folders(settings)
    phases = set()
    if folders & {'all-processed-pages', 'all-full-size-pages'}: phases.add('full-page')
    if 'all-book-prints' in folders: phases.add('comic-crop')
    if folders & {'all-social', 'all-social-carousels'}: phases.add('stylized-carousel')
    elif 'all-social-summaries' in folders: phases.add('stylized-summary')
    return phases

def print_scale(settings):
    return settings.master_scale if settings.export_mode == 'full' or collection_folders(settings) & {'all-book-prints', 'all-processed-pages'} else 1

def print_collection_paths(root, settings=None):
    return {key: value for key, value in export_paths(root, settings).items() if key not in ('social_output', 'carousel_output', 'summary_output')}

def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()

def _rotate_box(box, size, delta):
    """Enclose the saved rectangle after rotating about the same center as the scan."""
    w, h = size
    angle = math.radians(delta)
    c, s = math.cos(angle), math.sin(angle)
    points = [(x-w/2, y-h/2) for x in (box['x'], box['x']+box['w'])
              for y in (box['y'], box['y']+box['h'])]
    xs = [c*x+s*y+w/2 for x, y in points]
    ys = [-s*x+c*y+h/2 for x, y in points]
    left = max(0, min(w-8, math.floor(min(xs))))
    top = max(0, min(h-8, math.floor(min(ys))))
    right = min(w, max(left+8, math.ceil(max(xs))))
    bottom = min(h, max(top+8, math.ceil(max(ys))))
    return dict(x=left, y=top, w=right-left, h=bottom-top)

def correction(source, store, sha=None, *, angle=None, size=None):
    sha = sha or digest(source)
    records = store.read('corrections.json', {})
    saved = records.get(f'{COORDINATE_VERSION}:{sha}', records.get(source_id(source), {}))
    if saved.get('source_sha256') == sha and saved.get('coordinate_version') == COORDINATE_VERSION:
        return saved
    # Older corrections have no angle. Recover it from the preview that established
    # their coordinate system. Leave the original record intact until the user saves.
    old = records.get(f'1:{sha}', records.get(source_id(source), {}))
    if old.get('source_sha256') == sha and old.get('coordinate_version') == 1:
        for path in (store.root/'previews').glob('*/meta.json'):
            meta = store.read(path.relative_to(store.root), {})
            if meta.get('source_sha256') != sha or meta.get('coordinate_version') != 1:
                continue
            if angle is None:
                analysis = detection.analyze(imaging.load(source))
                angle, size = analysis.angle, analysis.image.size
            if list(size) == meta['size']:
                delta = angle - meta['angle']
                boxes = [_rotate_box(box, size, delta) for box in old['boxes']] if delta else old['boxes']
                return {**old, 'boxes': boxes, 'coordinate_version': COORDINATE_VERSION}
    return {}

def prepare(source, settings):
    loaded = imaging.load(source)
    dpi = imaging.source_dpi(loaded)
    analysis = detection.analyze(loaded)
    clean = imaging.ink(analysis.image, settings)
    return analysis, clean, dpi

def uses_borders(settings):
    return settings.normalize_borders and bool(export_phases(settings) - {'full-page'})

@lru_cache(maxsize=256)
def _border_votes(source, sha, saved, ink_recipe, layout, canvas):
    # Cache only the numbers. Source digest and corrected rectangles are both
    # part of the key, so the next preview sees any newly saved boundaries.
    strength, cleanup = ink_recipe
    settings = Settings(pencil_to_ink=strength is not None, ink_strength=strength or 0,
                        cleanup=cleanup or 0, layout=layout).model_copy(update={'canvas_width':canvas})
    analysis, clean, dpi = prepare(source, settings)
    boxes, shared = analysis.boxes, analysis.shared_frame
    if saved:
        values = json.loads(saved)
        if values != [b.as_dict() for b in boxes]:
            boxes, shared = detection.validate_boxes(values, clean.size), None
    return borders.samples(clean, boxes, shared, settings, dpi)

def border_votes(sources, settings, store, *, progress=None, lock=None):
    """Measure one page at a time, before coloring or writing any exports."""
    votes = []
    for index, source in enumerate(sources):
        if progress:
            progress(index)
        with lock or nullcontext():
            try:
                sha = digest(source)
                saved = correction(source, store, sha).get('boxes')
                votes.extend(_border_votes(source, sha, json.dumps(saved) if saved else None,
                                           settings.ink_recipe, settings.layout, settings.canvas_width))
            except (OSError, ValueError, Image.DecompressionBombError):
                # Processing reports unreadable sources individually, as usual.
                continue
    return votes

def batch_borders(sources, settings, store, *, progress=None, lock=None):
    if not uses_borders(settings):
        return None
    return borders.targets(border_votes(sources, settings, store, progress=progress, lock=lock))

def _frame_plan(clean, boxes, shared, settings, targets, dpi=(600, 600), peers=()):
    if not uses_borders(settings):
        return {}
    if targets and targets['count']:
        return targets
    # The editor can combine unsaved rectangles with the other selected
    # comics. A saved batch keeps its original targets when correcting crops.
    return borders.targets([*peers, *borders.samples(clean, boxes, shared, settings, dpi)])

def _preview_key(source, sha, settings):
    return fingerprint([sha, str(source), *settings.ink_recipe, COORDINATE_VERSION, __version__, 'shared-grid-1'])[:24]

def preview(source, settings, store, overrides=None):
    sha = digest(source)
    key = _preview_key(source, sha, settings)
    folder = store.root / 'previews' / key
    meta_path = folder / 'meta.json'
    meta = store.read(str(meta_path.relative_to(store.root)), {})
    if not meta or not (folder/'page.png').exists():
        analysis, clean, dpi = prepare(source, settings)
        folder.mkdir(parents=True, exist_ok=True)
        imaging.save(analysis.image, folder/'source.png')
        imaging.save(clean, folder/'page.png', dpi)
        meta = {'id': key, 'source': str(source), 'source_sha256': sha, 'coordinate_version': COORDINATE_VERSION,
                'size': list(clean.size), 'auto_boxes': [b.as_dict() for b in analysis.boxes],
                'shared_frame': analysis.shared_frame.as_dict() if analysis.shared_frame else None,
                'warnings': analysis.warnings, 'method': analysis.method, 'angle': analysis.angle}
        atomic_json(meta_path, meta)
    saved = correction(source, store, sha, angle=meta['angle'], size=meta['size'])
    boxes = overrides if overrides is not None else saved.get('boxes', meta['auto_boxes'])
    detection.validate_boxes(boxes, meta['size'])
    return {**meta, 'boxes': boxes, 'warnings': [] if saved or overrides is not None else meta['warnings'], 'settings': settings.model_dump()}

def preview_meta(store, identifier):
    if not identifier.isalnum():
        raise ValueError('Invalid preview')
    meta = store.read(f'previews/{identifier}/meta.json', {})
    if meta.get('coordinate_version') != COORDINATE_VERSION:
        raise ValueError('Reopen the panel editor')
    return meta

def save_correction(source, store, identifier, values):
    meta = preview_meta(store, identifier)
    if meta['source'] != str(source) or meta['source_sha256'] != digest(source):
        raise ValueError('The scan changed. Reopen the editor before saving.')
    boxes = detection.validate_boxes(values, meta['size'])
    saved = {'source_sha256': meta['source_sha256'], 'coordinate_version': COORDINATE_VERSION,
             'boxes': [b.as_dict() for b in boxes]}
    corrections = store.read('corrections.json', {})
    corrections[f'{COORDINATE_VERSION}:{meta["source_sha256"]}'] = saved
    atomic_json(store.root/'corrections.json', corrections)
    return saved

def preview_frame(meta, values):
    if meta.get('shared_frame') and values == meta['auto_boxes']:
        return Box(**meta['shared_frame'])
    return None

def _preview_page(folder, meta, settings):
    # Reuse the straightened source while adjusting ink. No second detection
    # or full-resolution cache entry for each tick of the slider.
    if not settings.pencil_to_ink:
        return Image.open(folder/'source.png')
    if meta['id'] == _preview_key(meta['source'], meta['source_sha256'], settings):
        return Image.open(folder/'page.png')
    with Image.open(folder/'source.png') as source:
        return imaging.ink(source, settings)

def filter_preview(store, identifier, values, settings, summary=False, page=False, border_targets=None):
    """Render only the requested slide, without a paid API call."""
    meta = preview_meta(store, identifier)
    boxes = detection.validate_boxes(values, meta['size'])
    folder = store.root/'previews'/identifier
    with _preview_page(folder, meta, settings) as clean:
        image, status = coloring.proof(clean, meta['auto_boxes'], settings, folder)
        if page:
            return imaging.thumbnail(imaging.finish_print(image, boxes, settings), 2160), status
        frame = preview_frame(meta, values)
        plan = _frame_plan(clean, boxes, frame, settings, border_targets)
        if summary and (len(boxes) > 1 or 'stylized-summary' in export_phases(settings)):
            slide, _ = imaging.summary_canvas(image, boxes, settings, True, frame, plan.get('summary'), clean)
            return slide, status
        piece = imaging.panel_piece(image, boxes[0], settings, plan.get('panel'), clean)
        return imaging.panel_canvas(piece, settings, True), status

def render_preview(store, identifier, values, settings, selected=0, draft=None, border_targets=None, peers=()):
    meta = preview_meta(store, identifier)
    boxes = detection.validate_boxes(values, meta['size'])
    selected = max(0, min(int(selected), len(boxes)-1))
    version = draft.version if draft else None
    key = fingerprint([identifier, values, settings.model_dump(), selected, __version__, version,
                       border_targets, peers, *imaging.print_steps(settings)])[:24]
    folder = store.root/'previews'/key
    status = 'saved' if version else 'off'
    if not (folder/'summary.png').exists() or (settings.auto_color and not version):
        folder.mkdir(parents=True, exist_ok=True)
        original = store.root/'previews'/identifier
        with _preview_page(original, meta, settings) as clean:
            if version:
                if draft.meta['source'] != meta['source_sha256']:
                    raise ValueError('The source scan has changed. Import it as a new batch.')
                image = coloring.load_composite(draft.current/'composite.png', clean.size)
            else:
                image, status = coloring.proof(clean, meta['auto_boxes'], settings, original)
            frame = preview_frame(meta, values)
            plan = _frame_plan(clean, boxes, frame, settings, border_targets, peers=peers)
            piece = imaging.panel_piece(image, boxes[selected], settings, plan.get('panel'), clean)
            imaging.save(imaging.thumbnail(piece, 900), folder/'crop.png')
            imaging.save(imaging.thumbnail(imaging.panel_canvas(piece, settings), 700), folder/'regular.png')
            pixelated = settings.pixel_grid and not settings.newsprint
            slide = imaging.panel_canvas(piece, settings, True)
            imaging.save(imaging.thumbnail(slide, 1280 if settings.newsprint else 700, pixelated=pixelated), folder/'stylized.png')
            phases = export_phases(settings)
            styled = bool(phases & {'stylized-carousel', 'stylized-summary'}) and (settings.newsprint or 'regular-carousel' not in phases)
            if len(boxes) == 1 and 'stylized-summary' not in phases:
                summary = slide if styled else imaging.panel_canvas(piece, settings)
            else:
                summary, _ = imaging.summary_canvas(image, boxes, settings, styled, frame, plan.get('summary'), clean)
            imaging.save(imaging.thumbnail(summary, 700, pixelated=styled and pixelated), folder/'summary.png')
    return {'id': key, 'color_preview': status}

def folder_name(name):
    value = re.sub(r'[^\w .-]', '_', name).strip(' .')[:80] or 'comic'
    if value.upper().split('.')[0] in {'CON', 'PRN', 'AUX', 'NUL', *(f'COM{i}' for i in range(1,10)), *(f'LPT{i}' for i in range(1,10))}:
        value = '_' + value
    return value

def allocate_names(sources):
    names = []
    used = set(COLLECTION_OUTPUTS)
    for source in sources:
        base = folder_name(source.stem)
        name, n = base, 2
        while name.casefold() in used:
            name = f'{base}-{n}'
            n += 1
        used.add(name.casefold())
        names.append(name)
    return names

def create_run(parent, settings=None, *, run_id=None):
    parent = Path(parent).expanduser().resolve()
    if parent.is_file():
        raise ValueError('Choose a destination folder')
    parent.mkdir(parents=True, exist_ok=True)
    n = 1
    while True:
        root = parent/f'comic-maker-run-{n:03d}'
        try:
            root.mkdir()
            marker = root/'.comic-maker-export'
            if settings and settings.auto_color:
                marker.write_text(run_id or uuid.uuid4().hex[:16])
            else:
                marker.touch()
            for folder in collection_folders(settings):
                (root/folder).mkdir()
            return root
        except FileExistsError:
            n += 1

def read_lines(path):
    """Non-blank lines of the caption source; a chosen file must be usable."""
    try:
        lines = [v.strip() for v in Path(path).expanduser().read_text(encoding='utf-8-sig', errors='replace').splitlines()]
    except OSError as exc:
        raise ValueError(f'Could not read the caption file: {exc}')
    lines = [v for v in lines if v]
    if not lines:
        raise ValueError('The caption file has no text lines')
    return lines

def allocate_captions(settings, count):
    """Draw once per batch, reserving names after filesystem normalization."""
    if not settings.caption_filenames or collection_folders(settings) == {'all-social-carousels'}:
        return [None] * count
    if not settings.lines_file:
        raise ValueError('Choose a caption file to name exported images')
    choices = {}
    for line in read_lines(settings.lines_file):
        stem = unicodedata.normalize('NFC', line)
        stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', ' ', stem)
        stem = ' '.join(stem.split()).strip(' .')
        stem = stem.encode()[:170].decode(errors='ignore').rstrip(' .')
        if not stem:
            continue
        if re.fullmatch(r'CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]', stem.split('.')[0], re.I):
            stem = '_' + stem
        choices.setdefault(stem.casefold(), (stem, line))
    if not choices:
        raise ValueError('The caption file has no usable filenames')
    pool = list(choices.values())
    random.shuffle(pool)
    used = set(choices)
    result = []
    for i in range(count):
        stem, line = pool[i % len(pool)]
        name = stem
        if i >= len(pool):
            n = i // len(pool) + 1
            while f'{stem} ({n})'.casefold() in used:
                n += 1
            name = f'{stem} ({n})'
            used.add(name.casefold())
        result.append({'stem': name, 'line': line})
    return result

def folder_images(folder, label):
    if not str(folder).strip():
        raise ValueError(f'Choose the {label} folder')
    try:
        found = sorted(p for p in Path(folder).expanduser().iterdir()
                       if p.is_file() and not p.name.startswith('.') and p.suffix.lower() in SUPPORTED)
    except OSError as exc:
        raise ValueError(f'Could not read the {label} folder: {exc}')
    if not found:
        raise ValueError(f'The {label} folder has no images (png, jpg, tif, bmp, webp, gif)')
    return found

def ad_images(folder):
    return folder_images(folder, 'ad')

def extra_slide_candidates(settings):
    if settings.extra_slide_mode == 'off':
        return []
    if settings.extra_slide_mode == 'folder':
        images = folder_images(settings.extra_slide_folder, 'extra slides')
        if len(images) < settings.extra_slide_count:
            raise ValueError(f'Choose a folder with at least {settings.extra_slide_count} images or reduce the slide count.')
        return images
    files = [Path(path).expanduser().resolve() for path in settings.extra_slide_files]
    if not files:
        raise ValueError('Choose at least one extra image or turn extra slides off.')
    if len(set(files)) != len(files):
        raise ValueError('Choose distinct extra images.')
    for path in files:
        if not path.is_file() or path.suffix.lower() not in SUPPORTED:
            raise ValueError(f'Choose a supported extra image: {path}')
    return files

def validate_carousel_settings(settings):
    if 'stylized-carousel' in export_phases(settings):
        if settings.lines_file:
            read_lines(settings.lines_file)
        if settings.ad_enabled:
            ad_images(settings.ad_folder)
        extra_slide_candidates(settings)

def write_ad(folder, dest):
    write_slide_image(random.choice(ad_images(folder)), dest)

def write_slide_image(source, dest):
    """Keep supplied artwork intact and give every slide a PNG filename."""
    if source.suffix.lower() == '.png':
        shutil.copyfile(source, dest)
        return
    with Image.open(source) as opened:
        image = ImageOps.exif_transpose(opened)
        if image.mode.startswith('I'):  # 16/32-bit grayscale scales down instead of clipping
            image = image.point(lambda v: v*(1/256)).convert('L')
        image.convert('RGBA' if 'A' in image.getbands() or 'transparency' in image.info else 'RGB').save(dest)

def stylized_folder(target, number, stamp):
    """Stamped and numbered per comic; an existing folder (retry, older run) keeps its name."""
    found = sorted(p.name for p in target.glob('stylized-carousel*') if p.is_dir())
    return found[0] if found else f'stylized-carousel-{stamp}-{number:02d}'

def _collect_files(target, expected, owned_pattern, check):
    """Copies are derived outputs; a retry repairs them without processing images."""
    target.mkdir(parents=True, exist_ok=True)
    for name, path in expected.items():
        check()
        dest = target/name
        if not dest.exists() or digest(dest) != digest(path):
            atomic_bytes(dest, path.read_bytes())
    for path in target.iterdir():
        owned = re.fullmatch(owned_pattern, path.name)
        if path.is_file() and owned and path.name not in expected:
            path.unlink()
    return {name: digest(target/name) for name in expected}

def carousel_slides(folder):
    slides = [p for p in folder.glob('*.png') if re.fullmatch(r'image-\d+|\d+-(panel|ad|summary)', p.stem)]
    return sorted(slides, key=lambda p: int(re.search(r'\d+', p.stem).group()))

def collect_social(root, comic_name, check=lambda: None, settings=None, target=None, metadata=None):
    target = target or root/comic_name
    caption_name = (metadata or {}).get('caption_name')
    folders = collection_folders(settings)
    flat = {}
    summaries = {}
    for src in sorted(target.glob('stylized-carousel*')):
        if not src.is_dir():
            continue
        name = comic_name+'--'+src.name if src.name == 'stylized-carousel' else src.name
        slides = {f'image-{i}.png': path for i, path in enumerate(carousel_slides(src), 1)}
        if 'all-social-summaries' in folders and slides:
            # A single-panel carousel may end with an ad or extra slide.
            slot = 0 if (metadata or {}).get('panel_count') == 1 else -1
            summaries[(caption_name or comic_name)+'.png'] = list(slides.values())[slot]
        if 'all-social-carousels' in folders:
            caption = src/(src.name+'.txt')
            if not caption.is_file(): caption = src/'caption.txt'
            files = {**slides, **({name+'.txt': caption} if caption.is_file() else {})}
            _collect_files(root/'all-social-carousels'/name, files, r'.*', check)
        for i, (slide, path) in enumerate(slides.items(), 1):
            filename = f'{caption_name} - {i}.png' if caption_name else comic_name+'--stylized-carousel--'+slide
            flat[filename] = path
    if 'all-social-summaries' in folders:
        hashes = _collect_files(root/'all-social-summaries', summaries, re.escape(caption_name or comic_name)+r'\.png', check)
        if metadata is not None:
            metadata['summary_files'] = hashes
        if 'all-social' not in folders:
            return hashes
    if caption_name and 'all-social' in folders:
        return _collect_files(root/'all-social', flat, re.escape(caption_name)+r' - \d+\.png', check)
    if 'all-social' not in folders:
        return {}
    return _collect_files(root/'all-social', flat,
                          re.escape(comic_name+'--') + r'(regular-carousel|stylized-carousel)--(\d+-(panel|ad|summary)|image-\d+)\.png', check)

def collect_prints(root, comic_name, check=lambda: None, phase=None, metadata=None, page=None, settings=None, target=None):
    target = target or root/comic_name
    folders = collection_folders(settings)
    caption_name = (metadata or {}).get('caption_name')
    result = print_collection_paths(root, settings)
    for name, (folder, stem, prefix) in PRINT_COLLECTIONS.items():
        if folder not in folders or (phase is not None and phase != name):
            continue
        expected = {}
        for ext in ('png', 'tif'):
            source = target/'print'/f'{stem}.{ext}'
            if source.is_file():
                expected[(caption_name or comic_name+'--'+stem)+'.'+ext] = source
        result[prefix+'_files'] = _collect_files(root/folder, expected,
            re.escape(caption_name or comic_name+'--'+stem) + r'\.(png|tif)', check)
    if 'all-full-size-pages' in folders and phase in (None, 'full-page'):
        master = target/'print/full-page.tif'
        if master.is_file():
            check()
            if metadata is None:
                metadata = json.loads((target/'manifest.json').read_text())
            suffix = Path(metadata['source']).suffix
            filename = (caption_name or comic_name) + suffix
            if page is None:
                with Image.open(master) as opened:
                    page = opened.resize(tuple(metadata['size']), Image.Resampling.NEAREST)
            data = imaging.image_bytes(page, Image.registered_extensions()[suffix.lower()], tuple(metadata['dpi']))
            destination = root/'all-full-size-pages'/filename
            sha = hashlib.sha256(data).hexdigest()
            if not destination.is_file() or digest(destination) != sha:
                check()
                atomic_bytes(destination, data)
            result['full_size_page_files'] = {filename: sha}
    return result

def _write_print(image, folder, stem, settings, dpi):
    if settings.master_scale > 1:
        image = image.resize((image.width*settings.master_scale, image.height*settings.master_scale), Image.Resampling.NEAREST)
    scaled_dpi = tuple(v*settings.master_scale for v in dpi)
    for ext in ('png', 'tif'):
        imaging.save(image, folder/f'{stem}.{ext}', scaled_dpi)

def process(source: Path, export_root: Path, settings: Settings, store: Store,
            event=lambda stage: None, check=lambda: None, overrides=None, comic_name=None, number=1, stamp=None, caption=None,
            api_key=None, job_id=None, color_only=False, border_targets=None):
    export_root = validate_output(export_root, [source])
    imaging.validate_enlargement(source, print_scale(settings))
    sha = digest(source)
    if settings.auto_color:
        draft = coloring.Draft(store, export_root, source, settings, job_id)
    target = working_root(export_root, settings, store)/(comic_name or folder_name(source.stem))
    target.mkdir(parents=True, exist_ok=True)
    manifest_path = target/'manifest.json'
    try:
        previous = json.loads(manifest_path.read_text())
    except (OSError, ValueError):
        previous = {}
    if caption is None and settings.caption_filenames:
        caption = allocate_captions(settings, 1)[0]
    stamp = stamp or time.strftime('%Y-%m-%d_%H%M')
    check(); event('Cleaning scan' if settings.pencil_to_ink else 'Reading artwork')
    analysis, clean, dpi = prepare(source, settings)
    # Crop edits don't alter the strip sent to Art Bot or discard manual paint.
    original_boxes = analysis.boxes
    if color_only and previous.get('source_sha256') == sha and previous.get('boxes'):
        analysis.boxes = detection.validate_boxes(previous['boxes'], analysis.image.size)
        if previous['boxes'] != [box.as_dict() for box in original_boxes]:
            analysis.shared_frame = None
        analysis.method = previous['method']
        analysis.warnings = previous['warnings']
    elif overrides is None:
        overrides = correction(source, store, sha, angle=analysis.angle, size=analysis.image.size).get('boxes')
    if overrides is not None:
        if overrides != [box.as_dict() for box in analysis.boxes]:
            analysis.shared_frame = None
        analysis.boxes = detection.validate_boxes(overrides, analysis.image.size)
        analysis.method = 'manual'
        analysis.warnings = []
    if digest(source) != sha:
        raise ValueError('The scan changed during processing. Retry with the current scan.')
    boxes = [b.as_dict() for b in analysis.boxes]
    plan = _frame_plan(clean, analysis.boxes, analysis.shared_frame, settings, border_targets, dpi)
    guide = clean if plan.get('count') else None
    if settings.auto_color:
        check(); event('Coloring with Art Bot')
        clean = draft.render(sha, clean, original_boxes, settings, api_key)
        check()
    elif settings.filter_all:
        clean = imaging.before_color(clean, original_boxes, settings)
    page_recipe = fingerprint([sha, *settings.ink_recipe, print_scale(settings), COORDINATE_VERSION, __version__])
    recipes = {'full-page': page_recipe,
               'comic-crop': fingerprint([page_recipe, boxes]),
               'regular-carousel': fingerprint([sha, *settings.ink_recipe, boxes, settings.canvas_width, settings.layout, __version__, 'autoposter-1']),
               'stylized-carousel': fingerprint([sha, *settings.ink_recipe, boxes, settings.canvas_width, settings.layout, settings.panel_grid_width, settings.summary_grid_width, __version__]
                                                  + ['autoposter-1', settings.ad_folder if settings.ad_enabled else '', settings.lines_file])}
    recipes['stylized-summary'] = fingerprint([sha, *settings.ink_recipe, boxes,
        settings.canvas_width, settings.layout, settings.summary_grid_width, __version__, 'summary-only-1'])
    for phase in ('regular-carousel', 'stylized-carousel', 'stylized-summary'):
        recipes[phase] = fingerprint([recipes[phase], COORDINATE_VERSION])
    if settings.newsprint or not settings.pixel_grid:
        for phase in ('stylized-carousel', 'stylized-summary'):
            recipes[phase] = fingerprint([recipes[phase], settings.pixel_grid, settings.newsprint, 'press-1'])
    # Preserve the original recipes for existing runs. Only active controls
    # affect the rendered pixels and should trigger replacement of a carousel.
    effects = {}
    if settings.dither_active:
        effects['dither'] = settings.dither
        if settings.dither_strength != 100:
            effects['dither_strength'] = settings.dither_strength
    if settings.filter_order != FILTER_ORDER:
        effects['order'] = settings.filter_order
    if settings.auto_color:
        recipes = {phase: fingerprint([recipe, 'art-bot', draft.version]) for phase,recipe in recipes.items()}
    if settings.newsprint:
        if settings.newsprint_style == 'press':
            effects['press-2'] = [settings.paper_grain, settings.color_bleed]
        elif settings.newsprint_style == 'stock':
            effects['stock-1'] = [settings.paper_grain, settings.color_bleed, settings.paper_seed]
        elif settings.newsprint_style != 'original':
            effects['comics-1'] = [settings.newsprint_style, settings.paper_grain,
                                    settings.color_bleed, settings.paper_seed]
        # Historical recipes always used warm paper.
        if settings.paper_tone != 'warm':
            effects['paper_tone'] = settings.paper_tone
        if settings.saturation != 100:
            effects['saturation'] = settings.saturation
    page_steps = imaging.filter_steps(settings, before=True) if not settings.auto_color else []
    finish = imaging.print_steps(settings)
    if page_steps or finish:
        # Distinguish the old baked-in paper from a final press pass, even
        # when the same set of effects is enabled on a retried job.
        grid = settings.panel_grid_width if settings.pixel_grid else None
        recipes = {phase: fingerprint([recipe, 'whole-page', page_steps, grid, effects, *finish])
                   for phase, recipe in recipes.items()}
        if 'pixel_grid' in finish:
            recipes['regular-carousel'] = fingerprint([recipes['regular-carousel'], settings.summary_grid_width])
    elif effects:
        for phase in ('stylized-carousel', 'stylized-summary'):
            recipes[phase] = fingerprint([recipes[phase], effects])
    # Invalidate only social stages whose ordering or summary pixels changed.
    if analysis.shared_frame or len(boxes) == 1:
        frame = analysis.shared_frame.as_dict() if analysis.shared_frame else None
        for phase in ('regular-carousel', 'stylized-carousel', 'stylized-summary'):
            recipes[phase] = fingerprint([recipes[phase], 'original-crop-single-slide-1', frame])
    recipes = {phase: recipe for phase, recipe in recipes.items() if phase in export_phases(settings)}
    if plan.get('count'):
        for phase in recipes:
            if phase != 'full-page':
                widths = plan['print'] if phase == 'comic-crop' else [plan['panel'], plan['summary']]
                recipes[phase] = fingerprint([recipes[phase], 'book-borders-1', widths])
    full_page = imaging.finish_print(clean, analysis.boxes, settings) if 'full-page' in recipes else clean
    carousel = stylized_folder(target, number, stamp)
    # Color-only edits keep the artwork-independent slides and copy from this run.
    def saved_slide(name):
        path = target/carousel/name
        if color_only and path.is_file() and previous.get('files', {}).get(f'{carousel}/{name}') == digest(path):
            return path
        return None

    extras = []
    if 'stylized-carousel' in recipes and settings.extra_slide_mode != 'off':
        count = settings.extra_slide_count if settings.extra_slide_mode == 'folder' else len(settings.extra_slide_files)
        start = len(boxes) + 1 + int(settings.ad_enabled)
        extras = [saved_slide(f'image-{n}.png') for n in range(start, start+count)]
        if not extras or not all(extras):
            extras = extra_slide_candidates(settings)
            if settings.extra_slide_mode == 'folder':
                extras = random.Random(str(target)).sample(extras, settings.extra_slide_count)
        recipes['stylized-carousel'] = fingerprint([recipes['stylized-carousel'], [digest(path) for path in extras]])
    if caption and 'stylized-carousel' in recipes:
        recipes['stylized-carousel'] = fingerprint([recipes['stylized-carousel'], caption['line']])
    collected_carousel = target.name+'--'+carousel if carousel == 'stylized-carousel' else carousel
    summary_phase = 'regular-carousel' if 'regular-carousel' in recipes else 'stylized-summary' if 'stylized-summary' in recipes else 'stylized-carousel'
    summary_folder = 'regular-carousel' if summary_phase == 'regular-carousel' else carousel
    summary_slot = 1
    if len(boxes) > 1 and summary_phase != 'stylized-summary':
        summary_slot = len(boxes) + 1
        if summary_phase == 'stylized-carousel':
            summary_slot += int(settings.ad_enabled) + len(extras)
    public_output = target if settings.export_mode == 'full' else export_root
    if settings.export_mode != 'full' and 'all-social-carousels' in collection_folders(settings):
        public_output = export_root/'all-social-carousels'/collected_carousel
    result = {'schema_version': SCHEMA_VERSION, 'recipe_version': SCHEMA_VERSION, 'app_version': __version__, 'source': str(source), 'source_sha256': sha,
              'coordinate_version': COORDINATE_VERSION, 'settings': settings.model_dump(), 'size': list(clean.size), 'dpi': dpi,
              'boxes': boxes, 'angle': analysis.angle, 'method': analysis.method, 'panel_count': len(boxes),
              'warnings': analysis.warnings, 'needs_review': bool(analysis.warnings), 'status': 'partial',
              'output': str(target), 'stages': {phase:{**previous.get('stages',{}).get(phase,{}), 'status': 'complete' if previous.get('stages',{}).get(phase,{}).get('recipe') == recipe else 'pending'} for phase,recipe in recipes.items()}, 'files': previous.get('files', {}),
              **export_paths(export_root, settings),
              'public_output': str(public_output),
              'summary_file': f'{summary_folder}/image-{summary_slot}.png' if summary_phase in recipes else None,
              'layout': 'original crop' if analysis.shared_frame and len(boxes) > 1 else imaging.layout_base.choose_layout(analysis.boxes, settings.layout)}
    if caption:
        result['caption_name'] = caption['stem']
    if plan:
        result['border_targets'] = plan
    if settings.auto_color:
        result['color_edited'] = draft.meta['edited']
    def checkpoint():
        result['files'] = {str(p.relative_to(target)): digest(p) for p in sorted(target.rglob('*'))
                           if p.is_file() and not any(part.startswith('.') for part in p.relative_to(target).parts) and p.suffix in ('.png','.tif','.txt')}
        atomic_json(manifest_path, result)
    skipped = 0
    try:
        for phase, recipe in recipes.items():
            check()
            folder = target/('print' if phase in ('full-page','comic-crop') else carousel if phase in ('stylized-carousel','stylized-summary') else phase)
            backup = target/('.previous-'+phase)
            if backup.exists():
                if not folder.exists():
                    backup.rename(folder)
                else:
                    shutil.rmtree(backup)
            old = result['stages'].get(phase, {})
            if old.get('recipe') == recipe and old.get('files') and all((target/name).is_file() and digest(target/name) == value for name,value in old['files'].items()):
                skipped += 1
                if phase in PRINT_COLLECTIONS:
                    result.update(collect_prints(export_root, target.name, check, phase, result, full_page, settings, target))
                    checkpoint()
                continue
            event({'full-page':'Exporting print page','comic-crop':'Exporting print crop','regular-carousel':'Making regular carousel','stylized-carousel':'Making stylized carousel','stylized-summary':'Making summary slide'}[phase])
            temporary = Path(tempfile.mkdtemp(prefix='.working-', dir=target))
            try:
                if phase == 'full-page':
                    _write_print(full_page, temporary, 'full-page', settings.model_copy(update={'master_scale': print_scale(settings)}), dpi)
                elif phase == 'comic-crop':
                    bounds = imaging.crop_bounds(analysis.boxes, clean.size)
                    crop = borders.print_crop(clean, bounds, analysis.boxes, analysis.shared_frame, plan.get('print'), dpi, guide)
                    crop = imaging.finish_print(crop, analysis.boxes, settings)
                    _write_print(crop, temporary, 'comic', settings, dpi)
                    del crop
                else:
                    styled = phase in ('stylized-carousel','stylized-summary')
                    summary_only = phase == 'stylized-summary'
                    if not summary_only:
                        for i, box in enumerate(analysis.boxes, 1):
                            check()
                            piece = imaging.panel_piece(clean, box, settings, plan.get('panel'), guide)
                            imaging.save(imaging.panel_canvas(piece, settings, styled), temporary/f'image-{i}.png')
                            del piece
                    slot = 1 if summary_only else len(boxes)+1
                    if styled and not summary_only and settings.ad_enabled:
                        name = f'image-{slot}.png'
                        if ad := saved_slide(name):
                            shutil.copyfile(ad, temporary/name)
                        else:
                            write_ad(settings.ad_folder, temporary/name)
                        slot += 1
                    if phase == 'stylized-carousel':
                        for path in extras:
                            check()
                            write_slide_image(path, temporary/f'image-{slot}.png')
                            slot += 1
                    if summary_only or len(boxes) > 1:
                        summary, layout = imaging.summary_canvas(clean, analysis.boxes, settings, styled,
                                                                 analysis.shared_frame, plan.get('summary'), guide)
                        result['layout'] = layout
                        imaging.save(summary, temporary/f'image-{slot}.png')
                    if styled and not summary_only and settings.lines_file:
                        name = folder.name+'.txt'
                        if saved := saved_slide(name):
                            shutil.copyfile(saved, temporary/name)
                        else:
                            line = caption["line"] if caption else random.choice(read_lines(settings.lines_file))
                            (temporary/name).write_text(line+'\n', encoding='utf-8')
                check()
                if phase in ('full-page','comic-crop'):
                    folder.mkdir(exist_ok=True)
                    names = [p.name for p in temporary.iterdir()]
                    for p in temporary.iterdir():
                        os.replace(p, folder/p.name)
                else:
                    names = [p.name for p in temporary.iterdir()]
                    if folder.exists():
                        folder.rename(backup)
                    temporary.rename(folder)
                    if backup.exists():
                        shutil.rmtree(backup)
                result['stages'][phase] = {'status':'complete', 'recipe':recipe, 'files': {str((folder/name).relative_to(target)):digest(folder/name) for name in names}}
                if phase in PRINT_COLLECTIONS:
                    result.update(collect_prints(export_root, target.name, check, phase, result, full_page, settings, target))
                checkpoint()
            finally:
                if temporary.exists():
                    shutil.rmtree(temporary)
        check(); event('Collecting social slides')
        result['social_files'] = collect_social(export_root, target.name, check, settings, target, result)
        result['status'] = 'complete'
        result['cached'] = skipped == len(recipes)
        result.pop('error', None)
        checkpoint()
        return result
    except Exception as exc:
        result['error'] = str(exc)
        checkpoint()
        raise
