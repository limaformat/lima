"""Lima 2.1 front matter reader: parse and parse_core, LimaError and its Diagnostic."""
from .api import parse, parse_core
from .errors import Diagnostic, LimaError

__all__ = ['Diagnostic', 'LimaError', 'parse', 'parse_core']
