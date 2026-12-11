"""Lima 2.1 front matter reader: parse and parse_core, LimaError and its Diagnostic, and split_front_matter, which
finds the front matter fences of a Markdown file."""
from .api import parse, parse_core
from .errors import Diagnostic, LimaError
from .front_matter import (FrontMatterFinding, FrontMatterMalformed, FrontMatterNone, FrontMatterPresent,
                           FrontMatterSplit, split_front_matter)

__all__ = ['Diagnostic', 'FrontMatterFinding', 'FrontMatterMalformed', 'FrontMatterNone', 'FrontMatterPresent',
           'FrontMatterSplit', 'LimaError', 'parse', 'parse_core', 'split_front_matter']
