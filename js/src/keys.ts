import { commentStart, next, trimEnd, white } from './chars.ts'
import type { Context } from './errors.ts'
import { recover } from './errors.ts'
import { isValidUnquotedKey } from './key-grammar.ts'
import { KEY_LENGTH, tooLong, limit } from './limits.ts'
import type { Mapping } from './value.ts'

export const quote = (c: string): boolean => c === '"' || c === "'"

// §3.1. Return the closing character, or end for an unclosed region.
export function quoteEnd(text: string, start: number, end: number): number {
	const delimiter = text[start]
	for (let i = start + 1; i < end; i = next(text, i)) {
		if (delimiter === '"' && text[i] === '\\') {
			i++
			if (i === end) break
		} else if (text[i] === delimiter) {
			if (delimiter === "'" && i + 1 < end && text[i + 1] === "'") i++
			else return i
		}
	}
	return end
}

const escapes = new Map(Object.entries({ '"': '"', '\\': '\\', '/': '/', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }))

const hexDigit = /^[0-9A-Fa-f]$/

export function decode(text: string, start: number, close: number, ctx: Context, line: number): string {
	const body = text.slice(start + 1, close)
	if (text[start] === "'") return body.replaceAll("''", "'")
	const out: string[] = []
	let copied = 0
	for (let escape = body.indexOf('\\'); escape >= 0; escape = body.indexOf('\\', copied)) {
		out.push(body.slice(copied, escape))
		copied = next(body, escape + 1)
		const type = body.slice(escape + 1, copied)
		const simple = escapes.get(type)
		if (simple !== undefined) { out.push(simple); continue }
		const count = type === 'x' ? 2 : type === 'u' ? 4 : type === 'U' ? 8 : 0
		let n = 0
		let digits = 0
		while (digits < count && copied < body.length && hexDigit.test(body[copied])) {
			n = n * 16 + parseInt(body[copied++], 16)
			digits++
		}
		if (count && digits === count && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) {
			out.push(String.fromCodePoint(n))
		} else {
			const spelling = body.slice(escape, copied)
			const hint = type === '0' ? '. Write \\u0000 for NUL'
				: n >= 0xd800 && n <= 0xdfff ? '. Write the scalar literally or with one eight-digit \\U escape' : ''
			recover(ctx, 'INVALID_ESCAPE', line, `invalid escape ${spelling}${hint}`)
			out.push(spelling)
		}
	}
	out.push(body.slice(copied))
	return out.join('')
}

export const separator = (text: string, i: number): boolean =>
	text[i] === ':' && (text[i + 1] === ' ' || text[i + 1] === '\t')

export interface Key {
	start: number
	end: number
	colon: number
	valid: boolean
}

export function keyAt(text: string, start: number, colon: number): Key {
	const end = trimEnd(text, start, colon)
	const valid = quote(text[start]) ? quoteEnd(text, start, end) === end - 1
		: isValidUnquotedKey(text.slice(start, end))
	return { start, end, colon, valid }
}

export function blockKey(text: string, start: number, item = false): Key | undefined {
	const from = quote(text[start]) ? quoteEnd(text, start, text.length) + 1 : start
	const end = item ? commentStart(text, start, from) : text.length
	for (let i = text.indexOf(':', from); i >= 0 && i < end; i = text.indexOf(':', i + 1)) {
		if (i + 1 === text.length || separator(text, i)) return keyAt(text, start, i)
	}
}

// §3 step 3. Called only after ownership, kind and lexical validity are established.
export function memberName(text: string, key: Key, parent: Mapping, ctx: Context, line: number): string {
	const name = quote(text[key.start]) ? decode(text, key.start, key.end - 1, ctx, line)
		: text.slice(key.start, key.end)
	if (tooLong(name, KEY_LENGTH)) limit('key length', KEY_LENGTH, line)
	if ((ctx.strict || ctx.onWarning) && parent.entries.has(name))
		recover(ctx, 'DUPLICATE_KEY', line, `duplicate key "${name}"`, true, name)
	return name
}

// §10.1. Use only the already delimited candidate for diagnostic hints.
export function keyHint(text: string, start: number, end: number): string {
	const candidate = text.slice(start, end)
	if (candidate.length && white(candidate, 0)) {
		const cp = candidate.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
		return `. U+${cp} before key. Use spaces for indentation`
	}
	if (candidate.startsWith('%') || candidate === '---' || candidate === '...')
		return '. Remove YAML directives and surrounding front matter delimiters'
	const wide = candidate.indexOf('：')
	if (wide > 0 && isValidUnquotedKey(candidate.slice(0, wide)))
		return '. Use U+003A followed by a space, tab or line end'
	if (candidate === '<<') return '. YAML merge keys are unsupported'
	const parts = candidate.split('.')
	if (parts.length > 1 && parts.every(part => isValidUnquotedKey(part)))
		return `. Write "${parts[0]}:" with "${parts[1]}:" indented below it`
	for (const c of candidate) if (white(c, 0)) return '. Quote a key containing whitespace'
	return ''
}
