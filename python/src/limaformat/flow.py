from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from .chars import (CommentScan, comment_start, look_ahead, skip_padding, skip_space, starts_comment, trim_end,
                    trim_padding)
from .errors import Diagnostic, LimaError, check_padding, line_message, quote_preview, recover
from .keys import Key, check_key, explicit_key, key_at, key_hint, member_name, quote, quote_end, separator
from .limits import STRING_LENGTH, limit
from .reader import Reader, plain, quoted_text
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
    frames: dict[int, Frame]
    end: int


@dataclass
class Scan:
    start: int
    end: int
    flow: Match | None
    has_comment: bool


# §4.1 step 4. Trimming removes padding only. Other whitespace at the edge is reported and stays text (§1).
def _value_end(text: str, start: int, end: int, ctx: Reader, line: int) -> int:
    last = trim_padding(text, start, end)
    check_padding(text[trim_end(text, start, last):last], ctx, line)
    return last


# §4.1. Only a leading quote or flow opener can protect a hash in a value. A caller that has already diagnosed
# leading whitespace passes the end of that run as checked.
def scan_inline(line: Line, start: int, ctx: Reader, checked: int | None = None) -> Scan:
    text = line.text
    if checked is None:
        checked = start
    check_padding(text[checked:skip_space(text, checked, len(text))], ctx, line.number)
    opener = look_ahead(text, start)
    is_flow = opener == '[' or opener == '{'
    flow = None
    end = len(text)
    # Flow matching finds item boundaries even on lines without a hash.
    if is_flow or text.find('#', start) >= 0:
        def on_wide(i: int) -> None:
            check_padding(text[i], ctx, line.number)

        scan = CommentScan(start, on_wide=on_wide)
        if is_flow:
            flow = _match_collection(text, start, scan, not ctx.strict)
            end = flow.end
        else:
            # An unclosed quote runs to the line end, so no hash follows it.
            from_ = quote_end(text, start, end) + 1 if quote(opener) else start
            end = comment_start(text, scan, from_)
    return Scan(start=start, end=_value_end(text, start, end, ctx, line.number), flow=flow,
                has_comment=end < len(text))


def _open(text: str, stack: list[Frame], frames: dict[int, Frame], i: int, collection: bool) -> None:
    frame = Frame(closer=']' if text[i] == '[' else '}', collection=collection, at_start=collection,
                  item_start=i + 1)
    stack.append(frame)
    if collection:
        frames[i] = frame


# §4.2. Match once, recording each collection's item and separator boundaries, and find the comment boundary.
# Balancing pairs inside plain text never introduce item starts. After the outer close, a mismatched closer or the line
# end, the rest of the line is plain text. On recovery the value of a pair in a sequence can start with a quote.
def _match_collection(text: str, start: int, scan: CommentScan, pair_values: bool) -> Match:
    frames: dict[int, Frame] = {}
    stack: list[Frame] = []
    _open(text, stack, frames, start, True)
    i = start + 1
    while i < len(text):
        c = text[i]
        if c == ' ' or c == '\t':
            i += 1
            continue
        if c == '#' and starts_comment(text, scan, i):
            return Match(frames, i)
        top = stack[-1]
        at_start = top.at_start
        top.at_start = False
        if at_start and quote(c):
            i = quote_end(text, i, len(text))
            if i == len(text):
                break
        elif c == '[' or c == '{':
            # A collection starts a sequence item or follows a mapping member's separator.
            _open(text, stack, frames, i, at_start and (top.closer == ']') == (top.colon < 0))
        elif c == ']' or c == '}':
            if c != top.closer:
                break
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
                top.at_start = top.closer == '}' or pair_values
            elif top.closer == ']' and look_ahead(text, i + 1) in (',', '[', ']', '{', '}'):
                top.colon = i
        i += 1
    return Match(frames, comment_start(text, scan, i))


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
        tokens = []
        value = quoted_text(ctx, line, start, end - 1, text[start], tokens, 0)
        if len(value) > STRING_LENGTH:
            limit('string length', STRING_LENGTH, line.number, text[start:end])
        return Value(ctx, 'string', value=value, tokens=tokens, quoted=True)
    frame = state.scan.flow.frames.get(start) if state.scan.flow is not None else None
    if frame is None:
        spelling = text[start:end]
        if explicit_key(text, start, end, ctx, line.number):
            return plain(ctx, line, start, end)
        if level > 0 and (spelling == '|' or spelling == '|-'):
            recover(ctx, 'UNSUPPORTED_YAML', line.number, 'block scalar header in flow collection',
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


# §4.2 steps 5–6. Read the value after a valid key's separator and add the member. A caller that has already checked
# the item's trailing edge passes the trimmed end.
def _read_member(state: _FlowReader, parent: Value, key: Key, item: Item, level: int,
                 checked_end: int | None = None) -> None:
    ctx, line = state.ctx, state.line
    text = line.text
    name = member_name(text, key, parent, ctx, line.number)
    bound = item.end if checked_end is None else checked_end
    start = skip_padding(text, key.colon + 1, bound)
    check_padding(text[start:skip_space(text, start, trim_padding(text, start, bound))], ctx, line.number)
    end = _value_end(text, start, bound, ctx, line.number) if checked_end is None else checked_end
    parent.entries[name] = _read(state, start, end, level + 1, False)


# §4.2 step 5. On recovery, a sequence item with a valid key, Lima's separator and no collection as its value is the
# mapping YAML reads: that one pair. Its key and value are read as any member's. Any other item stays text.
def _read_pair(state: _FlowReader, item: Item, first: int, key_start: int, end: int, level: int) -> Value | None:
    ctx, line = state.ctx, state.line
    text = line.text
    key = key_at(text, key_start, item.colon, first, True)
    opener = look_ahead(text, skip_padding(text, item.colon + 1, end))
    if not separator(text, item.colon) or not key.valid or opener == '[' or opener == '{':
        return None
    check_key(text, key, ctx, line.number)
    pair = mapping(ctx)
    _read_member(state, pair, key, item, level, end)
    return pair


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
                # The item's trailing edge is checked before the whole mapping becomes text.
                _value_end(text, first, item.end, ctx, line.number)
                if not explicit:
                    recover(ctx, 'INVALID_FLOW_SYNTAX', line.number,
                            f'missing flow mapping separator: {quote_preview(text[first:last])}')
                return plain(ctx, line, start, end)
            if explicit:
                continue
            key = key_at(text, key_start, item.colon, first, True)
            if not check_key(text, key, ctx, line.number):
                recover(ctx, 'INVALID_FLOW_SYNTAX', line.number,
                        f'invalid flow mapping key: {quote_preview(key.spelling)}', hint=key_hint(key.spelling))
                continue
            _read_member(state, parent, key, item, level)
        else:
            value_end = _value_end(text, first, item.end, ctx, line.number)
            child = None
            if item.colon >= 0:
                if not explicit_key(text, first, last, ctx, line.number):
                    recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'implicit mapping in flow sequence',
                            hint='Quote the item or write {key: value}')
                    child = _read_pair(state, item, first, key_start, value_end, level)
                if child is None:
                    child = plain(ctx, line, first, value_end)
            else:
                child = _read(state, first, value_end, level + 1, True)
            parent.items.append(child)
    return parent


def read_inline(ctx: Reader, line: Line, scan: Scan) -> Value:
    return _read(_FlowReader(ctx, line, scan), scan.start, scan.end, 0, False)
