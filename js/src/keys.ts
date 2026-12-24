import { commentStart, lookAhead, nextCodePoint, padding, trimEnd, trimPadding, white, type CommentScan } from './chars.ts'
import { checkPadding, quotePreview, quoteText, recover, type Context } from './errors.ts'
import { asciiWordKey, isKeyCharacterCodePoint, isValidUnquotedKey } from './key-grammar.ts'
import { keyRequiresQuotes } from './scalars.ts'
import { KEY_LENGTH, tooLong, limit } from './limits.ts'
import type { Mapping } from './value.ts'

export const quote = (c: string): boolean => c === '"' || c === "'"

// §3.1. Return the closing character, or end for an unclosed region. The region's text starts after start, where its
// opening delimiter stands. A later line of a quoted value (§5.5) has none and names the delimiter.
export function quoteEnd(text: string, start: number, end: number, delimiter = text[start]): number {
	for (let i = text.indexOf(delimiter, start + 1); i >= 0 && i < end; i = text.indexOf(delimiter, i + 1)) {
		if (delimiter === "'") {
			if (i + 1 === end || text[i + 1] !== "'") return i
			i++ // paired apostrophes
		} else {
			let backslashes = 0
			while (i - backslashes > start && text[i - backslashes - 1] === '\\') backslashes++
			if (backslashes % 2 === 0) return i
		}
	}
	return end
}

const escapes = new Map(Object.entries({ '"': '"', '\\': '\\', '/': '/', n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }))

const hexDigit = /^[0-9A-Fa-f]$/

export function decode(text: string, start: number, close: number, ctx: Context, line: number, delimiter = text[start],
	source?: (run: string, physical: number, offset: number) => void): string {
	const body = text.slice(start + 1, close)
	const single = delimiter === "'"
	const marker = single ? "''" : '\\'
	const out: string[] = []
	let copied = 0, offset = 0
	for (;;) {
		const escape = body.indexOf(marker, copied)
		const run = body.slice(copied, escape < 0 ? body.length : escape)
		source?.(run, start + 1 + copied, offset)
		out.push(run)
		if (escape < 0) break
		offset += run.length
		if (single) {
			out.push("'")
			copied = escape + 2
			offset++
			continue
		}
		copied = nextCodePoint(body, escape + 1)
		const type = body.slice(escape + 1, copied)
		const simple = escapes.get(type)
		if (simple !== undefined) {
			out.push(simple)
			offset += simple.length
			continue
		}
		const count = type === 'x' ? 2 : type === 'u' ? 4 : type === 'U' ? 8 : 0
		let n = 0
		let digits = 0
		while (digits < count && copied < body.length && hexDigit.test(body[copied])) {
			n = n * 16 + parseInt(body[copied++], 16)
			digits++
		}
		if (count !== 0 && digits === count && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) {
			out.push(String.fromCodePoint(n))
		} else {
			const spelling = body.slice(escape, copied)
			const hint = type === '0' ? 'Write \\u0000 for U+0000'
				: digits === count && n >= 0xd800 && n <= 0xdfff ? 'Write the scalar literally or with one eight-digit \\U escape' : undefined
			recover(ctx, 'INVALID_ESCAPE', line, start + 1 + escape, `invalid escape: ${quoteText(spelling)}`, { hint })
			out.push(spelling)
		}
		offset += out[out.length - 1].length
	}
	return out.join('')
}

export function separator(text: string, i: number): boolean {
	return text[i] === ':' && padding(text, i + 1)
}

// A leading question mark is the YAML explicit-key indicator only at a boundary.
export function explicitKey(text: string, start: number, end: number, ctx: Context, line: number): boolean {
	if (text[start] !== '?' || start + 1 !== end && !padding(text, start + 1)) return false
	recover(ctx, 'UNSUPPORTED_YAML', line, start, 'explicit YAML key',
		{ hint: 'Use an ordinary mapping entry, or quote the text' })
	return true
}

export interface Key {
	start: number
	end: number
	colon: number
	paddingStart: number
	typed: boolean
	valid: boolean
	spelling: string
	/** In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed over. */
	wideBeforeHash?: number[]
}

export function keyAt(text: string, start: number, colon: number, rawStart = start): Key {
	// Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
	const end = trimEnd(text, start, colon)
	const quoted = quote(lookAhead(text, start))
	const last = trimPadding(text, rawStart, colon)
	const candidate = text.slice(start, end)
	const typed = keyRequiresQuotes(candidate)
	const hasWideEdge = rawStart < start || end < last
	// A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
	const valid = quoted ? quoteEnd(text, start, end) === end - 1 && (start > rawStart || end === last)
		: typed || isValidUnquotedKey(candidate) || (start === end && rawStart < start)
	return { start: rawStart, end: last, colon, valid, paddingStart: end,
		spelling: hasWideEdge ? text.slice(rawStart, last) : candidate, typed: typed && !hasWideEdge }
}

// §3 step 1. The separator search stops at the comment boundary of the line's slice (§4.1 step 3), which starts at
// rawStart, before any whitespace the key candidate sets aside. Counting top-level entries precedes every local
// diagnostic (§2 step 4), so the search records the wide whitespace it meets before a hash in a recognised key, and
// checkKey reports it. A skipped line needs no such check, and an item kept as text is scanned as a value.
export function blockKey(text: string, start: number, rawStart = start): Key | undefined {
	let from = start
	if (quote(lookAhead(text, rawStart))) {
		const close = quoteEnd(text, start, text.length)
		if (close === text.length) return
		from = close + 1
	}
	for (let colon = text.indexOf(':', from); colon >= 0; colon = text.indexOf(':', colon + 1)) {
		if (colon + 1 === text.length || padding(text, colon + 1)) {
			// These keys have no whitespace or hash to scan between their start and the colon.
			if (start === rawStart) {
				const spelling = text.slice(start, colon)
				if (asciiWordKey.test(spelling)) return { start, end: colon, colon, valid: true, paddingStart: colon,
					spelling, typed: keyRequiresQuotes(spelling), wideBeforeHash: undefined }
			}
			// Only hashes before the separator can affect key recognition.
			let wideBeforeHash: number[] | undefined
			const hash = text.indexOf('#', from)
			if (hash !== -1 && hash < colon) {
				const scan: CommentScan = { start: rawStart, onWide: i => { (wideBeforeHash ??= []).push(i) } }
				if (commentStart(text.slice(0, colon), scan, hash) < colon) return
			}
			const key = keyAt(text, start, colon, rawStart)
			if (key.valid) key.wideBeforeHash = wideBeforeHash
			return key
		}
	}
}

// §3 step 2. Diagnose the key's comment scan and its edge before applying invalid-key recovery.
export function checkKey(text: string, key: Key, ctx: Context, line: number): boolean {
	if (key.wideBeforeHash)
		for (const offset of key.wideBeforeHash) checkPadding(text, offset, offset + 1, ctx, line)
	if (key.paddingStart !== key.colon) checkPadding(text, key.paddingStart, key.colon, ctx, line)
	return key.valid
}

// §3 step 3. Called only after ownership, kind and lexical validity are established.
export function memberName(text: string, key: Key, parent: Mapping, ctx: Context, line: number): string {
	if (key.typed) recover(ctx, 'UNSUPPORTED_YAML', line, key.start, `typed YAML key: ${quotePreview(key.spelling)}`,
		{ hint: 'Quote the key to keep its spelling' })
	const name = quote(text[key.start]) ? decode(text, key.start, key.end - 1, ctx, line)
		: key.spelling
	if (tooLong(name, KEY_LENGTH)) limit('key length', KEY_LENGTH, line, key.spelling, { ctx, at: key.start })
	if (parent.entries[name] !== undefined)
		recover(ctx, 'DUPLICATE_KEY', line, key.start, `duplicate key: ${quoteText(name)}`, { key: name })
	return name
}

// §10.1. Use only the already delimited candidate for diagnostic hints.
export function keyHint(candidate: string, hasSeparator = true): string | undefined {
	if (candidate.length > 0 && white(candidate, 0)) {
		const cp = candidate.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
		return `U+${cp} before key. Use spaces for indentation`
	}
	candidate = candidate.trimEnd()
	if (candidate.startsWith('%')) return 'Remove the YAML directive and strip surrounding front matter delimiters'
	if (candidate === '---' || candidate === '...') return 'YAML document marker. Strip surrounding front matter delimiters'
	const wide = candidate.indexOf('：')
	if (wide > 0 && isValidUnquotedKey(candidate.slice(0, wide)))
		return 'Use U+003A followed by a space, tab or line end'
	if (!hasSeparator) return
	if (candidate === '<<') return 'YAML merge keys are unsupported'
	const parts = candidate.split('.')
	if (parts.length > 1 && parts.every(part => isValidUnquotedKey(part)))
		return `Write ${quotePreview(parts[0] + ':')} with ${quotePreview(parts[1] + ':')} indented below it`
	for (const c of candidate) if (white(c, 0)) return 'Quote a key containing whitespace'
	const first = lookAhead(candidate, 0)
	if (quote(first) || first === '[' || first === '{') return
	for (const c of candidate)
		if (!isKeyCharacterCodePoint(c.codePointAt(0)!)) return `Quote a key containing ${quoteText(c)}`
	// Every character is a key character, and the key was refused, so a first character is not key-initial.
	const initial = candidate.codePointAt(0)
	if (initial !== undefined) return `Quote a key starting with ${quoteText(String.fromCodePoint(initial))}`
}
