from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .tokens import Token

# §§1–2. Instants store whole epoch seconds. The public binding materialises each occurrence independently, after
# References has checked the logical size.


class Nodes:
    """Issues node identities. Copies differ from their source only in identity and provenance."""

    def __init__(self):
        self.next_id = 0


class Value:
    """One node of the abstract tree. The kind selects the fields that apply:

    mapping: entries; array: items; bool, int, float, string: value; bool, int, float, instant: spelling (from the
    source document, else None; for a bool only another spelling than true or false); instant: epoch_seconds;
    string: tokens (active spans, else None).
    """

    __slots__ = ('id', 'kind', 'entries', 'items', 'value', 'spelling', 'epoch_seconds', 'tokens', 'quoted')

    def __init__(self, nodes: Nodes, kind: str, *, entries: dict[str, Value] | None = None,
                 items: list[Value] | None = None, value: Any = None, spelling: str | None = None,
                 epoch_seconds: int | None = None, tokens: list[Token] | None = None, quoted: bool = False):
        self.id = nodes.next_id
        nodes.next_id += 1
        self.kind = kind
        self.entries = entries
        self.items = items
        self.value = value
        self.spelling = spelling
        self.epoch_seconds = epoch_seconds
        self.tokens = tokens
        self.quoted = quoted

    def copy(self, nodes: Nodes) -> Value:
        return Value(nodes, self.kind, entries=self.entries, items=self.items, value=self.value,
                     spelling=self.spelling, epoch_seconds=self.epoch_seconds, tokens=self.tokens)


def mapping(nodes: Nodes) -> Value:
    return Value(nodes, 'mapping', entries={})


def sequence(nodes: Nodes) -> Value:
    return Value(nodes, 'array', items=[])


def nil(nodes: Nodes) -> Value:
    return Value(nodes, 'null')


EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def native(value: Value) -> Any:
    kind = value.kind
    if kind == 'mapping':
        return {k: native(v) for k, v in value.entries.items()}
    if kind == 'array':
        return [native(v) for v in value.items]
    if kind == 'instant':
        return EPOCH + timedelta(seconds=value.epoch_seconds)
    return value.value
