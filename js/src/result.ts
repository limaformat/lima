import { LimaError, lineMessage, quoteText, type Diagnostic, type LimaDiagnosticCode } from './errors.ts'
import { DEPTH, codePointCount, RESULT_NODES, STRING_LENGTH } from './limits.ts'
import type { Token } from './tokens.ts'
import type { Value } from './value.ts'

// §9.4 step 5. Shape takes precedence over a limit at the same insertion.
const conditions = {
	interpolation: { code: 'INVALID_INTERPOLATION', message: 'cannot interpolate this collection' },
	shape: { code: 'INVALID_REFERENCE_SHAPE', message: 'reference inserts an array as an array element' },
	length: { code: 'RESOURCE_LIMIT', message: `interpolated string exceeds ${STRING_LENGTH} characters` },
	depth: { code: 'RESOURCE_LIMIT', message: `result depth exceeds ${DEPTH}` },
	nodes: { code: 'RESOURCE_LIMIT', message: `result node count exceeds ${RESULT_NODES}` },
	unresolved: { code: 'UNRESOLVED_REFERENCE', message: 'unresolved reference' },
} satisfies Record<string, { code: LimaDiagnosticCode; message: string }>
export type Failure = { kind: keyof typeof conditions; site: Token }

export function compareSites(a: Token, b: Token): number {
	if (a.line.number !== b.line.number) return a.line.number - b.line.number
	return a.physical - b.physical
}

export function earliestSite(a?: Token, b?: Token): Token | undefined {
	if (!a || !b) return a ?? b
	return compareSites(a, b) <= 0 ? a : b
}

export function earlier(a?: Failure, b?: Failure): Failure | undefined {
	if (!a || !b) return a ?? b
	const order = compareSites(a.site, b.site)
	if (order === 0 && b.kind === 'shape') return b
	return order <= 0 ? a : b
}

export interface Insertion {
	source: Value
	site: Token
	participant: Token
}

interface Summary {
	nodes: number
	depth: number
	any?: Token
	deepest?: Token
}

// Immutable logical copies share children. Sum each edge's contribution but
// measure each distinct node only once, before allocating the public tree.
interface Measurement {
	insertions: Map<number, Insertion>
	measured: Map<number, Summary>
	failure?: Failure
}

function measure(state: Measurement, v: Value): Summary {
	const { measured, insertions } = state
	const previous = measured.get(v.id)
	if (previous) return previous
	const insertion = insertions.get(v.id)
	// Copies differ only in provenance. Reuse the backing root's summary
	// too, so many copies of one wide collection never rescan its edges.
	if (insertion) {
		const source = measure(state, insertion.source)
		const copy = { ...source, any: earliestSite(source.any, insertion.participant),
			deepest: earliestSite(source.deepest, insertion.participant) }
		measured.set(v.id, copy)
		return copy
	}
	const summary: Summary = { nodes: 1, depth: 0 }
	if (v.kind === 'mapping' || v.kind === 'array') {
		summary.depth = 1
		for (const child of v.kind === 'mapping' ? Object.values(v.entries) : v.items) {
			if (v.kind === 'array' && child.kind === 'array')
				state.failure = earlier(state.failure, { kind: 'shape', site: insertions.get(child.id)!.site })
			const s = measure(state, child)
			summary.nodes = Math.min(RESULT_NODES + 1, summary.nodes + s.nodes)
			summary.any = earliestSite(summary.any, s.any)
			if (s.depth + 1 > summary.depth) {
				summary.depth = s.depth + 1
				summary.deepest = s.deepest
			} else if (s.depth + 1 === summary.depth) summary.deepest = earliestSite(summary.deepest, s.deepest)
		}
	}
	measured.set(v.id, summary)
	return summary
}

export function checkResult(root: Value, insertions: Map<number, Insertion>, initial?: Failure) {
	const state: Measurement = { measured: new Map(), insertions, failure: initial }
	const total = measure(state, root)
	let failure = state.failure
	if (total.depth > DEPTH + 1) failure = earlier(failure, { kind: 'depth', site: total.deepest! })
	if (total.nodes > RESULT_NODES) failure = earlier(failure, { kind: 'nodes', site: total.any! })
	if (failure) throw new LimaError(diagnosticOf(failure))
}

export function diagnosticOf(failure: Failure): Diagnostic {
	const { code, message } = conditions[failure.kind]
	const { line, physical, token } = failure.site
	const column = 1 + codePointCount(line.text.slice(0, physical))
	return { code, line: line.number, column, token, message: lineMessage(line.number, `${message}: ${quoteText(token)}`) }
}
