"""Local panel loading, relaunch and per-request color authorization."""
import socket
from unittest.mock import Mock

from fastapi.testclient import TestClient

from comic_maker import card_color
from comic_maker.__main__ import bind_gui
from comic_maker.server import create_app
from comic_maker.settings import Store, atomic_json


def test_panels_are_local_and_embeddable(tmp_path):
    with TestClient(create_app(Store(tmp_path), 'session')) as client:
        home = client.get('/')
        assert "frame-ancestors 'none'" in home.headers['Content-Security-Policy']
        for name in ('cards', 'book'):
            assert f'data-src="/makers/{name}/"' in home.text
            page = client.get(f'/makers/{name}/')
            assert page.status_code == 200
            assert "frame-ancestors 'self'" in page.headers['Content-Security-Policy']
            assert f'src="src/{name}/standalone.js"' in page.text
            assert client.get(f'/makers/src/{name}/standalone.js').is_success
        assert client.get('/makers/../server.py').status_code == 404
        assert client.get('/makers/cards/', headers={'Origin':'https://example.org'}).status_code == 403


def test_card_color_keys_are_per_request(tmp_path, monkeypatch):
    worker = Mock(return_value=(b'colored', b''))
    monkeypatch.setattr(card_color, 'render', worker)
    monkeypatch.setenv('OPENAI_API_KEY', 'launcher-key')
    with TestClient(create_app(Store(tmp_path), 'session')) as client:
        def draw(mode, **headers):
            return client.post('/api/cards/color/' + mode, content=b'drawing',
                               headers={'Content-Type':'image/png','X-Session':'session',**headers})

        consent = {'X-Color-Consent':'true'}
        assert draw('local', **{'X-Session':'wrong'}).status_code == 403
        assert draw('openai').status_code == 400
        assert draw('luna', **{'X-Color-Key':'once-only'}).status_code == 400
        assert draw('other', **consent).status_code == 400
        assert draw('local', **{'Content-Type':'text/plain'}).status_code == 400
        worker.assert_not_called()
        result = draw('luna', **consent, **{'X-Color-Key':'once-only'})
        assert result.content == b'colored' and result.headers['x-image-bytes'] == '7'
        worker.assert_called_once_with(b'drawing', 'luna', 'once-only')
        worker.return_value = (b'colored', b'project')
        result = draw('openai', **consent)
        assert result.content == b'coloredproject' and result.headers['x-image-bytes'] == '7'
        worker.assert_called_with(b'drawing', 'openai', 'launcher-key')
        draw('local', **consent)
        worker.assert_called_with(b'drawing', 'local', None)
        monkeypatch.delenv('OPENAI_API_KEY')
        draw('luna', **consent)
        worker.assert_called_with(b'drawing', 'luna', '')
        assert 'once-only' not in client.get('/api/state').text
    assert all(b'once-only' not in f.read_bytes() for f in tmp_path.rglob('*') if f.is_file())


def test_relaunch_prefers_same_browser_origin_and_handles_conflicts(tmp_path):
    store = Store(tmp_path)
    with socket.socket() as first:
        port = bind_gui(first, store)
        atomic_json(store.root/'instance.json', {'port':port})
        first.listen()
        with socket.socket() as second:
            assert bind_gui(second, store) != port
    with socket.socket() as relaunched:
        assert bind_gui(relaunched, store) == port
