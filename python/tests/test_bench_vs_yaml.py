"""The YAML comparison benchmark, bench/vs_yaml.py, without PyYAML and without timing: it imports, reads the six
documents that Go and TypeScript read, compares values as its docstring says, and stops at a document that a reader
refuses or reads otherwise than Lima. Stand-in loaders take PyYAML's place."""
import importlib.util
import json
import re
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from limaformat import parse_core

PYTHON = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location('vs_yaml', PYTHON / 'bench' / 'vs_yaml.py')
vs_yaml = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(vs_yaml)

UTC = timezone.utc


def stand_in(**loaders):
    """A stand-in for the PyYAML module, whose load calls the loader it is given with the text."""
    return SimpleNamespace(load=lambda text, Loader: Loader(text), **loaders)


def test_the_documents_are_those_of_the_go_and_typescript_comparisons():
    shared = json.loads((PYTHON.parent / 'go' / 'bench' / 'yaml-documents.json').read_text(encoding='utf-8'))
    documents = vs_yaml.documents()
    assert [name for name, _ in documents] == [document['name'] for document in shared]
    assert len(documents) == 6


def test_lima_reads_with_parse_core_and_pyyaml_with_each_loader():
    found = vs_yaml.readers(stand_in(CSafeLoader=lambda text: f'C {text}', SafeLoader=lambda text: f'Python {text}'))
    assert [reader.implementation for reader in found] == [
        'python-lima-core', 'python-pyyaml-csafeloader', 'python-pyyaml-safeloader']
    assert found[0].read is parse_core
    assert [reader.read('text') for reader in found[1:]] == ['C text', 'Python text']


def test_without_libyaml_csafeloader_is_left_out_and_the_output_says_so(capsys):
    found = vs_yaml.readers(stand_in(SafeLoader=parse_core))
    assert [reader.implementation for reader in found] == ['python-lima-core', 'python-pyyaml-safeloader']
    assert 'yaml.CSafeLoader is missing' in capsys.readouterr().err


def test_without_pyyaml_the_benchmark_stops_at_once_with_one_line(monkeypatch):
    monkeypatch.setitem(sys.modules, 'yaml', None)
    with pytest.raises(SystemExit) as stopped:
        vs_yaml.main([])
    assert re.fullmatch(r'PyYAML is not installed;[^\n]*pip install pyyaml==6\.0\.5', stopped.value.code)


@pytest.mark.parametrize('lima, loaded', [
    ({'a': 1, 'b': [True, None, 'text', 4.5]}, {'b': [True, None, 'text', 4.5], 'a': 1}),
    (datetime(2024, 3, 1, 9, tzinfo=UTC), datetime(2024, 3, 1, 10, tzinfo=timezone(timedelta(hours=1)))),
    (datetime(2024, 3, 1, tzinfo=UTC), date(2024, 3, 1)),
], ids=['order of a mapping', 'the same instant', 'a date for midnight in UTC'])
def test_values_that_agree(lima, loaded):
    assert vs_yaml.difference(lima, loaded) is None


@pytest.mark.parametrize('lima, loaded, path', [
    ({'a': True}, {'a': 1}, '/a'),
    ({'a': 1}, {'a': 1.0}, '/a'),
    ({'a': 'Yes'}, {'a': True}, '/a'),
    ({'a': {'b': [1, 2]}}, {'a': {'b': [1, 3]}}, '/a/b/1'),
    ({'a': [1, 2]}, {'a': [1]}, '/a'),
    ({'a': 1}, {'a': 1, 'b': 2}, ''),
    ({'d': datetime(2024, 3, 1, 9, tzinfo=UTC)}, {'d': date(2024, 3, 1)}, '/d'),
    ({'d': datetime(2024, 3, 1, tzinfo=UTC)}, {'d': datetime(2024, 3, 1)}, '/d'),
], ids=['true is not 1', 'an integer is not a float', 'text is not a boolean', 'nested', 'length of a list',
        'keys of a mapping', 'a date is midnight', 'a naive datetime'])
def test_values_that_differ_name_their_path(lima, loaded, path):
    assert vs_yaml.difference(lima, loaded).startswith(f'{path!r}: Lima ')


def test_the_check_passes_where_every_loader_reads_as_lima():
    vs_yaml.check(vs_yaml.documents(), vs_yaml.readers(stand_in(CSafeLoader=parse_core, SafeLoader=parse_core)))


def test_the_check_names_a_document_that_a_reader_refuses():
    documents = vs_yaml.documents()
    name, refused = documents[3]

    def refuse(text):
        if text == refused:
            raise ValueError('not this one')
        return parse_core(text)

    message = f'{name}: PyYAML (SafeLoader) refuses the document: ValueError: not this one'
    with pytest.raises(SystemExit, match=f'^{re.escape(message)}$'):
        vs_yaml.check(documents, vs_yaml.readers(stand_in(CSafeLoader=parse_core, SafeLoader=refuse)))


def test_the_check_names_a_document_that_a_loader_reads_otherwise():
    documents = vs_yaml.documents()
    name, changed = documents[2]

    def another_title(text):
        value = parse_core(text)
        if text == changed:
            value['title'] = 'Another title'
        return value

    message = f"{name}: Lima and PyYAML (CSafeLoader) read different values at '/title'"
    with pytest.raises(SystemExit, match=f'^{re.escape(message)}: Lima '):
        vs_yaml.check(documents, vs_yaml.readers(stand_in(CSafeLoader=another_title, SafeLoader=parse_core)))
