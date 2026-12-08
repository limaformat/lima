from __future__ import annotations

from typing import TYPE_CHECKING, Callable

from .errors import Context, Diagnostic
from .limits import STRING_LENGTH, limit
from .tokens import scan_tokens
from .value import Nodes, Value

if TYPE_CHECKING:
    from .document import Line


class Reader(Context, Nodes):
    def __init__(self, strict: bool, on_warning: Callable[[Diagnostic], object] | None, references: bool):
        Context.__init__(self, strict, on_warning)
        Nodes.__init__(self)
        self.references = references


# Every plain spelling, including a recovery, retains precisely this slice.
def plain(ctx: Reader, line: Line, start: int, end: int, value: str | None = None) -> Value:
    if value is None:
        value = line.text[start:end]
    if len(value) > STRING_LENGTH:
        limit('string length', STRING_LENGTH, line.number, value)
    if ctx.references and '$' in value:
        return Value(ctx, 'string', value=value, tokens=scan_tokens(value, line, start))
    return Value(ctx, 'string', value=value)
