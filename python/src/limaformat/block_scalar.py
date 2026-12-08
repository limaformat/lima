from __future__ import annotations

import math
from typing import TYPE_CHECKING

from .chars import padding, trim
from .errors import quote_preview, recover
from .limits import STRING_LENGTH, limit
from .reader import Reader
from .scalars import BLOCK_SCALAR_HINT
from .tokens import Token, scan_tokens
from .value import Value

if TYPE_CHECKING:
    from .document import Line


class Cursor:
    def __init__(self, lines: list[Line]):
        self.lines = lines
        self.line_index = 0


def _literal_empty(text: str) -> bool:
    """§5.3 step 1: an empty line of a literal body holds only spaces and tabs."""
    return not text.strip(' \t')


def _folded_empty(text: str) -> bool:
    """YAML §8.1.1.1: an empty line of a folded body holds only spaces."""
    return not text.strip(' ')


class _Joining:
    """The value of a block scalar while its lines are joined. Each retained line keeps its physical line and offset
    for its tokens (§9.1). A separator, the space or the line breaks that joining supplies, is outside every scanned
    span."""

    def __init__(self, ctx: Reader, header: Line):
        self.ctx = ctx
        self.header = header
        self.pieces: list[str] = []
        self.tokens: list[Token] = []
        self.size = 0
        self.units = 0

    def started(self) -> bool:
        return bool(self.pieces)

    # §7. The string is over the bound as soon as it would be if this line were its last, with the final break it
    # would then have.
    def add(self, separator: str, text: str, line: Line, physical: int, final_break: str) -> None:
        self.size += len(separator) + len(text)
        if self.size + len(final_break) > STRING_LENGTH:
            limit('block scalar length', STRING_LENGTH, self.header.number, trim(self.header.text))
        if self.ctx.references:
            self.tokens.extend(scan_tokens(text, line, physical, self.units + len(separator)))
        self.units += len(separator) + len(text)
        self.pieces.append(separator)
        self.pieces.append(text)

    def scalar(self, final_break: str) -> Value:
        if self.pieces:
            self.pieces.append(final_break)
        return Value(self.ctx, 'string', value=''.join(self.pieces), tokens=self.tokens)


# §5.3 steps 1–4. The body of a literal header is Lima's own.
def literal_scalar(cursor: Cursor, k: int, header: Line, ctx: Reader, marker: str) -> Value:
    lines = cursor.lines
    first = cursor.line_index
    # Locate the first nonempty line before assigning any indentation to blank lines.
    while cursor.line_index < len(lines) and _literal_empty(lines[cursor.line_index].text):
        cursor.line_index += 1
    first_text = cursor.line_index
    indent = lines[first_text].indent if first_text < len(lines) else None
    margin = indent if indent is not None and indent > k else math.inf
    while cursor.line_index < len(lines):
        line = lines[cursor.line_index]
        if line.indent < margin and not _literal_empty(line.text):
            break
        cursor.line_index += 1
    # Step 2 visits every body line before any is joined, so its reports precede a length failure.
    for i in range(first, cursor.line_index):
        line = lines[i]
        # Every nonempty body line reaches the margin in spaces (step 1).
        if '\t' in line.text and _literal_empty(line.text):
            recover(ctx, 'INVALID_INDENTATION', line.number, 'tab on an empty block scalar line',
                    hint='Use only spaces on empty lines')
        elif i < first_text and len(line.text) > margin:
            recover(ctx, 'INVALID_INDENTATION', line.number,
                    'excess indentation on a leading empty block scalar line',
                    hint='Use an empty line or align it with the first text line')
    # Step 4. Clip supplies a final break, also at the end of input. Strip has none.
    final_break = '\n' if marker == '|' else ''
    value = _Joining(ctx, header)
    last_nonempty = False
    pending_breaks = 0
    for i in range(first, cursor.line_index):
        line = lines[i]
        content = '' if line.indent < margin else line.text[margin:]
        if not content:
            pending_breaks += 1
            last_nonempty = False
            continue
        # Step 3. A line that starts with the join marker continues the line before it.
        join = content.startswith('^^')
        text = content[2:] if join else content
        if not text:
            continue
        separator = ' ' if join and last_nonempty else '\n' * (pending_breaks + (1 if value.started() else 0))
        value.add(separator, text, line, margin + len(content) - len(text), final_break)
        last_nonempty = True
        pending_breaks = 0
    return value.scalar(final_break)


# §5.3 step 5. YAML 1.2.2 defines the extent and the value of a folded body, and this function follows YAML's text,
# with the key's offset as the parent indentation. Returns None where YAML rejects the body: nothing is consumed or
# reported then, and the caller reads the header as a scalar.
def folded_scalar(cursor: Cursor, k: int, header: Line, ctx: Reader, marker: str) -> Value | None:
    lines = cursor.lines
    # YAML §8.1.1.1. The first line that is not only spaces fixes the content indentation if it is deeper than the
    # parent, whatever its first character. An empty line before it with more spaces is an error.
    first_text = cursor.line_index
    longest_empty = 0
    while first_text < len(lines) and _folded_empty(lines[first_text].text):
        longest_empty = max(longest_empty, len(lines[first_text].text))
        first_text += 1
    indent = lines[first_text].indent if first_text < len(lines) else None
    margin = indent if indent is not None and indent > k else math.inf
    if longest_empty > margin:
        return None
    recover(ctx, 'UNSUPPORTED_YAML', header.number, f'folded block scalar: {quote_preview(marker)}',
            hint=BLOCK_SCALAR_HINT)

    # YAML §8.1.1.2. Strip excludes the final break. Clip keeps the one that ends the last content line, and the last
    # line of the input may have none.
    def final_break(last: int) -> str:
        return '' if marker == '>-' or last == len(lines) - 1 else '\n'

    value = _Joining(ctx, header)
    last_content = first_text
    last_spaced = False
    empty_lines = 0
    # A line with fewer leading spaces than the content has, and more than spaces, ends the scalar.
    while cursor.line_index < len(lines):
        line = lines[cursor.line_index]
        if line.indent < margin and not _folded_empty(line.text):
            break
        content = '' if line.indent < margin else line.text[margin:]
        if content:
            # YAML §8.1.3. The break between two text lines folds into a space, and each empty line between them is
            # a break. Beside a line that starts with a space or tab every break stays.
            spaced = padding(content, 0)
            if not value.started():
                separator = '\n' * empty_lines
            elif spaced or last_spaced:
                separator = '\n' * (empty_lines + 1)
            else:
                separator = ' ' if empty_lines == 0 else '\n' * empty_lines
            value.add(separator, content, line, margin, final_break(cursor.line_index))
            last_content = cursor.line_index
            last_spaced = spaced
            empty_lines = 0
        else:
            empty_lines += 1
        cursor.line_index += 1
    return value.scalar(final_break(last_content))
