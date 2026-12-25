import { quotePreview, recover, type Context } from './errors.ts'
import { nil, type Nodes, type Scalar } from './value.ts'

// §6. The patterns transcribe complete lexical productions. Numeric
// conversion is reached only after the decimal grammar accepts the spelling.
const number = /^-?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/
const date = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:Z|[+-][0-9]{2}:[0-9]{2}))?$/
const timestampShape = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}([Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}(:[0-9]{2}(\.[0-9]*)?)?([ \t]*([Zz]|[+-]([0-9]{1,2}(:[0-9]{2})?|[0-9]{4})))?$/
// §6 step 5. A date-time with a space for T, a fraction after the seconds, a space before the zone or an offset
// without its colon. The groups are the day, the clock, the fraction and the zone.
const looseDateTime = /^([0-9]{4}-[0-9]{2}-[0-9]{2})[T ]([0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]*)? ?(Z|[+-][0-9]{2}:?[0-9]{2})$/
// YAML 1.2.2 §10.3.2, after Lima's null, boolean and decimal conversions.
const yamlScalar = /^(?:True|TRUE|False|FALSE|Null|NULL|0o[0-7]+|0x[0-9a-fA-F]+|[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[+-]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/
// §6 step 6. The spellings of YAML that the YAML readers read alike: the booleans and the null in another case, and
// the numbers with a plus sign, with a point and no digit after it, and in hexadecimal. No number takes an exponent.
const yamlWords = new Map<string, boolean | null>([
	['True', true], ['TRUE', true], ['False', false], ['FALSE', false], ['Null', null], ['NULL', null],
])
const yamlNumber = /^(?:\+(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|[+-]?(?:0|[1-9][0-9]*)\.|0x[0-9a-fA-F]+)$/
export const blockScalarHint = 'Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line string'
const unsupported = /^(?:[&*!]|(?:>[+-]?|\|\+|[|>](?:[+-]?[1-9]|[1-9][+-]))$)/

function daysBeforeYear(year: number): number {
	const y = year - 1
	return 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400)
}
const epoch = daysBeforeYear(1970)
const monthStart = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365]

function daysBeforeMonth(year: number, month: number): number {
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
	return monthStart[month - 1] + (month > 2 && leap ? 1 : 0)
}

// The lexical production has already checked these ASCII digits.
function twoDigits(text: string, offset: number): number {
	return (text.charCodeAt(offset) - 48) * 10 + text.charCodeAt(offset + 1) - 48
}

function epochSeconds(text: string): number | undefined {
	const year = twoDigits(text, 0) * 100 + twoDigits(text, 2)
	const month = twoDigits(text, 5), day = twoDigits(text, 8)
	let hour = 0, minute = 0, second = 0, zoneHour = 0, zoneMinute = 0
	let sign = 'Z'
	if (text.length > 10) {
		hour = twoDigits(text, 11)
		minute = twoDigits(text, 14)
		second = twoDigits(text, 17)
		sign = text[19]
		if (sign !== 'Z') {
			zoneHour = twoDigits(text, 20)
			zoneMinute = twoDigits(text, 23)
		}
	}
	if (year === 0 || month < 1 || month > 12 || day < 1 ||
		day > daysBeforeMonth(year, month + 1) - daysBeforeMonth(year, month) ||
		hour > 23 || minute > 59 || second > 59 || zoneHour > 14 || zoneMinute > 59 || zoneHour === 14 && zoneMinute !== 0) return
	const days = daysBeforeYear(year) - epoch + daysBeforeMonth(year, month) + day - 1
	const offset = (sign === '-' ? -1 : 1) * (zoneHour * 60 + zoneMinute)
	const seconds = ((days * 24 + hour) * 60 + minute - offset) * 60 + second
	if (seconds >= -epoch * 86400 && seconds < (daysBeforeYear(10000) - epoch) * 86400) return seconds
}

// Prefix test for §6, including the three words true, false and null.
const typedPrefix = /^(?:[0-9+.~-]|tr|fa|nu)/i

// The same scalar productions apply to values and unquoted key candidates.
function scalarForm(text: string) {
	if (text === 'null' || text === '~') return 'null'
	if (text === 'true' || text === 'false') return 'bool'
	const datePrefix = text[4] === '-'
	if (datePrefix && date.test(text)) return 'date'
	if (number.test(text)) return /[.eE]/.test(text) ? 'float' : 'int'
	if (datePrefix && timestampShape.test(text)) return 'timestamp'
	if (yamlScalar.test(text)) return 'yaml'
}

export function keyRequiresQuotes(text: string): boolean {
	if (!typedPrefix.test(text)) return false
	switch (scalarForm(text)) {
		case 'null': return text !== 'null'
		case 'int': return !Number.isSafeInteger(Number(text)) || String(Number(text)) !== text
		case 'float': case 'date': case 'timestamp': case 'yaml': return true
		default: return false
	}
}

// §6 step 6. The value that the YAML readers agree on for a spelling of YAML, which a recovery returns: a boolean
// or a null in another case, or a number that §6 step 3 accepts. Every other spelling stays a string.
function yamlValue(text: string, nodes: Nodes): Scalar | undefined {
	const word = yamlWords.get(text)
	if (word === null) return nil(nodes)
	if (word !== undefined) return { id: nodes.nextId++, kind: 'bool', spelling: text, value: word }
	if (!yamlNumber.test(text)) return
	const value = Number(text) // Decimal or hexadecimal, as ECMAScript reads the same spellings.
	if (!text.includes('.')) return Number.isSafeInteger(value) ? { id: nodes.nextId++, kind: 'int', spelling: text, value } : undefined
	if (Number.isFinite(value) && (value !== 0 || !/[1-9]/.test(text)))
		return { id: nodes.nextId++, kind: 'float', spelling: text, value: value === 0 ? 0 : value }
}

// An unconverted spelling remains a source string under §4.1. The spelling stands at the offset at of its line.
export function convert(text: string, ctx: Context & Nodes, line: number, at: number): Scalar | undefined {
	const form = typedPrefix.test(text) ? scalarForm(text) : undefined
	if (form === 'null') return nil(ctx)
	else if (form === 'bool') return { id: ctx.nextId++, kind: 'bool', value: text === 'true' }
	else if (form === 'int' || form === 'float') {
		const value = Number(text) // IEEE 754, round to nearest, ties to even.
		if (form === 'float') {
			if (Number.isFinite(value) && (value !== 0 || !/[1-9]/.test(text.split(/[eE]/, 1)[0])))
				return { id: ctx.nextId++, kind: 'float', spelling: text, value: value === 0 ? 0 : value }
			recover(ctx, 'INVALID_NUMBER', line, at, `number outside binary64 range: ${quotePreview(text)}`)
		} else if (Number.isSafeInteger(value)) return { id: ctx.nextId++, kind: 'int', spelling: text, value: value === 0 ? 0 : value }
		else recover(ctx, 'INVALID_NUMBER', line, at, `integer outside safe range: ${quotePreview(text)}`,
			{ hint: 'Quote the value to keep its text' })
	} else if (form === 'date') {
		const seconds = epochSeconds(text)
		if (seconds !== undefined) return { id: ctx.nextId++, kind: 'instant', spelling: text, epochSeconds: seconds }
		recover(ctx, 'INVALID_DATE', line, at, `invalid date: ${quotePreview(text)}`)
	} else if (form === 'timestamp') {
		const loose = looseDateTime.exec(text)
		let hint = 'Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value'
		let seconds
		if (loose) {
			const [, day, clock, fraction, zone] = loose
			const spelling = `${day}T${clock}${zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone}`
			seconds = epochSeconds(spelling)
			hint = seconds === undefined ? 'A component of the date, time or offset is out of range. Correct it, or quote the value'
				: `Lima's spelling is ${spelling}${fraction === undefined ? '' : ', in whole seconds: the fraction is dropped'}`
		}
		recover(ctx, 'INVALID_DATE', line, at, `timestamp outside Lima's date grammar: ${quotePreview(text)}`, { hint, form: 'date' })
		if (seconds !== undefined) return { id: ctx.nextId++, kind: 'instant', spelling: text, epochSeconds: seconds }
	} else if (form === 'yaml') {
		recover(ctx, 'UNSUPPORTED_YAML', line, at, `unsupported YAML scalar: ${quotePreview(text)}`,
			{ hint: "Quote the value or use Lima's spelling", form: 'scalar' })
		return yamlValue(text, ctx)
	} else if (unsupported.test(text)) {
		const hint = text[0] === '|' || text[0] === '>'
			? blockScalarHint
			: 'Quote the value to keep its text'
		recover(ctx, 'UNSUPPORTED_YAML', line, at, `unsupported YAML spelling: ${quotePreview(text)}`, { hint })
	}
}

// §9.3 specifies ECMAScript's shortest radix-ten spelling of binary64.
export const floatText = (value: number): string => String(value).replace('e+', 'e')

export function scalarText(s: Scalar): string {
	switch (s.kind) {
		case 'null': return ''
		case 'bool': return s.spelling ?? (s.value ? 'true' : 'false')
		case 'string': return s.value
		case 'instant': return s.spelling ?? new Date(s.epochSeconds * 1000).toISOString().replace('.000Z', 'Z')
		case 'float': return s.spelling ?? floatText(s.value)
		case 'int': return s.spelling
	}
}
