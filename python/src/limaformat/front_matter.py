"""Front matter fences (docs/front-matter-fences.md): split a Markdown file at its front matter fences. Lima reads the
text between them, and this companion says where they stand. The sections and steps below are the companion's."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal, TypeAlias

# Step 1: a line ends at CRLF, CR, LF or the end of the input. Group 1 is the line without its line break.
_LINE = re.compile('([^\r\n]*)(?:\r\n|\r|\n)?')
# Step 2: three hyphens and padding, matched against the whole of a line without its line break.
_FENCE = re.compile('---[ \t]*')

_HINT = 'Close the front matter with a line ---, or write a thematic break at the start of the Markdown as ***'


@dataclass(frozen=True)
class FrontMatterFinding:
    """The finding of an opening fence that no fence closes (§2 step 5): the one-based line and code-point column of
    the opener's first hyphen, 2 after a byte order mark, and a hint."""

    id: Literal['frontmatter/unclosed']
    line: int
    column: int
    hint: str


@dataclass(frozen=True)
class FrontMatterNone:
    """A file without front matter (§3): the body is the whole input."""

    kind: Literal['none'] = field(default='none', init=False)
    body: str


@dataclass(frozen=True)
class FrontMatterPresent:
    """A file with front matter (§3): the document between the fences, the body after the closing fence and their
    boundaries. Offsets are str indices, code points from the start of the input, ends exclusive."""

    kind: Literal['present'] = field(default='present', init=False)
    document: str
    body: str
    # The one-based line of the input on which the document starts.
    document_start_line: int
    document_start: int
    document_end: int
    body_start: int


@dataclass(frozen=True)
class FrontMatterMalformed:
    """A file whose front matter does not close (§3)."""

    kind: Literal['malformed'] = field(default='malformed', init=False)
    finding: FrontMatterFinding


FrontMatterSplit: TypeAlias = FrontMatterNone | FrontMatterPresent | FrontMatterMalformed


def split_front_matter(text: str) -> FrontMatterSplit:
    """Split a Markdown file at its front matter fences, in one pass over its physical lines (§2). A position at line l
    and column c of the document lies at line document_start_line + l - 1 and column c of the input (§4)."""
    if not isinstance(text, str):
        raise TypeError(f'text must be str, not {type(text).__name__}')
    # A str subclass is read as the plain str of its characters, so that none of its methods takes part.
    text = str.__str__(text)
    opener = _LINE.match(text)
    byte_order_mark = 1 if text.startswith('\ufeff') else 0
    if not _FENCE.fullmatch(text, byte_order_mark, opener.end(1)):
        return FrontMatterNone(body=text)
    document_start = opener.end()
    # Step 3: the first fence line after the opener closes, also the line right after it.
    start = document_start
    while start < len(text):
        line = _LINE.match(text, start)
        if _FENCE.fullmatch(text, start, line.end(1)):
            body_start = line.end()
            # The opener is line 1.
            return FrontMatterPresent(document=text[document_start:start], body=text[body_start:],
                                      document_start_line=2, document_start=document_start, document_end=start,
                                      body_start=body_start)
        start = line.end()
    return FrontMatterMalformed(FrontMatterFinding('frontmatter/unclosed', 1, byte_order_mark + 1, _HINT))
