from __future__ import annotations

from typing import TYPE_CHECKING, Callable

from .errors import Context, Diagnostic
from .keys import decode
from .limits import STRING_LENGTH, limit
from .tokens import Token, scan_tokens
from .value import Nodes, Value

if TYPE_CHECKING:
    from .document import Line


class Reader(Context, Nodes):
    def __init__(self, strict: bool, on_warning: Callable[[Diagnostic], object] | None, references: bool):
        Context.__init__(self, strict, on_warning)
        Nodes.__init__(self)
        self.references = references


def quoted_text(ctx: Reader, line: Line, before: int, end: int, delimiter: str, tokens: list[Token], offset: int) -> str:
    def scan(run: str, physical: int, decoded: int) -> None:
        tokens.extend(scan_tokens(run, line, physical, offset + decoded))

    return decode(line.text, before, end, ctx, line.number, delimiter, scan if ctx.references else None)


# Every plain spelling, including a recovery, retains precisely this slice.
def plain(ctx: Reader, line: Line, start: int, end: int, value: str | None = None) -> Value:
    if value is None:
        value = line.text[start:end]
    if len(value) > STRING_LENGTH:
        limit('string length', STRING_LENGTH, line.number, value)
    if ctx.references and '$' in value:
        return Value(ctx, 'string', value=value, tokens=scan_tokens(value, line, start))
    return Value(ctx, 'string', value=value)
