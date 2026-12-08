"""A release of the Python package uploads to PyPI only the attested archives that PyPI lacks, and nothing when PyPI
serves a file of the version that is not the attested one. PyPI is a server of this test, on the local machine."""
import hashlib
import importlib.util
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
SCRIPT = PYTHON / 'scripts' / 'pypi_missing.py'
_spec = importlib.util.spec_from_file_location('pypi_missing', SCRIPT)
pypi_missing = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pypi_missing)

SDIST, WHEEL = 'limaformat-2.1.0.tar.gz', 'limaformat-2.1.0-py3-none-any.whl'
ARCHIVES = {SDIST: b'the attested sdist', WHEEL: b'the attested wheel'}
ATTESTED = {name: hashlib.sha256(data).hexdigest() for name, data in ARCHIVES.items()}
OTHER = hashlib.sha256(b'other bytes').hexdigest()


def release(files: dict[str, str]) -> bytes:
    """The answer of PyPI's JSON API for a release with these files, cut down to what a client reads of it."""
    urls = [{'filename': name, 'digests': {'blake2b_256': 'b2', 'md5': 'm5', 'sha256': sha256}, 'yanked': False}
            for name, sha256 in files.items()]
    return json.dumps({'info': {'name': 'limaformat', 'version': '2.1.0'}, 'urls': urls}).encode()


@pytest.fixture
def pypi():
    """A server that answers by path: a status and a body. Any other path is unknown to it, as a release is to PyPI
    before its first file."""
    answers: dict[str, tuple[int, bytes]] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            status, body = answers.get(self.path, (404, b'{"message": "Not Found"}'))
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *arguments):
            pass

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    # The interval is how often the server looks whether the test has ended.
    thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
    thread.start()
    server.answers = answers
    server.index = f'http://127.0.0.1:{server.server_address[1]}'
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@pytest.fixture
def directory(tmp_path) -> Path:
    for name, data in ARCHIVES.items():
        (tmp_path / name).write_bytes(data)
    return tmp_path


RELEASE = '/pypi/limaformat/2.1.0/json'


def run(pypi, directory: Path, capsys) -> tuple[int, str, list[str], list[str]]:
    """The status, the output, the lines on standard error and the files left in the directory."""
    status = pypi_missing.main([pypi.index, 'limaformat', '2.1.0', str(directory)])
    captured = capsys.readouterr()
    return status, captured.out, captured.err.splitlines(), sorted(path.name for path in directory.iterdir())


def test_a_first_upload_sends_both_archives(pypi, directory, capsys):
    assert run(pypi, directory, capsys) == (0, 'missing=2\n', [], sorted(ARCHIVES))
    # A project that has other versions and not this one answers the same way.
    pypi.answers['/pypi/limaformat/2.0.0/json'] = (200, release({'limaformat-2.0.0.tar.gz': OTHER}))
    assert run(pypi, directory, capsys) == (0, 'missing=2\n', [], sorted(ARCHIVES))


def test_a_second_run_after_the_wheel_arrived_sends_the_sdist_alone(pypi, directory, capsys):
    pypi.answers[RELEASE] = (200, release({WHEEL: ATTESTED[WHEEL]}))
    assert run(pypi, directory, capsys) == (
        0, 'missing=1\n', [f'PyPI serves the attested {WHEEL} already'], [SDIST])
    assert (directory / SDIST).read_bytes() == ARCHIVES[SDIST]


def test_a_second_run_after_the_sdist_arrived_sends_the_wheel_alone(pypi, directory, capsys):
    pypi.answers[RELEASE] = (200, release({SDIST: ATTESTED[SDIST]}))
    assert run(pypi, directory, capsys) == (
        0, 'missing=1\n', [f'PyPI serves the attested {SDIST} already'], [WHEEL])


def test_a_run_after_both_arrived_sends_nothing_and_succeeds(pypi, directory, capsys):
    pypi.answers[RELEASE] = (200, release(ATTESTED))
    status, output, said, left = run(pypi, directory, capsys)
    assert (status, output, left) == (0, 'missing=0\n', [])
    assert sorted(said) == sorted(f'PyPI serves the attested {name} already' for name in ARCHIVES)


def test_a_wheel_on_pypi_of_other_bytes_stops_the_upload_of_the_sdist(pypi, directory, capsys):
    pypi.answers[RELEASE] = (200, release({WHEEL: OTHER}))
    assert run(pypi, directory, capsys) == (1, '', [
        f'PyPI serves {WHEEL} with the SHA-256 {OTHER}, but the attested file has {ATTESTED[WHEEL]}',
        'PyPI serves another limaformat 2.1.0 than the attested one, so nothing is uploaded',
    ], sorted(ARCHIVES))


def test_a_file_on_pypi_that_was_not_attested_stops_the_upload(pypi, directory, capsys):
    other = 'limaformat-2.1.0-py2-none-any.whl'
    pypi.answers[RELEASE] = (200, release({other: ATTESTED[WHEEL], SDIST: ATTESTED[SDIST], WHEEL: OTHER}))
    assert run(pypi, directory, capsys) == (1, '', [
        f'PyPI serves {other}, which is no attested archive of this release',
        f'PyPI serves {WHEEL} with the SHA-256 {OTHER}, but the attested file has {ATTESTED[WHEEL]}',
        'PyPI serves another limaformat 2.1.0 than the attested one, so nothing is uploaded',
    ], sorted(ARCHIVES))


def test_the_comparison_names_what_is_missing_and_what_differs():
    assert pypi_missing.compare(ATTESTED, {}) == ([WHEEL, SDIST], [])
    assert pypi_missing.compare(ATTESTED, {WHEEL: ATTESTED[WHEEL]}) == ([SDIST], [])
    assert pypi_missing.compare(ATTESTED, ATTESTED) == ([], [])
    # A digest is compared as PyPI writes it, in lower case.
    missing, differences = pypi_missing.compare(ATTESTED, {WHEEL: ATTESTED[WHEEL].upper()})
    assert missing == [SDIST] and len(differences) == 1


@pytest.mark.parametrize(('status', 'body', 'reason'), [
    (500, b'{}', 'answered with the status 500'),
    (403, release(ATTESTED), 'answered with the status 403'),
    (200, b'<html>', 'answered with something other than JSON'),
    (200, b'[]', 'answered without the list "urls" of the release\'s files'),
    (200, b'{"info": {}}', 'answered without the list "urls" of the release\'s files'),
    (200, b'{"urls": {"filename": "a"}}', 'answered without the list "urls" of the release\'s files'),
    (200, b'{"urls": ["a.whl"]}', 'lists a file without one "filename" and its "digests" with "sha256": \'a.whl\''),
    (200, b'{"urls": [{"filename": "a.whl"}]}', 'lists a file without one "filename" and its "digests" with "sha256"'),
    (200, b'{"urls": [{"filename": "a.whl", "digests": {"md5": "m5"}}]}', 'lists a file without one "filename"'),
    (200, b'{"urls": [{"filename": 7, "digests": {"sha256": "s"}}]}', 'lists a file without one "filename"'),
    (200, b'{"urls": [], "padding": "' + b' ' * pypi_missing.ANSWER_LIMIT + b'"}', 'answered with more than'),
])
def test_an_unreadable_answer_of_pypi_stops_the_upload(pypi, directory, capsys, status, body, reason):
    pypi.answers[RELEASE] = (status, body)
    status, output, said, left = run(pypi, directory, capsys)
    assert (status, output, left) == (1, '', sorted(ARCHIVES))
    assert len(said) == 1 and said[0].startswith(f'{pypi.index}{RELEASE} ') and reason in said[0]


def test_a_file_listed_twice_stops_the_upload(pypi, directory, capsys):
    twice = json.dumps({'urls': 2 * json.loads(release({WHEEL: ATTESTED[WHEEL]}))['urls']}).encode()
    pypi.answers[RELEASE] = (200, twice)
    status, output, said, left = run(pypi, directory, capsys)
    assert (status, output, left) == (1, '', sorted(ARCHIVES)) and 'lists a file without one "filename"' in said[0]


def test_no_answer_stops_the_upload(pypi, directory, capsys):
    index = pypi.index
    pypi.shutdown()
    pypi.server_close()
    status = pypi_missing.main([index, 'limaformat', '2.1.0', str(directory)])
    captured = capsys.readouterr()
    assert (status, captured.out) == (1, '')
    assert captured.err.startswith(f'no answer from {index}{RELEASE}: ')


@pytest.mark.parametrize('index', ['pypi.org', 'file:///tmp', 'ftp://pypi.org', ''])
def test_an_index_that_is_no_web_address_stops_the_upload(directory, capsys, index):
    assert pypi_missing.main([index, 'limaformat', '2.1.0', str(directory)]) == 1
    assert capsys.readouterr().err == f'expected the address of PyPI, as https://pypi.org, found {index}\n'


def test_the_name_and_the_version_are_one_segment_each_of_the_address(pypi):
    pypi.answers['/pypi/a%2Fb/1.0%3Fx%3D1/json'] = (200, release({WHEEL: OTHER}))
    assert pypi_missing.served(pypi.index + '/', 'a/b', '1.0?x=1') == {WHEEL: OTHER}


def test_the_command_prints_the_output_of_its_step(pypi, directory, tmp_path_factory):
    def run_command(*arguments):
        command = [sys.executable, '-I', str(SCRIPT), *arguments]
        return subprocess.run(command, capture_output=True, text=True, timeout=120)

    pypi.answers[RELEASE] = (200, release({WHEEL: ATTESTED[WHEEL]}))
    done = run_command(pypi.index, 'limaformat', '2.1.0', str(directory))
    assert (done.returncode, done.stdout.splitlines()) == (0, ['missing=1'])
    assert [path.name for path in directory.iterdir()] == [SDIST]

    pypi.answers[RELEASE] = (200, release({SDIST: OTHER}))
    done = run_command(pypi.index, 'limaformat', '2.1.0', str(directory))
    assert (done.returncode, done.stdout) == (1, '')
    assert done.stderr.splitlines()[-1] == (
        'PyPI serves another limaformat 2.1.0 than the attested one, so nothing is uploaded')

    done = run_command(pypi.index, 'limaformat', '2.1.0', str(directory / 'missing'))
    assert (done.returncode, done.stdout) == (1, '')
    assert done.stderr.startswith(f'cannot read the attested archives in {directory / "missing"}: ')

    done = run_command(pypi.index, 'limaformat', '2.1.0')
    assert (done.returncode, done.stdout) == (2, '')
    assert done.stderr.startswith('Usage: python python/scripts/pypi_missing.py <index> <name> <version> <directory>')
