"""limaformat behind the probe protocol of the corpus runner (corpus/lima-2/protocol.md).

Reads one JSON request per line on standard input and writes one JSON response per line on standard output.
"""
import json
import math
import re
import sys
import traceback
from datetime import datetime, timedelta, timezone, tzinfo
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / 'src'
sys.path.insert(0, str(SOURCE))

from limaformat import (CoreNumber, CoreWriteError, FrontMatterFinding, FrontMatterMalformed,  # noqa: E402
                        FrontMatterNone, FrontMatterPresent, LimaError, parse, parse_core, split_front_matter,
                        stringify_core)

API = SOURCE / 'limaformat' / 'api.py'
UTC = timezone.utc
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)

NO_ACCESSORS = 'Python keyword arguments are values, without accessors or property attributes'
DENSE_LISTS = 'a Python list has no holes, accessors or extra properties'


def shared_partial():
    shared = {'text': '${x}'}
    return {'partials': {'p': [shared, shared]}}


def partial_cycle():
    p = {}
    p['self'] = p
    return {'partials': {'p': p}}


def nested_beyond_wire_depth():
    p = 0
    for _ in range(43):
        p = {'k': p}
    return {'partials': {'p': p}}


def shared_node_budget():
    child = [0.0] * 2047
    return {'partials': {'p': {'a': child, 'b': child}}}


# The corpus's named JavaScript fixtures (corpus/lima-2/README.md) as Python calls: positional arguments and keyword
# arguments, or the reason Python cannot express the call. A JavaScript number is a float, a symbol is a non-str key
# and an undefined option is an omitted keyword.
HOST_OPTIONS = {
    'null': lambda: ((), {}),
    'undefined': lambda: ((), {}),
    '[]': lambda: (([],), {}),
    'new (class Options {})()': lambda: ((object(),), {}),
    '{mode: "core", partials: undefined}': lambda: ((), {'mode': 'core'}),
    '{mode: "references", partials: undefined}': lambda: ((), {'mode': 'references'}),
    '{partials: {p: new Date(-100)}}': lambda: ((), {'partials': {'p': EPOCH - timedelta(milliseconds=100)}}),
    '{partials: {[Symbol()]: 0}}': lambda: ((), {'partials': {object(): 0.0}}),
    '{partials: {p: {[Symbol()]: 0}}}': lambda: ((), {'partials': {'p': {object(): 0.0}}}),
    'partial-cycle': lambda: ((), partial_cycle()),
    'shared-partial': lambda: ((), shared_partial()),
    'partial-shared-node-budget': lambda: ((), shared_node_budget()),
    'partial-nested-beyond-wire-depth': lambda: ((), nested_beyond_wire_depth()),
    '{get strict() { return false }}': NO_ACCESSORS,
    '{get partials() { return {} }}': NO_ACCESSORS,
    'Object.defineProperty({}, "strict", {value: false})': NO_ACCESSORS,
    'partial-root-accessor': 'a Python dict has no accessors',
    'partial-structural-mapping': 'a Python dict has no inherited or non-enumerable members',
    'partial-undefined': 'Python has no undefined value',
    '{partials: {p: Array(1)}}': DENSE_LISTS,
    'partial-hole-at-node-limit': DENSE_LISTS,
    'partial-array-symbol-and-hole': DENSE_LISTS,
    'partial-array-accessor': DENSE_LISTS,
    'partial-array-properties': DENSE_LISTS,
}


def writer_call(root, exception=None):
    return [root], exception


def writer_bad_key_at_depth(depth):
    value = {42: None}
    for _ in range(1, depth):
        value = {'k': value}
    return writer_call({'v': value})


def writer_depth_cycle():
    value = leaf = {}
    for _ in range(15):
        leaf['k'] = {}
        leaf = leaf['k']
    leaf['k'] = value
    return writer_call({'v': value})


def writer_host_exception():
    exception = TypeError('caller-controlled timezone')

    class ThrowingZone(tzinfo):
        def utcoffset(self, dt):
            raise exception

    return writer_call({'v': datetime(2024, 1, 1, tzinfo=ThrowingZone())}, exception)


WRITER_HOSTS = {
    'writer-native-map-order': 'Python dictionaries specify insertion order',
    'writer-repeated-pair': 'Python dictionaries replace a repeated key',
    'writer-float32': 'Python has no float32 value kind',
    'writer-depth-cycle': writer_depth_cycle,
    'writer-root-cycle': lambda: writer_call(partial_cycle()['partials']['p']),
    'writer-root-count-before-keys': lambda: writer_call(dict.fromkeys([*(f'k{i}' for i in range(128)), 42])),
    'writer-cross-realm': 'Python objects have no JavaScript realm or Map intrinsics',
    'writer-cross-realm-date': 'Python objects have no JavaScript realm',
    'writer-cross-realm-map': 'Python objects have no JavaScript realm',
    'writer-detached-date-map': 'Python objects have no JavaScript prototypes',
    'writer-non-string-map-key': lambda: writer_call({'v': {'bad': (), 42: None}}),
    'writer-non-string-key-at-depth': lambda: writer_bad_key_at_depth(16),
    'writer-depth-before-key': lambda: writer_bad_key_at_depth(17),
    'writer-host-exception': writer_host_exception,
    'writer-number-subclass': lambda: writer_call({'v': type('NumberLeaf', (CoreNumber,), {})('float', 1)}),
    'writer-integer-fraction': lambda: writer_call({'v': CoreNumber('int', 1.5)}),
    'writer-integer-unsafe': lambda: writer_call({'v': CoreNumber('int', 2**53)}),
    'writer-float-nonfinite': lambda: writer_call({'v': CoreNumber('float', math.inf)}),
    'writer-number-string': lambda: writer_call({'v': CoreNumber('float', '1')}),
    'writer-number-boolean': lambda: writer_call({'v': CoreNumber('int', True)}),
    'writer-number-kind': lambda: writer_call({'v': CoreNumber(type('Kind', (str,), {})('int'), 1)}),
    'writer-number-negative-zero': lambda: writer_call({'v': CoreNumber('float', -0.0)}),
    'writer-float-inexact-integer': lambda: writer_call({'v': CoreNumber('float', 2**53 + 1)}),
    'writer-dict-subclass': lambda: writer_call({'v': type('MappingSubclass', (dict,), {})()}),
    'writer-list-subclass': lambda: writer_call({'v': type('ListSubclass', (list,), {})()}),
    'writer-datetime-subclass': lambda: writer_call({'v': type('InstantSubclass', (datetime,), {})(2024, 1, 1, tzinfo=UTC)}),
}

OPTION_NAMES = {'onWarning': 'on_warning'}
SAFE_DECIMAL = re.compile('0|-?[1-9][0-9]{0,15}')

# JavaScript's exceptional dates: an instant of a UTC year outside 1 through 9999 is a timezone-aware datetime offset
# from UTC, and an invalid date is a naive datetime, an instance of the instant type that is not an instant.
HOST_DATES = {
    'year-underflow': datetime(1, 1, 1, tzinfo=timezone(timedelta(hours=1))),
    'year-overflow': datetime(9999, 12, 31, 23, 59, 59, tzinfo=timezone(timedelta(hours=-1))),
    'invalid': datetime(2000, 1, 1),
}
HOST_NUMBERS = {'nan': math.nan, 'infinity': math.inf, '-infinity': -math.inf, '-0': -0.0}

# What this binding can express, by the protocol's feature names: true, or the reason it cannot.
CAPABILITIES = {
    'bytes': True,
    'lone-surrogate': True,
    'null-text': True,
    'unknown-option': True,
    # A JavaScript name that is the Python spelling of a declared option reaches parse as that option.
    **{f'unknown-option:{native}': f'{native} is the Python spelling of {name}, so it cannot be passed as unknown'
       for name, native in OPTION_NAMES.items()},
    'invalid-mode': True,
    'core-partials': True,
    'parseReferences': 'limaformat has no deprecated parseReferences alias, which §2 keeps for earlier bindings',
    'splitFrontMatter': True,
    'stringifyCore': True,
    'inherited-option': 'Python keyword arguments have no inherited members',
    'null:strict': True,
    'null:mode': True,
    'null:partials': True,
    'null:onWarning': 'None is the omitted on_warning in Python',
    **{f'mistyped:{name}': True for name in ('strict', 'mode', 'partials', 'onWarning')},
    **{f'host:{expression}': True if callable(call) else call for expression, call in HOST_OPTIONS.items()},
    **{f'writer-host:{name}': True if callable(call) else call for name, call in WRITER_HOSTS.items()},
    **{f'host-number:{value}': True for value in HOST_NUMBERS},
    **{f'host-date:{value}': True for value in HOST_DATES},
}


def host_string(value):
    """A tagged string of a request as a str. Text that is not well-formed arrives as UTF-16 code units."""
    if value['type'] == 'string':
        return value['value']
    if value['type'] == 'code-units':
        return bytes.fromhex(value['value']).decode('utf-16-be', 'surrogatepass')
    raise ValueError(f"expected a string, found {value['type']}")


def host_value(value, writer=False):
    """A tagged value of a request as a Python value."""
    kind = value['type']
    if kind == 'mapping':
        mapping = {host_string(key): host_value(member, writer) for key, member in value['value']}
        if writer and len(mapping) != len(value['value']):
            raise ValueError('duplicate mapping key in writer request')
        return mapping
    if kind == 'sequence':
        return [host_value(item, writer) for item in value['value']]
    if kind in ('string', 'code-units'):
        return host_string(value)
    if kind == 'int':
        if not SAFE_DECIMAL.fullmatch(value['value']) or abs(int(value['value'])) > 2 ** 53 - 1:
            raise ValueError(f'malformed int {value!r}')
        number = int(value['value'])
        return CoreNumber('int', number) if writer else number
    if kind == 'float':
        number = float(value['value'])
        return CoreNumber('float', number) if writer else number
    if kind == 'instant':
        return datetime.fromisoformat(value['value'].replace('Z', '+00:00'))
    if kind == 'bool':
        return value['value']
    if kind == 'null':
        return None
    if kind == 'host-number':
        return HOST_NUMBERS[value['value']]
    if kind == 'host-date':
        return HOST_DATES[value['value']]
    raise ValueError(f'unknown type {kind}')


def call_arguments(request):
    if 'hostOptions' in request:
        return HOST_OPTIONS[request['hostOptions']]()
    options = host_value(request.get('options', {'type': 'mapping', 'value': []}))
    return (), {OPTION_NAMES.get(name, name): value for name, value in options.items()}


def document(request):
    if 'bytes' in request:
        return bytes.fromhex(request['bytes'])
    return host_value(request['text'])


LIMA_FIELDS = ('code', 'line', 'column', 'token', 'key', 'partial', 'path')


def diagnostic(d):
    """A native diagnostic with tagged members. Each field must have its §10 type, or the probe fails."""
    members = {}
    for name in ('message', *LIMA_FIELDS):
        value = getattr(d, name)
        if value is None:
            continue
        expected = int if name in ('line', 'column') else str
        if type(value) is not expected:
            raise TypeError(f'diagnostic {name} is {type(value).__name__}, not {expected.__name__}: {value!r}')
        members[name] = tagged_int(value) if expected is int else tagged_string(value)
    return members


def tagged_int(value):
    """An int as a tagged integer, spelled in decimal so that no JSON decoder rounds it."""
    return {'type': 'int', 'value': str(value)}


def tagged_string(text):
    """A str as a tagged string: plain when it is well-formed, otherwise its UTF-16 code units."""
    if any('\ud800' <= c <= '\udfff' for c in text):
        return {'type': 'code-units', 'value': text.encode('utf-16-be', 'surrogatepass').hex()}
    return {'type': 'string', 'value': text}


def typed(value, explicit_numbers=False):
    """A result as a tagged value, checking that it uses only the binding's representation."""
    kind = type(value)
    if value is None:
        return {'type': 'null'}
    if kind is bool:
        return {'type': 'bool', 'value': value}
    if kind is str:
        return tagged_string(value)
    if kind is int:
        return tagged_int(value)
    if kind is float:
        return {'type': 'float', 'value': value}
    if explicit_numbers and kind is CoreNumber:
        return typed(value.value)
    if kind is datetime:
        if value.tzinfo is not UTC or value.microsecond != 0:
            raise TypeError(f'instant is not a whole-second UTC datetime: {value!r}')
        return {'type': 'instant', 'value': value.isoformat().replace('+00:00', 'Z')}
    if kind is list:
        return {'type': 'sequence', 'value': [typed(item, explicit_numbers) for item in value]}
    if kind is dict:
        if not all(type(key) is str for key in value):
            raise TypeError('a mapping key is not a str')
        return {'type': 'mapping',
                'value': [[tagged_string(key), typed(member, explicit_numbers)] for key, member in value.items()]}
    raise TypeError(f'unexpected {kind.__name__} in a result')


def invoke(function, text, positional, keywords):
    """The public call. Python binds its arguments here, so a binding error's innermost frame is this one."""
    return function(text, *positional, **keywords)


def call_error(error):
    """The host's argument error: a TypeError or ValueError from binding the call or from the API's argument checks,
    without any Lima diagnostic field."""
    if not isinstance(error, (TypeError, ValueError)) or any(hasattr(error, name) for name in LIMA_FIELDS):
        return False
    innermost = traceback.extract_tb(error.__traceback__)[-1]
    where = Path(innermost.filename).resolve()
    return where == API or where == Path(__file__).resolve() and innermost.name == 'invoke'


LINE_BREAK = re.compile('\r\n|\r|\n')


def position_at(text, offset, name):
    """The position of a boundary that the binding gives as an offset in code points, a str index (§4 of the
    companion): its line is one more than the line breaks before it, and its column one more than the code points
    before it on that line. An offset that is none of the input, or that lies between a CR and its LF, would convert to
    the position of another offset, so it is refused first. No str index lies inside a character."""
    if type(offset) is not int:
        raise TypeError(f'{name} is not an int: {offset!r}')
    if not 0 <= offset <= len(text):
        raise ValueError(f'{name} {offset} is no offset of an input of {len(text)} code points')
    if text[offset - 1:offset + 1] == '\r\n':
        raise ValueError(f'{name} {offset} lies between a CR and its LF')
    breaks = list(LINE_BREAK.finditer(text, 0, offset))
    line_start = breaks[-1].end() if breaks else 0
    return len(breaks) + 1, offset - line_start + 1


def tagged_position(line, column):
    return {'line': tagged_int(line), 'column': tagged_int(column)}


# The members of a result by its kind (§3 of the companion), and of its finding. A none result has no document and no
# boundary, and a malformed one no document and no body.
RESULT_MEMBERS = {
    'none': ['body', 'kind'],
    'present': ['body', 'body_start', 'document', 'document_end', 'document_start', 'document_start_line', 'kind'],
    'malformed': ['finding', 'kind'],
}
FINDING_MEMBERS = ['column', 'hint', 'id', 'line']


# The class of a result by its kind: the API returns exactly these frozen dataclasses, not a subclass of one.
RESULT_TYPES = {'none': FrontMatterNone, 'present': FrontMatterPresent, 'malformed': FrontMatterMalformed}


def members(value, of_type, names, what):
    """A value of exactly the given class whose public members are exactly the given names: its fields, and no
    property, slot, method or other attribute besides."""
    if type(value) is not of_type:
        raise TypeError(f'{what} is a {type(value).__qualname__}, not a {of_type.__qualname__}')
    found = sorted(name for name in dir(value) if not name.startswith('_'))
    if found != names:
        raise TypeError(f'{what} holds {found}, not exactly {names}')
    return value


# A native value as the wire carries it. A value of another native type is a fault of the binding, also where the
# wire would write it as the same response: text that spells a number, a bool for an int, or a str subclass. The probe
# fails rather than convert it.
def native_text(value, name):
    if type(value) is not str:
        raise TypeError(f'{name} is not a str: {value!r}')
    return tagged_string(value)


def native_count(value, name):
    if type(value) is not int or value < 1:
        raise TypeError(f'{name} is not an int from 1: {value!r}')
    return tagged_int(value)


def respond_split(text):
    """The split of a file. The result is checked as the binding returned it, before any of it goes onto the wire: it
    holds the members of its kind and no others, each of its native type. Every position of a document or a body comes
    from the binding's offset alone. The result also names its document start line (§4 step 1), which must be the line
    of that offset. A finding has its hint, whose wording the binding's own tests check."""
    result = split_front_matter(text)
    kind = getattr(result, 'kind', None)
    if type(kind) is not str or kind not in RESULT_MEMBERS:
        raise TypeError(f'the result has the kind {kind!r}')
    members(result, RESULT_TYPES[kind], RESULT_MEMBERS[kind], f'a {kind} result')
    if kind == 'none':
        return {'kind': tagged_string(kind), 'body': native_text(result.body, 'body')}
    if kind == 'present':
        document_start = position_at(text, result.document_start, 'document_start')
        if type(result.document_start_line) is not int or result.document_start_line != document_start[0]:
            raise ValueError(f'the result names {result.document_start_line!r} as its document start line, and its '
                             f'document starts on line {document_start[0]}')
        return {'kind': tagged_string(kind), 'document': native_text(result.document, 'document'),
                'body': native_text(result.body, 'body'), 'documentStart': tagged_position(*document_start),
                'documentEnd': tagged_position(*position_at(text, result.document_end, 'document_end')),
                'bodyStart': tagged_position(*position_at(text, result.body_start, 'body_start'))}
    finding = members(result.finding, FrontMatterFinding, FINDING_MEMBERS, 'a finding')
    if type(finding.hint) is not str or finding.hint.strip() == '':
        raise ValueError(f'the finding has the hint {finding.hint!r}')
    return {'kind': tagged_string(kind), 'finding': {'id': native_text(finding.id, 'finding.id'),
                                                     'line': native_count(finding.line, 'finding.line'),
                                                     'column': native_count(finding.column, 'finding.column')}}


# Only the public call's own exception is a Lima error or a call error. Encoding its outcome is the probe's work, so
# warnings are collected as native diagnostics and encoded after the call, where a failure fails the probe. A split
# answers with its result or an exception, and checking the result is the probe's work too.
def respond_writer(request):
    expected_exception = None
    if set(request) in ({'id', 'entry', 'host'}, {'id', 'entry', 'host', 'reading'}):
        name = request['host']
        if name in HOST_OPTIONS:
            fixture = HOST_OPTIONS[name]
            if not callable(fixture):
                raise ValueError(fixture)
            _, options = fixture()
            args, expected_exception = writer_call(options['partials'])
        else:
            fixture = WRITER_HOSTS[name]
            if not callable(fixture):
                raise ValueError(fixture)
            args, expected_exception = fixture()
    elif set(request) == {'id', 'entry', 'args'} and type(request['args']) is list:
        args = [host_value(value, writer=True) for value in request['args']]
    else:
        raise ValueError('a writer request supplies args or a named host fixture')
    try:
        result = stringify_core(*args)
    except CoreWriteError as error:
        if type(error.path) is not list or any(type(part) not in (int, str) for part in error.path):
            raise TypeError('a writer error path contains strings and integers')
        path = [native_text(part, 'path') if type(part) is str else tagged_int(part) for part in error.path]
        return {'writeError': {'code': native_text(error.code, 'code'), 'message': native_text(error.message, 'message'),
                               'path': path}}
    except TypeError as error:
        if error is expected_exception:
            return {'hostException': True}
        frames = traceback.extract_tb(error.__traceback__)
        if frames[-1].name not in ('respond_writer', 'stringify_core') or hasattr(error, 'code'):
            raise
        return {'callError': tagged_string(str(error))}
    text = native_text(result, 'writer result')
    warnings = []
    read = parse_core(result, strict=True, on_warning=warnings.append)
    expected = host_value(request['reading'], writer=True) if 'host' in request else args[0]
    if warnings or typed(read) != typed(expected, explicit_numbers=True):
        raise ValueError('the strict Core reading differs from the ordered, typed writer input')
    if stringify_core(read) != result:
        raise ValueError('canonical rewriting changed the bytes')
    return {'text': text}


def respond(request):
    if request.get('capabilities') is True:
        return {'capabilities': CAPABILITIES}
    if request['entry'] == 'splitFrontMatter':
        return {'split': respond_split(host_string(request['text']))}
    if request['entry'] == 'stringifyCore':
        return respond_writer(request)
    if request['entry'] == 'parseReferences' or 'inheritedMode' in request:
        raise ValueError('the call needs a feature this probe declares it cannot express')
    function = parse_core if request['entry'] == 'parseCore' else parse
    text = document(request)
    positional, keywords = call_arguments(request)
    natives = []
    if 'strict' in request:
        keywords['strict'] = request['strict']
        keywords['on_warning'] = natives.append
    try:
        result = invoke(function, text, positional, keywords)
    except LimaError as error:
        return {'error': diagnostic(error), 'warnings': [diagnostic(d) for d in natives]}
    except (TypeError, ValueError) as error:
        if not call_error(error):
            raise
        return {'callError': tagged_string(str(error)), 'warnings': [diagnostic(d) for d in natives]}
    return {'result': typed(result), 'warnings': [diagnostic(d) for d in natives]}


def answer(request):
    """The response to one request line. A failure of the probe itself is an exception."""
    try:
        response = respond(request)
    except Exception:
        response = {'exception': traceback.format_exc()}
    return {'id': request['id'], **response}


def unique_members(pairs):
    """An object of a request line whose members are each named once. json.loads would keep the last of two silently."""
    names = [name for name, _ in pairs]
    if len(set(names)) != len(names):
        raise ValueError(f'a member is named twice: {sorted({name for name in names if names.count(name) > 1})}')
    return dict(pairs)


def answer_line(line):
    """The response to one line as the runner writes it. A line that names a member twice, at any depth, fails the
    probe: its response is an exception under the line's id."""
    try:
        request = json.loads(line, object_pairs_hook=unique_members)
    except ValueError:
        return {'id': json.loads(line)['id'], 'exception': traceback.format_exc()}
    return answer(request)


def main():
    output = sys.stdout.buffer
    for line in sys.stdin.buffer:
        response = answer_line(line)
        output.write(json.dumps(response, ensure_ascii=True, allow_nan=False).encode('ascii') + b'\n')
        output.flush()


if __name__ == '__main__':
    main()
