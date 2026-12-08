from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from .chars import look_ahead
from .key_grammar import is_key_character, is_key_initial

if TYPE_CHECKING:
    from .document import Line


# §9.1. Keep slice boundaries in the produced string and the physical line. Only the selected diagnostic needs its
# physical offset, which is its column minus one.
@dataclass(eq=False)
class Token:
    line: Line
    physical: int
    token: str
    start: int
    end: int
    kind: str  # document, partial, escape or invalid
    path: list[str]


def scan_tokens(text: str, line: Line, physical: int, offset: int = 0) -> list[Token]:
    tokens: list[Token] = []
    i = text.find('$')
    while i >= 0:
        opener = look_ahead(text, i + 1)
        partial = opener == '('
        if opener != '$' and not partial and opener != '{':
            i = text.find('$', i + 1)
            continue
        j = i + 2
        path: list[str] = []
        kind = 'escape' if opener == '$' else 'invalid'
        end = j
        while kind != 'escape' and j < len(text) and is_key_initial(text[j]):
            start = j
            j += 1
            while j < len(text) and (is_key_character(text[j]) or partial and not path and text[j] == '/'):
                j += 1
            path.append(text[start:j])
            delimiter = look_ahead(text, j)
            if delimiter != '.':
                if delimiter == (')' if partial else '}'):
                    kind = 'partial' if partial else 'document'
                    end = j + 1
                break
            j += 1
        tokens.append(Token(line=line, physical=physical + i, token=text[i:end], start=offset + i,
                            end=offset + end, kind=kind, path=path))
        i = text.find('$', end)
    return tokens
