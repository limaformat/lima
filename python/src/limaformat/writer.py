from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, NoReturn

from .chars import WHITESPACE, WHITESPACE_CHARACTERS
from .key_grammar import is_key_initial, is_valid_unquoted_key
from .limits import DEPTH, DOCUMENT_BYTES, KEY_LENGTH, SAFE_INTEGER, STRING_LENGTH, TOP_ENTRIES
from .scalars import float_text

_Path = tuple[str | int, ...]
_Code = Literal['INVALID_VALUE', 'RESOURCE_LIMIT']


@dataclass(frozen=True, slots=True)
class CoreNumber:
    kind: Literal['int', 'float']
    value: int | float


class CoreWriteError(ValueError):
    def __init__(self, code: _Code, message: str, path: _Path) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.path = list(path)


def _invalid(path: _Path, message: str) -> NoReturn:
    raise CoreWriteError('INVALID_VALUE', message, path)


def _limit(path: _Path, quantity: str, maximum: int) -> NoReturn:
    raise CoreWriteError('RESOURCE_LIMIT', f'{quantity} exceeds {maximum}', path)


_SURROGATE = re.compile('[\ud800-\udfff]')


def _check_text(text: str, path: _Path, quantity: str, maximum: int) -> None:
    if _SURROGATE.search(text):
        _invalid(path, f'{quantity} contains a surrogate')
    if len(text) > maximum:
        _limit(path, quantity, maximum)


_ESCAPED = '[\x00-\x1f\x7f-\xa0\u2028\u2029\ufeff\ufffe\uffff]'
_INLINE_ESCAPE = re.compile(_ESCAPED)
_QUOTED_ESCAPE = re.compile(r'["\\]|' + _ESCAPED)
_SHORT_ESCAPE = {'"': r'\"', '\\': r'\\', '\b': r'\b', '\t': r'\t', '\n': r'\n', '\f': r'\f', '\r': r'\r'}
_RESERVED_WORDS = frozenset(form for word in ('y', 'n', 'yes', 'no', 'on', 'off', 'true', 'false', 'null')
                            for form in (word, word.capitalize(), word.upper()))
_COMMENT_BOUNDARY = re.compile(f'[{WHITESPACE_CHARACTERS}]#')


def _plain(text: str) -> bool:
    return (bool(text) and (text[0] == '$' or is_key_initial(text[0]) and not '0' <= text[0] <= '9')
            and not _INLINE_ESCAPE.search(text) and text[-1] not in WHITESPACE and ': ' not in text
            and not text.endswith(':') and text not in _RESERVED_WORDS and not _COMMENT_BOUNDARY.search(text))


def _escape(match: re.Match[str]) -> str:
    char = match[0]
    if char in _SHORT_ESCAPE:
        return _SHORT_ESCAPE[char]
    return f'\\u{ord(char):04X}'


def _quote(text: str) -> str:
    return '"' + _QUOTED_ESCAPE.sub(_escape, text) + '"'


def _literal(text: str) -> tuple[str, list[str]] | None:
    if '\n' not in text:
        return None
    clip = text.endswith('\n')
    lines = (text[:-1] if clip else text).split('\n')
    if (not lines[-1] or next(line for line in lines if line).startswith(' ')
            or any(_INLINE_ESCAPE.search(line) or line.endswith(' ') or line.startswith('^^') for line in lines)):
        return None
    return ('|' if clip else '|-'), lines


def _number(kind: object, value: Any, path: _Path) -> str:
    if type(kind) is str and (type(value) is int or type(value) is float):
        if kind == 'int' and -SAFE_INTEGER <= value <= SAFE_INTEGER and int(value) == value:
            return str(int(value))
        if kind == 'float':
            try:
                binary64 = float(value)
            except OverflowError:
                _invalid(path, 'float is outside binary64 range')
            if math.isfinite(binary64) and binary64 == value:
                text = float_text(binary64)
                return text if '.' in text or 'e' in text else text + '.0'
    _invalid(path, 'expected a safe integer or finite float of the supplied kind')


def _instant(value: datetime, path: _Path) -> str:
    offset = value.utcoffset()
    if offset is None:
        _invalid(path, 'expected a timezone-aware instant')
    # Keep host-provided timezone operations outside the UTC range check.
    try:
        utc = value.replace(tzinfo=None) - offset
    except OverflowError:
        _invalid(path, 'instant is outside UTC years 0001–9999')
    if utc.microsecond:
        _invalid(path, 'expected a whole-second instant')
    return utc.date().isoformat() if utc.hour == utc.minute == utc.second == 0 else utc.isoformat() + 'Z'


class _Writer:
    def __init__(self) -> None:
        self.lines: list[str] = []
        self.active: set[int] = set()
        self.bytes = 0

    def line(self, text: str) -> None:
        self.bytes += len(text.encode('utf-8')) + 1
        if self.bytes > DOCUMENT_BYTES:
            _limit((), 'document bytes', DOCUMENT_BYTES)
        self.lines.append(text + '\n')

    def mapping(self, value: dict, path: _Path, depth: int, indent: int, first: str = '') -> None:
        for key in value:
            _check_text(key, path, 'mapping key length', KEY_LENGTH)
            member = (*path, key)
            # §13 step 5.8. A key that holds a slash stays quoted: its canonical bytes are frozen within Lima 2.x.
            spelling = key if _plain(key) and is_valid_unquoted_key(key) and '/' not in key else _quote(key)
            self.value(value[key], member, depth + 1, indent, (first or ' ' * indent) + spelling + ':', False)
            first = ''

    def container(self, value: dict | list, path: _Path, depth: int, indent: int, prefix: str,
                  in_sequence: bool) -> None:
        sequence = type(value) is list
        if sequence and in_sequence:
            _invalid(path, 'direct sequence element is a sequence')
        if id(value) in self.active:
            _invalid(path, 'cyclic value')
        if depth > DEPTH:
            _limit(path, 'container depth', DEPTH)
        if not sequence:
            _check_keys(value, path)
        if not value:
            self.line(prefix + (' []' if sequence else ' {}'))
            return
        self.active.add(id(value))
        if not in_sequence:
            self.line(prefix)
        if sequence:
            item = ' ' * (indent + 2) + '-'
            for index, child in enumerate(value):
                self.value(child, (*path, index), depth + 1, indent + 2, item, True)
        else:
            self.mapping(value, path, depth, indent + 2, prefix + ' ' if in_sequence else '')
        self.active.remove(id(value))

    def value(self, value: Any, path: _Path, depth: int, indent: int, prefix: str, in_sequence: bool) -> None:
        kind = type(value)
        if kind is str:
            _check_text(value, path, 'string length', STRING_LENGTH)
            body = None if in_sequence else _literal(value)
            if body is not None:
                header, lines = body
                self.line(f'{prefix} {header}')
                padding = ' ' * (indent + 2)
                for line in lines:
                    self.line(padding + line if line else '')
                return
            spelling = value if _plain(value) else _quote(value)
        elif value is None:
            spelling = 'null'
        elif kind is bool:
            spelling = 'true' if value else 'false'
        elif kind is CoreNumber:
            spelling = _number(value.kind, value.value, path)
        elif kind is int or kind is float:
            spelling = _number('int' if kind is int else 'float', value, path)
        elif kind is datetime:
            spelling = _instant(value, path)
        elif kind is dict or kind is list:
            self.container(value, path, depth, indent, prefix, in_sequence)
            return
        else:
            _invalid(path, 'unrepresentable value')
        self.line(f'{prefix} {spelling}')


def _check_keys(value: dict, path: _Path) -> None:
    if any(type(key) is not str for key in value):
        _invalid(path, 'mapping key must be a string')


def stringify_core(value: dict[str, Any], /) -> str:
    """Write an ordered mapping as canonical strict Core (§13)."""
    if type(value) is not dict:
        raise TypeError('stringify_core requires one mapping argument')
    if len(value) > TOP_ENTRIES:
        _limit((), 'top-level entries', TOP_ENTRIES)
    _check_keys(value, ())
    writer = _Writer()
    writer.active.add(id(value))
    writer.mapping(value, (), 0, 0)
    return ''.join(writer.lines)
