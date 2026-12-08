from __future__ import annotations

import json
import re
from dataclasses import dataclass, fields
from typing import Callable

from .chars import skip_padding, skip_space


@dataclass(frozen=True)
class Diagnostic:
    """One error or warning: its §10 code, a descriptive message, and the fields that apply (others are None)."""

    code: str
    message: str
    line: int | None = None
    column: int | None = None
    token: str | None = None
    key: str | None = None
    partial: str | None = None
    path: str | None = None


class LimaError(ValueError):
    """A document or partial the reader refuses. The attributes are those of its Diagnostic."""

    code: str
    message: str
    line: int | None
    column: int | None
    token: str | None
    key: str | None
    partial: str | None
    path: str | None

    def __init__(self, diagnostic: Diagnostic):
        super().__init__(diagnostic.message)
        self.diagnostic = diagnostic
        for field in fields(Diagnostic):
            setattr(self, field.name, getattr(diagnostic, field.name))

    # Rebuild from the diagnostic, for example when a worker process returns the error.
    def __reduce__(self):
        return (type(self), (self.diagnostic,))


class Context:
    def __init__(self, strict: bool, on_warning: Callable[[Diagnostic], object] | None):
        self.strict = strict
        self.on_warning = on_warning


# Characters a message escapes beyond JSON: C1 controls, line separators, bidirectional controls and surrogates.
_UNSAFE = re.compile('[\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]')


def quote_text(text: str) -> str:
    return _UNSAFE.sub(lambda match: f'\\u{ord(match.group()):04x}', json.dumps(text, ensure_ascii=False))


PREVIEW_LENGTH = 120


def quote_preview(text: str) -> str:
    return quote_text(text if len(text) <= PREVIEW_LENGTH else text[:PREVIEW_LENGTH] + '…')


def line_message(line: int, detail: str, hint: str | None = None) -> str:
    return f'{detail} at line {line}' + (f'. {hint}' if hint else '')


# §10. Strict mode refuses the condition. Non-strict mode warns and the caller applies the recovery.
def recover(ctx: Context, code: str, line: int, detail: str, *, key: str | None = None,
            hint: str | None = None) -> None:
    diagnostic = Diagnostic(code, line_message(line, detail, hint), line=line, key=key)
    if ctx.strict:
        raise LimaError(diagnostic)
    if ctx.on_warning is not None:
        ctx.on_warning(diagnostic)


def check_padding(run: str, ctx: Context, line: int) -> None:
    """The scanner has delimited a run of whitespace. Report its first non-padding character."""
    first = skip_padding(run, 0, len(run))
    if first < len(run):
        if skip_space(run, first, len(run)) != len(run):
            raise AssertionError('Expected whitespace at a padding boundary')
        recover(ctx, 'UNSUPPORTED_YAML', line, f'U+{ord(run[first]):04X} in structural whitespace',
                hint='Use a space or tab for padding, or quote the text')
