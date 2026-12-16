/**
 * The decoder of a fixture's numbers and values: the one path by which what a case file or a direct request holds
 * enters a call or a comparison. A fixture holds no JSON number, as toml-test's tagged JSON holds none: JSON.parse
 * rounds a number before any check sees it, so 1.0000000000000001 and 1e0 would both arrive as the integer 1. An
 * integer is its decimal spelling in a JSON string, and a float the spelling of an int or float marker's value. Each
 * is checked whole, against the range of its field, before it is converted. [Case format](../../../lima-2/README.md)
 */
import { HOST_DATE_SENTINELS, HOST_NUMBERS, type HostDateSentinel, type HostNumberLiteral } from '../corpus-values.ts'
import { isInstant, isInteger, wireString, type Tagged } from './wire.ts'

/** A value as a fixture writes it. An object with a $type member is a marker: exactly that member and a value. */
export type FixtureValue = null | boolean | string | FixtureValue[] | { [key: string]: FixtureValue }

/**
 * An integer and a float as a fixture writes them, for a value that code builds. Each takes the spelling: a number
 * would be rounded before the decoder sees it, so a computed integer is turned into its spelling where it is computed.
 */
export const int = (spelling: string): FixtureValue => ({ $type: 'int', value: spelling })
export const float = (spelling: string): FixtureValue => ({ $type: 'float', value: spelling })
export const ordered = (entries: [string, FixtureValue][]): FixtureValue => ({ $type: 'mapping', value: entries })

type FixtureContext = boolean | 'writer'

// A float as an example of the specification prints one (§2): a JSON number with a fraction or an exponent.
const FLOAT = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+(?:[eE][+-]?[0-9]+)?|[eE][+-]?[0-9]+)$/

const shown = (value: unknown): string => typeof value === 'number' ? `the JSON number ${value}` : JSON.stringify(value) ?? String(value)

/**
 * The integer a fixture field holds: a string of its one decimal spelling, within the bounds of that field. Where
 * names the fixture and the field for the message. The bounds lie within ±(2^53 − 1), so the spelling converts exactly.
 */
export function integer(value: unknown, where: string, minimum: number, maximum: number): number {
	if (typeof value !== 'string') throw new Error(`${where}: an integer is the string of its decimal spelling, such as "1", not ${shown(value)}`)
	if (!isInteger(value, minimum, maximum))
		throw new Error(`${where}: ${JSON.stringify(value)} is not the decimal spelling of an integer from ${minimum} to ${maximum}`)
	return Number(value)
}

/** A one-based line or column of an expected diagnostic. */
export const position = (value: unknown, where: string): number => integer(value, where, 1, Number.MAX_SAFE_INTEGER)

// The float a float marker holds: one that Lima reads (§6 step 3). Overflow and the rounding of a nonzero value to
// zero are number errors there, and it reads no negative zero, which a call supplies as a host number.
function finiteFloat(value: unknown, where: string): number {
	if (typeof value !== 'string') throw new Error(`${where}: a float is the string of its spelling, such as "1.0", not ${shown(value)}`)
	if (!FLOAT.test(value)) throw new Error(`${where}: ${JSON.stringify(value)} is not the spelling of a float, which has a fraction or an exponent`)
	const number = Number(value)
	if (!Number.isFinite(number)) throw new Error(`${where}: ${JSON.stringify(value)} is beyond the finite floats`)
	const significand = value.split(/[eE]/)[0]
	if (number === 0 && /[1-9]/.test(significand)) throw new Error(`${where}: ${JSON.stringify(value)} rounds a nonzero value to zero`)
	if (Object.is(number, -0)) throw new Error(`${where}: ${JSON.stringify(value)} is negative zero, which a call supplies as a host number`)
	return number
}

/**
 * Members as a tagged mapping, as a root result or the options give them: a $type member is an ordinary member.
 * A host marker occurs only in a call.
 */
export function decodeMapping(members: unknown, where: string, call: FixtureContext = false): Tagged {
	if (members === null || typeof members !== 'object' || Array.isArray(members)) throw new Error(`${where}: expected a mapping, not ${shown(members)}`)
	return { type: 'mapping', value: Object.entries(members).map(([key, member]) => [wireString(key), decode(member, `${where}.${key}`, call)]) }
}

/**
 * A value of a fixture as a tagged value: the one reading of such a value, whether a case file or a direct request
 * gives it. The wire, the direct runner and every comparison take the value from here.
 */
export function decode(value: unknown, where: string, call: FixtureContext = false): Tagged {
	if (value === null) return { type: 'null' }
	if (typeof value === 'boolean') return { type: 'bool', value }
	if (typeof value === 'string') return wireString(value)
	if (Array.isArray(value)) return { type: 'sequence', value: value.map((item, i) => decode(item, `${where}[${i}]`, call)) }
	if (typeof value === 'number') throw new Error(`${where}: a number is an int or a float marker with its spelling in a string, not ${shown(value)}`)
	if (typeof value !== 'object') throw new Error(`${where}: ${typeof value} is no value of a fixture`)
	if (!Object.hasOwn(value, '$type')) return decodeMapping(value, where, call)
	const { $type, value: content, ...extra } = value as { $type: unknown; value: unknown }
	if (typeof $type !== 'string' || Object.keys(extra).length || !Object.hasOwn(value, 'value'))
		throw new Error(`${where}: a marker has exactly a $type and a value: ${JSON.stringify(value)}`)
	switch ($type) {
		case 'mapping':
			if (call === 'writer' && Array.isArray(content)) {
				const names = new Set<string>()
				return { type: 'mapping', value: content.map((pair: unknown, i) => {
					if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string')
						throw new Error(`${where}: entry ${i} must be a string key and a value`)
					const [key, member] = pair
					if (names.has(key)) throw new Error(`${where}: duplicate ordered key ${JSON.stringify(key)}`)
					names.add(key)
					return [wireString(key), decode(member, `${where}.${key}`, call)]
				}) }
			}
			return decodeMapping(content, where, call)
		case 'int':
			return { type: 'int', value: String(integer(content, where, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) }
		case 'float':
			return { type: 'float', value: finiteFloat(content, where) }
		case 'instant':
			if (!isInstant(content)) throw new Error(`${where}: expected a whole-second UTC instant in years 0001 to 9999, not ${shown(content)}`)
			return { type: 'instant', value: content }
		case 'host-number':
			if (!call || typeof content !== 'string' || !Object.hasOwn(HOST_NUMBERS, content)) throw new Error(`${where}: unexpected host number ${shown(content)}`)
			return { type: 'host-number', value: content as HostNumberLiteral }
		case 'host-date':
			if (!call || !(HOST_DATE_SENTINELS as readonly unknown[]).includes(content)) throw new Error(`${where}: unexpected host date ${shown(content)}`)
			return { type: 'host-date', value: content as HostDateSentinel }
		default:
			throw new Error(`${where}: unknown marker ${JSON.stringify($type)}`)
	}
}
