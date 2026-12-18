"""Card coloring uses a whole drawing, without adding a comic panel border."""
from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
from runpy import run_path
from unittest.mock import Mock

from PIL import Image, ImageDraw
import pytest

from comic_maker import card_color, coloring, imaging


def drawing():
    # Unframed ink on transparent paper. Hidden RGB must never reach a provider.
    ink = Image.new('RGBA', (260, 330), (255, 0, 0, 0))
    pen = ImageDraw.Draw(ink)
    for box in [(43, 35, 223, 261), (60, 81, 113, 137), (159, 81, 212, 137)]:
        pen.ellipse(box, outline='black', width=4)
    return imaging.image_bytes(ink)


@pytest.fixture
def engine(monkeypatch, tmp_path):
    if not (coloring.ART_BOT/'artbot/hosted.py').exists():
        pytest.skip('Optional Art Bot not checked out')
    monkeypatch.setenv('ARTBOT_HOME', str(tmp_path/'ledger'))
    monkeypatch.delenv('ARTBOT_OPENAI', raising=False)
    monkeypatch.delenv('OPENAI_API_KEY', raising=False)
    monkeypatch.syspath_prepend(str(coloring.ART_BOT))


def check_draft(data):
    project = json.loads(data)
    assert project['panels'] == project['manualPanels'] == [[0, 0, 260, 330]]
    assert project['panelClip'] == [0, 260 * 330]
    assert project['pageRun']['pending'] and project['layers']
    assert all(layer['auto'] and not layer['approved'] and layer['pageKey'] for layer in project['layers'])
    raw = b64decode(project['image'].split(',', 1)[1])
    assert project['hash'] == sha256(raw).hexdigest()
    assert b'test-credential' not in data
    with Image.open(BytesIO(raw)) as scan:
        assert scan.size == (260, 330) and scan.mode == 'L'
        assert scan.getpixel((0, 0)) == 255


def test_local_coloring_keeps_ink_and_clear_background(engine):
    result, draft = card_color.render(drawing(), 'local', None)
    check_draft(draft)
    with Image.open(BytesIO(result)) as image:
        assert image.mode == 'RGBA' and image.size == (260, 330)
        assert image.getpixel((0, 0))[3] == 0
        assert image.getpixel((133, 35)) == (0, 0, 0, 255)
        red, green, blue, alpha = image.getpixel((133, 170))
        assert alpha == 255 and red != blue


def test_precolored_ink_survives_opening_the_editable_scan(engine):
    with Image.open(BytesIO(drawing())) as source:
        ImageDraw.Draw(source).rectangle((113, 70, 150, 100), fill='#c33025')
        png, draft = card_color.render(imaging.image_bytes(source), 'local', None)
    scan = b64decode(json.loads(draft)['image'].split(',', 1)[1])
    for data in (scan, png):
        with Image.open(BytesIO(data)) as image:
            assert image.getpixel((130, 85))[:3] == (195, 48, 37)


@pytest.mark.parametrize('mode', ['openai', 'luna'])
def test_paid_drawing_requires_consent_then_replays_without_key(engine, mode, monkeypatch):
    from artbot import hosted_tools, openai_request, openai_review
    from comic_maker import artbot_worker

    fixtures = run_path(str(coloring.ART_BOT/'tests/test_strip.py'))
    sol = Mock(side_effect=fixtures['respond'])
    luna = Mock(return_value=(imaging.image_bytes(Image.new('RGB', (260, 330), '#23aca3')), 32000))
    monkeypatch.setattr(openai_request, '_send', sol)
    monkeypatch.setattr(hosted_tools, 'paint', luna)
    monkeypatch.setattr(openai_review, '_override', None)
    source = drawing()

    # Only the purchase uses an in-process worker with both transports stubbed.
    def worker(path, output, model, api_key, *, card):
        assert card
        assert model == ('api' if mode == 'openai' else 'luna')
        args = [str(path), str(output), model, '--card']
        if api_key is not None:
            args.append('--consent')
            monkeypatch.setenv('OPENAI_API_KEY', api_key)
        artbot_worker.main(args)

    with monkeypatch.context() as run:
        run.setattr(coloring, 'run_worker', worker)
        with pytest.raises(ValueError, match='Confirm'):
            card_color.render(source, mode, None)
        with pytest.raises(ValueError, match='OPENAI_API_KEY'):
            card_color.render(source, mode, '')
        sol.assert_not_called()
        luna.assert_not_called()
        result, draft = card_color.render(source, mode, 'test-credential')
    if mode == 'luna':
        assert draft == b''
        sol.assert_not_called()
        luna.assert_called_once()
        payload = json.loads(luna.call_args.args[0])
        assert 'test-credential' not in str(payload)
        uploaded = b64decode(payload['environment']['files'][0]['data'])
        with Image.open(BytesIO(uploaded)) as image:
            assert image.mode == 'L' and not image.info
            assert image.getpixel((0, 0)) == 255 and image.getpixel((133, 35)) == 0
        with Image.open(BytesIO(result)) as image:
            assert image.getpixel((133, 170)) == (35, 172, 163, 255)
            assert image.getpixel((0, 0))[3] == 0
    else:
        check_draft(draft)
        luna.assert_not_called()
        assert sol.call_count == 2
    # The real subprocess, without credentials, can only read the saved result.
    replay, saved = card_color.render(source, mode, '')
    assert replay == result
    if mode == 'openai':
        check_draft(saved)


def test_bad_inputs_stop_before_worker(monkeypatch):
    worker = Mock()
    monkeypatch.setattr(coloring, 'run_worker', worker)
    for data, mode in [(b'not png', 'openai'), (drawing(), 'unknown'),
                       (imaging.image_bytes(Image.new('L', (5000, 10))), 'luna'),
                       (imaging.image_bytes(Image.new('RGBA', (60, 40))), 'local')]:
        with pytest.raises(ValueError):
            card_color.render(data, mode, None)
    worker.assert_not_called()


def test_wrong_size_cannot_replace_original(monkeypatch):
    def wrong_size(source, folder, *args, **kwargs):
        Image.new('RGB', (80, 100)).save(folder/'composite.png')
    monkeypatch.setattr(coloring, 'run_worker', wrong_size)
    with pytest.raises(ValueError, match='does not match'):
        card_color.render(drawing(), 'local', None)
