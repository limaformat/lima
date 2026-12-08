from __future__ import annotations

import re
from dataclasses import dataclass

from .chars import skip_space
from .errors import Diagnostic, LimaError, line_message, quote_text
from .keys import Key, block_key
from .limits import DOCUMENT_BYTES, TOP_ENTRIES, limit


@dataclass(eq=False)
class Line:
    number: int
    text: str
    indent: int
    content_start: int
    top_key: Key | None


# Capturing the separator keeps its physical width alongside each line.
_LINE_BREAK = re.compile('(\r\n|\r|\n)')
_BYTE_LINE_BREAK = re.compile(b'\r\n|\r|\n')


def _ill_formed(line: int, character: str) -> LimaError:
    detail = f'invalid Unicode scalar value: {character}'
    return LimaError(Diagnostic('INVALID_DOCUMENT', line_message(line, detail), line=line))


# §2 step 3. Validate the original text, then count its bytes. Bytes are read as strict UTF-8, so a byte order mark
# remains U+FEFF and an encoded surrogate is ill-formed.
def document_text(source: str | bytes) -> str:
    if isinstance(source, bytes):
        try:
            text = source.decode('utf-8')
        except UnicodeDecodeError as error:
            line = 1 + len(_BYTE_LINE_BREAK.findall(source, 0, error.start))
            raise _ill_formed(line, f'byte 0x{source[error.start]:02X}') from None
        size = len(source)
    else:
        text = source
        try:
            size = len(text) if text.isascii() else len(text.encode('utf-8'))
        except UnicodeEncodeError as error:
            line = 1 + len(_LINE_BREAK.findall(text, 0, error.start))
            raise _ill_formed(line, quote_text(text[error.start])) from None
    if size > DOCUMENT_BYTES:
        limit('document bytes', DOCUMENT_BYTES, 1)
    return text


def document_lines(source: str | bytes) -> list[Line]:
    parts = _LINE_BREAK.split(document_text(source))
    lines: list[Line] = []
    count = 0
    for text in parts[0::2]:
        # Structural readers trim their slices. Literal bodies need the physical text.
        indent = len(text) - len(text.lstrip(' '))
        content_start = skip_space(text, indent, len(text))
        # §2 step 4. Speed only: reuse the lexical key in the block reader.
        top_key = block_key(text, 0) if content_start == 0 else None
        if top_key is not None and top_key.valid:
            count += 1
            if count > TOP_ENTRIES:
                limit('top-level entries', TOP_ENTRIES, 1)
        lines.append(Line(number=len(lines) + 1, text=text, indent=indent, content_start=content_start,
                          top_key=top_key))
    return lines
