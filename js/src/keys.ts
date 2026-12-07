import { trimEnd, white } from './chars.ts'
import type { Context } from './errors.ts'
import { recover } from './errors.ts'
import { isValidUnquotedKey } from './key-grammar.ts'
import { KEY_LENGTH, length, limit } from './limits.ts'
import type { Mapping } from './value.ts'

export const quote = (c: string): boolean => c === '"' || c === "'"

// §3.1. Return the closing character, or end for an unclosed region.
export function quoteEnd(chars: string[], start: number, end: number): number {
	const delimiter = chars[start]
	for (let i = start + 1; i < end; i++) {
		if (delimiter === '"' && chars[i] === '\\') i++
		else if (chars[i] === delimiter) {
			if (delimiter === "'" && i + 1 < end && chars[i + 1] === "'") i++
			else return i
		}
	}
	return end
}

const escapes = new Map(Object.entries({ '"': '"', '\\': '\\', '/': '/', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }))

const hexDigit = /^[0-9A-Fa-f]$/

export function decode(chars: string[], start: number, close: number, ctx: Context, line: number): string {
	const out: string[] = []
	for (let i = start + 1; i < close; i++) {
		const c = chars[i]
		if (chars[start] === "'") {
			out.push(c)
			if (c === "'") i++
		} else if (c !== '\\') out.push(c)
		else {
			const escapeStart = i
			const type = chars[++i]
			const simple = escapes.get(type)
			if (simple !== undefined) { out.push(simple); continue }
			const count = type === 'x' ? 2 : type === 'u' ? 4 : type === 'U' ? 8 : 0
			let n = 0
			let digits = 0
			while (digits < count && i + 1 < close && hexDigit.test(chars[i + 1])) {
				n = n * 16 + parseInt(chars[++i], 16)
				digits++
			}
			if (count && digits === count && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) {
				out.push(String.fromCodePoint(n))
			} else {
				const spelling = chars.slice(escapeStart, i + 1).join('')
				const hint = type === '0' ? '. Write \\u0000 for NUL'
					: n >= 0xd800 && n <= 0xdfff ? '. Write the scalar literally or with one eight-digit \\U escape' : ''
				recover(ctx, 'INVALID_ESCAPE', line, `invalid escape ${spelling}${hint}`)
				out.push(spelling)
			}
		}
	}
	return out.join('')
}

export const separator = (chars: string[], i: number): boolean =>
	chars[i] === ':' && (chars[i + 1] === ' ' || chars[i + 1] === '\t')

export interface Key {
	start: number
	end: number
	colon: number
	valid: boolean
}

export function keyAt(chars: string[], start: number, colon: number): Key {
	const end = trimEnd(chars, start, colon)
	const valid = quote(chars[start]) ? quoteEnd(chars, start, end) === end - 1
		: isValidUnquotedKey(chars.slice(start, end).join(''))
	return { start, end, colon, valid }
}

export function blockKey(chars: string[], start: number, item = false): Key | undefined {
	let i = quote(chars[start]) ? quoteEnd(chars, start, chars.length) + 1 : start
	for (; i < chars.length; i++) {
		if (item && chars[i] === '#' && (i === start || white(chars[i - 1]))) break
		if (separator(chars, i) || chars[i] === ':' && i + 1 === chars.length) return keyAt(chars, start, i)
	}
}

// §3 step 3. Called only after ownership, kind and lexical validity are established.
export function memberName(chars: string[], key: Key, parent: Mapping, ctx: Context, line: number): string {
	const name = quote(chars[key.start]) ? decode(chars, key.start, key.end - 1, ctx, line)
		: chars.slice(key.start, key.end).join('')
	if (length(name) > KEY_LENGTH) limit('key length', KEY_LENGTH, line)
	if (parent.entries.has(name)) recover(ctx, 'DUPLICATE_KEY', line, `duplicate key "${name}"`, true, name)
	return name
}

// §10.1. Use only the already delimited candidate for diagnostic hints.
export function keyHint(chars: string[], start: number, end: number): string {
	const candidate = chars.slice(start, end)
	const text = candidate.join('')
	if (candidate.length && white(candidate[0])) {
		const cp = candidate[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
		return `. U+${cp} before key. Use spaces for indentation`
	}
	if (text.startsWith('%') || text === '---' || text === '...')
		return '. Remove YAML directives and surrounding front matter delimiters'
	const wide = candidate.indexOf('：')
	if (wide > 0 && isValidUnquotedKey(candidate.slice(0, wide).join('')))
		return '. Use U+003A followed by a space, tab or line end'
	if (text === '<<') return '. YAML merge keys are unsupported'
	const parts = text.split('.')
	if (parts.length > 1 && parts.every(part => isValidUnquotedKey(part)))
		return `. Write "${parts[0]}:" with "${parts[1]}:" indented below it`
	if (candidate.some(white)) return '. Quote a key containing whitespace'
	return ''
}
