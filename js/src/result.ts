import { LimaError, lineMessage, quoteText, type Diagnostic, type LimaDiagnosticCode } from './errors.ts'
import { DEPTH, codePointCount, RESULT_NODES, STRING_LENGTH } from './limits.ts'
import type { Line } from './document.ts'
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

/** A place in a line by its offset: a token's, or one that a tool names (inspect.ts). */
export interface Site { line: Line; physical: number }

export function compareSites(a: Site, b: Site): number {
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
	if (failure) for (const located of withColumns([failure.site])) throw new LimaError(diagnosticOf(failure.kind, located))
}

/** Each site with its column, for sites in physical order. Code points are counted once along a line (§1). */
export function* withColumns<S extends Site>(sites: S[]): Generator<[S, number]> {
	let line: Line | undefined, offset = 0, column = 1
	for (const site of sites) {
		if (site.line !== line) {
			line = site.line
			offset = 0
			column = 1
		}
		column += codePointCount(line.text.slice(offset, site.physical))
		offset = site.physical
		yield [site, column]
	}
}

export function diagnosticOf(kind: Failure['kind'], [site, column]: [Token, number]): Diagnostic {
	const { code, message } = conditions[kind]
	const line = site.line.number
	return { code, line, column, token: site.token, message: lineMessage(line, `${message}: ${quoteText(site.token)}`) }
}
