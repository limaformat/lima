from __future__ import annotations

import codecs
import re
from dataclasses import dataclass

from .chars import skip_padding, skip_space
from .errors import Diagnostic, LimaError, line_message, quote_text
from .keys import Key, block_key
from .limits import DOCUMENT_BYTES, TOP_ENTRIES, limit


@dataclass(eq=False, slots=True)
class Line:
    number: int
    text: str
    indent: int
    content_start: int
    top_key: Key | None


_LINE_BREAK = re.compile('\r\n|\r|\n')
_SURROGATE = re.compile('[\ud800-\udfff]')


def _line_at(text: str | bytes, offset: int) -> int:
    """The physical line of an offset. CRLF, CR and LF each end a line, so count CRLF once."""
    lf, cr, crlf = ('\n', '\r', '\r\n') if isinstance(text, str) else (b'\n', b'\r', b'\r\n')
    return 1 + text.count(lf, 0, offset) + text.count(cr, 0, offset) - text.count(crlf, 0, offset)


def _ill_formed(line: int, character: str) -> LimaError:
    detail = f'invalid Unicode scalar value: {character}'
    return LimaError(Diagnostic('INVALID_DOCUMENT', line_message(line, detail), line=line))


def _first_ill_formed(source: bytes) -> int | None:
    """The offset of the first ill-formed UTF-8 sequence. Validating in chunks never decodes oversized input whole."""
    decoder = codecs.getincrementaldecoder('utf-8')()
    for start in range(0, len(source), DOCUMENT_BYTES):
        pending = len(decoder.getstate()[0])
        end = start + DOCUMENT_BYTES
        try:
            decoder.decode(source[start:end], final=end >= len(source))
        except UnicodeDecodeError as error:
            # The decoder reports the offset within the bytes it held back from the last chunk and this one.
            return start - pending + error.start
    return None


# §2 step 3. Validate the original text, then count its bytes. Bytes are read as strict UTF-8, so a byte order mark
# remains U+FEFF and an encoded surrogate is ill-formed.
def document_text(source: str | bytes) -> str:
    if isinstance(source, bytes):
        position = _first_ill_formed(source)
        if position is not None:
            raise _ill_formed(_line_at(source, position), f'byte 0x{source[position]:02X}')
        if len(source) > DOCUMENT_BYTES:
            limit('document bytes', DOCUMENT_BYTES, 1)
        return source.decode('utf-8')
    surrogate = _SURROGATE.search(source)
    if surrogate is not None:
        raise _ill_formed(_line_at(source, surrogate.start()), quote_text(surrogate.group()))
    # A code point takes at least one byte, so a longer text is oversized without encoding it.
    if len(source) > DOCUMENT_BYTES or not source.isascii() and len(source.encode('utf-8')) > DOCUMENT_BYTES:
        limit('document bytes', DOCUMENT_BYTES, 1)
    return source


def document_lines(source: str | bytes) -> list[Line]:
    lines: list[Line] = []
    count = 0
    for text in _LINE_BREAK.split(document_text(source)):
        # Structural readers trim their slices. Literal bodies need the physical text.
        indent = len(text) - len(text.lstrip(' '))
        content_start = skip_padding(text, indent, len(text))
        # §2 step 4. Speed only: reuse the lexical key in the block reader.
        top_key = block_key(text, skip_space(text, 0, len(text)), 0) if content_start == 0 else None
        if top_key is not None and top_key.valid:
            count += 1
            if count > TOP_ENTRIES:
                limit('top-level entries', TOP_ENTRIES, 1)
        lines.append(Line(number=len(lines) + 1, text=text, indent=indent, content_start=content_start,
                          top_key=top_key))
    return lines
