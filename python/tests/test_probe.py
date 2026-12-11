"""The probe reports only the public call's own exception as a Lima error or a call error. Anything that goes wrong
while it encodes the outcome, such as a diagnostic field of the wrong type, fails the probe, as does a split result
that the wire would show as a correct one."""
import dataclasses
import json
import types

import pytest

import probe
from limaformat import Diagnostic, FrontMatterMalformed, LimaError, parse

STRING = {'type': 'string', 'value': ''}


def request(**options):
    entries = [[{'type': 'string', 'value': name}, value] for name, value in options.items()]
    return {'id': 'x', 'entry': 'parse', 'text': STRING, 'options': {'type': 'mapping', 'value': entries},
            'strict': True}


def test_a_warning_the_probe_cannot_encode_fails_the_probe(monkeypatch):
    def warns_then_returns(text, **keywords):
        keywords['on_warning'](Diagnostic('UNSUPPORTED_YAML', 7, line=1))
        return {}

    monkeypatch.setattr(probe, 'parse', warns_then_returns)
    response = probe.answer(request(mode={'type': 'float', 'value': 42}))
    assert set(response) == {'id', 'exception'} and "message is int" in response['exception']


@pytest.mark.parametrize('field', [{'line': '1'}, {'column': 1.0}, {'token': 1}])
def test_a_lima_error_field_of_the_wrong_type_fails_the_probe(monkeypatch, field):
    def raises(text, **keywords):
        raise LimaError(Diagnostic('INVALID_FLOW_SYNTAX', 'unclosed flow at line 1', **{'line': 1, **field}))

    monkeypatch.setattr(probe, 'parse', raises)
    assert set(probe.answer(request())) == {'id', 'exception'}


def test_a_call_error_with_a_lima_field_fails_the_probe(monkeypatch):
    def coded(text, **keywords):
        try:
            return parse(text, **keywords)
        except TypeError as error:
            error.code = 'INVALID_PARTIAL'
            raise

    unknown = request(extra={'type': 'float', 'value': 1})
    assert set(probe.answer(unknown)) == {'id', 'callError', 'warnings'}
    monkeypatch.setattr(probe, 'parse', coded)
    assert set(probe.answer(unknown)) == {'id', 'exception'}


def test_a_type_error_from_inside_the_call_is_no_call_error(monkeypatch):
    def broken(text, **keywords):
        raise TypeError('an internal fault')

    monkeypatch.setattr(probe, 'parse', broken)
    assert set(probe.answer(request())) == {'id', 'exception'}


def split_request(text):
    return {'id': 'x', 'entry': 'splitFrontMatter', 'text': {'type': 'string', 'value': text}}


def at(line, column):
    return {'line': {'type': 'int', 'value': str(line)}, 'column': {'type': 'int', 'value': str(column)}}


def test_a_split_answers_with_positions_from_the_offsets_in_code_points():
    text = '\ufeff---\r\nkey: [\U0001f600, 1.10]\r\n---\r\nbody --- '
    assert probe.answer(split_request(text)) == {'id': 'x', 'split': {
        'kind': STRING | {'value': 'present'}, 'document': STRING | {'value': 'key: [\U0001f600, 1.10]\r\n'},
        'body': STRING | {'value': 'body --- '}, 'documentStart': at(2, 1), 'documentEnd': at(3, 1),
        'bodyStart': at(4, 1)}}
    assert probe.answer(split_request('---\na\n--- \t')) == {'id': 'x', 'split': {
        'kind': STRING | {'value': 'present'}, 'document': STRING | {'value': 'a\n'}, 'body': STRING,
        'documentStart': at(2, 1), 'documentEnd': at(3, 1), 'bodyStart': at(3, 6)}}
    assert probe.answer(split_request('\ufeff---\n')) == {'id': 'x', 'split': {
        'kind': STRING | {'value': 'malformed'},
        'finding': {'id': STRING | {'value': 'frontmatter/unclosed'}, **at(1, 2)}}}


class Text(str):
    """Text that the wire would write as the same string, and that is no str of the binding."""


@dataclasses.dataclass(frozen=True)
class NoneWithOffsets:
    body: str
    document_start: int = 0
    document_end: int = 0
    body_start: int = 0
    kind: str = 'none'


@dataclasses.dataclass(frozen=True)
class FindingWithoutHint:
    id: str
    line: int
    column: int


def with_attribute(result):
    object.__setattr__(result, 'extra', 0)
    return result


@dataclasses.dataclass(frozen=True)
class MalformedWithBodySlot(FrontMatterMalformed):
    """The binding's malformed result with a body stored in a slot beside its fields."""

    __slots__ = ('body',)


def with_body_slot(result):
    slotted = MalformedWithBodySlot(result.finding)
    object.__setattr__(slotted, 'body', '')
    return slotted


@dataclasses.dataclass(frozen=True)
class MalformedHidingABody(FrontMatterMalformed):
    """A subclass of the binding's malformed result with a body field, which its dir() leaves out."""

    body: str = ''

    def __dir__(self):
        return ['finding', 'kind']


PRESENT = '---\r\na: 1\r\n---\r\nbody'
FAULTY_SPLITS = {
    'offset beyond the input': (PRESENT, lambda r: dataclasses.replace(r, body_start=len(PRESENT) + 1)),
    'negative offset': (PRESENT, lambda r: dataclasses.replace(r, document_start=-1)),
    'offset between a CR and its LF': (PRESENT, lambda r: dataclasses.replace(r, document_end=r.document_end - 1)),
    'offset as text': (PRESENT, lambda r: dataclasses.replace(r, document_end=str(r.document_end))),
    'offset as a float': (PRESENT, lambda r: dataclasses.replace(r, body_start=float(r.body_start))),
    'offset as a bool': ('---\n---\n', lambda r: dataclasses.replace(r, body_start=True)),
    'wrong document start line': (PRESENT, lambda r: dataclasses.replace(r, document_start_line=1)),
    'document start line as a float': (PRESENT, lambda r: dataclasses.replace(r, document_start_line=2.0)),
    'document as a str subclass': (PRESENT, lambda r: dataclasses.replace(r, document=Text(r.document))),
    'body as a str subclass': ('# Title', lambda r: dataclasses.replace(r, body=Text(r.body))),
    'an attribute beyond the fields': (PRESENT, with_attribute),
    'none with offsets': ('# Title', lambda r: NoneWithOffsets(r.body)),
    'a dict': ('# Title', lambda r: {'kind': 'none', 'body': r.body}),
    'malformed with a body slot': ('---', with_body_slot),
    'a subclass whose dir() hides a field': ('---', lambda r: MalformedHidingABody(r.finding)),
    'a namespace with the members of its kind': ('# Title', lambda r: types.SimpleNamespace(kind='none', body=r.body)),
    'finding line as text': ('---', lambda r: dataclasses.replace(r, finding=dataclasses.replace(r.finding, line='1'))),
    'finding line as a bool': (
        '---', lambda r: dataclasses.replace(r, finding=dataclasses.replace(r.finding, line=True))),
    'finding column 0': ('---', lambda r: dataclasses.replace(r, finding=dataclasses.replace(r.finding, column=0))),
    'finding id as a str subclass': (
        '---', lambda r: dataclasses.replace(r, finding=dataclasses.replace(r.finding, id=Text(r.finding.id)))),
    'empty hint': ('---', lambda r: dataclasses.replace(r, finding=dataclasses.replace(r.finding, hint=' '))),
    'finding without a hint': ('---', lambda r: dataclasses.replace(r, finding=FindingWithoutHint('x', 1, 1))),
    'finding with an attribute beyond its fields': (
        '---', lambda r: dataclasses.replace(r, finding=with_attribute(dataclasses.replace(r.finding)))),
}


@pytest.mark.parametrize('text, change', FAULTY_SPLITS.values(), ids=FAULTY_SPLITS)
def test_a_split_result_the_wire_would_not_show_as_faulty_fails_the_probe(monkeypatch, text, change):
    assert 'split' in probe.answer(split_request(text))
    split = probe.split_front_matter
    monkeypatch.setattr(probe, 'split_front_matter', lambda text: change(split(text)))
    assert set(probe.answer(split_request(text))) == {'id', 'exception'}


def test_a_malformed_result_with_a_body_property_fails_the_probe(monkeypatch):
    assert 'split' in probe.answer(split_request('---'))
    monkeypatch.setattr(FrontMatterMalformed, 'body', property(lambda result: ''), raising=False)
    assert set(probe.answer(split_request('---'))) == {'id', 'exception'}


def test_a_line_that_names_a_member_twice_fails_the_probe():
    line = json.dumps(split_request('---'))
    assert set(probe.answer_line(line)) == {'id', 'split'}
    twice = line[:-1] + ', "entry": "parse"}'
    nested = line.replace('"type": "string"', '"type": "string", "type": "string"')
    for faulty in (twice, nested):
        assert set(probe.answer_line(faulty)) == {'id', 'exception'}
