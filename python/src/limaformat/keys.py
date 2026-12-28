from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

from .chars import WHITESPACE_CHARACTERS, CommentScan, comment_start, look_ahead, padding, trim_end, trim_padding, white
from .errors import Context, check_padding, quote_preview, quote_text, recover
from .key_grammar import is_key_character, is_key_initial, is_valid_unquoted_key
from .limits import KEY_LENGTH, limit
from .scalars import TYPED_PREFIX, key_requires_quotes
from .value import Value


def quote(c: str) -> bool:
    return c == '"' or c == "'"


# §3.1. Return the closing character, or end for an unclosed region. The region's text starts after start, where its
# opening delimiter stands. A later line of a quoted value (§5.5) has none and names the delimiter.
def quote_end(text: str, start: int, end: int, delimiter: str | None = None) -> int:
    if delimiter is None:
        delimiter = text[start]
    i = text.find(delimiter, start + 1, end)
    while i >= 0:
        if delimiter == "'":
            if i + 1 == end or text[i + 1] != "'":
                return i
            i += 1  # paired apostrophes
        else:
            backslashes = 0
            while i - backslashes > start and text[i - backslashes - 1] == '\\':
                backslashes += 1
            if backslashes % 2 == 0:
                return i
        i = text.find(delimiter, i + 1, end)
    return end


_ESCAPES = {'"': '"', '\\': '\\', '/': '/', 'n': '\n', 'r': '\r', 't': '\t', 'b': '\b', 'f': '\f'}
_HEX_DIGITS = frozenset('0123456789ABCDEFabcdef')


def decode(text: str, start: int, close: int, ctx: Context, line: int, delimiter: str | None = None,
           source: Callable[[str, int, int], None] | None = None) -> str:
    body = text[start + 1:close]
    single = (text[start] if delimiter is None else delimiter) == "'"
    marker = "''" if single else '\\'
    offset = 0
    out: list[str] = []
    copied = 0
    while True:
        escape = body.find(marker, copied)
        stop = len(body) if escape < 0 else escape
        run = body[copied:stop]
        if source is not None:
            source(run, start + 1 + copied, offset)
        out.append(run)
        if escape < 0:
            break
        offset += len(run)
        if single:
            out.append("'")
            copied = escape + 2
            offset += 1
            continue
        copied = escape + 2
        kind = body[escape + 1:copied]
        simple = _ESCAPES.get(kind)
        if simple is not None:
            out.append(simple)
        else:
            count = 2 if kind == 'x' else 4 if kind == 'u' else 8 if kind == 'U' else 0
            n = 0
            digits = 0
            while digits < count and copied < len(body) and body[copied] in _HEX_DIGITS:
                n = n * 16 + int(body[copied], 16)
                copied += 1
                digits += 1
            if count != 0 and digits == count and n <= 0x10ffff and not 0xd800 <= n <= 0xdfff:
                out.append(chr(n))
            else:
                spelling = body[escape:copied]
                hint = ('Write \\u0000 for U+0000' if kind == '0'
                        else 'Write the scalar literally or with one eight-digit \\U escape'
                        if digits == count and 0xd800 <= n <= 0xdfff else None)
                recover(ctx, 'INVALID_ESCAPE', line, f'invalid escape: {quote_text(spelling)}', hint=hint)
                out.append(spelling)
        offset += len(out[-1])
    return ''.join(out)


def separator(text: str, i: int) -> bool:
    if look_ahead(text, i) != ':':
        return False
    after_colon = look_ahead(text, i + 1)
    return after_colon == ' ' or after_colon == '\t'


# A leading question mark is the YAML explicit-key indicator only at a boundary.
def explicit_key(text: str, start: int, end: int, ctx: Context, line: int) -> bool:
    if look_ahead(text, start) != '?' or start + 1 != end and not padding(text, start + 1):
        return False
    recover(ctx, 'UNSUPPORTED_YAML', line, 'explicit YAML key',
            hint='Use an ordinary mapping entry, or quote the text')
    return True


# YAML 1.2.2 §5.3. No plain scalar starts with one of these, apart from the three that _is_plain_key admits.
_YAML_INDICATORS = '-?:,[]{}#&*!|>\'"%@`'
# §6 `yaml-typed-key`, for a candidate without its underscores: a superset of what a YAML reader types as a number
# or as a date and key_requires_quotes does not take. A number, also after a base prefix or in base sixty, and a
# date with a clock whose minutes or seconds have one digit.
_YAML_TYPED_NUMBER = re.compile(
    '[+-]?(?:(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?|0[bB][+-]?[01]*|0[oO][+-]?[0-7]*'
    '|0[xX][0-9a-fA-F]*|[1-9][0-9]*(?::[0-5]?[0-9])+|[0-9]+(?::[0-5]?[0-9])+[.][0-9]*)')
_YAML_TYPED_DATE = re.compile(
    '[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt][0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})'
    '| +[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]+)?)')


# YAML 1.2.2 §7.4.2. The colon of an implicit key stands at most this many characters beyond the start of the key
# (§3 step 4.7).
_YAML_IMPLICIT_KEY = 1024


def _is_printable(text: str, start: int, end: int) -> bool:
    """§3 step 4.3. Whether YAML prints every character from start to end and no YAML reader takes one for a line
    break: none is a C0 control, the tab among them, U+007F, a C1 control, U+2028, U+2029, U+FFFE or U+FFFF."""
    for c in text[start:end]:
        if c < ' ' or '\x7f' <= c <= '\x9f' or c in '\u2028\u2029\ufffe\uffff':
            return False
    return True


def _is_plain_key(text: str, start: int, end: int, flow: bool) -> bool:
    """§3 step 4. Whether the candidate from start to end of the line text is a plain key candidate.

    It is no name, but a plain scalar on one line for YAML (YAML 1.2.2 §7.3.3) as a block key or, with flow, as a
    flow key, which the YAML readers read as the string of that spelling. A hash after a space and a colon before
    one end the separator search (§3 step 1), so neither stands in a candidate.
    """
    if start == end:
        return False
    first = text[start]
    # A dash starts a plain scalar before a character that is no white space, as do the other two in a block.
    if first == '-' or not flow and first in '?:':
        if padding(text, start + 1):
            return False
    elif first in _YAML_INDICATORS:
        return False
    # The YAML 1.1 readers end a plain scalar at a question mark in a flow collection.
    if flow and any(c in '?,[]{}' for c in text[start + 1:end]):
        return False
    # A document marker stands at the start of a line, before white space.
    if start == 0 and text.startswith(('---', '...')) and padding(text, 3):
        return False
    candidate = text[start:end]
    digits = candidate.replace('_', '')
    # The merge key is no string for a YAML 1.1 reader.
    return candidate != '<<' and not _YAML_TYPED_NUMBER.fullmatch(digits) and not _YAML_TYPED_DATE.fullmatch(digits)


@dataclass
class Key:
    start: int
    end: int
    colon: int
    padding_start: int
    # Why an unquoted key requires quotes (§3 step 3): 'typed' for a typed scalar, 'plain' for a plain key candidate.
    needs_quotes: str | None
    valid: bool
    spelling: str
    # In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed over.
    wide_before_hash: tuple[int, ...] = ()


# The key candidate before the colon, in a flow collection or in a block.
def key_at(text: str, start: int, colon: int, raw_start: int, flow: bool) -> Key:
    # Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
    end = trim_end(text, start, colon)
    quoted = quote(look_ahead(text, start))
    last = trim_padding(text, raw_start, colon)
    candidate = text[start:end]
    typed = TYPED_PREFIX.match(candidate) is not None and key_requires_quotes(candidate)
    name = is_valid_unquoted_key(candidate)
    # A YAML reader refuses a tab in the padding on either side of a plain key, a character that YAML does not print
    # also in the whitespace that the spelling keeps, and a key whose colon stands too far beyond its start.
    before = raw_start
    while before > 0 and padding(text, before - 1):
        before -= 1
    plain = (not quoted and not typed and not name and _is_plain_key(text, start, end, flow)
             and _is_printable(text, before, colon) and colon - raw_start <= _YAML_IMPLICIT_KEY)
    has_wide_edge = raw_start < start or end < last
    # A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
    valid = (quote_end(text, start, end) == end - 1 and (start > raw_start or end == last) if quoted
             else typed or plain or name or start == end and raw_start < start)
    # A key with wide whitespace at an edge has the diagnostic of that edge, and is text with it.
    needs_quotes = None if has_wide_edge else 'typed' if typed else 'plain' if plain else None
    return Key(start=raw_start, end=last, colon=colon, valid=valid, padding_start=end,
               spelling=text[raw_start:last] if has_wide_edge else candidate, needs_quotes=needs_quotes)


# §3 step 1. The separator search stops at the comment boundary of the line's slice (§4.1 step 3), which starts at
# raw_start, before any whitespace the key candidate sets aside. Counting top-level entries precedes every local
# diagnostic (§2 step 4), so the search records the wide whitespace it meets before a hash in a recognised key, and
# check_key reports it. A skipped line needs no such check, and an item kept as text is scanned as a value.
def block_key(text: str, start: int, raw_start: int | None = None) -> Key | None:
    if ':' not in text:
        return None
    if raw_start is None:
        raw_start = start
    end = len(text)
    from_ = start
    if quote(look_ahead(text, raw_start)):
        close = quote_end(text, start, end)
        if close == end:
            return None
        from_ = close + 1
    wide_before_hash: list[int] | None = None
    if '#' in text:
        wide_before_hash = []
        end = comment_start(text, CommentScan(raw_start, on_wide=wide_before_hash.append), from_)
    i = text.find(':', from_, end)
    while i >= 0:
        if i + 1 == len(text) or separator(text, i):
            key = key_at(text, start, i, raw_start, False)
            # A hash after the separator belongs to the value, whose own scan reports it.
            if key.valid and wide_before_hash:
                key.wide_before_hash = tuple(offset for offset in wide_before_hash if offset < i)
            return key
        i = text.find(':', i + 1, end)
    return None


# §3 step 2. Diagnose the key's comment scan and its edge before applying invalid-key recovery.
def check_key(text: str, key: Key, ctx: Context, line: int) -> bool:
    for offset in key.wide_before_hash:
        check_padding(text[offset], ctx, line)
    check_padding(text[key.padding_start:key.colon], ctx, line)
    return key.valid


# §10.1. The nested form of a dotted candidate whose components strict mode reads as keys.
def _nested_form(candidate: str) -> str | None:
    parts = candidate.split('.')
    if len(parts) > 1 and all(is_valid_unquoted_key(part) and not key_requires_quotes(part) and len(part) <= KEY_LENGTH
                              for part in parts):
        return f'{quote_preview(parts[0] + ":")} with {quote_preview(parts[1] + ":")} indented below it'
    return None


# §10.1. The first key of an object item says so: YAML reads a mapping there, where the author of a sentence with a
# colon meant a string.
def _plain_key_hint(spelling: str, first_of_item: bool) -> str:
    if first_of_item:
        return 'Quote the key for a mapping, or quote the whole item for a string'
    nested = _nested_form(spelling)
    return f'Quote the key to keep its spelling, or write {nested}' if nested else 'Quote the key to keep its spelling'


# §3 step 3. Called only after ownership, kind and lexical validity are established.
def member_name(text: str, key: Key, parent: Value, ctx: Context, line: int, first_of_item: bool = False) -> str:
    if key.needs_quotes == 'typed':
        recover(ctx, 'UNSUPPORTED_YAML', line, f'typed YAML key: {quote_preview(key.spelling)}',
                hint='Quote the key to keep its spelling')
    elif key.needs_quotes == 'plain':
        recover(ctx, 'UNSUPPORTED_YAML', line,
                f'plain YAML key{" in sequence item" if first_of_item else ""}: {quote_preview(key.spelling)}',
                hint=_plain_key_hint(key.spelling, first_of_item))
    name = decode(text, key.start, key.end - 1, ctx, line) if quote(text[key.start]) else key.spelling
    if len(name) > KEY_LENGTH:
        limit('key length', KEY_LENGTH, line, key.spelling)
    if name in parent.entries:
        recover(ctx, 'DUPLICATE_KEY', line, f'duplicate key: {quote_text(name)}', key=name)
    return name


# §10.1. Use only the already delimited candidate for diagnostic hints.
def key_hint(candidate: str, has_separator: bool = True) -> str | None:
    if candidate and white(candidate, 0):
        return f'U+{ord(candidate[0]):04X} before key. Use spaces for indentation'
    candidate = candidate.rstrip(WHITESPACE_CHARACTERS)
    if candidate.startswith('%'):
        return 'Remove the YAML directive and strip surrounding front matter delimiters'
    if candidate == '---' or candidate == '...':
        return 'YAML document marker. Strip surrounding front matter delimiters'
    wide = candidate.find('\uff1a')  # FULLWIDTH COLON
    if wide > 0 and is_valid_unquoted_key(candidate[:wide]):
        return 'Use U+003A followed by a space, tab or line end'
    if not has_separator:
        return None
    if candidate == '<<':
        return 'YAML merge keys are unsupported'
    nested = _nested_form(candidate)
    if nested:
        return f'Write {nested}'
    if any(white(c, 0) for c in candidate):
        return 'Quote a key containing whitespace'
    first = look_ahead(candidate, 0)
    if quote(first) or first in ('[', '{'):
        return None
    for c in candidate:
        if not is_key_character(c):
            return f'Quote a key containing {quote_text(c)}'
    if candidate and not is_key_initial(candidate[0]):
        return f'Quote a key starting with {quote_text(candidate[0])}'
    return None
