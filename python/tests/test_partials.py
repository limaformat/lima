"""§8.1 with Python host values: exact built-in types, numeric kinds, instants, order, budgets and paths."""
import enum
import math
import tracemalloc
from collections import OrderedDict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from limaformat import LimaError, evaluate, parse
from limaformat.scalars import float_text

UTC = timezone.utc


def refused(partials, document=''):
    with pytest.raises(LimaError) as raised:
        parse(document, partials=partials)
    error = raised.value
    assert error.code == 'INVALID_PARTIAL' and (error.line, error.column, error.token) == (None, None, None)
    return error.partial, error.path


class Text(str):
    pass


class Number(enum.IntEnum):
    ONE = 1


class Table(dict):
    pass


class Items(list):
    pass


@pytest.mark.parametrize('value', [
    (1, 2), {1, 2}, frozenset(), OrderedDict(a=1), Table(a=1), Items([1]), Text('x'), Number.ONE, Decimal('1'),
    date(2024, 3, 1), b'x', object(), len,
])
def test_only_exact_built_in_types_are_partial_values(value):
    assert refused({'p': {'k': value}}) == ('p', 'p.k')


def test_numeric_kinds_survive_pure_copies_and_bool_is_not_an_integer():
    result = parse('i: $(i)\nf: $(f)\nb: $(b)\nl: $(l)\nm: $(m)\nn: ${m.k}',
                   partials={'i': 7, 'f': 7.0, 'b': True, 'l': [1, 1.0], 'm': {'k': 2}})
    assert result == {'i': 7, 'f': 7.0, 'b': True, 'l': [1, 1.0], 'm': {'k': 2}, 'n': 2}
    assert [type(result[k]) for k in 'ifbn'] == [int, float, bool, int]
    assert [type(v) for v in result['l']] == [int, float]


def test_integers_are_limited_to_the_safe_range():
    assert parse('x: $(p)', partials={'p': -(2 ** 53 - 1)}) == {'x': -(2 ** 53 - 1)}
    assert refused({'p': 2 ** 53}) == ('p', 'p')
    assert refused({'p': [-(2 ** 53)]}) == ('p', 'p[0]')


@pytest.mark.parametrize('value', [math.nan, math.inf, -math.inf])
def test_non_finite_floats_are_refused(value):
    assert refused({'p': {'x': [value]}}) == ('p', 'p.x[0]')


def test_negative_zero_becomes_zero():
    result = parse('x: $(p)\ny: [$(p)]', partials={'p': -0.0})
    assert math.copysign(1, result['x']) == 1 and math.copysign(1, result['y'][0]) == 1


def test_instants_are_timezone_aware_datetimes_floored_to_the_second_in_utc():
    offset = timezone(timedelta(hours=-5, minutes=-30))
    result = parse('a: $(a)\nb: $(b)\nc: $(c)', partials={
        'a': datetime(1969, 12, 31, 23, 59, 59, 900000, tzinfo=UTC),
        'b': datetime(2024, 3, 1, 7, 15, 30, 999999, tzinfo=offset),
        'c': datetime(1, 1, 1, tzinfo=UTC),
    })
    assert result == {'a': datetime(1969, 12, 31, 23, 59, 59, tzinfo=UTC),
                      'b': datetime(2024, 3, 1, 12, 45, 30, tzinfo=UTC), 'c': datetime(1, 1, 1, tzinfo=UTC)}
    assert all(v.tzinfo is UTC for v in result.values())


@pytest.mark.parametrize('value', [
    datetime(2024, 3, 1),
    datetime(1, 1, 1, tzinfo=timezone(timedelta(minutes=1))),
    datetime(9999, 12, 31, 23, 59, tzinfo=timezone(timedelta(minutes=-1))),
])
def test_naive_datetimes_and_utc_years_outside_1_to_9999_are_refused(value):
    assert refused({'p': value}) == ('p', 'p')


@pytest.mark.parametrize('value, text', [
    (0.0, '0'), (3.0, '3'), (-0.5, '-0.5'), (2.5, '2.5'), (0.1 + 0.2, '0.30000000000000004'),
    (1e20, '100000000000000000000'), (1e21, '1e21'), (123456789012345680000.0, '123456789012345680000'),
    (1.5e21, '1.5e21'), (0.000001, '0.000001'), (1e-7, '1e-7'), (1.5e-7, '1.5e-7'), (5e-324, '5e-324'),
    (1.7976931348623157e308, '1.7976931348623157e308'), (2.0 ** 53, '9007199254740992'), (-1e-7, '-1e-7'),
    (123.456, '123.456'), (1e16, '10000000000000000'),
])
def test_supplied_floats_interpolate_as_ecmascript_spells_them(value, text):
    assert float_text(value) == text
    assert parse('x: [$(p)]', partials={'p': value}) == {'x': [value]}
    assert parse('x: <$(p)>', partials={'p': value}) == {'x': f'<{text}>'}


def test_supplied_scalars_interpolate_by_their_kind():
    result = parse('x: $(i) $(b) [$(n)] $(d) $(e) $(l)', partials={
        'i': -42, 'b': False, 'n': None, 'd': datetime(50, 3, 1, 9, tzinfo=UTC),
        'e': datetime(2024, 3, 1, 10, tzinfo=timezone(timedelta(hours=1))), 'l': [1, 2.5, 'a', True, None]})
    assert result == {'x': '-42 false [] 0050-03-01T09:00:00Z 2024-03-01T09:00:00Z 1, 2.5, a, true, '}


def test_an_interpolated_array_stops_at_the_string_bound():
    with pytest.raises(LimaError) as raised:
        parse('x: see $(p)', partials={'p': ['x' * 9000, 'y' * 9000]})
    error = raised.value
    assert (error.code, error.line, error.column, error.token) == ('RESOURCE_LIMIT', 1, 8, '$(p)')
    at_bound = parse('x: =$(p)', partials={'p': ['x' * 9000, 'y' * 7381]})['x']
    assert at_bound == '=' + 'x' * 9000 + ', ' + 'y' * 7381 and len(at_bound) == 16384


class Key:
    def __repr__(self):
        raise AssertionError('the reader ran caller code')

    __str__ = __repr__


def count_evaluation(monkeypatch):
    calls = {'scalar_text': 0, '_expose': 0}
    for name in calls:
        def counted(*args, original=getattr(evaluate, name), name=name):
            calls[name] += 1
            return original(*args)
        monkeypatch.setattr(evaluate, name, counted)
    return calls


def test_repeated_interpolation_renders_and_checks_a_value_once(monkeypatch):
    calls = count_evaluation(monkeypatch)
    document = 'a: [' + ', '.join(['1'] * 256) + ']\ns: ' + ' '.join(['${a}'] * 256)
    with pytest.raises(LimaError) as raised:
        parse(document)
    assert (raised.value.code, raised.value.line, raised.value.column) == ('RESOURCE_LIMIT', 2, 4)
    # One rendering and one shape check of the 256 elements, not one per token.
    assert calls['scalar_text'] <= 256 and calls['_expose'] <= 2 * 256 + 1


def aliased_array(aliases, last):
    tokens = ''.join(f'${{m.k{i}}}' for i in range(aliases))
    members = '\n'.join(f'  k{i}: ${{a}}' for i in range(aliases))
    return f"a: [{', '.join(['1'] * 256 + last)}]\nm:\n{members}\ns: {tokens}", tokens


def test_interpolation_through_aliases_checks_and_renders_an_array_once(monkeypatch):
    calls = count_evaluation(monkeypatch)
    # The array is incomplete, so every alias stays unresolved after its shape check.
    document, tokens = aliased_array(256, ['${missing}'])
    assert parse(document, strict=False)['s'] == tokens
    assert calls['_expose'] <= 4 * 256 + 257
    # Each alias completes to a copy of the same array, rendered once until the string overflows.
    calls.update(scalar_text=0, _expose=0)
    document, _ = aliased_array(64, [])
    with pytest.raises(LimaError) as raised:
        parse(document)
    assert (raised.value.code, raised.value.line, raised.value.column) == ('RESOURCE_LIMIT', 67, 4)
    assert calls['scalar_text'] <= 256 and calls['_expose'] <= 4 * 64 + 257


def test_a_non_string_key_is_refused_at_its_collection():
    assert refused({1: 0}) == (None, None)
    assert refused({10 ** 4500: 0}) == (None, None)
    assert refused({'p': {Key(): 0}}) == ('p', 'p')
    assert refused({'a': 0, ('b',): 0}) == (None, None)
    assert refused({'p': {'k': [{2: 0}]}}) == ('p', 'p.k[0]')


def test_names_and_keys_are_visited_in_code_point_order():
    # UTF-16 code units would order U+10000 (D800 DC00) before U+FFFF.
    assert refused({'p': {'\U00010000': math.nan, '\uffff': math.nan}}) == ('p', 'p.\uffff')
    assert refused({'b': math.nan, 'a': math.nan}) == ('a', 'a')
    assert refused({'p': {'b': [[0]], 'a': [[0]]}}) == ('p', 'p.a[0]')
    assert refused({'ab': math.nan, 'a': math.nan}) == ('a', 'a')


def test_all_names_are_checked_before_any_value():
    assert refused({'a': math.nan, 'z.z': 1}) == ('z.z', None)
    assert refused({'a': 1, '\ud800': 1}) == ('\ud800', None)
    assert refused({'k' * 129: 1}) == ('k' * 129, None)
    assert refused({'people/a': math.nan, '_b': 1}) == ('people/a', 'people/a')


def test_paths_keep_keys_verbatim():
    assert refused({'p': {'': {'x.y': [None, {'[0]': math.nan}]}}}) == ('p', 'p..x.y[1].[0]')


def test_invalid_keys_and_strings_are_refused():
    assert refused({'p': {'k': {'\ud800': 0}}}) == ('p', 'p.k')
    assert refused({'p': {'k' * 129: 0}}) == ('p', 'p')
    # The first member of p is over budget, but its key still comes first.
    assert refused({'a': [None] * 4094, 'p': {'z': 0, '!' * 129: 0}}) == ('p', 'p')
    assert refused({'p': ['x', 'y\udc00']}) == ('p', 'p[1]')
    assert refused({'p': 'x' * 16385}) == ('p', 'p')
    assert parse('x: $(p)', partials={'p': 'x' * 16384, 'q': {'k' * 128: ''}}) == {'x': 'x' * 16384}


def test_lists_hold_no_direct_lists_and_containers_no_cycles():
    assert refused({'p': [1, [2]]}) == ('p', 'p[1]')
    cycle = {'a': []}
    cycle['a'].append(cycle)
    assert refused({'p': cycle}) == ('p', 'p.a[0]')


def test_depth_is_reported_at_the_first_excess_container():
    value = {}
    for _ in range(15):
        value = {'k': value}
    assert parse('', partials={'p': value}) == {}
    assert refused({'p': {'k': value}}) == ('p', 'p' + '.k' * 16)
    assert refused({'p': [{'k': value}]}) == ('p', 'p[0]' + '.k' * 15)


def test_shared_values_count_once_per_occurrence():
    # A mapping holding the same list twice: 1 + 2 * (1 + 2046) nodes fit, 1 + 2 * (1 + 2047) exceed 4096.
    fits, exceeds = [0] * 2046, [0] * 2047
    assert parse('', partials={'p': {'a': fits, 'b': fits}}) == {}
    assert refused({'p': {'a': exceeds, 'b': exceeds}}) == (None, None)
    assert parse('x: $(p)', partials={'p': [{'s': 1}] * 2}) == {'x': [{'s': 1}, {'s': 1}]}


def test_wide_partial_mappings_release_unreachable_keys_before_copying_values():
    if tracemalloc.is_tracing():
        pytest.skip('this test measures a separate trace for each call')

    def peak_for(size):
        partials = {'p': {f'k{i:05d}': None for i in range(size)}}
        tracemalloc.start()
        try:
            with pytest.raises(LimaError) as raised:
                parse('', partials=partials)
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        error = raised.value
        assert (error.code, error.message, error.partial, error.path) == (
            'INVALID_PARTIAL', 'partial nodes exceed 4096', None, None)
        return peak

    # Both walks visit the same prefix. Keeping the full sorted list during the walk would hold 57,344 extra keys.
    peak_small = peak_for(8192)
    peak_large = peak_for(65536)
    assert peak_large < peak_small + 128 * 1024


def test_the_partial_count_is_limited_and_unused_partials_are_validated():
    assert parse('', partials={f'p{i}': i for i in range(128)}) == {}
    assert refused({f'p{i}': i for i in range(129)}) == (None, None)
    assert refused({'unused': math.nan}, 'a: 1') == ('unused', 'unused')


def test_results_are_copies_of_the_supplied_values():
    supplied = {'list': [1, {'k': 'v'}], 'map': {'a': [2]}}
    result = parse('x: $(p)', partials={'p': supplied})
    assert result == {'x': supplied}
    assert result['x'] is not supplied and result['x']['list'] is not supplied['list']
    supplied['list'].append(3)
    assert result['x']['list'] == [1, {'k': 'v'}]
