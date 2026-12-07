import { LimaError, type LimaDiagnosticCode } from './errors.ts'
import { DEPTH, length, RESULT_NODES, STRING_LENGTH } from './limits.ts'
import type { Token } from './tokens.ts'
import type { Value } from './value.ts'

// §9.4 step 5. At an identical position the lower priority number wins.
const conditions = {
	interpolation: { priority: 0, code: 'INVALID_INTERPOLATION', message: 'cannot interpolate this collection' },
	shape: { priority: 1, code: 'INVALID_REFERENCE_SHAPE', message: 'reference inserts an array as an array element' },
	length: { priority: 2, code: 'RESOURCE_LIMIT', message: `interpolated string exceeds ${STRING_LENGTH} characters` },
	depth: { priority: 3, code: 'RESOURCE_LIMIT', message: `result depth exceeds ${DEPTH}` },
	nodes: { priority: 4, code: 'RESOURCE_LIMIT', message: `result node count exceeds ${RESULT_NODES}` },
	unresolved: { priority: 5, code: 'UNRESOLVED_REFERENCE', message: 'unresolved reference' },
} satisfies Record<string, { priority: number; code: LimaDiagnosticCode; message: string }>
export type Failure = { kind: keyof typeof conditions; site?: Token }

export function first(a?: Token, b?: Token): Token | undefined {
	if (!a || !b) return a ?? b
	return a.line.number < b.line.number || a.line.number === b.line.number && a.physical <= b.physical ? a : b
}

export function earlier(a?: Failure, b?: Failure): Failure | undefined {
	if (!a || !b) return a ?? b
	const line = (a.site?.line.number ?? 1) - (b.site?.line.number ?? 1)
	const offset = (a.site?.physical ?? -1) - (b.site?.physical ?? -1)
	return (line || offset || conditions[a.kind].priority - conditions[b.kind].priority) <= 0 ? a : b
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
export function checkResult(root: Value, insertions: Map<Value, Insertion>, failure?: Failure) {
	const measured = new Map<Value, Summary>()
	function measure(v: Value): Summary {
		const previous = measured.get(v)
		if (previous) return previous
		const insertion = insertions.get(v)
		// Copies differ only in provenance. Reuse the backing root's summary
		// too, so many copies of one wide collection never rescan its edges.
		if (insertion) {
			const source = measure(insertion.source)
			const copy = { ...source, any: first(source.any, insertion.participant),
				deepest: first(source.deepest, insertion.participant) }
			measured.set(v, copy)
			return copy
		}
		const summary: Summary = { nodes: 1, depth: 0 }
		if (v.kind === 'mapping' || v.kind === 'array') {
			summary.depth = 1
			for (const child of v.kind === 'mapping' ? v.entries.values() : v.items) {
				if (v.kind === 'array' && child.kind === 'array')
					failure = earlier(failure, { kind: 'shape', site: insertions.get(child)!.site })
				const s = measure(child)
				summary.nodes = Math.min(RESULT_NODES + 1, summary.nodes + s.nodes)
				summary.any = first(summary.any, s.any)
				if (s.depth + 1 > summary.depth) {
					summary.depth = s.depth + 1
					summary.deepest = s.deepest
				} else if (s.depth + 1 === summary.depth) summary.deepest = first(summary.deepest, s.deepest)
			}
		}
		measured.set(v, summary)
		return summary
	}
	const total = measure(root)
	if (total.depth > DEPTH + 1) failure = earlier(failure, { kind: 'depth', site: total.deepest })
	if (total.nodes > RESULT_NODES) failure = earlier(failure, { kind: 'nodes', site: total.any })
	if (failure) {
		const { code, message } = conditions[failure.kind]
		const site = failure.site
		const line = site?.line.number ?? 1
		const location = site && { column: 1 + length(site.line.text.slice(0, site.physical)), token: site.token }
		throw new LimaError({ code, line, ...location,
			message: `Lima: ${message}${site ? ' ' + site.token : ''} at line ${line}` })
	}
}
