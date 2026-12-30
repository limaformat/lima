"""§10: a message names its subject. The corpus runner compares the structured fields of a diagnostic and not its
text, so this binding checks its own messages here."""
import json

import pytest

from limaformat import LimaError, parse, parse_core

DEEP = ''.join(' ' * (2 * level) + 'k:\n' for level in range(17)) + ' ' * 34 + 'k: 1'
LONG_INTEGER = '9' * 121


def quoted(text):
    return json.dumps(text, ensure_ascii=False)


@pytest.mark.parametrize('call, code, subjects', [
    # A document diagnostic names its line, and a date, number or escape its offending spelling.
    (lambda: parse('a: 1\nd: 2024-00-01'), 'INVALID_DATE', ['at line 2', quoted('2024-00-01')]),
    (lambda: parse('d: 2024-01-01 10:00\nx: 1'), 'INVALID_DATE', ['at line 1', quoted('2024-01-01 10:00')]),
    (lambda: parse('n: 18446744073709551616'), 'INVALID_NUMBER', ['at line 1', quoted('18446744073709551616')]),
    (lambda: parse('n: [1, -2e-324]'), 'INVALID_NUMBER', ['at line 1', quoted('-2e-324')]),
    (lambda: parse('a: "ok\\n \\a"'), 'INVALID_ESCAPE', ['at line 1', quoted('\\a')]),
    (lambda: parse('a: 1\n\na: 2'), 'DUPLICATE_KEY', ['at line 3', quoted('a')]),
    (lambda: parse('junk line'), 'UNRECOGNIZED_LINE', ['at line 1', quoted('junk line')]),
    (lambda: parse('a:\n  - x\n  k: 1'), 'INVALID_INDENTATION', ['at line 3', quoted('k: 1')]),
    (lambda: parse('x: [a, [b]'), 'INVALID_FLOW_SYNTAX', ['at line 1', quoted('[a, [b]')]),
    (lambda: parse('x: "open'), 'INVALID_QUOTE', ['at line 1', quoted('"open')]),
    (lambda: parse('x: True'), 'UNSUPPORTED_YAML', ['at line 1', quoted('True')]),
    (lambda: parse('x: a\u00a0'), 'UNSUPPORTED_YAML', ['at line 1', 'U+00A0']),
    # A spelling longer than 120 code points is shown by its first 120 and an ellipsis.
    (lambda: parse('n: ' + LONG_INTEGER), 'INVALID_NUMBER', ['at line 1', quoted(LONG_INTEGER[:120] + '…')]),
    # A reference diagnostic names its token.
    (lambda: parse('a: 1\nb: see ${missing}'), 'UNRESOLVED_REFERENCE', ['at line 2', quoted('${missing}')]),
    (lambda: parse('a: ${'), 'INVALID_REFERENCE_SYNTAX', ['at line 1', '${']),
    (lambda: parse('m: {}\na: see ${m}'), 'INVALID_INTERPOLATION', ['at line 2', quoted('${m}')]),
    (lambda: parse('a: [1]\nl:\n  - ${a}'), 'INVALID_REFERENCE_SHAPE', ['at line 3', quoted('${a}')]),
    # A limit names its quantity and its maximum.
    (lambda: parse_core(DEEP), 'RESOURCE_LIMIT', ['at line 1', 'depth', '16']),
    (lambda: parse_core('#' + 'x' * 65536), 'RESOURCE_LIMIT', ['at line 1', 'bytes', '65536']),
    (lambda: parse_core('\n'.join(f'k{i}: 0' for i in range(129))), 'RESOURCE_LIMIT', ['at line 1', 'entries', '128']),
    (lambda: parse_core('k: 1\nv: ' + 'x' * 16385), 'RESOURCE_LIMIT', ['at line 2', 'string length', '16384']),
    (lambda: parse_core('k' * 129 + ': 1'), 'RESOURCE_LIMIT', ['at line 1', 'key length', '128']),
    (lambda: parse_core('k: |\n  ' + 'x' * 16385), 'RESOURCE_LIMIT',
     ['at line 1', 'block scalar length', '16384', quoted('k: |')]),
    (lambda: parse('x: $(p)$(p)', partials={'p': 'y' * 9000}), 'RESOURCE_LIMIT',
     ['at line 1', '16384', quoted('$(p)')]),
    # A partial diagnostic names the partial, the path or the quantity.
    (lambda: parse('', partials={'p': [0.0] * 4096}), 'INVALID_PARTIAL', ['nodes', '4096']),
    (lambda: parse('', partials={'bad.name': 1}), 'INVALID_PARTIAL', [quoted('bad.name')]),
    (lambda: parse('', partials={'p': {'k': float('nan')}}), 'INVALID_PARTIAL', [quoted('p.k')]),
])
def test_a_message_names_its_subject(call, code, subjects):
    with pytest.raises(LimaError) as raised:
        call()
    assert raised.value.code == code
    for subject in subjects:
        assert subject in str(raised.value), (subject, str(raised.value))


def test_a_warning_carries_the_message_its_error_would():
    for source in ['d: 2024-00-01', 'n: 18446744073709551616', 'a: "\\a"', 'a: 1\na: 2', 'junk line', 'x: True']:
        warnings = []
        parse(source, strict=False, on_warning=warnings.append)
        with pytest.raises(LimaError) as raised:
            parse(source)
        assert warnings[0].message == str(raised.value) and warnings[0].message.strip()


def test_a_quoted_value_over_several_lines_warns_in_its_own_words_and_strict_mode_keeps_its_error():
    """§5.5: only non-strict mode reads the value, so its warning is not the error of strict mode, which reads the
    opening line alone. Both have the code and the line, and each names its cure."""
    source = 'a: "half\n  more"'
    warnings = []
    assert parse(source, strict=False, on_warning=warnings.append) == {'a': 'half more'}
    assert [(w.code, w.line, w.message) for w in warnings] == [(
        'INVALID_QUOTE', 1, 'quoted value over several lines: "\\"half" at line 1. '
        'Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes')]
    with pytest.raises(LimaError) as raised:
        parse(source)
    assert (raised.value.code, raised.value.line) == ('INVALID_QUOTE', 1)
    assert 'unclosed quoted value: "\\"half" at line 1. Close quoted values on the same line' in str(raised.value)


# A malformed key: none that §3 step 4 reads as a plain key candidate. It starts as a number does, with an indicator
# of YAML or with a document marker, it holds a tab or a character that YAML does not print, or it is the merge key.
@pytest.mark.parametrize('source, hint', [
    ('+1_000: x', 'Quote a key containing "+"'),
    ('2 words: x', 'Quote a key containing whitespace'),
    ('1,000: x', 'Quote a key containing ","'),
    ('.v2: x', 'Quote a key containing "."'),
    ('-.v2: x', 'Quote a key containing "."'),
    ('-01:30: x', 'Quote a key starting with "-"'),
    ('+-5: x', 'Quote a key containing "+"'),
    ('---x: x', 'Quote a key starting with "-"'),
    ('1.b: x', 'Write "1:" with "b:" indented below it'),
    ('...: x', 'YAML document marker. Strip surrounding front matter delimiters'),
    ('---: x', 'YAML document marker. Strip surrounding front matter delimiters'),
    ('a🌱\u0001in: x', 'Quote a key containing "🌱"'),
    ('*a+b: 1', 'Quote a key containing "+"'),
    ('-1: 1', 'Quote a key starting with "-"'),
    ('*a: 1', 'Quote a key starting with "*"'),
    ('@bad /key: value', 'Quote a key containing whitespace'),
    ('bad\tkey: value', 'Quote a key containing whitespace'),
    ('--- a: x', 'Quote a key containing whitespace'),
    ('1_0.5: x', 'Write "1_0:" with "5:" indented below it'),
    ('a.b\t: x', 'Write "a:" with "b:" indented below it'),
    ('a.01\t: x', 'Quote a key containing "."'),
    ('a.bad\tkey: x', 'Quote a key containing whitespace'),
    ('<<: x', 'YAML merge keys are unsupported'),
    ('%a/b: x', 'Remove the YAML directive and strip surrounding front matter delimiters'),
    ('a：b\tc: x', 'Use U+003A followed by a space, tab or line end'),
    ('Autor/in', ''),
    ('"a/b"junk: x', ''),
    ('{a: 1}', ''),
    ('{a/b: 1}', ''),
    ('[a: 1]', ''),
    ('{a b: 1}', 'Quote a key containing whitespace'),
])
def test_a_malformed_key_gets_the_applicable_hint(source, hint):
    with pytest.raises(LimaError) as raised:
        parse(source)
    diagnostic = raised.value.diagnostic
    assert (diagnostic.code, diagnostic.line, diagnostic.column, diagnostic.token) == ('UNRECOGNIZED_LINE', 1, None, None)
    message = f'unrecognised line: {quoted(source)} at line 1'
    assert diagnostic.message == (f'{message}. {hint}' if hint else message)
    warnings = []
    parse(source, strict=False, on_warning=warnings.append)
    assert warnings == [diagnostic]


def test_a_dotted_key_gets_the_nested_form_only_where_each_part_fits_the_key_length():
    """§10.1: a part of 129 characters is no key of the nested form, whose line would be a RESOURCE_LIMIT (§7)."""
    def hint_of(source):
        with pytest.raises(LimaError) as raised:
            parse(source)
        return raised.value.diagnostic.message.partition(' at line 1. ')[2]

    fits = 'a' * 128
    nested = hint_of(f'{fits}.b\t: x')
    assert nested.startswith('Write "aaa') and nested.endswith('…" with "b:" indented below it')
    assert hint_of(f'{fits}a.b\t: x') == 'Quote a key containing "."'
    assert hint_of(f'b.{fits}a\t: x') == 'Quote a key containing "."'
    assert hint_of(f'{fits}.b: x').startswith('Quote the key to keep its spelling, or write "aaa')
    assert hint_of(f'{fits}a.b: x') == 'Quote the key to keep its spelling'


QUOTE_KEY = 'Quote the key to keep its spelling'
NESTED = QUOTE_KEY + ', or write "a:" with "b:" indented below it'


@pytest.mark.parametrize('source, detail, hint, value', [
    ('Autor+in: x', 'plain YAML key: "Autor+in"', QUOTE_KEY, {'Autor+in': 'x'}),
    ('Autor🌱/in: x', 'plain YAML key: "Autor🌱/in"', QUOTE_KEY, {'Autor🌱/in': 'x'}),
    ('long name: x', 'plain YAML key: "long name"', QUOTE_KEY, {'long name': 'x'}),
    ('/docs/a/: x', 'plain YAML key: "/docs/a/"', QUOTE_KEY, {'/docs/a/': 'x'}),
    ('-a: 1', 'plain YAML key: "-a"', QUOTE_KEY, {'-a': 1}),
    (':a: 1', 'plain YAML key: ":a"', QUOTE_KEY, {':a': 1}),
    ('a?: /', 'plain YAML key: "a?"', QUOTE_KEY, {'a?': '/'}),
    ('a：b: x', 'plain YAML key: "a：b"', QUOTE_KEY, {'a：b': 'x'}),
    ('a.b: x', 'plain YAML key: "a.b"', NESTED, {'a.b': 'x'}),
    ('a.bad key: x', 'plain YAML key: "a.bad key"', QUOTE_KEY, {'a.bad key': 'x'}),
    # Strict mode refuses the nested form of a component that it reads as a typed scalar, so the hint leaves it out.
    ('a.01: x', 'plain YAML key: "a.01"', QUOTE_KEY, {'a.01': 'x'}),
    ('a.1e3: x', 'plain YAML key: "a.1e3"', QUOTE_KEY, {'a.1e3': 'x'}),
    ('-a1: 1', 'plain YAML key: "-a1"', QUOTE_KEY, {'-a1': 1}),
    ('+version2: 1', 'plain YAML key: "+version2"', QUOTE_KEY, {'+version2': 1}),
    ('m: {a.b: 1}', 'plain YAML key: "a.b"', NESTED, {'m': {'a.b': 1}}),
    ('l:\n  - k: 1\n    bad key: x', 'plain YAML key: "bad key"', QUOTE_KEY, {'l': [{'k': 1, 'bad key': 'x'}]}),
    ('steps:\n  - Step one: mix', 'plain YAML key in sequence item: "Step one"',
     'Quote the key for a mapping, or quote the whole item for a string', {'steps': [{'Step one': 'mix'}]}),
])
def test_a_plain_key_is_read_with_its_hint(source, detail, hint, value):
    """§3 step 4 and §10.1: a plain key candidate is the key of its spelling with a warning, and strict mode refuses
    it with the same diagnostic. The hint is to quote the key, for a dotted key with the nested form beside it, and
    for the first key of a sequence item with the other reading of the line."""
    line = source.count('\n') + 1
    with pytest.raises(LimaError) as raised:
        parse(source)
    diagnostic = raised.value.diagnostic
    assert (diagnostic.code, diagnostic.line, diagnostic.message) == (
        'UNSUPPORTED_YAML', line, f'{detail} at line {line}. {hint}')
    warnings = []
    assert parse(source, strict=False, on_warning=warnings.append) == value
    assert warnings == [diagnostic]


def test_a_call_error_names_the_option():
    with pytest.raises(TypeError, match="'Strict'"):
        parse('a: 1', Strict=False)
    with pytest.raises(TypeError, match="''"):
        parse('a: 1', **{'': 1})
    with pytest.raises(ValueError, match="mode must be 'references' or 'core', not 'x'"):
        parse('a: 1', mode='x')
    with pytest.raises(TypeError, match='strict must be a bool, not str'):
        parse('a: 1', strict='yes')
