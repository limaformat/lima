"""limaformat behind the probe protocol of the corpus runner (corpus/lima-2/protocol.md).

Reads one JSON request per line on standard input and writes one JSON response per line on standard output.
"""
import json
import math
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


class HostOnly(Exception):
    """The call uses a representation Python cannot express."""


NO_ACCESSORS = 'Python keyword arguments are values, without accessors or property attributes'
NO_INHERITANCE = 'Python keyword arguments have no inherited members'
DENSE_LISTS = 'a Python list has no holes, accessors or extra properties'


def shared_partial():
    shared = {'text': '${x}'}
    return {'partials': {'p': [shared, shared]}}


def partial_cycle():
    p = {}
    p['self'] = p
    return {'partials': {'p': p}}


def shared_node_budget():
    child = [0.0] * 2047
    return {'partials': {'p': {'a': child, 'b': child}}}


# The corpus's named JavaScript fixtures (corpus/lima-2/README.md) as Python calls: positional arguments and keyword
# arguments, or the reason Python cannot express the call. A JavaScript number is a float and a symbol is a non-str key.
HOST_OPTIONS = {
    'null': lambda: ((), {}),
    'undefined': lambda: ((), {}),
    '[]': lambda: (([],), {}),
    'new (class Options {})()': lambda: ((object(),), {}),
    '{mode: "core", partials: undefined}': lambda: ((), {'mode': 'core', 'partials': None}),
    '{mode: "references", partials: undefined}': lambda: ((), {'mode': 'references', 'partials': None}),
    '{partials: {p: new Date(-100)}}': lambda: ((), {'partials': {'p': EPOCH - timedelta(milliseconds=100)}}),
    '{partials: {[Symbol()]: 0}}': lambda: ((), {'partials': {object(): 0.0}}),
    '{partials: {p: {[Symbol()]: 0}}}': lambda: ((), {'partials': {'p': {object(): 0.0}}}),
    'partial-cycle': lambda: ((), partial_cycle()),
    'shared-partial': lambda: ((), shared_partial()),
    'partial-shared-node-budget': lambda: ((), shared_node_budget()),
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

# JavaScript's exceptional dates: an instant of a UTC year outside 1 through 9999 is a timezone-aware datetime offset
# from UTC, and an invalid date is a naive datetime, an instance of the instant type that is not an instant.
HOST_DATES = {
    'year-underflow': datetime(1, 1, 1, tzinfo=timezone(timedelta(hours=1))),
    'year-overflow': datetime(9999, 12, 31, 23, 59, 59, tzinfo=timezone(timedelta(hours=-1))),
    'invalid': datetime(2000, 1, 1),
}
HOST_NUMBERS = {'nan': math.nan, 'infinity': math.inf, '-infinity': -math.inf, '-0': -0.0}


def host_value(value):
    """A partial in the corpus's typed JSON as a Python value. An unmarked JSON number supplies a float."""
    if isinstance(value, list):
        return [host_value(item) for item in value]
    if isinstance(value, dict):
        kind = value.get('$type')
        if kind is None:
            return {k: host_value(v) for k, v in value.items()}
        if kind == 'int':
            return int(value['value'])
        if kind == 'float':
            return float(value['value'])
        if kind == 'instant':
            return datetime.fromisoformat(value['value'].replace('Z', '+00:00'))
        if kind == 'mapping':
            return {k: host_value(v) for k, v in value['value'].items()}
        if kind == 'host-number':
            return HOST_NUMBERS[value['value']]
        if kind == 'host-date':
            return HOST_DATES[value['value']]
        raise ValueError(f'unknown marker {kind}')
    if type(value) is int:
        return float(value)
    return value


def call_arguments(request):
    if 'inheritedMode' in request:
        raise HostOnly(NO_INHERITANCE)
    if 'hostOptions' in request:
        fixture = HOST_OPTIONS[request['hostOptions']]
        if isinstance(fixture, str):
            raise HostOnly(fixture)
        return fixture()
    keywords = {}
    for name, value in request.get('options', {}).items():
        if name == 'partials':
            # parse_core takes no partials keyword at all, so None stays a call error there.
            if value is None and request['entry'] == 'parse':
                raise HostOnly('None is the omitted partial set of parse in Python')
            value = host_value(value)
        keywords[OPTION_NAMES.get(name, name)] = value
    return (), keywords


def document(request):
    if 'bytes' in request:
        return bytes.fromhex(request['bytes'])
    return request['text']


def diagnostic(d):
    fields = ('code', 'message', 'line', 'column', 'token', 'key', 'partial', 'path')
    return {name: getattr(d, name) for name in fields if getattr(d, name) is not None}


def typed(value, root=False):
    """A result in the corpus's typed JSON, checking that it uses only the binding's representation."""
    kind = type(value)
    if value is None or kind in (bool, str, int):
        return value
    if kind is float:
        return {'$type': 'float', 'value': value}
    if kind is datetime:
        if value.tzinfo is not UTC or value.microsecond != 0:
            raise TypeError(f'instant is not a whole-second UTC datetime: {value!r}')
        return {'$type': 'instant', 'value': value.isoformat().replace('+00:00', 'Z')}
    if kind is list:
        return [typed(item) for item in value]
    if kind is dict:
        members = {k: typed(v) for k, v in value.items()}
        return members if root or '$type' not in members else {'$type': 'mapping', 'value': members}
    raise TypeError(f'unexpected {kind.__name__} in a result')


def call_error(error):
    """A TypeError or ValueError raised while binding the call or by the API's argument checks."""
    if not isinstance(error, (TypeError, ValueError)):
        return False
    innermost = traceback.extract_tb(error.__traceback__)[-1]
    return Path(innermost.filename).resolve() in (Path(__file__).resolve(), API)


def respond(request):
    entry = request['entry']
    if entry == 'parseReferences':
        raise HostOnly('limaformat has no deprecated parseReferences alias, which §2 keeps for earlier bindings')
    function = parse_core if entry == 'parseCore' else parse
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
            return {'callError': str(error), 'warnings': warnings}
        raise
    return {'result': typed(result, root=True), 'warnings': warnings}


def main():
    output = sys.stdout.buffer
    for line in sys.stdin.buffer:
        request = json.loads(line)
        try:
            response = respond(request)
        except HostOnly as reason:
            response = {'hostOnly': str(reason)}
        except Exception:
            response = {'exception': traceback.format_exc()}
        response = {'id': request['id'], **response}
        output.write(json.dumps(response, ensure_ascii=True, allow_nan=False).encode('ascii') + b'\n')
        output.flush()


if __name__ == '__main__':
    main()
