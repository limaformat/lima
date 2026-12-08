/**
 * Values on the probe wire. Every value names its type at every level, as toml-test's tagged JSON does, so no
 * member of a mapping can be mistaken for a type and nothing needs escaping. [Protocol](../../../lima-2/protocol.md)
 */
import { HOST_DATE_SENTINELS, HOST_NUMBERS, hostDate, type HostDateSentinel, type HostNumberLiteral } from '../corpus-values.ts'

export type WireString = { type: 'string' | 'code-units'; value: string }

export type Tagged =
	| { type: 'mapping'; value: [WireString, Tagged][] }
	| { type: 'sequence'; value: Tagged[] }
	| WireString
	| { type: 'int'; value: string }
	| { type: 'float'; value: number }
	| { type: 'instant'; value: string }
	| { type: 'bool'; value: boolean }
	| { type: 'null' }
	| { type: 'host-number'; value: HostNumberLiteral }
	| { type: 'host-date'; value: HostDateSentinel }

const codeUnits = (text: string): string =>
	Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('')

function fromCodeUnits(hex: string): string {
	let text = ''
	for (let i = 0; i < hex.length; i += 4) text += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
	return text
}

/** A host string: plain when well-formed, otherwise its UTF-16 code units, which every JSON decoder reads intact. */
export const wireString = (text: string): WireString =>
	text.isWellFormed() ? { type: 'string', value: text } : { type: 'code-units', value: codeUnits(text) }

export const stringOf = (value: WireString): string => value.type === 'string' ? value.value : fromCodeUnits(value.value)

// An integer travels as its decimal spelling, so no JSON decoder rounds it before it is checked.
export const intTag = (value: number): Tagged => ({ type: 'int', value: String(value) })

/**
 * JSON text as its value. JSON.parse keeps the last of two members with one name, so the first would escape every
 * check: a scan of the text refuses a name repeated within one object. What names the text for the message.
 */
export function readJson(text: string, what: string): unknown {
	const value: unknown = JSON.parse(text)
	const objects: (Set<string> | null)[] = [] // The names of each open object; null for an open array.
	const colon = /[ \t\n\r]*:/y
	for (let i = 0; i < text.length; i++) {
		const char = text[i]
		if (char === '{') objects.push(new Set())
		else if (char === '[') objects.push(null)
		else if (char === '}' || char === ']') objects.pop()
		else if (char === '"') {
			const start = i
			while (text[++i] !== '"') if (text[i] === '\\') i++
			const names = objects.at(-1)
			colon.lastIndex = i + 1
			// In an object, a string followed by a colon is a member name.
			if (!names || !colon.test(text)) continue
			const name = JSON.parse(text.slice(start, i + 1)) as string
			if (names.has(name)) throw new Error(`${what} repeats the member name ${JSON.stringify(name)}`)
			names.add(name)
		}
	}
	return value
}

const INSTANT = /^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/

/** An instant is its whole-second UTC spelling in years 0001 to 9999, which the date it names must reproduce. */
export function isInstant(spelling: unknown): spelling is string {
	if (typeof spelling !== 'string' || !INSTANT.test(spelling)) return false
	const time = Date.parse(spelling)
	return !Number.isNaN(time) && new Date(time).toISOString() === spelling.replace('Z', '.000Z')
}

/**
 * Whether text is the one spelling of an integer within the bounds, which lie within ±(2^53 − 1): at most sixteen
 * decimal digits with no fraction, exponent, leading zero or plus sign, and no sign before zero. A fixture and the
 * wire spell an integer alike. The whole spelling is compared, so no rounding brings an integer beyond 2^53 back
 * into range.
 */
export const isInteger = (spelling: unknown, minimum: number, maximum: number): spelling is string =>
	typeof spelling === 'string' && /^(?:0|-?[1-9][0-9]{0,15})$/.test(spelling) && BigInt(spelling) >= BigInt(minimum) && BigInt(spelling) <= BigInt(maximum)

/**
 * The deepest nesting of JSON arrays and objects in a request or response. Common decoders bound recursion, serde_json
 * at 128 levels by default, so the protocol stays well inside that. A case that needs deeper input supplies it
 * through a named host fixture.
 */
export const WIRE_DEPTH = 64

export function wireDepth(value: unknown): number {
	if (value === null || typeof value !== 'object') return 0
	let deepest = 0
	for (const member of Array.isArray(value) ? value : Object.values(value)) deepest = Math.max(deepest, wireDepth(member))
	return deepest + 1
}

/** Whether a tagged value holds only well-formed text. */
export function wellFormed(value: Tagged): boolean {
	switch (value.type) {
		case 'code-units': return false
		case 'sequence': return value.value.every(wellFormed)
		case 'mapping': return value.value.every(([key, member]) => wellFormed(key) && wellFormed(member))
		default: return true
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Check a value read from the wire against the tagged grammar and return it. Where names its place for the message.
 * The host markers occur only in a call.
 */
export function readTagged(value: unknown, where: string, hostMarkers = false): Tagged {
	const fail = (problem: string): never => {
		const shown = JSON.stringify(value)
		throw new Error(`${where}: ${problem}: ${shown.length > 200 ? shown.slice(0, 200) + '…' : shown}`)
	}
	if (!isRecord(value) || typeof value.type !== 'string') return fail('expected a tagged value')
	const members = Object.keys(value).sort().join(' ')
	if (value.type === 'null') return members === 'type' ? { type: 'null' } : fail('null has no value')
	if (members !== 'type value') return fail('expected exactly a type and a value')
	const v = value.value
	switch (value.type) {
		case 'mapping': {
			if (!Array.isArray(v)) return fail('a mapping holds a list of entries')
			const keys = new Set<string>()
			return { type: 'mapping', value: v.map((entry: unknown, i): [WireString, Tagged] => {
				if (!Array.isArray(entry) || entry.length !== 2) return fail(`entry ${i} is not a key and a value`)
				const key = readTagged(entry[0], `${where} key ${i}`)
				if (key.type !== 'string' && key.type !== 'code-units') return fail(`key ${i} is not a string`)
				const name = stringOf(key)
				if (keys.has(name)) return fail(`duplicate key ${JSON.stringify(name)}`)
				keys.add(name)
				return [key, readTagged(entry[1], `${where}.${name}`, hostMarkers)]
			}) }
		}
		case 'sequence':
			if (!Array.isArray(v)) return fail('a sequence holds a list')
			return { type: 'sequence', value: v.map((item: unknown, i) => readTagged(item, `${where}[${i}]`, hostMarkers)) }
		case 'string':
			return typeof v === 'string' && v.isWellFormed() ? { type: 'string', value: v } : fail('expected well-formed text')
		case 'code-units':
			return typeof v === 'string' && /^(?:[0-9a-f]{4})+$/.test(v) && !fromCodeUnits(v).isWellFormed()
				? { type: 'code-units', value: v } : fail('expected the code units of ill-formed text')
		case 'int':
			return isInteger(v, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) ? { type: 'int', value: v } : fail('expected the decimal spelling of a safe integer')
		case 'float':
			return typeof v === 'number' && Number.isFinite(v) ? { type: 'float', value: v } : fail('expected a finite number')
		case 'instant':
			return isInstant(v) ? { type: 'instant', value: v } : fail('expected a whole-second UTC instant in years 0001 to 9999')
		case 'bool':
			return typeof v === 'boolean' ? { type: 'bool', value: v } : fail('expected true or false')
		case 'host-number':
			return hostMarkers && typeof v === 'string' && Object.hasOwn(HOST_NUMBERS, v)
				? { type: 'host-number', value: v as HostNumberLiteral } : fail('unexpected host number')
		case 'host-date':
			return hostMarkers && (HOST_DATE_SENTINELS as readonly unknown[]).includes(v)
				? { type: 'host-date', value: v as HostDateSentinel } : fail('unexpected host date')
		default:
			return fail('unknown type')
	}
}

/** A tagged value in canonical form: decoded strings, and mapping entries sorted, since their order has no meaning. */
export function canonical(value: Tagged): unknown {
	switch (value.type) {
		case 'mapping':
			return ['mapping', value.value.map(([key, member]): [string, unknown] => [stringOf(key), canonical(member)])
				.sort(([a], [b]) => a < b ? -1 : 1)]
		case 'sequence':
			return ['sequence', value.value.map(canonical)]
		case 'string': case 'code-units':
			return ['string', stringOf(value)]
		case 'null':
			return ['null']
		default:
			return [value.type, value.value]
	}
}

/** The JavaScript value a tagged value in a call supplies. */
export function hostValue(value: Tagged): unknown {
	switch (value.type) {
		case 'mapping':
			return Object.fromEntries(value.value.map(([key, member]) => [stringOf(key), hostValue(member)]))
		case 'sequence':
			return value.value.map(hostValue)
		case 'string': case 'code-units':
			return stringOf(value)
		case 'instant':
			return new Date(value.value)
		case 'int':
			return Number(value.value)
		case 'host-number':
			return HOST_NUMBERS[value.value]
		case 'host-date':
			return hostDate(value.value)
		case 'null':
			return null
		default:
			return value.value
	}
}
