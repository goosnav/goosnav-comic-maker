"""Save browser-rendered books locally without replacing an existing download."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import tempfile

from fastapi import Request
from starlette.concurrency import run_in_threadpool

PROJECT_HEADER = b'GOOSNAV BOOK 1\n'


def _check_project(handle, size):
    if handle.read(len(PROJECT_HEADER)) != PROJECT_HEADER:
        raise ValueError('The project header is missing.')
    length = int.from_bytes(handle.read(4), 'little')
    if not 0 < length <= min(64 * 1024**2, size - handle.tell()):
        raise ValueError('The project header is incomplete.')
    try:
        manifest = json.loads(handle.read(length))
        sizes = [row['size'] for row in manifest['files']]
    except (ValueError, TypeError, KeyError, RecursionError) as exc:
        raise ValueError('The project file list is unreadable.') from exc
    if (manifest.get('version') != 1 or not isinstance(manifest['files'], list)
            or any(type(n) is not int or n <= 0 for n in sizes)
            or sum(sizes) != size - handle.tell()):
        raise ValueError('The project is incomplete. Reconnect the original files and save again.')


def _publish(handle, path, size):
    handle.flush()
    if os.fstat(handle.fileno()).st_size != size:
        raise ValueError('The file transfer was interrupted. Try saving again.')
    handle.seek(0)
    if path.suffix == '.pdf':
        if handle.read(5) != b'%PDF-':
            raise ValueError('The PDF header is missing.')
        handle.seek(max(0, size - 32))
        if not handle.read().rstrip().endswith(b'%%EOF'):
            raise ValueError('The PDF is incomplete. Try exporting again.')
    else:
        _check_project(handle, size)
    os.fsync(handle.fileno())
    # Link only complete files. An existing name (including a symlink) wins
    # even if two tabs save the same title at exactly the same time.
    for index in range(1, 10001):
        target = path if index == 1 else path.with_stem(f'{path.stem} ({index})')
        try:
            os.link(handle.name, target)
        except FileExistsError:
            continue
        return {'path': str(target), 'size': size}
    raise ValueError('Too many copies use this title. Rename the book and save again.')


async def save_book(request: Request, directory: Path, name: str, size: int):
    if (not name or len(name.encode('utf-8')) > 240 or name[0] in '. '
            or re.search(r'[\\/:*?"<>|\x00-\x1f]', name)
            or Path(name).suffix not in ('.pdf', '.gsbook')):
        raise ValueError('Use a book filename ending in .pdf or .gsbook.')
    if not 0 < size <= 10_000_000_000:
        raise ValueError('The book file is empty or exceeds 10 GB.')
    directory.mkdir(parents=True, exist_ok=True)
    # Keep the temporary file on the destination volume. Closing it also
    # cleans up after cancellation, a disconnected client or a full disk.
    with tempfile.NamedTemporaryFile(dir=directory, prefix='.book-', delete_on_close=False) as handle:
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > size:
                raise ValueError('The book file is larger than expected.')
            if chunk:
                await run_in_threadpool(handle.write, chunk)
        return await run_in_threadpool(_publish, handle, directory / name, size)
