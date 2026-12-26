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

// YAML 1.2.2 §5.3. No plain scalar starts with one of these, apart from the three that isPlainKey admits.
export const yamlIndicators = '-?:,[]{}#&*!|>\'"%@`'
// §6 `yaml-typed-key`, for a candidate without its underscores: a superset of what a YAML reader types as a number
// or as a date and keyRequiresQuotes does not take. A number, also after a base prefix or in base sixty, and a date
// with a clock whose minutes or seconds have one digit.
const yamlTypedNumber = /^[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|0[bB][+-]?[01]*|0[oO][+-]?[0-7]*|0[xX][0-9a-fA-F]*|[1-9][0-9]*(?::[0-5]?[0-9])+|[0-9]+(?::[0-5]?[0-9])+\.[0-9]*)$/
const yamlTypedDate = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt][0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})| +[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]+)?)$/

// §3 step 4.3. Whether YAML prints every character from start to end and no YAML reader takes one for a line break:
// none is a C0 control, the tab among them, U+007F, a C1 control, U+2028, U+2029, U+FFFE or U+FFFF.
function isPrintable(text: string, start: number, end: number): boolean {
	for (let i = start; i < end; i++) {
		const c = text.charCodeAt(i)
		if (c < 0x20 || c >= 0x7f && c <= 0x9f || c === 0x2028 || c === 0x2029 || c === 0xfffe || c === 0xffff) return false
	}
	return true
}

// YAML 1.2.2 §7.4.2. The colon of an implicit key stands at most this many characters beyond the start of the key.
const YAML_IMPLICIT_KEY = 1024

/** §3 step 4.7. Whether a YAML reader takes a key of this extent: the key with the padding before its colon. */
export function fitsImplicitKey(extent: string): boolean {
	return !tooLong(extent, YAML_IMPLICIT_KEY)
}

/**
 * §3 step 4. Whether the candidate from start to end of the line text is a plain key candidate: no name, but a plain
 * scalar on one line for YAML (YAML 1.2.2 §7.3.3) as a block key or, with flow, as a flow key, which the YAML
 * readers read as the string of that spelling. A hash after a space and a colon before one end the separator search
 * (§3 step 1), so neither stands in a candidate.
 */
function isPlainKey(text: string, start: number, end: number, flow: boolean): boolean {
	const first = text[start]
	if (start === end) return false
	// A dash starts a plain scalar before a character that is no white space, as do the other two in a block.
	if (first === '-' || !flow && (first === '?' || first === ':')) {
		if (padding(text, start + 1)) return false
	} else if (yamlIndicators.includes(first)) return false
	// The YAML 1.1 readers end a plain scalar at a question mark in a flow collection.
	if (flow && /[?,[\]{}]/.test(text.slice(start + 1, end))) return false
	// A document marker stands at the start of a line, before white space.
	if (start === 0 && (text.startsWith('---') || text.startsWith('...')) && padding(text, 3)) return false
	const candidate = text.slice(start, end)
	const digits = candidate.replaceAll('_', '')
	// The merge key is no string for a YAML 1.1 reader.
	return candidate !== '<<' && !yamlTypedNumber.test(digits) && !yamlTypedDate.test(digits)
}

export interface Key {
	start: number
	end: number
	colon: number
	paddingStart: number
	/** Why an unquoted key requires quotes (§3 step 3): it is a typed scalar, or a plain key candidate. */
	needsQuotes: 'typed' | 'plain' | undefined
	valid: boolean
	spelling: string
	/** In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed over. */
	wideBeforeHash?: number[]
}

// The key candidate before the colon, in a flow collection or in a block.
export function keyAt(text: string, start: number, colon: number, rawStart: number, flow: boolean): Key {
	// Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
	const end = trimEnd(text, start, colon)
	const quoted = quote(lookAhead(text, start))
	const last = trimPadding(text, rawStart, colon)
	const candidate = text.slice(start, end)
	const typed = keyRequiresQuotes(candidate)
	const name = isValidUnquotedKey(candidate)
	// A YAML reader refuses a tab in the padding on either side of a plain key, a character that YAML does not print
	// also in the whitespace that the spelling keeps, and a key whose colon stands too far beyond its start.
	let before = rawStart
	while (before > 0 && padding(text, before - 1)) before--
	const plain = !quoted && !typed && !name && isPlainKey(text, start, end, flow) && isPrintable(text, before, colon) &&
		fitsImplicitKey(text.slice(rawStart, colon))
	const hasWideEdge = rawStart < start || end < last
	// A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
	const valid = quoted ? quoteEnd(text, start, end) === end - 1 && (start > rawStart || end === last)
		: typed || plain || name || (start === end && rawStart < start)
	// A key with wide whitespace at an edge has the diagnostic of that edge, and is text with it.
	return { start: rawStart, end: last, colon, valid, paddingStart: end,
		spelling: hasWideEdge ? text.slice(rawStart, last) : candidate,
		needsQuotes: hasWideEdge ? undefined : typed ? 'typed' : plain ? 'plain' : undefined }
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
					spelling, needsQuotes: keyRequiresQuotes(spelling) ? 'typed' : undefined, wideBeforeHash: undefined }
			}
			// Only hashes before the separator can affect key recognition.
			let wideBeforeHash: number[] | undefined
			const hash = text.indexOf('#', from)
			if (hash !== -1 && hash < colon) {
				const scan: CommentScan = { start: rawStart, onWide: i => { (wideBeforeHash ??= []).push(i) } }
				if (commentStart(text.slice(0, colon), scan, hash) < colon) return
			}
			const key = keyAt(text, start, colon, rawStart, false)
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

// §10.1. The nested form of a dotted candidate whose components strict mode reads as keys.
function nestedForm(candidate: string): string | undefined {
	const parts = candidate.split('.')
	const isKey = (part: string) => isValidUnquotedKey(part) && !keyRequiresQuotes(part) && !tooLong(part, KEY_LENGTH)
	if (parts.length > 1 && parts.every(isKey))
		return `${quotePreview(parts[0] + ':')} with ${quotePreview(parts[1] + ':')} indented below it`
}

// §10.1. The first key of an object item says so: YAML reads a mapping there, where the author of a sentence with a
// colon meant a string.
function plainKeyHint(spelling: string, firstOfItem: boolean): string {
	if (firstOfItem) return 'Quote the key for a mapping, or quote the whole item for a string'
	const nested = nestedForm(spelling)
	return nested ? `Quote the key to keep its spelling, or write ${nested}` : 'Quote the key to keep its spelling'
}

// §3 step 3. Called only after ownership, kind and lexical validity are established.
export function memberName(text: string, key: Key, parent: Mapping, ctx: Context, line: number, firstOfItem = false): string {
	if (key.needsQuotes === 'typed') recover(ctx, 'UNSUPPORTED_YAML', line, key.start, `typed YAML key: ${quotePreview(key.spelling)}`,
		{ hint: 'Quote the key to keep its spelling' })
	else if (key.needsQuotes === 'plain') recover(ctx, 'UNSUPPORTED_YAML', line, key.start,
		`plain YAML key${firstOfItem ? ' in sequence item' : ''}: ${quotePreview(key.spelling)}`,
		{ hint: plainKeyHint(key.spelling, firstOfItem), form: firstOfItem ? 'item key' : 'key' })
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
	const nested = nestedForm(candidate)
	if (nested) return `Write ${nested}`
	for (const c of candidate) if (white(c, 0)) return 'Quote a key containing whitespace'
	const first = lookAhead(candidate, 0)
	if (quote(first) || first === '[' || first === '{') return
	for (const c of candidate)
		if (!isKeyCharacterCodePoint(c.codePointAt(0)!)) return `Quote a key containing ${quoteText(c)}`
	// Every character is a key character, and the key was refused, so a first character is not key-initial.
	const initial = candidate.codePointAt(0)
	if (initial !== undefined) return `Quote a key starting with ${quoteText(String.fromCodePoint(initial))}`
}
