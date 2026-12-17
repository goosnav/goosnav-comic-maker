"""Exercise the pinned engines with Art Bot's simulated OpenAI transport."""
from hashlib import sha256
import json
from runpy import run_path
from unittest.mock import Mock

from PIL import Image
import pytest

from comic_maker.coloring import ART_BOT, run_worker


@pytest.mark.skipif(not (ART_BOT / 'artbot').is_dir(), reason='Optional Art Bot not checked out')
def test_artbot_local_consent_and_free_replay(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ART_BOT))
    monkeypatch.setenv('ARTBOT_HOME', str(tmp_path / 'ledger'))
    monkeypatch.delenv('ARTBOT_OPENAI', raising=False)
    monkeypatch.delenv('OPENAI_API_KEY', raising=False)
    from artbot import openai_request, openai_review
    from comic_maker.artbot_worker import main

    fixtures = run_path(str(ART_BOT / 'tests/test_strip.py'))
    sender = Mock(side_effect=fixtures['respond'])
    monkeypatch.setattr(openai_request, '_send', sender)
    monkeypatch.setattr(openai_review, '_override', None)
    source = tmp_path / 'comic.png'
    raw = fixtures['drawing']()
    source.write_bytes(raw)

    def draft(name, mode, *options):
        folder = tmp_path / name
        if mode == 'local' or name == 'replay':
            # Use the locked environment for local color and credential-free replay.
            run_worker(source, folder, mode)
        else:
            main([str(source), str(folder), mode, *options])
        data = (folder / 'draft.artbot').read_text()
        assert 'mock-worker-key' not in data
        project = json.loads(data)
        assert project['hash'] == sha256(raw).hexdigest()
        assert project['pageRun']['pending'] and project['panelClip']
        assert all(layer['visible'] and not layer['approved'] for layer in project['layers'])
        with Image.open(folder / 'composite.png') as image:
            assert image.size == (520, 300)
            assert image.getpixel((10, 20)) == (0, 0, 0)
            assert image.getpixel((0, 0)) == (255, 255, 255)
            assert any(r != b for _, (r, g, b) in image.getcolors())
        return project['pageRun']['quality'].get('strip')

    assert draft('offline', 'local') is None
    with pytest.raises(ValueError, match='OPENAI_API_KEY'):
        draft('missing', 'api', '--consent')
    monkeypatch.setenv('OPENAI_API_KEY', 'mock-worker-key')
    with pytest.raises(ValueError, match='Confirm'):
        draft('unconfirmed', 'api')
    sender.assert_not_called()
    assert draft('fresh', 'api', '--consent')['requests'] == 2
    monkeypatch.setattr(openai_review, '_override', None)
    assert draft('replay', 'api')['requests'] == 0
    assert sender.call_count == 2
    with Image.open(tmp_path / 'fresh/composite.png') as fresh, Image.open(tmp_path / 'replay/composite.png') as replay:
        assert fresh.tobytes() == replay.tobytes()
    assert source.read_bytes() == raw
