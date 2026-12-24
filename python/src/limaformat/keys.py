from __future__ import annotations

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


@dataclass
class Key:
    start: int
    end: int
    colon: int
    padding_start: int
    typed: bool
    valid: bool
    spelling: str
    # In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed over.
    wide_before_hash: tuple[int, ...] = ()


def key_at(text: str, start: int, colon: int, raw_start: int) -> Key:
    # Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
    end = trim_end(text, start, colon)
    quoted = quote(look_ahead(text, start))
    last = trim_padding(text, raw_start, colon)
    candidate = text[start:end]
    typed = TYPED_PREFIX.match(candidate) is not None and key_requires_quotes(candidate)
    has_wide_edge = raw_start < start or end < last
    # A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
    valid = (quote_end(text, start, end) == end - 1 and (start > raw_start or end == last) if quoted
             else typed or is_valid_unquoted_key(candidate) or start == end and raw_start < start)
    return Key(start=raw_start, end=last, colon=colon, valid=valid, padding_start=end,
               spelling=text[raw_start:last] if has_wide_edge else candidate, typed=typed and not has_wide_edge)


# §3 step 1. The separator search stops at the comment boundary of the line's slice (§4.1 step 3), which starts at
# raw_start, before any whitespace the key candidate sets aside. Counting top-level entries precedes every local
# diagnostic (§2 step 4), so the search records the wide whitespace it meets before a hash in a recognised key, and
# check_key reports it. A skipped line needs no such check, and an item kept as text is scanned as a value.
def block_key(text: str, start: int, raw_start: int | None = None) -> Key | None:
    if raw_start is None:
        raw_start = start
    wide_before_hash: list[int] = []
    scan = CommentScan(raw_start, on_wide=wide_before_hash.append)
    from_ = start
    if quote(look_ahead(text, raw_start)):
        close = quote_end(text, start, len(text))
        if close == len(text):
            return None
        from_ = close + 1
    end = comment_start(text, scan, from_)
    i = text.find(':', from_, end)
    while i >= 0:
        if i + 1 == len(text) or separator(text, i):
            key = key_at(text, start, i, raw_start)
            # A hash after the separator belongs to the value, whose own scan reports it.
            if key.valid:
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


# §3 step 3. Called only after ownership, kind and lexical validity are established.
def member_name(text: str, key: Key, parent: Value, ctx: Context, line: int) -> str:
    if key.typed:
        recover(ctx, 'UNSUPPORTED_YAML', line, f'typed YAML key: {quote_preview(key.spelling)}',
                hint='Quote the key to keep its spelling')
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
    parts = candidate.split('.')
    if len(parts) > 1 and all(is_valid_unquoted_key(part) for part in parts):
        return f'Write {quote_preview(parts[0] + ":")} with {quote_preview(parts[1] + ":")} indented below it'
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
