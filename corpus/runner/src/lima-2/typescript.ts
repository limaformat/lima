// Exercise the published entry points. Argument-error recognition belongs to
// this binding and is independent of the corpus diagnostic comparison.
export { parse, parseCore, parseReferences } from '../../../../js/src/index.ts'
export { isCallError } from '../../../../js/src/api.ts'

import { parseValue, type ParseOptions } from '../../../../js/src/api.ts'
import type { Value } from '../../../../js/src/value.ts'
import type { Case } from './suite.ts'
import { materialize, type CorpusValue } from '../corpus-values.ts'

// A safe integer partial and its decimal string interpolate identically.
// Reading that partial as text in a second pass identifies exactly the leaves
// where JavaScript erased a supplied integer kind, even through pure copies.
function integerPartialProbe(c: Case, options: ParseOptions): Value | undefined {
	let hasInteger = false
	function asText(value: CorpusValue): CorpusValue {
		if (!value || typeof value !== 'object') return value
		if (Array.isArray(value)) return value.map(asText)
		if (value.$type === 'int') {
			hasInteger = true
			return String(value.value)
		}
		if (typeof value.$type === 'string') return value
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, asText(v)]))
	}
	if (!c.options?.partials) return
	const replaced = asText(c.options.partials)
	if (hasInteger) return parseValue(c.input as string, {
		...options, partials: materialize(replaced) as ParseOptions['partials'],
	}, true)
}

export function checkKinds(c: Case, options: ParseOptions, result: Record<string, unknown>) {
	const tree = parseValue(c.input as string, options, c.api !== 'parseCore')
	const probe = integerPartialProbe(c, options)
	function visit(value: Value, expected: unknown, probe?: Value) {
		if (value.kind === 'int' || value.kind === 'float') {
			const kind = typeof expected === 'number' ? 'int' : (expected as { $type: string }).$type
			const actual = probe?.kind === 'string' && value.kind === 'float' ? 'int' : value.kind
			if (actual !== kind) throw new Error(`${c.id}: expected ${kind}, read ${actual}`)
		} else if (value.kind === 'array') {
			value.items.forEach((v, i) => visit(v, (expected as unknown[])[i], probe?.kind === 'array' ? probe.items[i] : undefined))
		} else if (value.kind === 'mapping') {
			const record = expected as Record<string, unknown>
			const members = record.$type === 'mapping' ? record.value as Record<string, unknown> : record
			for (const [k, v] of Object.entries(value.entries)) visit(v, members[k], probe?.kind === 'mapping' ? probe.entries[k] : undefined)
		}
	}
	for (const [k, v] of Object.entries(tree.entries)) visit(v, result[k], probe?.kind === 'mapping' ? probe.entries[k] : undefined)
}
