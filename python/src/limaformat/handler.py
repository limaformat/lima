"""A handler for python-frontmatter (https://pypi.org/project/python-frontmatter/): frontmatter.load, loads and dumps
read and write Lima with handler=LimaHandler(). python-frontmatter only calls the methods below, so the handler neither
imports it nor subclasses its BaseHandler, and the package keeps no runtime dependency."""
from __future__ import annotations

from typing import Any

from .api import _OMITTED, WarningCallback, parse
from .front_matter import FrontMatterFinding, split_front_matter
from .writer import stringify_core


class FrontMatterError(Exception):
    """Front matter that opens and does not close, with its finding. It is no ValueError: python-frontmatter takes a
    ValueError from split for a file without front matter, and would return the file as content."""

    finding: FrontMatterFinding

    def __init__(self, finding: FrontMatterFinding):
        super().__init__(f'{finding.id}: the front matter has no closing fence at line {finding.line}, column '
                         f'{finding.column}. {finding.hint}')
        self.finding = finding

    # Rebuild from the finding, for example when a worker process returns the error.
    def __reduce__(self):
        return (type(self), (self.finding,))


class LimaHandler:
    """Reads front matter with parse and the options given here, and writes it with stringify_core. The fences are
    those of split_front_matter.

    The handler reads Core unless mode='references' is given. python-frontmatter loads, changes and dumps a post, and
    strict Core reads the canonical text back to the written value (§13) only for Core: with References, a load and a
    dump would write each ${…} and $(…) as its resolved value, and $$ as $."""

    START_DELIMITER = END_DELIMITER = '---'

    def __init__(self, *, mode: str = 'core', partials: dict[str, Any] = _OMITTED, strict: bool = True,
                 on_warning: WarningCallback | None = None):
        # Omitted partials stay out of the options: the marker of their omission is another object after a copy.
        self._options: dict[str, Any] = {'mode': mode, 'strict': strict, 'on_warning': on_warning}
        if partials is not _OMITTED:
            self._options['partials'] = partials
        # An empty document reads as {}, so that a wrong option or partial fails here with parse's error, before a file.
        parse('', **self._options)

    def detect(self, text: str) -> bool:
        """Whether the text opens front matter, closed or not. python-frontmatter asks this of the handlers in its list
        frontmatter.handlers, and only when the caller passes no handler."""
        return split_front_matter(text).kind != 'none'

    def split(self, text: str) -> tuple[str, str]:
        """The document between the fences and the content after them, each as it stands in the text."""
        split = split_front_matter(text)
        if split.kind == 'none':
            # python-frontmatter returns the text as content, with no metadata but the caller's defaults.
            raise ValueError('The first line is no front matter fence')
        if split.kind == 'malformed':
            raise FrontMatterError(split.finding)
        return split.document, split.body

    def load(self, fm: str) -> dict[str, Any]:
        """The document as parse reads it. A refused document raises LimaError, with positions in the document: line 1
        is the first line after the opening fence."""
        return parse(fm, **self._options)

    def export(self, metadata: dict[str, Any]) -> str:
        """The metadata as canonical strict Core. A value that stringify_core refuses raises CoreWriteError."""
        return stringify_core(metadata)

    def format(self, post: Any, **kwargs: Any) -> str:
        """A python-frontmatter Post as text: the fences, its metadata and its content, in python-frontmatter's
        layout. start_delimiter and end_delimiter replace the fences, and any other keyword goes to export."""
        start_delimiter = kwargs.pop('start_delimiter', self.START_DELIMITER)
        end_delimiter = kwargs.pop('end_delimiter', self.END_DELIMITER)
        # Canonical Core ends each line with LF, so the closing fence follows it directly.
        metadata = self.export(post.metadata, **kwargs)
        return f'{start_delimiter}\n{metadata}{end_delimiter}\n\n{post.content}'.strip()
