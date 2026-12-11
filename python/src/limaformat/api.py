from __future__ import annotations

from typing import Any, Callable

from .block import read_document
from .errors import Diagnostic
from .evaluate import evaluate
from .partials import copy_partials
from .reader import Reader
from .value import mapping, native

WarningCallback = Callable[[Diagnostic], object]


class _Omitted:
    """The default of an omitted partial set. §2 makes a supplied null partial set a call error (§12.1), so None
    cannot stand for omission."""

    def __repr__(self) -> str:
        return '<omitted>'


_OMITTED: Any = _Omitted()


# §2 step 1. Keyword-only options make an unknown option a TypeError from the interpreter itself. The checks below
# raise TypeError for a wrong type and ValueError for a wrong value, before any document processing.
def _plain(text: object) -> str | bytes:
    """The document as a plain str or bytes. A subclass is read as its characters or bytes, so that none of its own
    methods takes part in reading it, the checks of its size among them."""
    if isinstance(text, str):
        return str.__str__(text)
    if isinstance(text, bytes):
        return bytes.__bytes__(text)
    raise TypeError(f'text must be str or bytes, not {type(text).__name__}')


def _reader(strict: object, on_warning: object, references: bool) -> Reader:
    if not isinstance(strict, bool):
        raise TypeError(f'strict must be a bool, not {type(strict).__name__}')
    if on_warning is not None and not callable(on_warning):
        raise TypeError(f'on_warning must be callable or None, not {type(on_warning).__name__}')
    return Reader(strict, on_warning, references)


def parse(text: str | bytes, *, mode: str = 'references', partials: dict[str, Any] = _OMITTED,
          strict: bool = True, on_warning: WarningCallback | None = None) -> dict[str, Any]:
    """Read a Lima document and resolve its references (§2).

    text is the front matter between its delimiters, as str or as UTF-8 bytes. mode is 'references' or 'core'.
    partials maps partial names to values for $(…) references; leave it out for none. strict=False applies the
    specified recoveries, reporting each warning to on_warning. Raises LimaError for a refused document or partial.
    """
    text = _plain(text)
    ctx = _reader(strict, on_warning, True)
    if not isinstance(mode, str):
        raise TypeError(f'mode must be a str, not {type(mode).__name__}')
    if partials is not _OMITTED and type(partials) is not dict:
        raise TypeError(f'partials must be a dict, not {type(partials).__name__}')
    if mode == 'core':
        if partials is not _OMITTED:
            raise ValueError('Core mode has no partials')
        ctx.references = False
        return native(read_document(text, ctx)[0])
    if mode != 'references':
        raise ValueError(f"mode must be 'references' or 'core', not {mode!r}")
    supplied = mapping(ctx) if partials is _OMITTED else copy_partials(ctx, partials)
    root, has_tokens = read_document(text, ctx)
    return native(evaluate(root, supplied, ctx) if has_tokens else root)


def parse_core(text: str | bytes, *, strict: bool = True, on_warning: WarningCallback | None = None) -> dict[str, Any]:
    """Read a Lima document with the Core reader (§2). Reference spellings stay literal text."""
    text = _plain(text)
    ctx = _reader(strict, on_warning, False)
    return native(read_document(text, ctx)[0])
