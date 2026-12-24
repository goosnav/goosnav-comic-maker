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


def test_book_downloads_are_complete_private_and_never_overwrite(tmp_path, monkeypatch):
    downloads = tmp_path/'Downloads'
    with TestClient(create_app(Store(tmp_path/'state'), 'session', book_downloads=downloads)) as client:
        assert 'name="session" content="session"' in client.get('/makers/book/').text
        pdf = b'%PDF-1.7\nexample\n%%EOF\n'
        name = 'Café.pdf'
        def save(data=pdf, **opts):
            return client.post('/api/book/save', content=data,
                params={'name': name, 'size': len(data), **opts}, headers={'X-Session': 'session'})

        assert client.post('/api/book/save', content=pdf).status_code == 403
        assert client.post('/api/book/open-downloads').status_code == 403
        assert client.post('/api/book/save', headers={
            'X-Session': 'session', 'Origin': 'https://example.org'}).status_code == 403
        assert not downloads.exists()
        for invalid in ('../bad.pdf', r'..\bad.pdf', '/bad.pdf', '.bad.pdf', 'test.pdf.exe', 'bad\0.pdf'):
            assert save(name=invalid).status_code == 400
        first = save()
        assert first.json() == {'path': str(downloads/name), 'size': len(pdf)}
        copy = pdf.replace(b'example', b'updated')
        assert save(copy).json()['path'] == str(downloads/'Café (2).pdf')
        assert (downloads/name).read_bytes() == pdf
        assert (downloads/'Café (2).pdf').read_bytes() == copy
        for data in (b'', b'Not PDF', pdf[:-4]):
            assert save(data).status_code == 400
        for size in (len(pdf)-1, len(pdf)+1, 10**11):
            assert save(size=size).status_code == 400
        def full_disk(*args):
            raise OSError('No space left on device')
        monkeypatch.setattr('comic_maker.book_downloads.os.link', full_disk)
        error = save()
        assert error.status_code == 400 and 'No space' in error.json()['error']
        assert len(list(downloads.iterdir())) == 2
        opener = Mock()
        monkeypatch.setattr('comic_maker.server.subprocess.Popen', opener)
        assert client.post('/api/book/open-downloads', headers={'X-Session': 'session'}).is_success
        assert opener.call_args.args[0][1:] == [str(downloads)]


def test_book_project_requires_all_original_bytes(tmp_path):
    downloads = tmp_path/'Downloads'
    manifest = b'{"version":1,"files":[{"size":3},{"size":5}]}'
    data = b'GOOSNAV BOOK 1\n' + len(manifest).to_bytes(4, 'little') + manifest + b'abcdefgh'
    with TestClient(create_app(Store(tmp_path/'state'), 'session', book_downloads=downloads)) as client:
        def save(body):
            return client.post('/api/book/save', content=body,
                params={'name':'Zine.gsbook', 'size':len(body)}, headers={'X-Session':'session'})
        for bad in (data[:-1], data[:22], data+b'x', data.replace(b'files', b'other'), b'unrelated'):
            assert save(bad).status_code == 400
        assert not list(downloads.iterdir())
        assert save(data).is_success
        assert (downloads/'Zine.gsbook').read_bytes() == data
