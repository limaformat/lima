"""The Python binding's choices where §2 leaves them to the binding: signatures, call errors, results and
diagnostics."""
import ast
import inspect
import pickle
import re
import sys
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path

import pytest

from limaformat import Diagnostic, LimaError, chars, parse, parse_core


def test_options_are_keyword_only_with_the_specified_defaults():
    parameters = inspect.signature(parse).parameters
    assert [(name, p.kind, repr(p.default)) for name, p in list(parameters.items())[1:]] == [
        ('mode', inspect.Parameter.KEYWORD_ONLY, "'references'"),
        ('partials', inspect.Parameter.KEYWORD_ONLY, '<omitted>'),
        ('strict', inspect.Parameter.KEYWORD_ONLY, 'True'),
        ('on_warning', inspect.Parameter.KEYWORD_ONLY, 'None'),
    ]
    core = inspect.signature(parse_core).parameters
    assert [(name, p.kind, p.default) for name, p in list(core.items())[1:]] == [
        ('strict', inspect.Parameter.KEYWORD_ONLY, True),
        ('on_warning', inspect.Parameter.KEYWORD_ONLY, None),
    ]


@pytest.mark.parametrize('call', [
    lambda: parse('a: 1', {}),
    lambda: parse('a: 1', Strict=False),
    lambda: parse_core('a: 1', mode='core'),
    lambda: parse_core('a: 1', partials={}),
    lambda: parse_core('a: 1', partials=None),
    lambda: parse(None),
    lambda: parse(1),
    lambda: parse(bytearray(b'a: 1')),
    lambda: parse_core(memoryview(b'a: 1')),
    lambda: parse('a: 1', strict=None),
    lambda: parse('a: 1', strict=1),
    lambda: parse_core('a: 1', strict='yes'),
    lambda: parse('a: 1', on_warning=True),
    lambda: parse('a: 1', mode=None),
    lambda: parse('a: 1', partials=[]),
    lambda: parse('a: 1', partials=OrderedDict()),
    lambda: parse('a: 1', partials=None),
    lambda: parse('a: 1', mode='core', partials=None),
])
def test_a_wrong_argument_type_is_a_type_error(call):
    with pytest.raises(TypeError) as raised:
        call()
    assert not isinstance(raised.value, LimaError)


@pytest.mark.parametrize('call', [
    lambda: parse('a: 1', mode='invalid'),
    lambda: parse('a: 1', mode='Core'),
    lambda: parse('a: 1', mode='core', partials={}),
])
def test_a_wrong_argument_value_is_a_value_error(call):
    with pytest.raises(ValueError) as raised:
        call()
    assert not isinstance(raised.value, LimaError)


def test_the_call_is_checked_before_partials_and_the_document():
    with pytest.raises(TypeError):
        parse('junk', partials={'bad.name': 1}, strict='yes')
    with pytest.raises(ValueError):
        parse('junk', mode='core', partials={'bad.name': 1})


def test_an_omitted_option_takes_its_default_and_no_callback_is_none():
    assert parse('x: ${y}\ny: 1', on_warning=None) == {'x': 1, 'y': 1}
    assert parse('x: ${y}', mode='core') == {'x': '${y}'}
    with pytest.raises(LimaError) as raised:
        parse('junk')
    assert raised.value.code == 'UNRECOGNIZED_LINE'


def test_results_use_python_values_with_integers_and_floats_apart():
    result = parse('i: 1\nf: 1.0\nb: true\nn: null\ns: text\nl: [1, 2.5]\nm: {a: x}\nd: 2024-03-01T10:00:00+01:00')
    assert result == {'i': 1, 'f': 1.0, 'b': True, 'n': None, 's': 'text', 'l': [1, 2.5], 'm': {'a': 'x'},
                      'd': datetime(2024, 3, 1, 9, tzinfo=timezone.utc)}
    assert type(result['i']) is int and type(result['f']) is float and type(result['l'][0]) is int
    assert result['d'].tzinfo is timezone.utc and result['d'].microsecond == 0
    assert type(result) is dict and type(result['m']) is dict and type(result['l']) is list


def test_core_keeps_reference_spellings_as_text():
    assert parse_core('a: 1\nb: ${a} $(p) $$') == {'a': 1, 'b': '${a} $(p) $$'}


def test_block_key_search_stops_before_colons_in_comments():
    source = 'items:\n  - field: value\n  - text # other: value'
    assert parse_core(source) == {'items': [{'field': 'value'}, 'text']}


def test_inline_values_keep_literal_hashes_and_strip_comments():
    source = 'plain: item#part # comment\nquoted: "# inside" # comment\nflow: [one, two]'
    assert parse_core(source) == {'plain': 'item#part', 'quoted': '# inside', 'flow': ['one', 'two']}


def test_a_comment_right_after_the_separator_leaves_the_value_empty():
    assert parse_core('a: # note') == {'a': None}


def test_wide_whitespace_before_a_hash_in_a_key_is_reported():
    with pytest.raises(LimaError, match='U\\+00A0 in structural whitespace'):
        parse_core('a\u00a0#b: 1')


def test_lima_error_is_a_value_error_with_the_diagnostic_fields():
    with pytest.raises(LimaError) as raised:
        parse('a: ${missing}')
    error = raised.value
    assert isinstance(error, ValueError)
    assert (error.code, error.line, error.column, error.token, error.key, error.partial, error.path) == (
        'UNRESOLVED_REFERENCE', 1, 4, '${missing}', None, None, None)
    assert error.message == str(error) and 'at line 1' in error.message and '${missing}' in error.message
    assert error.diagnostic == Diagnostic('UNRESOLVED_REFERENCE', error.message, line=1, column=4, token='${missing}')


def test_lima_error_survives_pickling_for_worker_processes():
    with pytest.raises(LimaError) as raised:
        parse('a: 1\na: 2')
    copy = pickle.loads(pickle.dumps(raised.value))
    assert type(copy) is LimaError and copy.diagnostic == raised.value.diagnostic
    assert (copy.code, copy.line, copy.key, str(copy)) == ('DUPLICATE_KEY', 2, 'a', str(raised.value))


def test_warnings_reach_the_callback_in_order_as_diagnostics():
    warnings = []
    result = parse('a: 1\na: 2\nb: 2024-03-01T09:00\nc: ${', strict=False, on_warning=warnings.append)
    assert result == {'a': 2, 'b': '2024-03-01T09:00', 'c': '${'}
    assert all(type(w) is Diagnostic for w in warnings)
    assert [(w.code, w.line, w.column, w.token, w.key) for w in warnings] == [
        ('DUPLICATE_KEY', 2, None, None, 'a'),
        ('INVALID_DATE', 3, None, None, None),
        ('INVALID_REFERENCE_SYNTAX', 4, 4, '${', None),
    ]


def test_the_three_yaml_forms_read_as_yaml_reads_them_and_each_warns():
    warnings = []
    source = 'note: >-\n  one\n  two\n\n   three\nat: 2024-01-01 10:00:00.5 +0100\ntags: [a, k: "x, y"]\nr: ${gone}'
    result = parse(source, strict=False, on_warning=warnings.append)
    assert result == {'note': 'one two\n\n three', 'at': datetime(2024, 1, 1, 9, tzinfo=timezone.utc),
                      'tags': ['a', {'k': 'x, y'}], 'r': '${gone}'}
    assert [(w.code, w.line, w.column, w.token) for w in warnings] == [
        ('UNSUPPORTED_YAML', 1, None, None),
        ('INVALID_DATE', 6, None, None),
        ('INVALID_FLOW_SYNTAX', 7, None, None),
        ('UNRESOLVED_REFERENCE', 8, 4, '${gone}'),
    ]
    assert "Lima's spelling is 2024-01-01T10:00:00+01:00" in warnings[1].message
    assert 'fraction is dropped' in warnings[1].message
    with pytest.raises(LimaError) as raised:
        parse('at: 2024-01-01 10:00:00 +0100')
    assert raised.value.code == 'INVALID_DATE' and "Lima's spelling is 2024-01-01T10:00:00+01:00" in str(raised.value)


def test_a_folded_body_is_read_as_yaml_reads_it():
    read = lambda source: parse(source, strict=False)['x']  # noqa: E731
    # Clip keeps the break that ends the last content line and supplies none at the end of input.
    assert [read('x: >\n  a'), read('x: >\n  a\n'), read('x: >-\n  a\n')] == ['a', 'a\n', 'a']
    assert parse('n: 2\nx: >\n  ${n}', strict=False) == {'n': 2, 'x': 2}
    # Only a line of spaces is empty: a tab is text, and the two spaces before it fix the indentation.
    assert [read('x: >-\n  \t\n    a\n'), read('x: >-\n  \t\n')] == ['\t\n  a', '\t']
    assert read('x: >\n  ' + 'a' * 16384) == 'a' * 16384
    with pytest.raises(LimaError) as raised:
        read('x: >\n  ' + 'a' * 16384 + '\n')
    assert (raised.value.code, raised.value.line) == ('RESOURCE_LIMIT', 1)


def test_a_folded_body_that_yaml_rejects_leaves_the_header_as_a_string():
    # A leading empty line with more spaces than the first content line: the YAML test suite rejects the body (5LLU),
    # also where that line starts with a hash (S98Z). Each deeper line is skipped with its own warning.
    def read(source):
        warnings = []
        return parse_core(source, strict=False, on_warning=warnings.append), [(w.code, w.line) for w in warnings]

    assert read('x: >\n   \n  # tail\nnext: field\n') == ({'x': '>', 'next': 'field'}, [('UNSUPPORTED_YAML', 1)])
    assert read('x: >\n  \n  # tail\nnext: field\n') == ({'x': '\n# tail\n', 'next': 'field'}, [('UNSUPPORTED_YAML', 1)])
    assert read('x: >-\n    \n  a\n  b') == (
        {'x': '>-'}, [('UNSUPPORTED_YAML', 1), ('INVALID_INDENTATION', 3), ('INVALID_INDENTATION', 4)])
    # No string is built from a rejected body, so a long line in it meets no string bound.
    assert read('x: >\n   \n  ' + 'a' * 16385) == ({'x': '>'}, [('UNSUPPORTED_YAML', 1), ('INVALID_INDENTATION', 3)])
    with pytest.raises(LimaError) as raised:
        parse_core('x: >\n   \n  a')
    assert (raised.value.code, raised.value.line) == ('UNSUPPORTED_YAML', 1)


def test_body_diagnostics_precede_the_string_bound():
    source = 'x: |-\n  ' + 'a' * 16385 + '\n\t\n'
    with pytest.raises(LimaError) as raised:
        parse_core(source)
    assert (raised.value.code, raised.value.line) == ('INVALID_INDENTATION', 3)
    warnings = []
    with pytest.raises(LimaError) as raised:
        parse_core(source, strict=False, on_warning=warnings.append)
    assert (raised.value.code, raised.value.line) == ('RESOURCE_LIMIT', 1)
    assert [(w.code, w.line) for w in warnings] == [('INVALID_INDENTATION', 3)]


def test_a_pair_needs_the_separator_and_keeps_limas_conversion():
    warnings = []
    result = parse_core('x: [a:, "q":1, b: True, c: 007, 0x10: 1]', strict=False, on_warning=warnings.append)
    assert result == {'x': ['a:', '"q":1', {'b': True}, {'c': '007'}, {'0x10': 1}]}
    assert result['x'][2]['b'] is True
    assert [w.code for w in warnings] == [
        'INVALID_FLOW_SYNTAX', 'INVALID_QUOTE', 'INVALID_FLOW_SYNTAX', 'UNSUPPORTED_YAML', 'INVALID_FLOW_SYNTAX',
        'UNSUPPORTED_YAML', 'INVALID_FLOW_SYNTAX', 'UNSUPPORTED_YAML']


def test_a_loose_date_time_out_of_range_says_so():
    warnings = []
    assert parse('at: 2024-02-30 10:00:00.2 +0100', strict=False, on_warning=warnings.append) == {
        'at': '2024-02-30 10:00:00.2 +0100'}
    assert warnings[0].message.endswith(
        'A component of the date, time or offset is out of range. Correct it, or quote the value')
    parse('at: 2024-01-01 10:00', strict=False, on_warning=warnings.append)
    assert 'Add seconds' in warnings[1].message


def test_the_callback_receives_the_diagnostic_alone():
    received = []

    def callback(*arguments, **named):
        received.append((len(arguments), named, arguments[0].code))

    assert parse('junk\nx: ${y}\ny: 1\nz: ${gone} ${', strict=False, on_warning=callback) == {
        'x': 1, 'y': 1, 'z': '${gone} ${'}
    assert received == [
        (1, {}, 'UNRECOGNIZED_LINE'), (1, {}, 'INVALID_REFERENCE_SYNTAX'), (1, {}, 'UNRESOLVED_REFERENCE')]


def test_an_exception_in_the_callback_propagates():
    def stop(diagnostic):
        raise RuntimeError(diagnostic.code)

    with pytest.raises(RuntimeError, match='DUPLICATE_KEY'):
        parse('a: 1\na: 2', strict=False, on_warning=stop)


def test_without_a_callback_warnings_go_nowhere(capsys):
    assert parse('a: 1\na: 2', strict=False) == {'a': 2}
    assert capsys.readouterr() == ('', '')


def test_bytes_are_strict_utf8_and_read_like_text():
    text = 'title: Zoë\r\nlist:\r\n  - 樹\n'
    assert parse(text.encode()) == parse(text) == {'title': 'Zoë', 'list': ['樹']}
    # A byte order mark stays U+FEFF: wide whitespace before the first key, reported and kept in its spelling.
    with pytest.raises(LimaError) as raised:
        parse('\ufeffa: 1'.encode())
    assert (raised.value.code, raised.value.line) == ('UNSUPPORTED_YAML', 1)
    assert parse('\ufeffa: 1'.encode(), strict=False) == {'\ufeffa': 1}


@pytest.mark.parametrize('source, line', [
    (b'a: \xff', 1),
    (b'a: 1\r\nb: 2\rc: \xc3', 3),
    (b'a: 1\n\nb: \xed\xa0\x80', 3),
    (b'a: \xc0\xaf', 1),
    (b'a: 1\r\r\n\xf4\x90\x80\x80', 3),
    ('a: 1\r\n\rb: \ud800', 3),
    ('a: \udfff', 1),
])
def test_ill_formed_input_is_reported_at_its_physical_line(source, line):
    with pytest.raises(LimaError) as raised:
        parse_core(source)
    assert (raised.value.code, raised.value.line) == ('INVALID_DOCUMENT', line)


@pytest.mark.parametrize('digits', [17, 4301, 16000])
def test_a_long_integer_is_out_of_range_as_a_value_and_needs_quotes_as_a_key(digits):
    with pytest.raises(LimaError) as raised:
        parse_core('k: ' + '9' * digits)
    assert (raised.value.code, raised.value.line) == ('INVALID_NUMBER', 1)
    warnings = []
    assert parse_core('k: -' + '9' * digits, strict=False, on_warning=warnings.append) == {'k': '-' + '9' * digits}
    assert [(w.code, w.line) for w in warnings] == [('INVALID_NUMBER', 1)]
    with pytest.raises(LimaError) as raised:
        parse_core('9' * digits + ': v')
    assert (raised.value.code, raised.value.line) == ('UNSUPPORTED_YAML', 1)


def test_oversized_input_is_validated_to_its_end_before_the_byte_limit():
    # Ill-formed input beyond the first 65,536 bytes, after a character split across that boundary.
    head = b'a: ' + b'x' * 65531 + '\u20ac'.encode() + b'\r\n' * 3
    tails = [(b'b: \xff', 'INVALID_DOCUMENT', 4), (b'b: \xe2\x82', 'INVALID_DOCUMENT', 4),
             (b'b: 1', 'RESOURCE_LIMIT', 1), (b'b: ' + b'\xed\xa0\x80' * 10 ** 5, 'INVALID_DOCUMENT', 4)]
    for tail, code, line in tails:
        with pytest.raises(LimaError) as raised:
            parse_core(head + tail)
        assert (raised.value.code, raised.value.line) == (code, line)
    with pytest.raises(LimaError) as raised:
        parse_core('a: 1\n' * 20000 + 'b: \ud800')
    assert (raised.value.code, raised.value.line) == ('INVALID_DOCUMENT', 20001)


def test_partials_are_validated_before_the_document():
    with pytest.raises(LimaError) as raised:
        parse(b'\xff', partials={'bad.name': 1})
    assert (raised.value.code, raised.value.partial) == ('INVALID_PARTIAL', 'bad.name')


def test_the_byte_limit_counts_utf8_bytes_of_text_and_bytes():
    fits = 'k: ' + 'é' * 16383 + '\n' + 'x' * (65536 - 3 - 2 * 16383 - 1 - 3) + ': 1'
    assert len(fits.encode()) == 65536
    with pytest.raises(LimaError) as raised:
        parse_core(fits)
    assert raised.value.code == 'RESOURCE_LIMIT' and 'key length' in raised.value.message
    for source in (fits + ' ', (fits + ' ').encode()):
        with pytest.raises(LimaError) as raised:
            parse_core(source)
        assert (raised.value.code, raised.value.line) == ('RESOURCE_LIMIT', 1)
        assert 'document bytes' in raised.value.message


class Claims(str):
    """Text that claims to be ASCII and spells itself as one byte a character."""

    def isascii(self):
        return True

    def encode(self, *args):
        return b'x' * len(self)


class Spells(bytes):
    """Bytes that decode to other text."""

    def decode(self, *args):
        return 'k: other'

    def isascii(self):
        return True


@pytest.mark.parametrize('call', [parse, parse_core])
def test_a_subclass_of_str_or_bytes_is_read_as_its_characters_or_bytes(call):
    # Only the document's bytes are over the limit: a comment has no length of its own.
    over = 'k: x\n# ' + 'é' * 32766
    assert len(over) <= 65536 < len(over.encode())
    for source in (over, Claims(over), over.encode(), Spells(over.encode())):
        with pytest.raises(LimaError) as raised:
            call(source)
        assert (raised.value.code, raised.value.line) == ('RESOURCE_LIMIT', 1)
    assert call(Claims('k: x')) == call(Spells(b'k: x')) == {'k': 'x'}


def deepest_documents():
    """The deepest nesting the byte limit allows, as mapping levels and as object items in compact sequences."""
    def fill(first, line_at):
        lines, size, i = list(first), sum(len(line) + 1 for line in first), 0
        while size + len(line_at(i)) + 1 <= 65536:
            lines.append(line_at(i))
            size += len(line_at(i)) + 1
            i += 1
        return '\n'.join(lines)

    return [fill([], lambda i: ' ' * i + 'k:'), fill(['k:'], lambda i: ' ' * (2 * i) + '- k:')]


def at_caller_depth(call):
    """The outcome of call with 900 frames of its caller below it at the default recursion limit, which stays."""
    def nested(depth):
        if depth:
            return nested(depth - 1)
        try:
            return call()
        except LimaError as error:
            return error

    limit = sys.getrecursionlimit()
    try:
        sys.setrecursionlimit(1000)
        outcome = nested(900)
        assert sys.getrecursionlimit() == 1000
    finally:
        sys.setrecursionlimit(limit)
    return outcome


@pytest.mark.parametrize('document', deepest_documents())
def test_the_deepest_document_reads_to_its_depth_error_without_touching_the_recursion_limit(document):
    error = at_caller_depth(lambda: parse_core(document))
    assert (error.code, error.line) == ('RESOURCE_LIMIT', 1) and 'container depth' in error.message


def chained_mappings(leaves):
    """Top-level mappings a0, a1, … with 15 nested levels each, the deepest holding the next of leaves."""
    lines = []
    for i, leaf in enumerate(leaves):
        lines += [f'a{i}:'] + [' ' * level + 'm:' for level in range(1, 16)] + [' ' * 16 + f'k: {leaf}']
    return '\n'.join(lines)


def deepest(value):
    while isinstance(value, dict):
        value = value['m'] if 'm' in value else value['k']
    return value


def test_references_resolve_across_deep_values_without_touching_the_recursion_limit():
    # Each mapping refers to the next one from its deepest level, and the last reference is unresolved.
    unresolved = chained_mappings(['${a1}', '${a2}', '${missing}'])
    result = at_caller_depth(lambda: parse(unresolved, strict=False))
    assert [deepest(result[f'a{i}']) for i in range(3)] == ['${a1}', '${a2}', '${missing}']
    # Resolved, eight such references nest the mappings far beyond the depth limit before it is checked.
    resolved = chained_mappings([f'${{a{i + 1}}}' for i in range(8)] + ['end'])
    error = at_caller_depth(lambda: parse(resolved))
    assert (error.code, error.line, error.token) == ('RESOURCE_LIMIT', 17, '${a1}')


def test_the_comment_scan_reads_the_whitespace_after_a_closer_once(monkeypatch):
    # §4.1 step 3. Each hash after a matched closer asks whether only whitespace follows that closer. Reading that run
    # again for every hash would be quadratic in a valid document; the first hash settles it.
    advances = 0
    skip_space = chars.skip_space

    def counted(text, start, end):
        nonlocal advances
        result = skip_space(text, start, end)
        advances += result - start
        return result

    monkeypatch.setattr(chars, 'skip_space', counted)
    for n in (512, 2048):
        advances = 0
        value = 'a{}' + ' ' * n + 'x' + '#' * n
        assert parse_core(f'k: [{value}]') == {'k': [value]}
        assert advances <= n


README_EXAMPLES = re.findall(r'```python\n(.*?)```',
                             (Path(__file__).resolve().parents[1] / 'README.md').read_text(encoding='utf-8'), re.S)


def test_the_readme_has_its_examples():
    assert len(README_EXAMPLES) == 5


@pytest.mark.parametrize('block', README_EXAMPLES)
def test_the_readme_examples_run(block, tmp_path, monkeypatch):
    if 'import frontmatter' in block:
        pytest.importorskip('frontmatter', reason='python-frontmatter is not installed')
    # An example that reads a file says in a comment what the file holds.
    for name, text in re.findall(r"^# (\S+) holds ('.*')\.$", block, re.M):
        (tmp_path / name).write_bytes(ast.literal_eval(text).encode('utf-8'))
    monkeypatch.chdir(tmp_path)
    exec(compile(block, 'README.md', 'exec'), {})
