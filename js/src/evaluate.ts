import { EDGES, STRING_LENGTH, length } from './limits.ts'
import { checkResult, earlier, first, type Failure, type Insertion } from './result.ts'
import { scalarText } from './scalars.ts'
import type { Token } from './tokens.ts'
import { mapping, nil, type Mapping, type Scalar, type Value } from './value.ts'

type Selection = { value: Value; budget: number; via?: Token }
type Completion = { value: Value; unresolved?: Failure; hard?: Failure }
type Text = { text: string; size: number }
const pure = (v: Value): Token | undefined =>
	v.kind === 'string' && v.tokens?.length === 1 && v.value === v.tokens[0].token ? v.tokens[0] : undefined

export function evaluate(document: Mapping, partials: Mapping, strict: boolean): Value {
	const insertions = new Map<Value, Insertion>()
	const unfinishedKinds = new Set<Value>()
	const unfinishedValues = new Set<Value>()
	const completed = Array.from({ length: EDGES + 1 }, () => new Map<Value, Completion>())
	const shapes = Array.from({ length: EDGES + 1 }, () => new Map<Value, boolean>())
	const texts = new Map<Value, Text>()

	// §9.2 steps 1–2. Expose only an alias's outer kind during path traversal.
	// Completing the mapping here would introduce dependencies on its siblings.
	function select(token: Token, budget: number): Selection | undefined {
		if (!budget) return
		const namespace = token.partial ? partials : document
		const root = namespace.entries.get(token.path[0])
		if (!root) return
		let current: Selection = { value: root, budget: budget - 1 }
		for (let i = 1; i < token.path.length; i++) {
			const seen = expose(current)
			if (seen?.value.kind !== 'mapping') return
			const member = seen.value.entries.get(token.path[i])
			if (!member) return
			current = { value: member, budget: seen.budget, via: seen.via }
		}
		return current
	}

	function expose(selection: Selection): Selection | undefined {
		const { value, budget, via } = selection
		const alias = pure(value)
		if (!alias) return selection
		if (unfinishedKinds.has(value)) return
		unfinishedKinds.add(value)
		const next = select(alias, budget)
		const target = next && expose(next)
		unfinishedKinds.delete(value)
		if (target) return { ...target, via: first(first(via, alias), target.via) }
	}

	// §9.3 steps 1–2. A later collection element decides shape even if an
	// earlier element is unresolved. Repeated conversions share the shape scan.
	function invalidShape(selection: Selection): boolean {
		const outer = expose(selection)
		if (!outer) return false
		const { value, budget } = outer
		if (value.kind !== 'array') return value.kind === 'mapping'
		const cache = shapes[budget]
		const known = cache.get(value)
		if (known !== undefined) return known
		const invalid = value.items.some(item => {
			const kind = expose({ value: item, budget })?.value.kind
			return kind === 'array' || kind === 'mapping'
		})
		cache.set(value, invalid)
		return invalid
	}

	// Called only for a complete target after its shape check. A size above
	// the bound suffices for the caller's check, without allocating its text.
	function asText(value: Value): Text {
		value = insertions.get(value)?.source ?? value
		const known = texts.get(value)
		if (known) return known
		let result: Text
		if (value.kind === 'array') {
			const parts: string[] = []
			let size = 0
			for (const element of value.items) {
				const part = asText(element)
				size += part.size + (parts.length ? 2 : 0)
				if (size > STRING_LENGTH) break
				parts.push(part.text)
			}
			result = { size, text: size > STRING_LENGTH ? '' : parts.join(', ') }
		} else {
			const text = scalarText(value as Scalar)
			result = { text, size: length(text) }
		}
		texts.set(value, result)
		return result
	}

	function substitute(source: Extract<Value, { kind: 'string' }>, budget: number): Completion {
		const chars = Array.from(source.value)
		const isPure = pure(source)
		const parts: string[] = []
		let end = 0, size = 0
		let success: Token | undefined
		let hard: Failure | undefined
		let unresolved: Failure | undefined
		for (const token of source.tokens!) {
			const literal = chars.slice(end, token.start)
			parts.push(literal.join(''))
			size += literal.length
			end = token.end
			const target = select(token, budget)
			if (!isPure && target && invalidShape(target)) {
				hard = earlier(hard, { kind: 'interpolation', site: token })
				continue
			}
			const result = target && complete(target.value, target.budget)
			if (result && result.hard) {
				hard = earlier(hard, result.hard)
			} else if (!result || result.unresolved) {
				unresolved = earlier(unresolved, { kind: 'unresolved', site: token })
				if (!strict) {
					parts.push(token.token)
					size += token.end - token.start
				}
			} else if (isPure) {
				const copy = { ...result.value }
				const prior = insertions.get(result.value)
				const participant = first(first(token, target!.via), prior?.participant)!
				insertions.set(copy, { source: prior?.source ?? result.value, site: token, participant })
				return { value: copy }
			} else {
				const text = asText(result.value)
				success = first(success, token)
				size += text.size
				if (size <= STRING_LENGTH) parts.push(text.text)
			}
		}
		size += chars.length - end
		if (size > STRING_LENGTH) hard = earlier(hard, { kind: 'length', site: success })
		if (hard) return { value: nil, hard, unresolved }
		parts.push(chars.slice(end).join(''))
		return { value: { kind: 'string', value: parts.join('') }, unresolved }
	}

	// §9.2 steps 3–5. Siblings inherit the same budget. Summaries retain the
	// earliest hard and unresolved sites separately: a failed trial propagates
	// its hard failure, while its caller owns any unresolved occurrence.
	function complete(source: Value, budget: number): Completion {
		const cache = completed[budget]
		const cycle = unfinishedValues.has(source)
		// A repeated completion demand is unresolved unless a required branch
		// has a hard failure. Inspect the remaining budget even on a cycle:
		// cutting the trial here could hide the failure in a sibling. Every
		// revisit spends an edge, so (source, budget) is never re-entered.
		const known = cache.get(source)
		if (known) return known
		unfinishedValues.add(source)
		let result: Completion
		if (source.kind === 'array' || source.kind === 'mapping') {
			let hard: Failure | undefined
			let unresolved: Failure | undefined
			function child(value: Value): Value {
				const c = complete(value, budget)
				hard = earlier(hard, c.hard)
				unresolved = earlier(unresolved, c.unresolved)
				return c.value
			}
			let value: Value
			if (source.kind === 'array') value = { kind: 'array', items: source.items.map(child) }
			else {
				value = mapping()
				for (const [k, v] of source.entries) value.entries.set(k, child(v))
			}
			result = { value, hard, unresolved }
		} else if (source.kind === 'string' && source.tokens?.length) result = substitute(source, budget)
		else result = { value: source }
		if (!cycle) unfinishedValues.delete(source)
		cache.set(source, result)
		// The caller of a cyclic trial owns the unresolved token's position.
		if (cycle && !result.hard) return { value: nil, unresolved: { kind: 'unresolved' } }
		return result
	}

	const result = complete(document, EDGES)
	checkResult(result.value, insertions, earlier(result.hard, strict ? result.unresolved : undefined))
	return result.value
}
