/**
 * Values on the probe wire. Every value names its type at every level, as toml-test's tagged JSON does, so no
 * member of a mapping can be mistaken for a type and nothing needs escaping. [Protocol](../../../lima-2/protocol.md)
 */
import { HOST_DATE_SENTINELS, HOST_NUMBERS, hostDate, type CorpusValue, type HostDateSentinel, type HostNumberLiteral } from '../corpus-values.ts'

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

// The spelling of each number a case file gives, by the object or array that holds it. JSON.parse rounds a number
// before any check sees it, and only the role of a value says how it may be spelled: an integer where a result or an
// int marker holds it, any number in a call or a float marker, and text of its own in a literal mapping.
const spellings = new WeakMap<object, Map<string, string>>()

// Keep the source spelling of a number for the check that knows its role.
function recordSpelling(holder: object, key: string, spelling: string) {
	let known = spellings.get(holder)
	if (!known) spellings.set(holder, known = new Map())
	known.set(key, spelling)
}

const spellingIn = (holder: object, key: string | number): string | undefined => spellings.get(holder)?.get(String(key))

/** JSON text as its value, with the spelling of each number kept for the check that knows its role. */
export function readJson(text: string): unknown {
	return JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
		if (typeof value === 'number') {
			if (context?.source === undefined) throw new Error('reading a fixture needs the source text of its numbers')
			recordSpelling(this, key, context.source)
		}
		return value
	})
}

// A coordinate or a count in its one spelling: no fraction, no exponent, no negative zero.
const CANONICAL_INTEGER = /^(?:0|-?[1-9][0-9]*)$/
// An integer value as a document spells one (§6): no fraction and no exponent. A sign before zero is the integer zero.
const LIMA_INTEGER = /^-?(?:0|[1-9][0-9]*)$/

/** A coordinate or a count of a fixture is an integer, spelled as one where a file or a specification cell gave it. */
export function integerToken(holder: object, key: string, where: string) {
	const spelling = spellingIn(holder, key)
	if (spelling !== undefined && !CANONICAL_INTEGER.test(spelling)) throw new Error(`${where} is spelled ${spelling}, not as an integer`)
}

/** Members as a tagged mapping, as a root result or the options give them: a $type member is an ordinary member. */
export const tagMapping = (members: Record<string, CorpusValue>, numbers: 'int' | 'float'): Tagged => ({ type: 'mapping',
	value: Object.entries(members).map(([key, member]) => [wireString(key), tag(member, numbers, spellingIn(members, key))]) })

// An integer travels as its decimal spelling, so no JSON decoder rounds it before it is checked.
export const intTag = (value: number): Tagged => ({ type: 'int', value: String(value) })

// An integer of a case is a safe integer, spelled as one where a case file gave it.
function integer(value: unknown, spelling: string | undefined, where: string): Tagged {
	if (spelling !== undefined && !LIMA_INTEGER.test(spelling)) throw new Error(`${where} holds ${spelling}, which is not spelled as an integer`)
	if (!Number.isSafeInteger(value)) throw new Error(`${where} holds ${JSON.stringify(value)}, which is no safe integer`)
	return intTag(value as number)
}

/**
 * A value in the corpus's typed JSON as a tagged value: the one check of such a value, whether a case file or a direct
 * request gives it. An unmarked number is a float in a call, an integer in a result. The spelling is that of a number
 * read from a case file.
 */
export function tag(value: CorpusValue, numbers: 'int' | 'float', spelling?: string): Tagged {
	if (value === null) return { type: 'null' }
	if (typeof value === 'boolean') return { type: 'bool', value }
	if (typeof value === 'number') return numbers === 'int' ? integer(value, spelling, 'a result') : { type: 'float', value }
	if (typeof value === 'string') return wireString(value)
	if (Array.isArray(value)) return { type: 'sequence', value: value.map((item, i) => tag(item, numbers, spellingIn(value, i))) }
	if (!Object.hasOwn(value, '$type')) return tagMapping(value as Record<string, CorpusValue>, numbers)
	// A marker has exactly its type and a value of that type's kind. The wire reader checks the rest of each value.
	const { $type, value: content, ...extra } = value as { $type: unknown; value: unknown }
	const malformed = () => new Error(`malformed ${typeof $type === 'string' ? $type : JSON.stringify($type)} marker: ${JSON.stringify(value)}`)
	if (typeof $type !== 'string' || Object.keys(extra).length || !Object.hasOwn(value, 'value')) throw malformed()
	switch ($type) {
		case 'mapping':
			if (content === null || typeof content !== 'object' || Array.isArray(content)) throw malformed()
			return tagMapping(content as Record<string, CorpusValue>, numbers)
		case 'int':
			if (typeof content !== 'number') throw malformed()
			return integer(content, spellingIn(value, 'value'), 'an int marker')
		case 'float':
			if (typeof content !== 'number') throw malformed()
			return { type: 'float', value: content }
		case 'instant': case 'host-number': case 'host-date':
			if (typeof content !== 'string') throw malformed()
			return { type: $type, value: content } as Tagged
		default:
			throw new Error(`unknown marker ${JSON.stringify($type)}`)
	}
}

const INSTANT = /^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/

// An instant is its whole-second UTC spelling in years 0001 to 9999, which the date it names must reproduce.
function isInstant(spelling: unknown): boolean {
	if (typeof spelling !== 'string' || !INSTANT.test(spelling)) return false
	const time = Date.parse(spelling)
	return !Number.isNaN(time) && new Date(time).toISOString() === spelling.replace('Z', '.000Z')
}

// The canonical decimal spelling of an integer within ±(2^53 − 1), checked before it becomes a number.
const isSafeDecimal = (spelling: unknown): boolean => typeof spelling === 'string' && /^(?:0|-?[1-9][0-9]{0,15})$/.test(spelling)
	&& BigInt(spelling) <= BigInt(Number.MAX_SAFE_INTEGER) && BigInt(spelling) >= -BigInt(Number.MAX_SAFE_INTEGER)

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
			return isSafeDecimal(v) ? { type: 'int', value: v as string } : fail('expected the decimal spelling of a safe integer')
		case 'float':
			return typeof v === 'number' && Number.isFinite(v) ? { type: 'float', value: v } : fail('expected a finite number')
		case 'instant':
			return isInstant(v) ? { type: 'instant', value: v as string } : fail('expected a whole-second UTC instant in years 0001 to 9999')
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
