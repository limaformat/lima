from __future__ import annotations

from dataclasses import dataclass, replace

from .errors import Diagnostic, LimaError, line_message, quote_text
from .limits import DEPTH, RESULT_NODES, STRING_LENGTH
from .steps import Steps, run
from .tokens import Token
from .value import Value

# §9.4 step 5. Shape takes precedence over a limit at the same insertion.
_CONDITIONS = {
    'interpolation': ('INVALID_INTERPOLATION', 'cannot interpolate this collection'),
    'shape': ('INVALID_REFERENCE_SHAPE', 'reference inserts an array as an array element'),
    'length': ('RESOURCE_LIMIT', f'interpolated string exceeds {STRING_LENGTH} characters'),
    'depth': ('RESOURCE_LIMIT', f'result depth exceeds {DEPTH}'),
    'nodes': ('RESOURCE_LIMIT', f'result node count exceeds {RESULT_NODES}'),
    'unresolved': ('UNRESOLVED_REFERENCE', 'unresolved reference'),
}


@dataclass(frozen=True)
class Failure:
    kind: str
    site: Token


def site_order(site: Token) -> tuple[int, int]:
    """Physical order: the line, then the offset within it."""
    return site.line.number, site.physical


def _compare_sites(a: Token, b: Token) -> int:
    if a.line.number != b.line.number:
        return a.line.number - b.line.number
    return a.physical - b.physical


def earliest_site(a: Token | None, b: Token | None) -> Token | None:
    if a is None or b is None:
        return a if a is not None else b
    return a if _compare_sites(a, b) <= 0 else b


def earlier(a: Failure | None, b: Failure | None) -> Failure | None:
    if a is None or b is None:
        return a if a is not None else b
    order = _compare_sites(a.site, b.site)
    if order == 0 and b.kind == 'shape':
        return b
    return a if order <= 0 else b


@dataclass(frozen=True)
class Insertion:
    source: Value
    site: Token
    participant: Token


@dataclass(frozen=True)
class _Summary:
    nodes: int
    depth: int
    any: Token | None = None
    deepest: Token | None = None


# Immutable logical copies share children. Sum each edge's contribution but measure each distinct node only once,
# before allocating the public tree. The tree can nest far deeper than the limit it is checked against, so measuring
# runs as steps (steps.py).
class _Measurement:
    def __init__(self, insertions: dict[int, Insertion], failure: Failure | None):
        self.insertions = insertions
        self.measured: dict[int, _Summary] = {}
        self.failure = failure


def _measure(state: _Measurement, v: Value) -> Steps[_Summary]:
    previous = state.measured.get(v.id)
    if previous is not None:
        return previous
    insertion = state.insertions.get(v.id)
    # Copies differ only in provenance. Reuse the backing root's summary too, so many copies of one wide
    # collection never rescan its edges.
    if insertion is not None:
        source = yield _measure(state, insertion.source)
        copy = replace(source, any=earliest_site(source.any, insertion.participant),
                       deepest=earliest_site(source.deepest, insertion.participant))
        state.measured[v.id] = copy
        return copy
    nodes, depth, any_site, deepest = 1, 0, None, None
    if v.kind == 'mapping' or v.kind == 'array':
        depth = 1
        for child in v.entries.values() if v.kind == 'mapping' else v.items:
            if v.kind == 'array' and child.kind == 'array':
                state.failure = earlier(state.failure, Failure('shape', state.insertions[child.id].site))
            s = yield _measure(state, child)
            nodes = min(RESULT_NODES + 1, nodes + s.nodes)
            any_site = earliest_site(any_site, s.any)
            if s.depth + 1 > depth:
                depth = s.depth + 1
                deepest = s.deepest
            elif s.depth + 1 == depth:
                deepest = earliest_site(deepest, s.deepest)
    summary = _Summary(nodes, depth, any_site, deepest)
    state.measured[v.id] = summary
    return summary


def check_result(root: Value, insertions: dict[int, Insertion], initial: Failure | None = None) -> None:
    state = _Measurement(insertions, initial)
    total = run(_measure(state, root))
    failure = state.failure
    if total.depth > DEPTH + 1:
        failure = earlier(failure, Failure('depth', total.deepest))
    if total.nodes > RESULT_NODES:
        failure = earlier(failure, Failure('nodes', total.any))
    if failure is not None:
        raise LimaError(diagnostic_of(failure))


def diagnostic_of(failure: Failure) -> Diagnostic:
    code, message = _CONDITIONS[failure.kind]
    site = failure.site
    line = site.line.number
    return Diagnostic(code, line_message(line, f'{message}: {quote_text(site.token)}'), line=line,
                      column=site.physical + 1, token=site.token)
