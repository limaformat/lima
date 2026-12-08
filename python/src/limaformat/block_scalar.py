from __future__ import annotations

import math
from typing import TYPE_CHECKING

from .chars import trim
from .errors import recover
from .limits import STRING_LENGTH, limit
from .reader import Reader
from .tokens import Token, scan_tokens
from .value import Value

if TYPE_CHECKING:
    from .document import Line


class Cursor:
    def __init__(self, lines: list[Line]):
        self.lines = lines
        self.line_index = 0


def _empty(text: str) -> bool:
    """§5.3: an empty line holds only spaces and tabs."""
    return not text.strip(' \t')


# §5.3. Keep the physical line and offset until its retained text is appended. An inserted space or newline is
# outside every scanned span.
def block_scalar(cursor: Cursor, k: int, header: Line, ctx: Reader, marker: str) -> Value:
    lines = cursor.lines
    first = cursor.line_index
    # Locate the first nonempty line before assigning any indentation to blank lines.
    while cursor.line_index < len(lines) and _empty(lines[cursor.line_index].text):
        cursor.line_index += 1
    first_text = cursor.line_index
    indent = lines[first_text].indent if first_text < len(lines) else None
    margin = indent if indent is not None and indent > k else math.inf
    while cursor.line_index < len(lines):
        line = lines[cursor.line_index]
        if line.indent < margin and not _empty(line.text):
            break
        cursor.line_index += 1
    output: list[str] = []
    tokens: list[Token] = []
    final_break = '\n' if marker == '|' else ''
    size = len(final_break)
    output_units = 0
    last_nonempty = False
    pending_breaks = 0
    for i in range(first, cursor.line_index):
        line = lines[i]
        # Every nonempty body line reaches the margin in spaces (step 1).
        if '\t' in line.text and _empty(line.text):
            recover(ctx, 'INVALID_INDENTATION', line.number, 'tab on an empty block scalar line', warn=True,
                    hint='Use only spaces on empty lines')
        elif i < first_text and len(line.text) > margin:
            recover(ctx, 'INVALID_INDENTATION', line.number,
                    'excess indentation on a leading empty block scalar line', warn=True,
                    hint='Use an empty line or align it with the first text line')
        content = '' if line.indent < margin else line.text[margin:]
        if not content:
            pending_breaks += 1
            last_nonempty = False
            continue
        join = content.startswith('^^')
        text = content[2:] if join else content
        if not text:
            continue
        joined = join and last_nonempty
        gap = 1 if joined else pending_breaks + (1 if output else 0)
        size += gap + len(text)
        if size > STRING_LENGTH:
            limit('block scalar length', STRING_LENGTH, header.number, trim(header.text))
        output.append(' ' if joined else '\n' * gap)
        if ctx.references:
            tokens.extend(scan_tokens(text, line, margin + (2 if join else 0), output_units + gap))
        output_units += gap + len(text)
        output.append(text)
        last_nonempty = True
        pending_breaks = 0
    if output:
        output.append(final_break)
    return Value(ctx, 'string', value=''.join(output), tokens=tokens)
