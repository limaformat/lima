from __future__ import annotations

from .block_scalar import Cursor
from .chars import look_ahead, skip_padding, trim, trim_padding
from .document import Line
from .errors import quote_preview, recover
from .keys import quote, quote_end
from .limits import STRING_LENGTH, limit
from .reader import Reader, quoted_text
from .value import Value


# §5.5. On recovery, a quoted value of a block entry or item that its line leaves open is the scalar YAML 1.2.2 reads
# over the following lines. Its extent and its folding are YAML's (§7.3.1, §7.3.2 and §6.5), and §3.1 finds the
# closing quote and decodes the text of each line. The quote stands at the offset start of the line opening, in a
# collection whose members stand at the offset p, and the cursor is at the line after it. Returns None where no such
# value begins or YAML rejects the scalar: nothing is consumed or reported then, and the caller reads the line alone.
def quoted_lines(cursor: Cursor, p: int, opening: Line, start: int, ctx: Reader) -> Value | None:
    delimiter = look_ahead(opening.text, start)
    if ctx.strict or not quote(delimiter):
        return None
    close = quote_end(opening.text, start, len(opening.text))
    if close < len(opening.text):
        return None
    lines = cursor.lines
    # The source of each line's text, which starts after the offset before, and what joins it to the text so far.
    pieces: list[tuple[Line, int, int, str]] = []
    line = opening
    next_index = cursor.line_index
    before = start
    separator = ''
    while close == len(line.text):
        text = line.text
        # YAML §6.5 drops the padding before a line break. A backslash in double quotes takes the character after it
        # (§3.1): padding it takes stays, and a line break it takes is no content (YAML §7.3.1).
        end = trim_padding(text, before + 1, len(text))
        backslashes = 0
        while delimiter == '"' and end - backslashes > before + 1 and text[end - backslashes - 1] == '\\':
            backslashes += 1
        escaped_break = backslashes % 2 == 1 and end == len(text)
        if escaped_break:
            end -= 1
        elif backslashes % 2 == 1:
            end += 1
        # A later line has a character of text before its next break (YAML production 115). One that holds only the
        # backslash of an escaped break has none.
        if line.number > opening.number and end == before + 1:
            return None
        pieces.append((line, before, end, separator))
        # An empty line is a line break of the value. YAML's has the spaces of a text line, or nothing but spaces.
        empty_lines = 0
        while next_index < len(lines) and lines[next_index].content_start == len(lines[next_index].text):
            if lines[next_index].indent <= p and lines[next_index].indent < len(lines[next_index].text):
                return None
            next_index += 1
            empty_lines += 1
        # The input ends inside the quotes, or a line of text has no more leading spaces than the collection's members.
        if next_index == len(lines) or lines[next_index].indent <= p:
            return None
        line = lines[next_index]
        next_index += 1
        before = line.content_start - 1
        separator = '\n' * empty_lines if empty_lines > 0 else '' if escaped_break else ' '
        close = quote_end(line.text, before, len(line.text), delimiter)
    # After the closing quote its line holds padding and a comment at most (§4.1 step 3).
    after = skip_padding(line.text, close + 1, len(line.text))
    if after < len(line.text) and (line.text[after] != '#' or after == close + 1):
        return None
    pieces.append((line, before, close, separator))
    recover(ctx, 'INVALID_QUOTE', opening.number,
            f'quoted value over several lines: {quote_preview(trim(opening.text[start:]))}',
            hint='Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes')
    tokens = []
    parts = []
    offset = 0
    for line, before, end, separator in pieces:
        offset += len(separator)
        content = quoted_text(ctx, line, before, end, delimiter, tokens, offset)
        parts.extend((separator, content))
        offset += len(content)
    value = ''.join(parts)
    if len(value) > STRING_LENGTH:
        limit('string length', STRING_LENGTH, opening.number, opening.text[start:])
    cursor.line_index = next_index
    return Value(ctx, 'string', value=value, tokens=tokens, quoted=True)
