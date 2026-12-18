from dataclasses import FrozenInstanceError
from datetime import datetime, timedelta, timezone, tzinfo

import pytest

from limaformat import CoreNumber, CoreWriteError, parse_core, stringify_core


def failure(value, path, code='INVALID_VALUE', match=None):
    with pytest.raises(CoreWriteError, match=match) as caught:
        stringify_core(value)
    assert caught.value.code == code
    assert caught.value.path == path
    assert caught.value.message


def test_native_numeric_kinds_and_explicit_leaves():
    value = {'v': [1, 1.0, -0, -0.0, float(2**53), CoreNumber('float', 1), CoreNumber('float', -0.0),
                   CoreNumber('int', 1.0), CoreNumber('float', 2**53), 2**53 - 1, -(2**53 - 1)]}
    text = stringify_core(value)
    assert text == ('v:\n  - 1\n  - 1.0\n  - 0\n  - 0.0\n  - 9007199254740992.0\n  - 1.0\n  - 0.0\n  - 1\n'
                    '  - 9007199254740992.0\n  - 9007199254740991\n  - -9007199254740991\n')
    warnings = []
    read = parse_core(text, strict=True, on_warning=warnings.append)
    assert warnings == []
    assert [type(member) for member in read['v']] == [int, float, int, float, float, float, float, int, float, int, int]
    assert stringify_core(read) == text
    with pytest.raises(FrozenInstanceError):
        value['v'][5].kind = 'int'


@pytest.mark.parametrize('bad', [2**53, -(2**53), float('nan'), float('inf'), float('-inf'), CoreNumber('int', 2**53),
                                 CoreNumber('int', 1.5), CoreNumber('int', True), CoreNumber('float', '1'),
                                 CoreNumber('float', 2**53 + 1), CoreNumber('float', 2**1024),
                                 CoreNumber('float', float('nan')), CoreNumber('other', 1)])
def test_unrepresentable_numbers_fail_at_the_leaf(bad):
    failure({'v': bad}, ['v'])


def test_call_contract_and_mapping_order():
    class Dict(dict):
        pass

    for args in [(), (None,), (True,), ([],), (Dict(),), ({}, {})]:
        with pytest.raises(TypeError):
            stringify_core(*args)
    assert stringify_core({}) == ''
    assert stringify_core({'z': {'b': 1.0, '10': 3, '2': 1.0}, 'a': True}) == 'z:\n  b: 1.0\n  "10": 3\n  "2": 1.0\na: true\n'
    assert stringify_core({'a': True, 'z': {'2': 1.0, '10': 3, 'b': 1.0}}) == 'a: true\nz:\n  "2": 1.0\n  "10": 3\n  b: 1.0\n'
    failure({'v': {'unchecked': (), 42: None}}, ['v'], match='mapping key')


def test_built_in_representations_and_whole_second_utc_instants():
    class Str(str):
        pass

    class Integer(int):
        pass

    utc = timezone.utc
    epoch = datetime(1970, 1, 1, tzinfo=utc)
    for bad in [(), Str('x'), Integer(1), object(), datetime(2024, 1, 1),
                epoch - timedelta(microseconds=1), epoch + timedelta(microseconds=1)]:
        failure({'v': bad}, ['v'])
    assert stringify_core({'v': datetime(2024, 1, 1, 1, tzinfo=timezone(timedelta(hours=1)))}) == 'v: 2024-01-01\n'

    class Throwing(tzinfo):
        def utcoffset(self, dt):
            raise trap

    trap = ValueError('caller-controlled timezone')
    with pytest.raises(ValueError) as caught:
        stringify_core({'v': datetime(2024, 1, 1, tzinfo=Throwing())})
    assert caught.value is trap


def test_sharing_cycles_and_byte_overflow_precedence():
    shared = {'k': True}
    assert stringify_core({'a': shared, 'b': shared}) == 'a:\n  k: true\nb:\n  k: true\n'
    root = {}
    root['self'] = root
    failure(root, ['self'], match='cyclic')
    del root['self']
    root['v'] = [{'back': root}]
    failure(root, ['v', 0, 'back'], match='cyclic')
    direct = []
    direct.append(direct)
    failure({'v': direct}, ['v', 0])
    subtree = {'v': '\0' * 5459 + 'aaa'}
    text = stringify_core({'a': subtree, 'b': subtree})
    assert len(text.encode('utf-8')) == 65536
    subtree['v'] += 'a'
    failure({'a': subtree, 'b': subtree, 'bad': ()}, [], code='RESOURCE_LIMIT', match='document bytes.*65536')


# §13 step 5.8. A key that holds a slash is a name and is written plain; one that starts with a slash is quoted.
def test_a_key_that_holds_a_slash_is_written_plain_and_read_from_either_spelling():
    value = {'Autor/in': 'x', 'path': '/a', '/b': 'z'}
    text = stringify_core(value)
    assert text == 'Autor/in: x\npath: "/a"\n"/b": z\n'
    assert parse_core(text) == parse_core('"Autor/in": x\npath: "/a"\n"/b": z') == value


def test_writer_limit_messages_name_every_quantity_and_maximum():
    deep = {}
    for _ in range(16):
        deep = {'k': deep}
    for value, path, message in [
        (dict.fromkeys(f'k{i}' for i in range(129)), [], r'top-level entries.*\b128\b'),
        ({'v': deep}, ['v'] + ['k'] * 16, r'container depth.*\b16\b'),
        ({'k' * 129: None}, [], r'mapping key length.*\b128\b'),
        ({'v': 'x' * 16385}, ['v'], r'string length.*\b16384\b'),
        ({'v': '\0' * 10922}, [], r'document bytes.*\b65536\b'),
    ]:
        failure(value, path, code='RESOURCE_LIMIT', match=message)
