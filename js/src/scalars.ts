import { recover, type Context } from './errors.ts'
import { nil, type Scalar } from './value.ts'

// §6. The patterns transcribe complete lexical productions. Numeric
// conversion is reached only after the decimal grammar accepts the spelling.
const number = /^-?((0|[1-9][0-9]*)(\.[0-9]+)?|\.[0-9]+)([eE][+-]?[0-9]+)?$/
const date = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(T([0-9]{2}):([0-9]{2})(:([0-9]{2}))?(Z|([+-])([0-9]{2}):([0-9]{2})))?$/
const timestampShape = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}([Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}(:[0-9]{2}(\.[0-9]*)?)?([ \t]*(Z|[+-]([0-9]{1,2}(:[0-9]{2})?|[0-9]{4})))?$/
const yamlHeader = /^(>|[|>]([+-][1-9]?|[1-9][+-]?))$/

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

function epochSeconds(m: RegExpExecArray): number | undefined {
	const year = Number(m[1]), month = Number(m[2]), day = Number(m[3])
	const hour = Number(m[5] ?? 0), minute = Number(m[6] ?? 0), second = Number(m[8] ?? 0)
	const zh = Number(m[11] ?? 0), zm = Number(m[12] ?? 0)
	if (!year || month < 1 || month > 12 || day < 1 ||
		day > daysBeforeMonth(year, month + 1) - daysBeforeMonth(year, month) ||
		hour > 23 || minute > 59 || second > 59 || zh > 14 || zm > 59 || zh === 14 && zm !== 0) return
	const days = daysBeforeYear(year) - epoch + daysBeforeMonth(year, month) + day - 1
	const offset = (m[10] === '-' ? -1 : 1) * (zh * 60 + zm)
	const seconds = ((days * 24 + hour) * 60 + minute - offset) * 60 + second
	if (seconds >= -epoch * 86400 && seconds < (daysBeforeYear(10000) - epoch) * 86400) return seconds
}

// An unconverted spelling remains a source string under §4.1.
export function convert(text: string, ctx: Context, line: number): Scalar | undefined {
	const first = text[0]
	if ('&*!'.includes(first) || yamlHeader.test(text)) {
		recover(ctx, 'UNSUPPORTED_YAML', line, `unsupported YAML spelling "${text}". Quote literal text or use a keyed | for multiline text`)
	} else if (text === 'null' || text === '~') return nil
	else if (text === 'true' || text === 'false') return { kind: 'bool', value: text === 'true' }
	else if (first === '-' || first === '.' || first >= '0' && first <= '9') {
		const decimal = number.exec(text)
		if (decimal) {
			const value = Number(text) // IEEE 754, round to nearest, ties to even.
			if (decimal[3] || decimal[4] || decimal[1].startsWith('.')) {
				if (Number.isFinite(value) && (value !== 0 || !/[1-9]/.test(decimal[1])))
					return { kind: 'float', value: value === 0 ? 0 : value }
				recover(ctx, 'INVALID_NUMBER', line, `number outside binary64 range "${text}"`)
			} else if (Number.isSafeInteger(value)) return { kind: 'int', value: value === 0 ? 0 : value }
		} else {
			const m = date.exec(text)
			if (m) {
				const seconds = epochSeconds(m)
				if (seconds !== undefined) return { kind: 'instant', value: seconds }
				recover(ctx, 'INVALID_DATE', line, `invalid date "${text}"`)
			} else if (timestampShape.test(text))
				recover(ctx, 'INVALID_DATE', line, `invalid timestamp "${text}". Use T and a zone or quote the text`, true)
		}
	}
}

export function scalarText(s: Scalar): string {
	switch (s.kind) {
		case 'null': return ''
		case 'bool': return s.value ? 'true' : 'false'
		case 'string': return s.value
		case 'instant': return new Date(s.value * 1000).toISOString().replace('.000Z', 'Z')
		// §9.3 specifies ECMAScript's shortest radix-ten spelling of binary64.
		case 'float': return String(s.value).replace('e+', 'e')
		case 'int': return String(s.value)
	}
}
