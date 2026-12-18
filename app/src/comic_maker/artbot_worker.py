"""Run in the Art Bot submodule's locked environment, one prepared page at a time."""
import argparse
from base64 import b64decode, b64encode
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


def paid_color(home, request, consent, *, luna=False):
    # Each engine binds its quote to the source and checks the shared ledger.
    engine = strip
    if luna:
        try:
            from artbot import hosted
        except ImportError:
            raise ValueError('For Luna, run git submodule update --init vendor/art-bot and reopen Comic Maker.') from None
        engine = hosted
    quote = engine.process(home, {**request, 'action': 'preview'})
    if not luna and not quote['available']:
        raise ValueError('Strip allowance reached for this page. Try local color.')
    key = os.environ.pop('OPENAI_API_KEY', '').strip() if consent else ''
    needs_key = not quote['cached'] if luna else bool(quote['requests'])
    pay = bool(needs_key and key)
    if pay:
        openai_review.configure(key)
    elif needs_key and not quote.get('canReuse'):
        if consent:
            raise ValueError('Enter an API key, set OPENAI_API_KEY or use local color.')
        raise ValueError('Confirm the OpenAI request before coloring this page.')
    # Hosted accepts dollars, the strip planner accepts millionths of a dollar.
    limit = quote['estimate'] if luna else round(quote['estimate'] * 1_000_000)
    return engine.process(home, {
        **request, 'action': 'paint', 'ticket': quote['ticket'], 'consent': pay,
        'limit': limit if pay else 0,
    })


def save_draft(name, raw, output, request, result, *, card=False):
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
    output.mkdir(exist_ok=True, parents=True)
    Image.fromarray(paint).save(output / 'composite.png')
    project = {
        'image': request['image'], 'hash': request['hash'],
        'version': 1, 'name': name, 'width': width, 'height': height,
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
    if card:
        # Browser Rebuild page and Another pass must retain the borderless crop.
        project['manualPanels'] = result['panels']
    with (output / 'draft.artbot').open('w', encoding='utf-8') as stream:
        json.dump(project, stream, separators=(',', ':'), allow_nan=False)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('mode', choices=['local', 'api', 'luna'])
    parser.add_argument('--consent', action='store_true')
    parser.add_argument('--card', action='store_true')
    args = parser.parse_args(argv)
    if args.mode == 'luna' and not args.card:
        raise ValueError('Luna produces a standalone card image.')
    raw = args.source.read_bytes()
    request = {'image': 'data:image/png;base64,' + b64encode(raw).decode(),
               'hash': sha256(raw).hexdigest()}
    home = Path(os.getenv('ARTBOT_HOME', Path.home() / 'Library/Application Support/Goosnav Art Bot'))
    if args.card and args.mode != 'luna':
        # A cropped illustration has no comic frame. Both renderers accept a
        # manual panel, at different positions in their native request shapes.
        with Image.open(BytesIO(raw)) as page:
            panel = {'panels': [[0, 0, *page.size]]}
        request.update(panel if args.mode == 'api' else {'options': panel})
    if args.mode != 'local':
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        result = paid_color(home, request, args.consent, luna=args.mode == 'luna')
        if args.mode == 'luna':
            if result['hash'] != request['hash']:
                raise ValueError('Luna returned a different drawing.')
            args.output.mkdir(exist_ok=True, parents=True)
            png = b64decode(result['image'].split(',', 1)[1], validate=True)
            (args.output / 'composite.png').write_bytes(png)
            return
    else:
        result = Studio(home).run('flats', request)
    save_draft(args.source.name, raw, args.output, request, result, card=args.card)


if __name__ == '__main__':
    try:
        cv2.setNumThreads(2)
        main()
    except ValueError as error:
        message = str(error).strip() or 'Could not verify the page colors.'
        sys.exit('Art Bot: ' + message.splitlines()[0][:180])
    except Exception:
        sys.exit('Art Bot: Could not color this scan. Check the image and available disk space.')
