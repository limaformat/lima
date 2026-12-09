"""The credential provider of the crate's release gives the token of crates.io only to a publish request of Cargo that
names the attested crate: its name, its version and the SHA-256 of its file. The requests are those of Cargo 1.100."""
import hashlib
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
SCRIPT = PYTHON / 'scripts' / 'crate_token.py'
_spec = importlib.util.spec_from_file_location('crate_token', SCRIPT)
crate_token = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(crate_token)

TOKEN = 'the-token-of-the-registry'
ENVIRONMENT = {'CRATES_IO_TOKEN': TOKEN}
CRATE = b'the bytes of the attested crate'
REGISTRY = {'index-url': 'sparse+https://index.crates.io/', 'name': 'crates-io'}


@pytest.fixture
def attested(tmp_path) -> Path:
    path = tmp_path / 'lima-2.1.0.crate'
    path.write_bytes(CRATE)
    return path


def publish(attested: Path, **changed) -> dict:
    """What Cargo asks before it uploads the attested crate, with the provider's three configured arguments."""
    request = {'v': 1, 'registry': REGISTRY, 'kind': 'get', 'operation': 'publish', 'name': 'lima', 'vers': '2.1.0',
               'cksum': hashlib.sha256(CRATE).hexdigest(), 'args': ['lima', '2.1.0', str(attested)]}
    return {key: value for key, value in {**request, **changed}.items() if value is not None}


def refused(answer: dict) -> str:
    """The reason of a refusal, which holds no token."""
    assert set(answer) == {'Err'} and TOKEN not in json.dumps(answer), answer
    assert answer['Err']['kind'] == 'other' and answer['Err']['caused-by'] == []
    return answer['Err']['message']


def test_a_publish_request_for_the_attested_crate_gets_the_token_for_that_request_alone(attested):
    assert crate_token.answer(publish(attested), ENVIRONMENT) == {
        'Ok': {'kind': 'get', 'token': TOKEN, 'cache': 'never', 'operation_independent': False}}


def test_a_crate_of_other_bytes_gets_no_token(attested):
    other = hashlib.sha256(CRATE + b'\n').hexdigest()
    assert refused(crate_token.answer(publish(attested, cksum=other), ENVIRONMENT)) == (
        f'Cargo is about to upload lima 2.1.0 with the SHA-256 {other}, but the attested crate is lima 2.1.0 with '
        f'the SHA-256 {hashlib.sha256(CRATE).hexdigest()}, so it gets no token')
    # The file is read anew for every request, so what counts is what it holds then.
    attested.write_bytes(CRATE + b'\n')
    assert 'so it gets no token' in refused(crate_token.answer(publish(attested), ENVIRONMENT))
    assert set(crate_token.answer(publish(attested, cksum=other), ENVIRONMENT)) == {'Ok'}


@pytest.mark.parametrize('changed', [
    {'name': 'lima-other'},
    {'vers': '2.1.1'},
    {'vers': '2.1.0-rc.1'},
    {'cksum': hashlib.sha256(CRATE).hexdigest().upper()},
    {'name': None},
    {'vers': None},
    {'cksum': None},
    {'name': ['lima']},
])
def test_another_name_version_or_digest_than_the_attested_one_gets_no_token(attested, changed):
    assert 'so it gets no token' in refused(crate_token.answer(publish(attested, **changed), ENVIRONMENT))


def test_the_arguments_and_not_the_file_name_say_which_crate_was_attested(attested):
    for arguments in (['lima-other', '2.1.0', str(attested)], ['lima', '2.1.1', str(attested)]):
        message = refused(crate_token.answer(publish(attested, args=arguments), ENVIRONMENT))
        assert f'but the attested crate is {arguments[0]} {arguments[1]} with' in message


def test_a_request_for_reading_gets_a_placeholder_and_never_the_token(attested):
    # Cargo asks this first, before it has packaged anything.
    request = publish(attested, operation='read', name=None, vers=None, cksum=None)
    assert sorted(request) == ['args', 'kind', 'operation', 'registry', 'v']
    answer = crate_token.answer(request, ENVIRONMENT)
    assert answer == {'Ok': {'kind': 'get', 'token': 'no-token-for-reading', 'cache': 'never',
                             'operation_independent': False}}
    assert crate_token.answer(request, {}) == answer


@pytest.mark.parametrize(('kind', 'operation'), [
    ('get', 'yank'), ('get', 'unyank'), ('get', 'owners'), ('get', 'search'), ('get', None), ('get', ['publish']),
    ('login', None), ('logout', None), ('login', 'publish'), (None, 'publish'), ('unknown', 'publish'),
])
def test_any_other_request_gets_no_token(attested, kind, operation):
    request = publish(attested, kind=kind, operation=operation)
    assert refused(crate_token.answer(request, ENVIRONMENT)) == (
        f'this provider gives a token only to publish lima 2.1.0, and Cargo asks for the kind {kind!r} and the '
        f'operation {operation!r}')


@pytest.mark.parametrize('request_', [
    None, [], 'publish', {},
    {'v': 2, 'kind': 'get', 'operation': 'publish'},
    {'v': True, 'kind': 'get', 'operation': 'publish'},
    {'v': 1.0, 'kind': 'get', 'operation': 'publish'},
    {'v': '1', 'kind': 'get', 'operation': 'publish'},
])
def test_a_request_of_another_protocol_gets_no_token(request_):
    assert refused(crate_token.answer(request_, ENVIRONMENT)) == (
        'expected a request of version 1 of the credential-provider protocol')


@pytest.mark.parametrize('arguments', [
    None, [], ['lima', '2.1.0'], ['lima', '2.1.0', 'a.crate', 'more'], ['lima', '2.1.0', 7], 'lima 2.1.0 a.crate',
])
def test_a_provider_configured_without_its_three_arguments_gives_no_token(attested, arguments):
    for operation in ('read', 'publish'):
        request = publish(attested, operation=operation, args=arguments)
        assert refused(crate_token.answer(request, ENVIRONMENT)) == (
            'expected the name, the version and the path of the attested crate as the three arguments of the '
            'credential provider')


def test_a_missing_attested_crate_or_a_missing_token_is_a_refusal(tmp_path, attested):
    missing = tmp_path / 'lima-9.9.9.crate'
    message = refused(crate_token.answer(publish(attested, args=['lima', '2.1.0', str(missing)]), ENVIRONMENT))
    assert message.startswith(f'cannot read the attested crate {missing}: ')
    for environment in ({}, {'CRATES_IO_TOKEN': ''}, {'CARGO_REGISTRY_TOKEN': TOKEN}):
        assert refused(crate_token.answer(publish(attested), environment)) == (
            'the environment variable CRATES_IO_TOKEN holds no token')


def run(arguments: list[str], lines: list[str], environment: dict[str, str]) -> subprocess.CompletedProcess:
    command = [sys.executable, '-I', str(SCRIPT), *arguments]
    return subprocess.run(command, input=''.join(line + '\n' for line in lines), capture_output=True, text=True,
                          timeout=120, env=environment)


def test_the_program_speaks_cargos_protocol_a_json_line_each_way(attested):
    """Cargo runs the provider once for reading and once for publishing; here one run answers both and a line that
    is no JSON."""
    reading = publish(attested, operation='read', name=None, vers=None, cksum=None)
    done = run(['--cargo-plugin'], [json.dumps(reading), json.dumps(publish(attested)), 'no JSON'], ENVIRONMENT)
    assert (done.returncode, done.stderr) == (0, '')
    hello, read, published, other = (json.loads(line) for line in done.stdout.splitlines())
    assert hello == {'v': [1]}
    assert read['Ok']['token'] == 'no-token-for-reading'
    assert published['Ok']['token'] == TOKEN
    assert refused(other) == 'expected a request of version 1 of the credential-provider protocol'


def test_the_program_runs_only_as_cargos_credential_provider(attested):
    for arguments in ([], ['lima', '2.1.0', str(attested)], ['--cargo-plugin', 'lima']):
        done = run(arguments, [json.dumps(publish(attested))], ENVIRONMENT)
        assert (done.returncode, done.stdout) == (2, '')
        assert done.stderr.startswith('Usage: Cargo runs this file as a credential provider')
