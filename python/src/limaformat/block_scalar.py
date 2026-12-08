from __future__ import annotations

import math
from typing import TYPE_CHECKING

from .chars import padding, trim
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


def _literal_empty(text: str) -> bool:
    """§5.3 step 1: an empty line holds only spaces and tabs."""
    return not text.strip(' \t')


def _folded_empty(text: str) -> bool:
    """§5.3 step 5: in a folded body only a line of spaces is empty, as in YAML."""
    return not text.strip(' ')


# §5.3. Keep the physical line and offset until its retained text is appended. An inserted space or newline is
# outside every scanned span.
def block_scalar(cursor: Cursor, k: int, header: Line, ctx: Reader, marker: str) -> Value:
    lines = cursor.lines
    folded = marker[0] == '>'
    # Steps 1 and 5. A folded body takes its lines as YAML does, so a line with a tab is text or ends the body.
    empty = _folded_empty if folded else _literal_empty
    first = cursor.line_index
    # Locate the first nonempty line before assigning any indentation to blank lines.
    while cursor.line_index < len(lines) and empty(lines[cursor.line_index].text):
        cursor.line_index += 1
    first_text = cursor.line_index
    indent = lines[first_text].indent if first_text < len(lines) else None
    margin = indent if indent is not None and indent > k else math.inf
    while cursor.line_index < len(lines):
        line = lines[cursor.line_index]
        if line.indent < margin and not empty(line.text):
            break
        cursor.line_index += 1
    # Step 2 visits every body line before any is joined, so its reports precede a length failure.
    for i in range(first, cursor.line_index):
        line = lines[i]
        # Every nonempty body line reaches the margin in spaces (step 1).
        if not folded and '\t' in line.text and _literal_empty(line.text):
            recover(ctx, 'INVALID_INDENTATION', line.number, 'tab on an empty block scalar line',
                    hint='Use only spaces on empty lines')
        elif i < first_text and len(line.text) > margin:
            recover(ctx, 'INVALID_INDENTATION', line.number,
                    'excess indentation on a leading empty block scalar line',
                    hint='Use an empty line or align it with the first text line')

    # Steps 4 and 5. Strip keeps no final break and literal clip supplies one. Folded clip keeps the break that ends
    # the last retained line, as YAML does: the last line of the input has none.
    def final_break(last: int) -> str:
        return '' if len(marker) == 2 or folded and last == len(lines) - 1 else '\n'

    output: list[str] = []
    tokens: list[Token] = []
    size = 0
    output_units = 0
    last_retained = first
    last_nonempty = False
    last_indented = False
    pending_breaks = 0
    for i in range(first, cursor.line_index):
        line = lines[i]
        content = '' if line.indent < margin else line.text[margin:]
        if not content:
            pending_breaks += 1
            last_nonempty = False
            continue
        text = content
        if folded:
            # Step 5. A line break next to a more indented line stays. Any other single break folds into a space.
            indented = padding(content, 0)
            if not output:
                separator = '\n' * pending_breaks
            elif indented or last_indented:
                separator = '\n' * (pending_breaks + 1)
            else:
                separator = ' ' if pending_breaks == 0 else '\n' * pending_breaks
            last_indented = indented
        else:
            # Step 3. The join marker has meaning only in a literal body.
            join = content.startswith('^^')
            if join:
                text = content[2:]
            if not text:
                continue
            separator = ' ' if join and last_nonempty else '\n' * (pending_breaks + (1 if output else 0))
        size += len(separator) + len(text)
        # The string is over the bound as soon as it would be if this line were its last.
        if size + len(final_break(i)) > STRING_LENGTH:
            limit('block scalar length', STRING_LENGTH, header.number, trim(header.text))
        output.append(separator)
        if ctx.references:
            tokens.extend(scan_tokens(text, line, margin + len(content) - len(text), output_units + len(separator)))
        output_units += len(separator) + len(text)
        output.append(text)
        last_retained = i
        last_nonempty = True
        pending_breaks = 0
    if output:
        output.append(final_break(last_retained))
    return Value(ctx, 'string', value=''.join(output), tokens=tokens)
