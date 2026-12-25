import { LimaError, type Context } from './errors.ts'
import { EDGES, STRING_LENGTH, codePointCount } from './limits.ts'
import { checkResult, compareSites, diagnosticOf, earlier, earliestSite, withColumns, type Failure, type Insertion } from './result.ts'
import { scalarText } from './scalars.ts'
import type { Token } from './tokens.ts'
import { mapping, nil, sequence, type Mapping, type Nodes, type Scalar, type Value } from './value.ts'

type Selection = { value: Value; budget: number; via?: Token }
type Completion = { value: Value; resolved: boolean }
type Missing = { site: Token; target?: number }
type Replacement = { text: string; size: number }

// An incomplete value at its own site. Keep the required children and selected
// targets so a hard failure can block its callers even across a cycle.
interface Demand {
	requires: number[]
	missing: Missing[]
	hard?: Failure
	size: number
	success?: Token
}

interface Evaluation {
	document: Mapping
	partials: Mapping
	ids: Nodes
	strict: boolean
	insertions: Map<number, Insertion>
	unfinishedKinds: Set<number>
	unfinishedValues: Set<number>
	completed: Map<number, Completion>[]
	shapes: Map<number, boolean>[]
	texts: Map<Value | Value[], Replacement>
	demands: Map<number, Demand>
}

/** §9.2. The reference that is the whole of an unquoted string, which copies its target where any other takes text. */
export function pure(v: Value): Token | undefined {
	if (v.kind !== 'string' || v.quoted || v.tokens?.length !== 1) return
	const token = v.tokens[0]
	if ((token.kind === 'document' || token.kind === 'partial') && v.value === token.token) return token
}

// §9.2 steps 1–2. Selecting a field needs only the mapping's outer kind.
function select(state: Evaluation, token: Token, budget: number): Selection | undefined {
	if (budget === 0) return
	const namespace = token.kind === 'partial' ? state.partials : state.document
	const root = namespace.entries[token.path[0]]
	if (!root) return
	let current: Selection = { value: root, budget: budget - 1 }
	for (let i = 1; i < token.path.length; i++) {
		const seen = expose(state, current)
		if (seen?.value.kind !== 'mapping') return
		const member = seen.value.entries[token.path[i]]
		if (!member) return
		current = { value: member, budget: seen.budget, via: seen.via }
	}
	return current
}

function expose(state: Evaluation, selection: Selection): Selection | undefined {
	const { value, budget, via } = selection
	const alias = pure(value)
	if (!alias) return selection
	if (state.unfinishedKinds.has(value.id)) return
	state.unfinishedKinds.add(value.id)
	const next = select(state, alias, budget)
	const target = next && expose(state, next)
	state.unfinishedKinds.delete(value.id)
	if (target) return { ...target, via: earliestSite(earliestSite(via, alias), target.via) }
}

// §9.3 steps 1–2. A later element can decide shape after an unresolved one.
// The shape depends on the array and the budget left after exposing it.
function invalidShape(state: Evaluation, selection: Selection): boolean {
	const outer = expose(state, selection)
	if (!outer) return false
	const { value, budget } = outer
	if (value.kind !== 'array') return value.kind === 'mapping'
	// Made on first use: most documents never interpolate an array, and a small one pays for every map built ahead.
	const cache = state.shapes[budget] ??= new Map()
	const known = cache.get(value.id)
	if (known !== undefined) return known
	const invalid = value.items.some(item => {
		const kind = expose(state, { value: item, budget })?.value.kind
		return kind === 'array' || kind === 'mapping'
	})
	cache.set(value.id, invalid)
	return invalid
}

// §9.3 step 3. Shape and completeness have established a scalar or an
// array of scalars. Copies of a completed array share its items.
function asText(state: Evaluation, value: Value): Replacement {
	const backing = value.kind === 'array' ? value.items : value
	const known = state.texts.get(backing)
	if (known) return known
	const replacement = render(value)
	state.texts.set(backing, replacement)
	return replacement
}

// Stop before joining an oversized replacement.
function render(value: Value): Replacement {
	if (value.kind !== 'array') {
		const text = scalarText(value as Scalar)
		return { text, size: codePointCount(text) }
	}
	const parts: string[] = []
	let size = 0
	for (const element of value.items) {
		const part = scalarText(element as Scalar)
		size += codePointCount(part) + (parts.length > 0 ? 2 : 0)
		if (size > STRING_LENGTH) return { size, text: '' }
		parts.push(part)
	}
	return { size, text: parts.join(', ') }
}

function substitute(state: Evaluation, source: Extract<Value, { kind: 'string' }>, budget: number): Completion {
	const ownSite = budget === EDGES
	const isPure = pure(source)
	const parts: string[] = []
	const missing: Missing[] = []
	let end = 0, size = 0, retained = 0
	let success: Token | undefined
	let hard: Failure | undefined
	for (const token of source.tokens!) {
		const literal = source.value.slice(end, token.start)
		size += codePointCount(literal)
		parts.push(literal)
		end = token.end
		if (token.kind === 'escape' || token.kind === 'invalid') {
			const text = token.kind === 'escape' ? '$' : token.token
			parts.push(text)
			size += text.length
			continue
		}
		const target = select(state, token, budget)
		if (!isPure && target && invalidShape(state, target)) {
			hard = earlier(hard, { kind: 'interpolation', site: token })
			continue
		}
		const result = target && complete(state, target.value, target.budget)
		if (!result?.resolved) {
			missing.push({ site: token, target: target?.value.id })
			if (ownSite && !state.strict) {
				retained += codePointCount(token.token)
				parts.push(token.token)
			}
		} else if (isPure) {
			const copy = { ...result.value, id: state.ids.nextId++ }
			const prior = state.insertions.get(result.value.id)
			const participant = earliestSite(earliestSite(token, target!.via), prior?.participant)!
			if (copy.kind === 'array' || copy.kind === 'mapping')
				state.insertions.set(copy.id, { source: prior?.source ?? result.value, site: token, participant })
			return { value: copy, resolved: true }
		} else {
			const replacement = asText(state, result.value)
			success ??= token
			size += replacement.size
			if (size + retained <= STRING_LENGTH) parts.push(replacement.text)
		}
	}
	const tail = source.value.slice(end)
	size += codePointCount(tail)
	if (size > STRING_LENGTH) hard = earlier(hard, { kind: 'length', site: success! })
	const resolved = hard === undefined && missing.length === 0
	if (ownSite && !resolved) {
		const requires: number[] = []
		for (const { target } of missing) if (target !== undefined) requires.push(target)
		state.demands.set(source.id, { requires, missing, hard, size, success })
	}
	if (hard || size + retained > STRING_LENGTH) return { value: nil(state.ids), resolved: false }
	parts.push(tail)
	return { value: { id: state.ids.nextId++, kind: 'string', value: parts.join('') }, resolved }
}

function completeChild(state: Evaluation, child: Value, budget: number, requires: number[]): Value {
	const result = complete(state, child, budget)
	if (!result.resolved) requires.push(child.id)
	return result.value
}

// §9.2 steps 3–4. A trial supplies a copy only when every required branch
// completes with its remaining budget. Diagnostics belong to full-budget sites.
function complete(state: Evaluation, source: Value, budget: number): Completion {
	const cache = state.completed[budget]
	const known = cache.get(source.id)
	if (known) return known
	if (state.unfinishedValues.has(source.id)) return { value: source, resolved: false }
	state.unfinishedValues.add(source.id)
	let result: Completion
	if (source.kind === 'array' || source.kind === 'mapping') {
		const requires: number[] = []
		let value
		if (source.kind === 'array') {
			value = sequence(state.ids)
			for (const item of source.items) value.items.push(completeChild(state, item, budget, requires))
		} else {
			value = mapping(state.ids)
			for (const k in source.entries) value.entries[k] = completeChild(state, source.entries[k], budget, requires)
		}
		result = { value, resolved: requires.length === 0 }
		if (budget === EDGES && !result.resolved)
			state.demands.set(source.id, { requires, missing: [], size: 0 })
	} else if (source.kind === 'string' && source.tokens?.length) result = substitute(state, source, budget)
	else result = { value: source, resolved: true }
	state.unfinishedValues.delete(source.id)
	cache.set(source.id, result)
	return result
}

// Visit strongly connected components in dependency-first order (Kosaraju).
// A chain of blocked callers can be much longer than the trial edge budget.
function dependencyGroups(demands: Map<number, Demand>): number[][] {
	const callers = new Map<number, number[]>()
	for (const id of demands.keys()) callers.set(id, [])
	for (const [id, demand] of demands)
		for (const target of demand.requires) callers.get(target)?.push(id)

	const finished: number[] = []
	const seen = new Set<number>()
	for (const root of demands.keys()) {
		const stack = [{ id: root, done: false }]
		while (stack.length > 0) {
			const { id, done } = stack.pop()!
			if (done) finished.push(id)
			else if (!seen.has(id)) {
				seen.add(id)
				stack.push({ id, done: true })
				for (const caller of callers.get(id)!) stack.push({ id: caller, done: false })
			}
		}
	}
	seen.clear()
	const groups: number[][] = []
	for (const root of finished.reverse()) {
		if (seen.has(root)) continue
		const group: number[] = [], stack = [root]
		while (stack.length > 0) {
			const id = stack.pop()!
			if (seen.has(id)) continue
			seen.add(id)
			group.push(id)
			for (const target of demands.get(id)!.requires)
				if (demands.has(target)) stack.push(target)
		}
		groups.push(group)
	}
	return groups
}

// §9.2 step 5 and §9.4 step 2. External blockers are already known when
// a group is visited. A cause on any member blocks the whole group.
function diagnose(state: Evaluation): Failure | undefined {
	const blocked = new Set<number>()
	let failure: Failure | undefined
	for (const group of dependencyGroups(state.demands)) {
		const members = new Set(group)
		let hard: Failure | undefined
		let cyclicOverflow: Failure | undefined
		let cyclicMiss: Failure | undefined
		let blockedByChild = false
		for (const id of group) {
			const demand = state.demands.get(id)!
			hard = earlier(hard, demand.hard)
			if (demand.requires.some(target => blocked.has(target))) blockedByChild = true
			let size = demand.size, cyclicSize = 0
			for (const { site, target } of demand.missing) {
				if (target !== undefined && blocked.has(target)) continue
				const cyclic = target !== undefined && members.has(target)
				if (state.strict) {
					const miss: Failure = { kind: 'unresolved', site }
					if (cyclic) cyclicMiss = earlier(cyclicMiss, miss)
					else failure = earlier(failure, miss)
				} else if (cyclic) cyclicSize += codePointCount(site.token)
				else size += codePointCount(site.token)
			}
			if (demand.success && size + cyclicSize > STRING_LENGTH) {
				const overflow: Failure = { kind: 'length', site: demand.success }
				if (size > STRING_LENGTH) hard = earlier(hard, overflow)
				else cyclicOverflow = earlier(cyclicOverflow, overflow)
			}
		}
		// With no independent cause, recover the cyclic spellings at their
		// own sites. A resulting overflow keeps its originating position.
		if (!blockedByChild && !hard) hard = cyclicOverflow
		if (blockedByChild || hard) for (const id of group) blocked.add(id)
		else failure = earlier(failure, cyclicMiss)
		failure = earlier(failure, hard)
	}
	return failure
}

function evaluation(document: Mapping, partials: Mapping, ctx: Nodes & { strict: boolean }): Evaluation {
	return { document, partials, ids: ctx, strict: ctx.strict, insertions: new Map(),
		unfinishedKinds: new Set(), unfinishedValues: new Set(), demands: new Map(),
		completed: Array.from({ length: EDGES + 1 }, () => new Map()), shapes: [], texts: new Map() }
}

export function evaluate(document: Mapping, partials: Mapping, ctx: Nodes & Context): Value {
	const state = evaluation(document, partials, ctx)
	const value = resultOf(state)
	// §9.4 step 6. The returned value keeps the spelling of each unresolved token. Each such recovery warns.
	if (ctx.onWarning) {
		const kept = [...state.demands.values()].flatMap(demand => demand.missing.map(({ site }) => site))
		for (const located of withColumns(kept.sort(compareSites))) ctx.onWarning(diagnosticOf('unresolved', located))
	}
	return value
}

function resultOf(state: Evaluation): Value {
	const result = complete(state, state.document, EDGES)
	checkResult(result.value, state.insertions, result.resolved ? undefined : diagnose(state))
	return result.value
}

// Navigation uses the same edge budget, completion cache and document-wide
// checks as substitution. Missing caller data makes a selected path provisional.
export function referenceTargets(document: Mapping, ctx: Nodes & { strict: boolean }, tokens: Token[]) {
	const state = evaluation(document, mapping(ctx), ctx)
	try { resultOf(state) }
	catch (error) {
		// A bad substitution at another site does not hide a valid definition.
		if (!(error instanceof LimaError) || error.code === 'RESOURCE_LIMIT') throw error
	}
	const hasPartials = tokens.some(token => token.kind === 'partial')
	const targets = new Map<string, Value | 'needs-partials' | undefined>()
	for (const token of tokens) {
		if (token.kind !== 'document' || targets.has(token.token)) continue
		const selected = select(state, token, EDGES)
		let target: Value | 'needs-partials' | undefined
		if (selected) {
			if (hasPartials) target = 'needs-partials'
			else if (complete(state, selected.value, selected.budget).resolved) {
				// For a pure alias the definition belongs to the value it copies.
				target = expose(state, selected)!.value
			}
		}
		targets.set(token.token, target)
	}
	return targets
}
