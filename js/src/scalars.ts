import { quotePreview, recover, type Context } from './errors.ts'
import { nil, type Nodes, type Scalar } from './value.ts'

// §6. The patterns transcribe complete lexical productions. Numeric
// conversion is reached only after the decimal grammar accepts the spelling.
const number = /^-?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/
const date = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:Z|[+-][0-9]{2}:[0-9]{2}))?$/
const timestampShape = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}([Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}(:[0-9]{2}(\.[0-9]*)?)?([ \t]*(Z|[+-]([0-9]{1,2}(:[0-9]{2})?|[0-9]{4})))?$/
const unsupported = /^(?:[&*!]|(?:>|[|>](?:[+-][1-9]?|[1-9][+-]?))$)/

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

// Invert the same year and month boundaries used by the reader. Floor
// division leaves a non-negative time of day even before the Unix epoch.
function instantText(seconds: number): string {
	const days = Math.floor(seconds / 86400)
	const ordinal = days + epoch
	let year = 1, upper = 10000
	while (upper - year > 1) {
		const middle = Math.floor((year + upper) / 2)
		if (daysBeforeYear(middle) <= ordinal) year = middle
		else upper = middle
	}
	const dayOfYear = ordinal - daysBeforeYear(year)
	let month = 1
	while (dayOfYear >= daysBeforeMonth(year, month + 1)) month++
	const day = 1 + dayOfYear - daysBeforeMonth(year, month)
	const time = seconds - days * 86400
	const two = (n: number) => String(n).padStart(2, '0')
	return String(year).padStart(4, '0') + '-' + two(month) + '-' + two(day) + 'T' +
		two(Math.floor(time / 3600)) + ':' + two(Math.floor(time / 60) % 60) + ':' + two(time % 60) + 'Z'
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
		const hasSeconds = text[16] === ':'
		if (hasSeconds) second = twoDigits(text, 17)
		const zone = hasSeconds ? 19 : 16
		sign = text[zone]
		if (sign !== 'Z') {
			zoneHour = twoDigits(text, zone + 1)
			zoneMinute = twoDigits(text, zone + 4)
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

// An unconverted spelling remains a source string under §4.1.
export function convert(text: string, ctx: Context & Nodes, line: number): Scalar | undefined {
	if (unsupported.test(text)) {
		const hint = text[0] === '|' || text[0] === '>'
			? 'Use a mapping key with | for multiline text and ^^ to join lines, or quote a one-line string'
			: 'Quote the value to keep its text'
		recover(ctx, 'UNSUPPORTED_YAML', line, `unsupported YAML spelling: ${quotePreview(text)}`, { hint })
	} else if (text === 'null' || text === '~') return nil(ctx)
	else if (text === 'true' || text === 'false') return { id: ctx.nextId++, kind: 'bool', value: text === 'true' }
	else if (number.test(text)) {
		const value = Number(text) // IEEE 754, round to nearest, ties to even.
		if (/[.eE]/.test(text)) {
			if (Number.isFinite(value) && (value !== 0 || !/[1-9]/.test(text.split(/[eE]/, 1)[0])))
				return { id: ctx.nextId++, kind: 'float', value: value === 0 ? 0 : value }
			recover(ctx, 'INVALID_NUMBER', line, `number outside binary64 range: ${quotePreview(text)}`)
		} else if (Number.isSafeInteger(value)) return { id: ctx.nextId++, kind: 'int', value: value === 0 ? 0 : value }
	} else if (date.test(text)) {
		const seconds = epochSeconds(text)
		if (seconds !== undefined) return { id: ctx.nextId++, kind: 'instant', epochSeconds: seconds }
		recover(ctx, 'INVALID_DATE', line, `invalid date: ${quotePreview(text)}`)
	} else if (timestampShape.test(text))
		recover(ctx, 'INVALID_DATE', line, `invalid timestamp: ${quotePreview(text)}`,
			{ warn: true, hint: 'Use T and a zone such as Z or +01:00, or quote the value' })
}

export function scalarText(s: Scalar): string {
	switch (s.kind) {
		case 'null': return ''
		case 'bool': return s.value ? 'true' : 'false'
		case 'string': return s.value
		case 'instant': return instantText(s.epochSeconds)
		// §9.3 specifies ECMAScript's shortest radix-ten spelling of binary64.
		case 'float': return String(s.value).replace('e+', 'e')
		case 'int': return String(s.value)
	}
}
