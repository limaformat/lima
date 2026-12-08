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
function integerPartialProbe(input: string, partials: CorpusValue | undefined, options: ParseOptions): Value | undefined {
	let hasInteger = false
	function asText(value: CorpusValue): CorpusValue {
		if (!value || typeof value !== 'object') return value
		if (Array.isArray(value)) return value.map(asText)
		if (value.$type === 'int') {
			hasInteger = true
			return String(value.value)
		}
		// A wrapped mapping keeps its wrapper and any literal $type member.
		if (value.$type === 'mapping') return { $type: 'mapping', value: members(value.value as Record<string, CorpusValue>) }
		if (typeof value.$type === 'string') return value
		return members(value as Record<string, CorpusValue>)
	}
	const members = (mapping: Record<string, CorpusValue>) =>
		Object.fromEntries(Object.entries(mapping).map(([k, v]) => [k, asText(v)]))
	if (!partials) return
	const replaced = asText(partials)
	if (hasInteger) return parseValue(input, {
		...options, partials: materialize(replaced) as ParseOptions['partials'],
	}, true)
}

export function checkKinds(c: Case, options: ParseOptions, result: Record<string, unknown>) {
	const tree = parseValue(c.input as string, options, c.api !== 'parseCore')
	const probe = integerPartialProbe(c.input as string, c.options?.partials, options)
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

// Encode a returned mapping in the corpus's typed JSON for the probe protocol. The public result supplies the values,
// the abstract tree of the same call their numeric kinds.
export function typedResult(input: string, references: boolean, partials: CorpusValue | undefined,
	options: ParseOptions, result: Record<string, unknown>): Record<string, CorpusValue> {
	const tree = parseValue(input, options, references)
	const probe = references ? integerPartialProbe(input, partials, options) : undefined
	function encode(value: unknown, node: Value, probe: Value | undefined, root = false): CorpusValue {
		switch (node.kind) {
			case 'mapping': {
				const record = value as Record<string, unknown>
				const members = Object.fromEntries(Object.keys(record).map(k =>
					[k, encode(record[k], node.entries[k], probe?.kind === 'mapping' ? probe.entries[k] : undefined)]))
				return root || !Object.hasOwn(members, '$type') ? members : { $type: 'mapping', value: members }
			}
			case 'array':
				return (value as unknown[]).map((v, i) => encode(v, node.items[i], probe?.kind === 'array' ? probe.items[i] : undefined))
			case 'float':
				return probe?.kind === 'string' ? value as number : { $type: 'float', value: value as number }
			case 'instant':
				return { $type: 'instant', value: (value as Date).toISOString().replace(/\.000Z$/, 'Z') }
			default:
				return value as CorpusValue
		}
	}
	return encode(result, tree, probe, true) as Record<string, CorpusValue>
}
