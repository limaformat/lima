"""limaformat behind the probe protocol of the corpus runner (corpus/lima-2/protocol.md).

Reads one JSON request per line on standard input and writes one JSON response per line on standard output.
"""
import json
import math
import re
import sys
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / 'src'
sys.path.insert(0, str(SOURCE))

from limaformat import LimaError, parse, parse_core  # noqa: E402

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
    'parseReferences': 'limaformat has no deprecated parseReferences alias, which §2 keeps for earlier bindings',
    'inherited-option': 'Python keyword arguments have no inherited members',
    'null:strict': True,
    'null:mode': True,
    'null:partials': True,
    'null:onWarning': 'None is the omitted on_warning in Python',
    **{f'mistyped:{name}': True for name in ('strict', 'mode', 'partials', 'onWarning')},
    **{f'host:{expression}': True if callable(call) else call for expression, call in HOST_OPTIONS.items()},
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


def host_value(value):
    """A tagged value of a request as a Python value."""
    kind = value['type']
    if kind == 'mapping':
        return {host_string(key): host_value(member) for key, member in value['value']}
    if kind == 'sequence':
        return [host_value(item) for item in value['value']]
    if kind in ('string', 'code-units'):
        return host_string(value)
    if kind == 'int':
        if not SAFE_DECIMAL.fullmatch(value['value']) or abs(int(value['value'])) > 2 ** 53 - 1:
            raise ValueError(f'malformed int {value!r}')
        return int(value['value'])
    if kind == 'float':
        return float(value['value'])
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


def diagnostic(d):
    """A diagnostic with tagged members: text as tagged strings, line and column as tagged integers."""
    fields = ('code', 'message', 'line', 'column', 'token', 'key', 'partial', 'path')
    return {name: tagged_int(getattr(d, name)) if name in ('line', 'column') else tagged_string(getattr(d, name))
            for name in fields if getattr(d, name) is not None}


def tagged_int(value):
    """An int as a tagged integer, spelled in decimal so that no JSON decoder rounds it."""
    return {'type': 'int', 'value': str(value)}


def tagged_string(text):
    """A str as a tagged string: plain when it is well-formed, otherwise its UTF-16 code units."""
    if any('\ud800' <= c <= '\udfff' for c in text):
        return {'type': 'code-units', 'value': text.encode('utf-16-be', 'surrogatepass').hex()}
    return {'type': 'string', 'value': text}


def typed(value):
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
    if kind is datetime:
        if value.tzinfo is not UTC or value.microsecond != 0:
            raise TypeError(f'instant is not a whole-second UTC datetime: {value!r}')
        return {'type': 'instant', 'value': value.isoformat().replace('+00:00', 'Z')}
    if kind is list:
        return {'type': 'sequence', 'value': [typed(item) for item in value]}
    if kind is dict:
        if not all(type(key) is str for key in value):
            raise TypeError('a mapping key is not a str')
        return {'type': 'mapping', 'value': [[tagged_string(key), typed(member)] for key, member in value.items()]}
    raise TypeError(f'unexpected {kind.__name__} in a result')


def call_error(error):
    """A TypeError or ValueError raised while binding the call or by the API's argument checks."""
    if not isinstance(error, (TypeError, ValueError)):
        return False
    innermost = traceback.extract_tb(error.__traceback__)[-1]
    return Path(innermost.filename).resolve() in (Path(__file__).resolve(), API)


def respond(request):
    if request.get('capabilities') is True:
        return {'capabilities': CAPABILITIES}
    if request['entry'] == 'parseReferences' or 'inheritedMode' in request:
        raise ValueError('the call needs a feature this probe declares it cannot express')
    function = parse_core if request['entry'] == 'parseCore' else parse
    text = document(request)
    positional, keywords = call_arguments(request)
    warnings = []
    if 'strict' in request:
        keywords['strict'] = request['strict']
        keywords['on_warning'] = lambda d: warnings.append(diagnostic(d))
    try:
        result = function(text, *positional, **keywords)
    except LimaError as error:
        return {'error': diagnostic(error), 'warnings': warnings}
    except Exception as error:
        if call_error(error):
            return {'callError': tagged_string(str(error)), 'warnings': warnings}
        raise
    return {'result': typed(result), 'warnings': warnings}


def main():
    output = sys.stdout.buffer
    for line in sys.stdin.buffer:
        request = json.loads(line)
        try:
            response = respond(request)
        except Exception:
            response = {'exception': traceback.format_exc()}
        response = {'id': request['id'], **response}
        output.write(json.dumps(response, ensure_ascii=True, allow_nan=False).encode('ascii') + b'\n')
        output.flush()


if __name__ == '__main__':
    main()
