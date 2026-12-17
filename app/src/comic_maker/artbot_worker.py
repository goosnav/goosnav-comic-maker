"""Run in the Art Bot submodule's locked environment, one prepared page at a time."""
import argparse
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import sys

import cv2
import numpy as np
from PIL import Image, ImageColor

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'vendor/art-bot'))
from artbot import openai_review, strip
from artbot.flat_roles import DEFAULTS
from artbot.harness import Studio


def color_strip(home, request, consent):
    # The same quote, source-bound ticket, cache and spend ledger as Color strip.
    quote = strip.process(home, {**request, 'action': 'preview'})
    if not quote['available']:
        raise ValueError('Strip allowance reached for this page. Try local color.')
    key = os.environ.pop('OPENAI_API_KEY', '').strip() if consent else ''
    pay = bool(quote['requests'] and key)
    if pay:
        openai_review.configure(key)
    elif quote['requests'] and not quote['canReuse']:
        if consent:
            raise ValueError('Enter an API key, set OPENAI_API_KEY or use local color.')
        raise ValueError('Confirm the OpenAI request before coloring this page.')
    return strip.process(home, {
        **request, 'action': 'paint', 'ticket': quote['ticket'], 'consent': pay,
        'limit': round(quote['estimate'] * 1_000_000) if pay else 0,
    })


def save_draft(name, raw, output, request, result):
    if not result['layers']:
        raise ValueError('No paintable regions found. Check the panel outlines.')
    if result['hash'] != request['hash'] or not result['quality'].get('protected'):
        raise ValueError('Could not verify the color masks.')

    # A new project has one certified, non-overlapping layer per role and track.
    # Keep the identities used by Art Bot's productionPatch for Retry and Undo.
    with Image.open(BytesIO(raw)) as page:
        width, height = page.size
        original = np.asarray(page.convert('RGB'))
    paint = np.full_like(original, 255)
    flat = paint.reshape(-1, 3)
    for layer in result['layers']:
        track = layer['track']
        key = layer['role'] + (f'-figure-{track}' if track else '-0')
        layer.update(id='draft-' + key, pageKey=key, visible=True, ink=False,
                     revision=result['revision'], settings={'model': 'geometry'})
        color = ImageColor.getrgb(layer['color'])
        runs = iter(layer['runs'])
        for start, length in zip(runs, runs, strict=True):
            flat[start:start + length] = color
    # Art Bot's default multiply finish preserves ink, paper and prefilters.
    cv2.multiply(original, paint, dst=paint, scale=1 / 255)
    project = {
        **request, 'version': 1, 'name': name, 'width': width, 'height': height,
        'transform': {'scaleX': 1, 'scaleY': 1, 'offsetX': 0, 'offsetY': 0},
        'panels': result['panels'], 'panelClip': result['clip'], 'layers': result['layers'],
        'barriers': [], 'protected': [], 'annotations': [], 'decisions': [], 'regions': [],
        'reviewed': [], 'examples': [], 'locks': [], 'pagePalette': DEFAULTS,
        'paletteName': 'Classic',
        'palette': [{'name': name, 'color': value} for name, value in DEFAULTS.items()],
        'pageRun': {
            'pending': True, 'model': 'geometry', 'palette': DEFAULTS,
            **{k: result[k] for k in ('revision', 'summary', 'strokes', 'quality')},
        },
    }
    output.mkdir(exist_ok=True, parents=True)
    with (output / 'draft.artbot').open('w', encoding='utf-8') as stream:
        json.dump(project, stream, separators=(',', ':'), allow_nan=False)
    Image.fromarray(paint).save(output / 'composite.png')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('mode', choices=['local', 'api'])
    parser.add_argument('--consent', action='store_true')
    args = parser.parse_args(argv)
    raw = args.source.read_bytes()
    request = {'image': 'data:image/png;base64,' + b64encode(raw).decode(),
               'hash': sha256(raw).hexdigest()}
    home = Path(os.getenv('ARTBOT_HOME', Path.home() / 'Library/Application Support/Goosnav Art Bot'))
    if args.mode == 'api':
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        result = color_strip(home, request, args.consent)
    else:
        result = Studio(home).run('flats', request)
    save_draft(args.source.name, raw, args.output, request, result)


if __name__ == '__main__':
    try:
        cv2.setNumThreads(2)
        main()
    except ValueError as error:
        message = str(error).strip() or 'Could not verify the page colors.'
        sys.exit('Art Bot: ' + message.splitlines()[0][:180])
    except Exception:
        sys.exit('Art Bot: Could not color this scan. Check the image and available disk space.')
