from __future__ import annotations

from dataclasses import dataclass, replace

from .limits import EDGES, STRING_LENGTH
from .reader import Reader
from .result import Failure, Insertion, check_result, diagnostic_of, earlier, earliest_site, site_order
from .scalars import scalar_text
from .steps import Steps, run
from .tokens import Token
from .value import Nodes, Value, mapping, nil, sequence


@dataclass(frozen=True)
class _Selection:
    value: Value
    budget: int
    via: Token | None = None


@dataclass(frozen=True)
class _Completion:
    value: Value
    resolved: bool


@dataclass(frozen=True)
class _Missing:
    site: Token
    target: int | None


# An incomplete value at its own site. Keep the required children and selected targets so a hard failure can block
# its callers even across a cycle.
@dataclass
class _Demand:
    requires: list[int]
    missing: list[_Missing]
    hard: Failure | None = None
    size: int = 0
    success: Token | None = None


class _Evaluation:
    def __init__(self, document: Value, partials: Value, ids: Nodes, strict: bool):
        self.document = document
        self.partials = partials
        self.ids = ids
        self.strict = strict
        self.insertions: dict[int, Insertion] = {}
        self.unfinished_kinds: set[int] = set()
        self.unfinished_values: set[int] = set()
        self.completed: list[dict[int, _Completion]] = [{} for _ in range(EDGES + 1)]
        self.demands: dict[int, _Demand] = {}
        # Repeated interpolation of one array, also through distinct aliases or copies, reuses its shape and text
        # instead of visiting its elements again.
        self.shapes: dict[tuple[int, int], bool] = {}
        self.texts: dict[int, tuple[object, str, int]] = {}


def _pure(v: Value) -> Token | None:
    if v.kind != 'string' or v.quoted or not v.tokens or len(v.tokens) != 1:
        return None
    token = v.tokens[0]
    return token if token.kind in ('document', 'partial') and v.value == token.token else None


# §9.2 steps 1–2. Selecting a field needs only the mapping's outer kind.
def _select(state: _Evaluation, token: Token, budget: int) -> _Selection | None:
    if budget == 0:
        return None
    namespace = state.partials if token.kind == 'partial' else state.document
    root = namespace.entries.get(token.path[0])
    if root is None:
        return None
    current = _Selection(root, budget - 1)
    for component in token.path[1:]:
        seen = _expose(state, current)
        if seen is None or seen.value.kind != 'mapping':
            return None
        member = seen.value.entries.get(component)
        if member is None:
            return None
        current = _Selection(member, seen.budget, seen.via)
    return current


def _expose(state: _Evaluation, selection: _Selection) -> _Selection | None:
    value = selection.value
    alias = _pure(value)
    if alias is None:
        return selection
    if value.id in state.unfinished_kinds:
        return None
    state.unfinished_kinds.add(value.id)
    following = _select(state, alias, selection.budget)
    target = _expose(state, following) if following is not None else None
    state.unfinished_kinds.discard(value.id)
    if target is not None:
        return replace(target, via=earliest_site(earliest_site(selection.via, alias), target.via))
    return None


# §9.3 steps 1–2. A later element can decide shape after an unresolved one. The tree is immutable and no alias is
# being exposed when a substitution asks, so the answer for an array depends only on it and the budget left after
# exposing it, whichever alias selected it.
def _invalid_shape(state: _Evaluation, selection: _Selection) -> bool:
    outer = _expose(state, selection)
    if outer is None:
        return False
    value = outer.value
    if value.kind != 'array':
        return value.kind == 'mapping'
    key = (value.id, outer.budget)
    known = state.shapes.get(key)
    if known is None:
        known = state.shapes[key] = any(_is_collection(state, _Selection(item, outer.budget)) for item in value.items)
    return known


def _is_collection(state: _Evaluation, selection: _Selection) -> bool:
    exposed = _expose(state, selection)
    return exposed is not None and exposed.value.kind in ('array', 'mapping')


# §9.3 step 3. Shape and completeness have established a scalar or an array of scalars. A completed value never
# changes and copies of an array share its items, so their text is rendered once. The cache keeps what it keys alive,
# so the identity stays unique.
def _as_text(state: _Evaluation, value: Value) -> tuple[str, int]:
    backing = value.items if value.kind == 'array' else value
    known = state.texts.get(id(backing))
    if known is None:
        known = state.texts[id(backing)] = (backing, *_render(value))
    return known[1], known[2]


# Stop before joining an oversized replacement.
def _render(value: Value) -> tuple[str, int]:
    if value.kind != 'array':
        text = scalar_text(value)
        return text, len(text)
    parts: list[str] = []
    size = 0
    for element in value.items:
        part = scalar_text(element)
        size += len(part) + (2 if parts else 0)
        if size > STRING_LENGTH:
            return '', size
        parts.append(part)
    return ', '.join(parts), size


def _substitute(state: _Evaluation, source: Value, budget: int) -> Steps[_Completion]:
    own_site = budget == EDGES
    is_pure = _pure(source) is not None
    parts: list[str] = []
    missing: list[_Missing] = []
    end = size = retained = 0
    success: Token | None = None
    hard: Failure | None = None
    for token in source.tokens:
        literal = source.value[end:token.start]
        size += len(literal)
        parts.append(literal)
        end = token.end
        if token.kind == 'escape' or token.kind == 'invalid':
            text = '$' if token.kind == 'escape' else token.token
            parts.append(text)
            size += len(text)
            continue
        target = _select(state, token, budget)
        if not is_pure and target is not None and _invalid_shape(state, target):
            hard = earlier(hard, Failure('interpolation', token))
            continue
        result = (yield _complete(state, target.value, target.budget)) if target is not None else None
        if result is None or not result.resolved:
            missing.append(_Missing(token, target.value.id if target is not None else None))
            if own_site and not state.strict:
                retained += len(token.token)
                parts.append(token.token)
        elif is_pure:
            copy = result.value.copy(state.ids)
            prior = state.insertions.get(result.value.id)
            participant = earliest_site(earliest_site(token, target.via), prior.participant if prior else None)
            if copy.kind == 'array' or copy.kind == 'mapping':
                state.insertions[copy.id] = Insertion(prior.source if prior else result.value, token, participant)
            return _Completion(copy, True)
        else:
            text, replacement_size = _as_text(state, result.value)
            if success is None:
                success = token
            size += replacement_size
            if size + retained <= STRING_LENGTH:
                parts.append(text)
    tail = source.value[end:]
    size += len(tail)
    if size > STRING_LENGTH:
        hard = earlier(hard, Failure('length', success))
    resolved = hard is None and not missing
    if own_site and not resolved:
        requires = [entry.target for entry in missing if entry.target is not None]
        state.demands[source.id] = _Demand(requires, missing, hard, size, success)
    if hard is not None or size + retained > STRING_LENGTH:
        return _Completion(nil(state.ids), False)
    parts.append(tail)
    return _Completion(Value(state.ids, 'string', value=''.join(parts)), resolved)


def _complete_child(state: _Evaluation, child: Value, budget: int, requires: list[int]) -> Steps[Value]:
    result = yield _complete(state, child, budget)
    if not result.resolved:
        requires.append(child.id)
    return result.value


# §9.2 steps 3–4. A trial supplies a copy only when every required branch completes with its remaining budget.
# Diagnostics belong to full-budget sites. Completion follows container and reference edges as steps (steps.py), so
# a value nested in referenced values as deep as the limits allow needs no interpreter recursion.
def _complete(state: _Evaluation, source: Value, budget: int) -> Steps[_Completion]:
    cache = state.completed[budget]
    known = cache.get(source.id)
    if known is not None:
        return known
    if source.id in state.unfinished_values:
        return _Completion(source, False)
    state.unfinished_values.add(source.id)
    if source.kind == 'array' or source.kind == 'mapping':
        requires: list[int] = []
        if source.kind == 'array':
            value = sequence(state.ids)
            for item in source.items:
                value.items.append((yield from _complete_child(state, item, budget, requires)))
        else:
            value = mapping(state.ids)
            for k, member in source.entries.items():
                value.entries[k] = yield from _complete_child(state, member, budget, requires)
        result = _Completion(value, not requires)
        if budget == EDGES and not result.resolved:
            state.demands[source.id] = _Demand(requires, [])
    elif source.kind == 'string' and source.tokens:
        result = yield from _substitute(state, source, budget)
    else:
        result = _Completion(source, True)
    state.unfinished_values.discard(source.id)
    cache[source.id] = result
    return result


# Visit strongly connected components in dependency-first order (Kosaraju). A chain of blocked callers can be much
# longer than the trial edge budget.
def _dependency_groups(demands: dict[int, _Demand]) -> list[list[int]]:
    callers: dict[int, list[int]] = {id_: [] for id_ in demands}
    for id_, demand in demands.items():
        for target in demand.requires:
            if target in callers:
                callers[target].append(id_)

    finished: list[int] = []
    seen: set[int] = set()
    for root in demands:
        stack = [(root, False)]
        while stack:
            id_, done = stack.pop()
            if done:
                finished.append(id_)
            elif id_ not in seen:
                seen.add(id_)
                stack.append((id_, True))
                for caller in callers[id_]:
                    stack.append((caller, False))
    seen.clear()
    groups: list[list[int]] = []
    for root in reversed(finished):
        if root in seen:
            continue
        group: list[int] = []
        stack_ids = [root]
        while stack_ids:
            id_ = stack_ids.pop()
            if id_ in seen:
                continue
            seen.add(id_)
            group.append(id_)
            for target in demands[id_].requires:
                if target in demands:
                    stack_ids.append(target)
        groups.append(group)
    return groups


# §9.2 step 5 and §9.4 step 2. External blockers are already known when a group is visited. A cause on any member
# blocks the whole group.
def _diagnose(state: _Evaluation) -> Failure | None:
    blocked: set[int] = set()
    failure: Failure | None = None
    for group in _dependency_groups(state.demands):
        members = set(group)
        hard: Failure | None = None
        cyclic_overflow: Failure | None = None
        cyclic_miss: Failure | None = None
        blocked_by_child = False
        for id_ in group:
            demand = state.demands[id_]
            hard = earlier(hard, demand.hard)
            if any(target in blocked for target in demand.requires):
                blocked_by_child = True
            size, cyclic_size = demand.size, 0
            for entry in demand.missing:
                if entry.target is not None and entry.target in blocked:
                    continue
                cyclic = entry.target is not None and entry.target in members
                if state.strict:
                    miss = Failure('unresolved', entry.site)
                    if cyclic:
                        cyclic_miss = earlier(cyclic_miss, miss)
                    else:
                        failure = earlier(failure, miss)
                elif cyclic:
                    cyclic_size += len(entry.site.token)
                else:
                    size += len(entry.site.token)
            if demand.success is not None and size + cyclic_size > STRING_LENGTH:
                overflow = Failure('length', demand.success)
                if size > STRING_LENGTH:
                    hard = earlier(hard, overflow)
                else:
                    cyclic_overflow = earlier(cyclic_overflow, overflow)
        # With no independent cause, recover the cyclic spellings at their own sites. A resulting overflow keeps its
        # originating position.
        if not blocked_by_child and hard is None:
            hard = cyclic_overflow
        if blocked_by_child or hard is not None:
            blocked.update(group)
        else:
            failure = earlier(failure, cyclic_miss)
        failure = earlier(failure, hard)
    return failure


def evaluate(document: Value, partials: Value, ctx: Reader) -> Value:
    state = _Evaluation(document, partials, ctx, ctx.strict)
    result = run(_complete(state, document, EDGES))
    check_result(result.value, state.insertions, None if result.resolved else _diagnose(state))
    # §9.4 step 6. The returned value keeps the spelling of each unresolved token. Each such recovery warns.
    if ctx.on_warning is not None:
        kept = [missing.site for demand in state.demands.values() for missing in demand.missing]
        for site in sorted(kept, key=site_order):
            ctx.on_warning(diagnostic_of(Failure('unresolved', site)))
    return result.value
