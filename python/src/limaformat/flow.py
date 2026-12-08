from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from .chars import (comment_after_close, comment_start, look_ahead, skip_padding, skip_space, starts_comment, trim_end,
                    trim_padding)
from .errors import Diagnostic, LimaError, check_padding, line_message, quote_preview, recover
from .keys import check_key, decode, explicit_key, key_at, key_hint, member_name, quote, quote_end, separator
from .limits import STRING_LENGTH, limit
from .reader import Reader, plain
from .scalars import BLOCK_SCALAR_HINT, convert
from .value import Value, mapping, nil, sequence

if TYPE_CHECKING:
    from .document import Line


@dataclass
class Item:
    start: int
    end: int
    colon: int


@dataclass(eq=False)
class Frame:
    closer: str
    collection: bool
    at_start: bool
    item_start: int
    close: int = -1
    colon: int = -1
    items: list[Item] = field(default_factory=list)


@dataclass
class Match:
    tail: int
    frames: dict[int, Frame]
    closed: bool
    comment: int | None


@dataclass
class Scan:
    start: int
    end: int
    flow: Match | None
    has_comment: bool


# Plain text retains wide whitespace on recovery. A delimited value keeps its closing boundary, so padding there
# cannot change its value.
def _value_end(text: str, start: int, end: int, ctx: Reader, line: int) -> int:
    last = trim_padding(text, start, end)
    unpadded = trim_end(text, start, last)
    check_padding(text[unpadded:last], ctx, line)
    c = look_ahead(text, start)
    return unpadded if quote(c) or c == '[' or c == '{' else last


# §4.1. Only a leading quote or flow opener can protect a hash in a value. A caller that has already diagnosed
# leading whitespace passes the end of that run as checked.
def scan_inline(line: Line, start: int, ctx: Reader, checked: int | None = None) -> Scan:
    text = line.text
    if checked is None:
        checked = start

    def on_wide(i: int) -> None:
        check_padding(text[i], ctx, line.number)

    check_padding(text[checked:skip_space(text, checked, len(text))], ctx, line.number)
    opener = look_ahead(text, start)
    tail = start
    flow = None
    if opener == '[' or opener == '{':
        flow = _match_collection(text, start, on_wide)
        tail = flow.tail
    elif quote(opener):
        tail = quote_end(text, start, len(text))
    # A collection scan reports the comment it stopped at. After a closing quote or the outer close, a comment can
    # follow solely whitespace. A scan that stopped at a mismatched closer or the line end closed nothing.
    closed = flow.closed if flow is not None else tail > start
    after = skip_space(text, tail + 1, len(text))
    if flow is not None and flow.comment is not None:
        end = flow.comment
    elif closed and comment_after_close(text, tail, after):
        end = after
    else:
        end = comment_start(text, start, tail, on_wide)
    return Scan(start=start, end=_value_end(text, start, end, ctx, line.number), flow=flow,
                has_comment=end < len(text))


def _open(text: str, stack: list[Frame], frames: dict[int, Frame], i: int, collection: bool) -> None:
    frame = Frame(closer=']' if text[i] == '[' else '}', collection=collection, at_start=collection,
                  item_start=i + 1)
    stack.append(frame)
    if collection:
        frames[i] = frame


# §4.2. Match once, recording each collection's item and separator boundaries. Balancing pairs inside plain text
# never introduce item starts.
def _match_collection(text: str, start: int, on_wide) -> Match:
    frames: dict[int, Frame] = {}
    stack: list[Frame] = []
    _open(text, stack, frames, start, True)
    # The last closing quote or matched closer, after which a comment can follow other whitespace.
    close = -1
    comment = None
    i = start + 1
    while i < len(text):
        c = text[i]
        if c == ' ' or c == '\t':
            i += 1
            continue
        if comment_after_close(text, close, i) or starts_comment(text, start, i, on_wide):
            comment = i
            break
        top = stack[-1]
        at_start = top.at_start
        top.at_start = False
        if at_start and quote(c):
            i = quote_end(text, i, len(text))
            if i == len(text):
                break
            close = i
        elif c == '[' or c == '{':
            _open(text, stack, frames, i, at_start and (top.closer == ']' or top.colon >= 0))
        elif c == ']' or c == '}':
            if c != top.closer:
                break
            close = i
            top.close = i
            if top.collection:
                top.items.append(Item(top.item_start, i, top.colon))
            stack.pop()
            if not stack:
                break
        elif top.collection and c == ',':
            top.items.append(Item(top.item_start, i, top.colon))
            top.item_start = i + 1
            top.colon = -1
            top.at_start = True
        elif top.collection and c == ':' and top.colon < 0:
            if separator(text, i):
                top.colon = i
                top.at_start = top.closer == '}'
            elif top.closer == ']' and look_ahead(text, i + 1) in (',', '[', ']', '{', '}'):
                top.colon = i
        i += 1
    return Match(tail=i, frames=frames, closed=not stack, comment=comment)


class _FlowReader:
    def __init__(self, ctx: Reader, line: Line, scan: Scan):
        self.ctx = ctx
        self.line = line
        self.scan = scan


def _read(state: _FlowReader, start: int, end: int, level: int, mapping_allowed: bool) -> Value:
    ctx, line = state.ctx, state.line
    text = line.text
    if start == end:
        return nil(ctx)
    if quote(text[start]):
        close = quote_end(text, start, end)
        if close != end - 1:
            detail = 'unclosed quoted value' if close == end else 'text after closing quote'
            recover(ctx, 'INVALID_QUOTE', line.number, f'{detail}: {quote_preview(text[start:end])}',
                    hint='Close quoted values on the same line. Use a mapping key with | or |- for multiline text')
            return plain(ctx, line, start, end)
        value = decode(text, start, end - 1, ctx, line.number)
        if len(value) > STRING_LENGTH:
            limit('string length', STRING_LENGTH, line.number, text[start:end])
        return Value(ctx, 'string', value=value)
    frame = state.scan.flow.frames.get(start) if state.scan.flow is not None else None
    if frame is None:
        spelling = text[start:end]
        if explicit_key(text, start, end, ctx, line.number):
            return plain(ctx, line, start, end)
        if level > 0 and (spelling == '|' or spelling == '|-'):
            recover(ctx, 'UNSUPPORTED_YAML', line.number, 'block scalar header in flow collection', warn=True,
                    hint=BLOCK_SCALAR_HINT)
        converted = convert(spelling, ctx, ctx, line.number)
        return converted if converted is not None else plain(ctx, line, start, end, spelling)
    if frame.close != end - 1:
        spelling = quote_preview(text[start:end])
        if frame.close < 0:
            recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, f'unclosed or mismatched flow collection: {spelling}',
                    hint='Close the collection on the same line. For multiple lines, use dash items or indented '
                         'mapping entries')
        else:
            recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, f'text after closing flow collection: {spelling}',
                    hint='Quote the entire value to keep the trailing text')
        return plain(ctx, line, start, end)
    return _read_collection(state, frame, start, end, level, mapping_allowed)


# §4.2 steps 4–6. Read members of the matched frame in source order.
def _read_collection(state: _FlowReader, frame: Frame, start: int, end: int, level: int,
                     mapping_allowed: bool) -> Value:
    ctx, line = state.ctx, state.line
    text = line.text
    is_map = frame.closer == '}'
    if level > 0 and not (mapping_allowed and is_map):
        raise LimaError(Diagnostic('INVALID_FLOW_SYNTAX', line_message(
            line.number, f'forbidden nested collection: {quote_preview(text[start:end])}'), line=line.number))
    parent = mapping(ctx) if is_map else sequence(ctx)
    collection_spelling = None
    for item in frame.items:
        first = skip_padding(text, item.start, item.end)
        last = trim_padding(text, first, item.end)
        key_start = skip_space(text, first, last)
        check_padding(text[first:key_start], ctx, line.number)
        if first == last:
            if len(frame.items) > 1:
                trailing = item.end == frame.close
                detail = 'trailing comma' if trailing else 'empty flow item'
                if collection_spelling is None:
                    collection_spelling = quote_preview(text[start:end])
                recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, f'{detail} in {collection_spelling}')
                if parent.kind == 'array' and not trailing:
                    parent.items.append(nil(ctx))
            continue
        if parent.kind == 'mapping':
            explicit = explicit_key(text, first, last, ctx, line.number)
            if item.colon < 0:
                if not explicit:
                    recover(ctx, 'INVALID_FLOW_SYNTAX', line.number,
                            f'missing flow mapping separator: {quote_preview(text[first:last])}')
                return plain(ctx, line, start, end)
            if explicit:
                continue
            key = key_at(text, key_start, item.colon, first)
            if not check_key(text, key, ctx, line.number):
                recover(ctx, 'INVALID_FLOW_SYNTAX', line.number,
                        f'invalid flow mapping key: {quote_preview(key.spelling)}', warn=True,
                        hint=key_hint(key.spelling))
                continue
            name = member_name(text, key, parent, ctx, line.number)
            first = skip_padding(text, item.colon + 1, item.end)
            check_padding(text[first:skip_space(text, first, last)], ctx, line.number)
            parent.entries[name] = _read(state, first, _value_end(text, first, item.end, ctx, line.number),
                                         level + 1, False)
        else:
            value_end = _value_end(text, first, item.end, ctx, line.number)
            if item.colon >= 0:
                if not explicit_key(text, first, last, ctx, line.number):
                    recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'implicit mapping in flow sequence', warn=True,
                            hint='Quote the item or write {key: value}')
                child = plain(ctx, line, first, value_end)
            else:
                child = _read(state, first, value_end, level + 1, True)
            parent.items.append(child)
    return parent


def read_inline(ctx: Reader, line: Line, scan: Scan) -> Value:
    return _read(_FlowReader(ctx, line, scan), scan.start, scan.end, 0, False)
