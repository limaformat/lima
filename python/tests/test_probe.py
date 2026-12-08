"""The probe reports only the public call's own exception as a Lima error or a call error. Anything that goes wrong
while it encodes the outcome, such as a diagnostic field of the wrong type, fails the probe."""
import pytest

import probe
from limaformat import Diagnostic, LimaError, parse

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
