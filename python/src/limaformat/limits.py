# §7. All maxima are inclusive. A Python string's length counts code points, the unit of every text bound.
from typing import NoReturn

from .errors import Diagnostic, LimaError, line_message, quote_preview

DOCUMENT_BYTES = 65536
TOP_ENTRIES = 128
KEY_LENGTH = 128
STRING_LENGTH = 16384
DEPTH = 16
PARTIAL_COUNT = 128
PARTIAL_NODES = 4096
RESULT_NODES = 65536
EDGES = 8
SAFE_INTEGER = 2 ** 53 - 1


def limit(quantity: str, maximum: int, line: int, source: str | None = None) -> NoReturn:
    detail = f'{quantity} exceeds {maximum}' + ('' if source is None else f': {quote_preview(source)}')
    raise LimaError(Diagnostic('RESOURCE_LIMIT', line_message(line, detail), line=line))
