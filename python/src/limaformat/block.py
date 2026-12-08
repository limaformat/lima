from __future__ import annotations

import sys

from .block_scalar import Cursor, block_scalar
from .chars import look_ahead, padding, skip_padding, skip_space, trim, white
from .document import Line, document_lines
from .errors import Diagnostic, LimaError, check_padding, line_message, quote_preview, recover
from .flow import read_inline, scan_inline
from .keys import Key, block_key, check_key, explicit_key, key_hint, member_name, quote
from .limits import DEPTH, limit
from .reader import Reader, plain
from .scalars import BLOCK_SCALAR_HINT
from .tokens import Token
from .value import Value, mapping, nil, sequence


def _dash(text: str, i: int) -> bool:
    return look_ahead(text, i) == '-' and (i + 1 == len(text) or white(text, i + 1))


# The block reader recurses once per nested structure, as the reference does, taking at most four frames for each.
# The document byte limit (§7) allows a few hundred nested structures, more than Python's default recursion limit
# leaves room for. Raise the limit when needed, never lower it.
_NESTING_FRAMES = 4 * 400


def _reserve_stack() -> None:
    depth = 0
    frame = sys._getframe()
    while frame is not None:
        depth += 1
        frame = frame.f_back
    if sys.getrecursionlimit() < depth + _NESTING_FRAMES:
        sys.setrecursionlimit(depth + _NESTING_FRAMES)


def read_document(source: str | bytes, ctx: Reader) -> tuple[Value, bool]:
    lines = document_lines(source)
    root = mapping(ctx)
    state = _BlockReader(ctx, lines)
    _reserve_stack()
    _block(state, 0, root)
    invalid: list[Token] = []
    has_tokens = _check_depth(root, 0, invalid)
    # Only surviving strings participate. Report them in source order.
    if invalid and (ctx.strict or ctx.on_warning is not None):
        invalid.sort(key=lambda token: (token.line.number, token.physical))
        for token in invalid:
            line = token.line.number
            message = line_message(line, f'invalid reference opener: {token.token}', 'Use $$ for a literal dollar')
            diagnostic = Diagnostic('INVALID_REFERENCE_SYNTAX', message, line=line, column=token.physical + 1,
                                    token=token.token)
            if ctx.strict:
                raise LimaError(diagnostic)
            ctx.on_warning(diagnostic)
    return root, has_tokens


class _BlockReader(Cursor):
    def __init__(self, ctx: Reader, lines: list[Line]):
        super().__init__(lines)
        self.ctx = ctx


def _is_block_scalar_header(text: str) -> bool:
    return text == '|' or text == '|-'


# §5.1 step 1. Consume trivia without changing the owner of the next line.
def _peek(state: _BlockReader) -> Line | None:
    ctx = state.ctx
    while state.line_index < len(state.lines):
        line = state.lines[state.line_index]
        first = line.content_start
        if first == len(line.text) or line.text[first] == '#':
            check_padding(line.text[line.indent:first], ctx, line.number)
        else:
            if line.text[line.indent] != '\t':
                return line
            recover(ctx, 'INVALID_INDENTATION', line.number, f'U+0009 in indentation: {quote_preview(trim(line.text))}',
                    warn=True, hint='Indent with spaces')
        state.line_index += 1
    return None


def _entry(state: _BlockReader, parent: Value, key: Key, line: Line, column: int | None = None) -> None:
    ctx = state.ctx
    if column is None:
        column = line.indent
    text = line.text
    name = member_name(text, key, parent, ctx, line.number)
    start = skip_padding(text, key.colon + 1, len(text))
    scan = scan_inline(line, start, ctx)
    spelling = text[start:scan.end]
    value = None
    if _is_block_scalar_header(spelling):
        if scan.has_comment:
            recover(ctx, 'UNSUPPORTED_YAML', line.number, 'comment after block scalar header', warn=True,
                    hint=BLOCK_SCALAR_HINT)
            value = plain(ctx, line, start, scan.end, spelling)
        else:
            value = block_scalar(state, column, line, ctx, spelling)
    elif scan.start < scan.end:
        value = read_inline(ctx, line, scan)
    else:
        next_line = _peek(state)
        if next_line is not None and next_line.indent > column:
            value = _block(state, next_line.indent)
        elif next_line is not None and next_line.indent == column and _dash(next_line.text, column):
            value = _block(state, column, sequence(ctx), True)
    parent.entries[name] = value if value is not None else nil(ctx)


def _skipped(state: _BlockReader, line: Line, unrecognised: bool = False, key: Key | None = None) -> None:
    ctx = state.ctx
    if ctx.strict:
        spelling = quote_preview(trim(line.text))
        if unrecognised:
            recover(ctx, 'UNRECOGNIZED_LINE', line.number, f'unrecognised line: {spelling}',
                    hint=key_hint(key.spelling if key is not None else line.text[line.indent:], key is not None))
        else:
            hint = key_hint(line.text[line.indent:], False)
            recover(ctx, 'INVALID_INDENTATION', line.number, f'unexpected indentation: {spelling}',
                    hint=hint if hint is not None else 'Use a mapping key with | or |- for multiline text')


# At an accepted mapping offset an invalid candidate and an ordinary non-member have distinct diagnostics. Neither
# fixes an undecided kind.
def _mapping_member(state: _BlockReader, line: Line, parent: Value | None = None) -> Value | None:
    ctx = state.ctx
    if explicit_key(line.text, line.indent, len(line.text), ctx, line.number):
        return parent
    key = line.top_key if line.indent == 0 else block_key(line.text, line.indent)
    if key is None or not check_key(line.text, key, ctx, line.number):
        _skipped(state, line, line.indent == 0 or key is not None or quote(look_ahead(line.text, line.indent)), key)
        return parent
    if parent is None:
        parent = mapping(ctx)
    _entry(state, parent, key, line)
    return parent


# §5.1 step 3. The first key's physical offset owns object-item siblings, including after that first key takes a
# child or compact sequence.
def _object_item(state: _BlockReader, line: Line, first_key: Key) -> Value:
    ctx = state.ctx
    parent = mapping(ctx)
    column = first_key.start
    _entry(state, parent, first_key, line, column)
    while (next_line := _peek(state)) is not None and next_line.indent > line.indent:
        state.line_index += 1
        if next_line.indent == column and not _dash(next_line.text, next_line.indent):
            _mapping_member(state, next_line, parent)
        else:
            _skipped(state, next_line)
            if next_line.indent < column:
                break
    return parent


# §5.2. A second dash owns its skipped body. A single bare dash owns none.
def _item(state: _BlockReader, line: Line) -> Value:
    ctx = state.ctx
    text = line.text
    prefix_end = line.indent + 1
    start = (skip_padding(text, prefix_end, len(text)) if padding(text, prefix_end)
             else skip_space(text, prefix_end, len(text)))
    if start == len(text):
        return nil(ctx)
    opener = text[start]
    if opener == '[' or opener == '{':
        scan = scan_inline(line, start, ctx)
        if opener != '[' or scan.flow.frames[start].close != scan.end - 1:
            return read_inline(ctx, line, scan)
        recover(ctx, 'INVALID_FLOW_SYNTAX', line.number,
                f'sequence inside block sequence: {quote_preview(text[scan.start:scan.end])}')
        return nil(ctx)
    if _dash(text, start):
        check_padding(look_ahead(text, start + 1), ctx, line.number)
        recover(ctx, 'INVALID_INDENTATION', line.number, f'nested block sequence: {quote_preview(trim(text))}')
        while (next_line := _peek(state)) is not None and next_line.indent > line.indent:
            state.line_index += 1
        return nil(ctx)
    key_start = skip_space(text, start, len(text))
    key = block_key(text, key_start, start)
    if key is not None:
        check_padding(text[start:key_start], ctx, line.number)
        if not explicit_key(text, start, len(text), ctx, line.number):
            if check_key(text, key, ctx, line.number):
                return _object_item(state, line, key)
            recover(ctx, 'UNRECOGNIZED_LINE', line.number, f'invalid key in sequence item: {quote_preview(trim(text))}',
                    warn=True, hint=key_hint(key.spelling))
        scan = scan_inline(line, start, ctx, key_start)
        return plain(ctx, line, scan.start, scan.end)
    scan = scan_inline(line, start, ctx)
    if _is_block_scalar_header(text[start:scan.end]):
        recover(ctx, 'UNSUPPORTED_YAML', line.number,
                f'bare block scalar in sequence item: {quote_preview(text[line.indent:scan.end])}', warn=True,
                hint='Put multiline text under a mapping key with | or |-, or quote a one-line string')
    return read_inline(ctx, line, scan)


# §5.1 steps 4–5. Retry by leaving state.line_index untouched at dedent.
def _block(state: _BlockReader, base: int, parent: Value | None = None, compact: bool = False) -> Value:
    ctx = state.ctx
    while (line := _peek(state)) is not None:
        is_item = _dash(line.text, line.indent)
        if line.indent < base or compact and line.indent == base and not is_item:
            break
        state.line_index += 1
        if line.indent > base:
            _skipped(state, line)
        elif is_item:
            check_padding(look_ahead(line.text, line.indent + 1), ctx, line.number)
            if parent is not None and parent.kind == 'mapping':
                _skipped(state, line, base == 0)
                continue
            if parent is None:
                parent = sequence(ctx)
            parent.items.append(_item(state, line))
        elif parent is not None and parent.kind == 'array':
            _skipped(state, line)
        else:
            parent = _mapping_member(state, line, parent)
    return parent if parent is not None else nil(ctx)


# §2 steps 5–6. Check depth and look for tokens on surviving members.
def _check_depth(value: Value, level: int, invalid: list[Token]) -> bool:
    if value.kind != 'mapping' and value.kind != 'array':
        if value.kind != 'string' or not value.tokens:
            return False
        invalid.extend(token for token in value.tokens if token.kind == 'invalid')
        return True
    if level > DEPTH:
        limit('container depth', DEPTH, 1)
    has_tokens = False
    for child in value.entries.values() if value.kind == 'mapping' else value.items:
        if _check_depth(child, level + 1, invalid):
            has_tokens = True
    return has_tokens
