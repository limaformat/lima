from __future__ import annotations

from typing import Callable

from .block_scalar import Cursor, folded_scalar, literal_scalar
from .chars import look_ahead, padding, skip_padding, skip_space, trim, white
from .document import Line, document_lines
from .errors import Diagnostic, LimaError, check_padding, line_message, quote_preview, recover
from .flow import read_inline, scan_inline
from .keys import Key, block_key, check_key, explicit_key, key_hint, member_name, quote
from .limits import DEPTH, limit
from .quoted_lines import quoted_lines
from .reader import Reader, plain
from .scalars import BLOCK_SCALAR_HINT
from .tokens import Token
from .value import Value, mapping, nil, sequence


# §1. An item dash is followed by padding or the line end. Other whitespace after it is text.
def _dash(text: str, i: int) -> bool:
    return look_ahead(text, i) == '-' and (i + 1 == len(text) or padding(text, i + 1))


# §1. Where an item could begin, other whitespace after a dash is reported. It stays text, so no item begins.
def _check_dash_gap(text: str, i: int, ctx: Reader, line: int) -> None:
    if look_ahead(text, i) == '-' and white(text, i + 1) and not padding(text, i + 1):
        check_padding(text[i + 1], ctx, line)


def read_document(source: str | bytes, ctx: Reader) -> tuple[Value, bool]:
    lines = document_lines(source)
    root = mapping(ctx)
    state = _BlockReader(ctx, lines)
    _read_structures(state, root)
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


def _is_literal_header(text: str) -> bool:
    return text == '|' or text == '|-'


def _is_folded_header(text: str) -> bool:
    return text == '>' or text == '>-'


# §5.1 step 1. Consume trivia without changing the owner of the next line.
def _peek(state: _BlockReader) -> Line | None:
    ctx = state.ctx
    while state.line_index < len(state.lines):
        line = state.lines[state.line_index]
        first = line.content_start
        if first < len(line.text) and line.text[first] != '#':
            if line.text[line.indent] != '\t':
                return line
            recover(ctx, 'INVALID_INDENTATION', line.number, f'U+0009 in indentation: {quote_preview(trim(line.text))}',
                    hint='Indent with spaces')
        state.line_index += 1
    return None


def _entry(state: _BlockReader, parent: Value, key: Key, line: Line, stack: list[_Frame],
           column: int | None = None, first_of_item: bool = False) -> None:
    ctx = state.ctx
    if column is None:
        column = line.indent
    text = line.text
    name = member_name(text, key, parent, ctx, line.number, first_of_item)
    start = skip_padding(text, key.colon + 1, len(text))
    quoted = quoted_lines(state, column, line, start, ctx)
    if quoted is not None:
        parent.entries[name] = quoted
        return
    scan = scan_inline(line, start, ctx)
    spelling = text[start:scan.end]
    value = None
    if _is_literal_header(spelling):
        if scan.has_comment:
            recover(ctx, 'UNSUPPORTED_YAML', line.number, 'comment after block scalar header',
                    hint=BLOCK_SCALAR_HINT)
            value = plain(ctx, line, start, scan.end, spelling)
        else:
            value = literal_scalar(state, column, line, ctx, spelling)
    elif _is_folded_header(spelling) and not scan.has_comment:
        # §4.1 step 1. YAML defines the folded body. Where YAML rejects it, the header is the scalar of §6 step 1.
        value = folded_scalar(state, column, line, ctx, spelling)
        if value is None:
            value = read_inline(ctx, line, scan)
    elif scan.start < scan.end:
        value = read_inline(ctx, line, scan)
    else:
        next_line = _peek(state)

        def assign(child: Value) -> None:
            parent.entries[name] = child

        if next_line is not None and next_line.indent > column:
            stack.append(_Block(next_line.indent, None, False, assign))
            return
        if next_line is not None and next_line.indent == column and _dash(next_line.text, column):
            stack.append(_Block(column, sequence(ctx), True, assign))
            return
    parent.entries[name] = value if value is not None else nil(ctx)


def _skipped(state: _BlockReader, line: Line, unrecognised: bool = False, key: Key | None = None) -> None:
    ctx = state.ctx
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
def _mapping_member(state: _BlockReader, line: Line, parent: Value | None, stack: list[_Frame]) -> Value | None:
    ctx = state.ctx
    if explicit_key(line.text, line.indent, len(line.text), ctx, line.number):
        return parent
    key_start = skip_space(line.text, line.indent, len(line.text))
    key = line.top_key if line.indent == 0 else block_key(line.text, key_start, line.indent)
    if key is not None:
        check_padding(line.text[line.indent:key_start], ctx, line.number)
    if key is None or not check_key(line.text, key, ctx, line.number):
        _skipped(state, line, line.indent == 0 or key is not None or quote(look_ahead(line.text, line.indent)), key)
        return parent
    if parent is None:
        parent = mapping(ctx)
    _entry(state, parent, key, line, stack)
    return parent


def _object_item(state: _BlockReader, line: Line, first_key: Key, stack: list[_Frame]) -> Value:
    parent = mapping(state.ctx)
    column = first_key.start
    stack.append(_ObjectItem(line, column, parent))
    _entry(state, parent, first_key, line, stack, column, True)
    return parent


# §5.2. A second dash owns its skipped body. A single bare dash owns none.
def _item(state: _BlockReader, line: Line, stack: list[_Frame]) -> Value:
    ctx = state.ctx
    text = line.text
    start = skip_padding(text, line.indent + 1, len(text))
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
    _check_dash_gap(text, start, ctx, line.number)
    if _dash(text, start):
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
                return _object_item(state, line, key, stack)
            recover(ctx, 'UNRECOGNIZED_LINE', line.number, f'invalid key in sequence item: {quote_preview(trim(text))}',
                    hint=key_hint(key.spelling))
        scan = scan_inline(line, start, ctx, key_start)
        return plain(ctx, line, scan.start, scan.end)
    # §4.1 step 1. The members of the item's sequence stand at the offset of its dash.
    quoted = quoted_lines(state, line.indent, line, start, ctx)
    if quoted is not None:
        return quoted
    scan = scan_inline(line, start, ctx)
    if _is_literal_header(text[start:scan.end]):
        recover(ctx, 'UNSUPPORTED_YAML', line.number,
                f'bare block scalar in sequence item: {quote_preview(text[line.indent:scan.end])}',
                hint='Put multiline text under a mapping key with | or |-, or quote a one-line string')
    return read_inline(ctx, line, scan)


# §5.1. The open structures form a stack, innermost last. The reference recurses once per nested structure; the
# document byte limit (§7) allows a few hundred, beyond Python's default recursion limit, and §2 checks the depth only
# after the whole document is read. A frame reads the next line its structure owns, pushing a frame for a nested
# block, and hands its value to its owner when a line closes it. The enclosing frame then retries that line.
def _read_structures(state: _BlockReader, root: Value) -> None:
    stack: list[_Frame] = [_Block(0, root, False, None)]
    while stack:
        frame = stack[-1]
        if not frame.read(state, stack):
            stack.pop()
            frame.close(state.ctx)


class _Block:
    """§5.1 steps 4–5: a block at base b. Unless a parent is given, its first member fixes its kind."""

    def __init__(self, base: int, parent: Value | None, compact: bool, owner: Callable[[Value], None] | None):
        self.base = base
        self.parent = parent
        self.compact = compact
        self.owner = owner

    # Retry by leaving state.line_index untouched at dedent.
    def read(self, state: _BlockReader, stack: list[_Frame]) -> bool:
        ctx = state.ctx
        line = _peek(state)
        if line is None:
            return False
        is_item = _dash(line.text, line.indent)
        if line.indent < self.base or self.compact and line.indent == self.base and not is_item:
            return False
        state.line_index += 1
        if line.indent > self.base:
            _skipped(state, line)
        elif is_item:
            if self.parent is not None and self.parent.kind == 'mapping':
                _skipped(state, line, self.base == 0)
            else:
                if self.parent is None:
                    self.parent = sequence(ctx)
                self.parent.items.append(_item(state, line, stack))
        else:
            _check_dash_gap(line.text, line.indent, ctx, line.number)
            if self.parent is not None and self.parent.kind == 'array':
                _skipped(state, line)
            else:
                self.parent = _mapping_member(state, line, self.parent, stack)
        return True

    def close(self, ctx: Reader) -> None:
        value = self.parent if self.parent is not None else nil(ctx)
        if self.owner is not None:
            self.owner(value)


class _ObjectItem:
    """§5.1 step 3. The first key's physical offset owns object-item siblings, including after that first key takes
    a child or compact sequence. The item's mapping is already in its sequence."""

    def __init__(self, line: Line, column: int, parent: Value):
        self.line = line
        self.column = column
        self.parent = parent

    def read(self, state: _BlockReader, stack: list[_Frame]) -> bool:
        next_line = _peek(state)
        if next_line is None or next_line.indent <= self.line.indent:
            return False
        state.line_index += 1
        if next_line.indent == self.column and not _dash(next_line.text, next_line.indent):
            _mapping_member(state, next_line, self.parent, stack)
            return True
        _skipped(state, next_line)
        return next_line.indent >= self.column

    def close(self, ctx: Reader) -> None:
        pass


_Frame = _Block | _ObjectItem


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
