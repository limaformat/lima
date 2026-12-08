// Exercise the published entry points. Argument-error recognition belongs to
// this binding and is independent of the corpus diagnostic comparison.
export { parse, parseCore, parseReferences } from '../../../../js/src/index.ts'
export { isCallError } from '../../../../js/src/api.ts'

import { isDeepStrictEqual } from 'node:util'
import { parseValue, type ParseOptions } from '../../../../js/src/api.ts'
import type { Value } from '../../../../js/src/value.ts'
import { decode, decodeMapping, type FixtureValue } from './fixture.ts'
import type { Case } from './suite.ts'
import { canonical, hostValue, intTag, wireString, type Tagged } from './wire.ts'

// JavaScript supplies every partial number as a float. A safe integer partial and its decimal string interpolate
// identically, so reading the call again with each supplied integer as text identifies exactly the leaves that
// copy one, even through pure copies.
function integerPartialProbe(input: string, partials: Tagged | undefined, options: ParseOptions): Value | undefined {
	let hasInteger = false
	function asText(value: Tagged): Tagged {
		switch (value.type) {
			case 'int':
				hasInteger = true
				return { type: 'string', value: String(value.value) }
			case 'sequence':
				return { type: 'sequence', value: value.value.map(asText) }
			case 'mapping':
				return { type: 'mapping', value: value.value.map(([key, member]) => [key, asText(member)]) }
			default:
				return value
		}
	}
	const replaced = partials && asText(partials)
	if (hasInteger) return parseValue(input, { ...options, partials: hostValue(replaced!) as ParseOptions['partials'] }, true)
}

const at = (path: string, key: string | number) => `${path}[${JSON.stringify(key)}]`

// The public value at path, checked against its abstract node. The probe node marks a copied supplied integer.
// Exported for its tests, which give it nodes no reader produces.
export function encode(value: unknown, node: Value, probe: Value | undefined, path: string): Tagged {
	const disagree = (): never => {
		const shown = typeof value === 'object' && value !== null ? Object.prototype.toString.call(value) : String(value)
		throw new Error(`the public result disagrees with the abstract ${node.kind} at ${path}: ${shown}`)
	}
	switch (node.kind) {
		case 'mapping': {
			if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== null) return disagree()
			const record = value as Record<string, unknown>
			const keys = Object.keys(record)
			if (keys.length !== Object.keys(node.entries).length || !keys.every(key => Object.hasOwn(node.entries, key))) return disagree()
			return { type: 'mapping', value: keys.map(key => [wireString(key),
				encode(record[key], node.entries[key], probe?.kind === 'mapping' ? probe.entries[key] : undefined, at(path, key))]) }
		}
		case 'array':
			if (!Array.isArray(value) || value.length !== node.items.length) return disagree()
			return { type: 'sequence', value: value.map((item, i) =>
				encode(item, node.items[i], probe?.kind === 'array' ? probe.items[i] : undefined, at(path, i))) }
		case 'instant':
			if (!(value instanceof Date) || value.getTime() !== node.epochSeconds * 1000) return disagree()
			return { type: 'instant', value: value.toISOString().replace(/\.000Z$/, 'Z') }
		case 'int': case 'float':
			// Lima reads no negative zero (§6), and both conversions below would hide one.
			if (Object.is(value, -0)) throw new Error(`negative zero in the public result at ${path}`)
			if (typeof value !== 'number' || !Object.is(value, node.value)) return disagree()
			// A float leaf that reads as text when the supplied integers do copies one of them.
			return node.kind === 'int' || probe?.kind === 'string' ? intTag(value) : { type: 'float', value }
		case 'string':
			if (value !== node.value) return disagree()
			return wireString(node.value)
		case 'bool':
			if (value !== node.value) return disagree()
			return { type: 'bool', value: node.value }
		case 'null':
			if (value !== null) return disagree()
			return { type: 'null' }
	}
}

/**
 * Encode a returned mapping as a tagged value for the probe protocol. The public result supplies the values and
 * their shape, which must agree with the abstract tree of the same call. The tree supplies the numeric kind that
 * JavaScript erases.
 */
export function typedResult(input: string, references: boolean, partials: Tagged | undefined,
	options: ParseOptions | null | undefined, result: unknown): Tagged {
	// Reading the call again reports no warnings.
	const quiet = { ...options, onWarning: undefined }
	const tree = parseValue(input, quiet, references)
	const probe = references ? integerPartialProbe(input, partials, quiet) : undefined
	return encode(result, tree, probe, 'the result')
}

// The direct runner compares values through the public API, which erases numeric kinds. Compare them encoded.
export function checkKinds(c: Case, options: ParseOptions, expected: Record<string, FixtureValue>, result: unknown) {
	const partials = c.options?.partials
	const actual = canonical(typedResult(c.input as string, c.api !== 'parseCore',
		partials === undefined ? undefined : decode(partials, `${c.id}: options.partials`, true), options, result))
	const wanted = canonical(decodeMapping(expected, `${c.id}: result`))
	if (!isDeepStrictEqual(actual, wanted)) throw new Error(`${c.id}: read ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`)
}
