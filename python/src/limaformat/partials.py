"""§8.1. Python host values end at this boundary.

A partial is built from exact built-in types: dict with str keys, list, str, int, float, bool, None and timezone-aware
datetime.datetime. Subclasses, tuples, naive datetimes and other values are rejected, never converted, so no caller
code runs during validation apart from a datetime's tzinfo. Python has no accessors, holes or non-enumerable
members, so the descriptor checks of §8.1 have nothing to inspect.
"""
from __future__ import annotations

import math
from datetime import datetime
from typing import Any, NoReturn

from .errors import Diagnostic, LimaError, quote_preview
from .key_grammar import is_valid_unquoted_key
from .limits import DEPTH, KEY_LENGTH, PARTIAL_COUNT, PARTIAL_NODES, SAFE_INTEGER, STRING_LENGTH
from .value import EPOCH, Nodes, Value, mapping, nil, sequence

# The UTC years 0001 through 9999 as seconds since the Unix epoch.
_FIRST_INSTANT = -62135596800
_END_OF_INSTANTS = 253402300800


def _invalid(message: str, partial: str | None = None, path: str | None = None) -> NoReturn:
    location = (f' at {quote_preview(path)}' if path is not None
                else f': {quote_preview(partial)}' if partial is not None else '')
    raise LimaError(Diagnostic('INVALID_PARTIAL', message + location, partial=partial, path=path))


def _valid_text(text: str, maximum: int) -> bool:
    if len(text) > maximum:
        return False
    try:
        text.encode('utf-8')
    except UnicodeEncodeError:
        return False
    return True


# Python orders strings by code point, shorter prefix first, comparing a lone surrogate by its value (step 1).
def _names(mapping_value: dict[Any, Any], partial: str | None = None, path: str | None = None, *,
           reach: int | None = None) -> list[str]:
    if partial is None and len(mapping_value) > PARTIAL_COUNT:
        _invalid(f'partial count exceeds {PARTIAL_COUNT}')
    for key in mapping_value:
        if type(key) is not str:
            _invalid('non-string partial key', partial, path)
    ordered = sorted(mapping_value)
    return ordered if reach is None else ordered[:reach]


class _PartialReader:
    def __init__(self, ids: Nodes):
        self.ids = ids
        self.count = 0
        self.ancestors: set[int] = set()


def _instant(value: datetime, partial: str, path: str) -> int:
    if value.utcoffset() is None:
        _invalid('naive datetime (supply a timezone-aware datetime)', partial, path)
    # Timedelta arithmetic holds UTC years outside datetime's range. Its seconds round down.
    delta = value - EPOCH
    seconds = delta.days * 86400 + delta.seconds
    if not _FIRST_INSTANT <= seconds < _END_OF_INSTANTS:
        _invalid('invalid instant', partial, path)
    return seconds


def _member(state: _PartialReader, parent_is_list: bool, value: Any, partial: str, path: str, level: int) -> Value:
    state.count += 1
    if state.count > PARTIAL_NODES:
        _invalid(f'partial nodes exceed {PARTIAL_NODES}')
    kind = type(value)
    ids = state.ids
    if value is None:
        return nil(ids)
    if kind is str:
        if not _valid_text(value, STRING_LENGTH):
            _invalid(f'invalid string (maximum {STRING_LENGTH} characters): {quote_preview(value)}', partial, path)
        return Value(ids, 'string', value=value)
    if kind is bool:
        return Value(ids, 'bool', value=value)
    if kind is int:
        if abs(value) > SAFE_INTEGER:
            _invalid('integer outside the safe range', partial, path)
        return Value(ids, 'int', value=value)
    if kind is float:
        if not math.isfinite(value):
            _invalid('unrepresentable value', partial, path)
        return Value(ids, 'float', value=value if value != 0 else 0.0)
    if kind is datetime:
        return Value(ids, 'instant', epoch_seconds=_instant(value, partial, path))
    if kind is not list and kind is not dict:
        _invalid(f'unrepresentable value of type {kind.__name__}', partial, path)
    if parent_is_list and kind is list:
        _invalid('direct array element is an array', partial, path)
    if id(value) in state.ancestors:
        _invalid('cyclic partial', partial, path)
    if level > DEPTH:
        _invalid(f'partial depth exceeds {DEPTH}', partial, path)
    state.ancestors.add(id(value))
    if kind is list:
        collection = sequence(ids)
        for i, element in enumerate(value):
            collection.items.append(_member(state, True, element, partial, f'{path}[{i}]', level + 1))
    else:
        collection = mapping(ids)
        # A key is validated before its member spends a node, so include the first key past the remaining budget.
        reach = PARTIAL_NODES - state.count + 1
        for k in _names(value, partial, path, reach=reach):
            if not _valid_text(k, KEY_LENGTH):
                _invalid(f'invalid key (maximum {KEY_LENGTH} characters): {quote_preview(k)}', partial, path)
            collection.entries[k] = _member(state, False, value[k], partial, path + '.' + k, level + 1)
    state.ancestors.discard(id(value))
    return collection


def copy_partials(ids: Nodes, supplied: dict[Any, Any]) -> Value:
    result = mapping(ids)
    ordered = _names(supplied)
    for name in ordered:
        if not _valid_text(name, KEY_LENGTH) or not is_valid_unquoted_key(name):
            _invalid(f'invalid partial name (maximum {KEY_LENGTH} characters)', name)
    state = _PartialReader(ids)
    for name in ordered:
        result.entries[name] = _member(state, False, supplied[name], name, name, 1)
    return result
