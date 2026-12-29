"""Validated settings and durable local storage."""
from __future__ import annotations
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Literal
from pydantic import BaseModel, Field, ValidationError, field_validator

Collection = Literal['all-full-size-pages', 'all-social-carousels', 'all-social-summaries', 'all-book-prints', 'all-processed-pages', 'all-social']

FILTER_ORDER = ['pixel_grid', 'dither', 'color', 'newsprint']

class Settings(BaseModel):
    normalize_borders: bool = False
    pencil_to_ink: bool = True
    ink_strength: int = Field(50, ge=0, le=100)
    dust_removal: bool = True
    cleanup: int = Field(20, ge=0, le=100)
    master_scale: int = Field(1, ge=1, le=4)
    canvas_width: Literal[2160] = 2160
    pixel_grid: bool = True
    auto_color: bool = False
    color_mode: Literal['local', 'api'] = 'local'
    filter_order: list[str] = Field(default_factory=FILTER_ORDER.copy)
    filter_all: bool = False
    dither: Literal['none', 'ordered', 'floyd'] = 'none'
    dither_enabled: bool = True
    dither_strength: int = Field(100, ge=0, le=100)
    newsprint: bool = False
    newsprint_style: Literal['sunday', 'fine', 'daily', 'stock', 'press', 'original'] = 'sunday'
    paper_tone: Literal['neutral', 'warm'] = 'neutral'
    saturation: int = Field(100, ge=0, le=300)
    paper_seed: int = Field(0, ge=0, le=4294967295)
    paper_grain: int = Field(100, ge=0, le=200)
    color_bleed: int = Field(100, ge=0, le=200)
    panel_grid_width: int | None = Field(512, ge=16, le=16384)
    summary_grid_width: int | None = Field(1024, ge=16, le=16384)
    layout: Literal['auto', 'as-drawn', 'stack', 'grid', 'one-over-two'] = 'auto'
    recursive: bool = True
    pattern: str = '*'
    lines_file: str = ''
    ad_enabled: bool = False
    ad_folder: str = ''
    extra_slide_mode: Literal['off', 'files', 'folder'] = 'off'
    extra_slide_files: list[str] = Field(default_factory=list, max_length=5)
    extra_slide_folder: str = ''
    extra_slide_count: int = Field(1, ge=1, le=5)
    export_mode: Literal['full', 'batch', 'minimal', 'single'] = 'full'
    caption_filenames: bool = False
    selected_outputs: list[Collection] | None = Field(None, min_length=1, max_length=6)
    single_output: Collection = 'all-full-size-pages'

    @property
    def ink_recipe(self):
        # Keep the original pair for existing exports and editable color drafts.
        if not self.pencil_to_ink:
            return (None, None)
        return (self.ink_strength, self.cleanup if self.dust_removal else 0)

    @property
    def dither_active(self):
        return self.dither_enabled and self.dither != 'none' and self.dither_strength > 0

    @field_validator('filter_order')
    @classmethod
    def validate_order(cls, value):
        if sorted(value) != sorted(FILTER_ORDER):
            raise ValueError('Each filter and Auto color must appear exactly once.')
        return value

def migrate_dither(values):
    # Until dithering had its own step, a disabled grid also disabled dither.
    if 'filter_order' not in values and values.get('pixel_grid') is False:
        values['dither'] = 'none'

def data_root() -> Path:
    if os.environ.get('COMIC_MAKER_DATA'):
        return Path(os.environ['COMIC_MAKER_DATA']).expanduser().resolve()
    if sys.platform == 'darwin':
        return Path.home() / 'Library/Application Support/GoosnavComicMaker'
    if sys.platform == 'win32':
        return Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'GoosnavComicMaker'
    return Path(os.environ.get('XDG_DATA_HOME', Path.home() / '.local/share')) / 'GoosnavComicMaker'

def atomic_bytes(path: Path, data: bytes, private=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix='.' + path.name, dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        if private:
            os.chmod(name, 0o600)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)

def atomic_json(path: Path, value, private=False):
    atomic_bytes(path, json.dumps(value, indent=2, ensure_ascii=False).encode(), private)

class Store:
    def __init__(self, root: Path | None = None):
        self.root = root or data_root()
        self.root.mkdir(parents=True, exist_ok=True)
        self.settings_path = self.root / 'settings.json'

    def read(self, name, default):
        try:
            return json.loads((self.root / name).read_text())
        except (OSError, ValueError):
            return default

    def settings(self):
        try:
            values = self.read('settings.json', {})
            migrate_dither(values)
            if values.get('canvas_width') != 2160:
                values = {**values, 'canvas_width': 2160}
            if 'paper_tone' not in values:
                if values.get('newsprint_style') in ('stock', 'press'):
                    values['newsprint_style'] = 'sunday'
                elif values.get('newsprint_style') == 'original':
                    values['paper_tone'] = 'warm'
            return Settings.model_validate(values)
        except ValidationError:
            return Settings()

    def save(self, values):
        settings = Settings.model_validate({**self.settings().model_dump(), **values})
        atomic_json(self.settings_path, settings.model_dump())
        return settings
