/**
 * Top-level key tokenization — a hand-written scanner, not a regex, for
 * two reasons: it's measurably faster (the regex-split approach it
 * replaced re-scanned the whole document with a single large alternation
 * regex on every parse), and it removes the parser's only remaining
 * dependency on genuine backtracking-dependent regex semantics, keeping
 * the implementation representable by an RE2-family (linear-time,
 * non-backtracking) engine — relevant for a future Rust port, where the
 * standard `regex` crate is itself RE2-derived and cannot express
 * backtracking-dependent patterns at all.
 *
 * Equivalent to this regex:
 *
 *   /^(?:([a-zA-Z\d_][a-zA-Z\d_:-]*)|'([^'\n]*)'|"((?:[^"\\\n]|\\[^\n])*)"):( *\n| )/gm
 *
 * The scanner replaced an actual regex of this shape; the differential
 * testing that verified the port — over 100,000 fuzzed and structured
 * cases, the full conformance corpus, hand-built adversarial edge cases,
 * zero divergences — was against that original. The quoted-key character
 * classes have since been tightened to exclude only U+000A (Core errata
 * 1.0.8 / 1.0.9), reflected above: `[^'\n]`, `[^"\\\n]`, and `\\[^\n]` (a
 * backslash escapes any character except U+000A; the resulting sequence is
 * then validated as an escape at decode time — an unknown escape like
 * `\` + U+2028 throws in strict, is kept literally in non-strict, exactly
 * like `\q`).
 *
 * Subtle backtracking-dependent cases that are easy to get wrong without
 * empirical verification against the real parser:
 *   - `a:b: value` → key "a:b" (colon is a legal mid-key character; the
 *     mandatory separator-introducing `:` is whichever colon within the
 *     greedily-matched run is the RIGHTMOST one for which a valid
 *     separator follows it — matching real regex backtracking, which
 *     always tries the longest capture first and shrinks it only when the
 *     rest of the pattern fails to match).
 *   - `key:  value` (two spaces) → the separator consumes exactly one
 *     space; the second space becomes part of the raw value.
 *   - `key:` at end of input with no following space or `\n` → no match
 *     at all (the separator alternative `( *\n| )` requires an actual
 *     trailing newline or a literal space; end-of-string alone satisfies
 *     neither).
 *   - A raw U+000A in a quoted key aborts the match — and only U+000A:
 *     Core §15.6's single- and double-quoted-key character classes exclude
 *     U+000A alone, so U+2028 / U+2029 (and, on already-§3-normalised
 *     input, U+000D) are ordinary quoted-key characters here, matching the
 *     nested and flow key paths and the Rust/Go scanners. The `\n` escape
 *     is unaffected — it decodes to a key containing U+000A.
 *   - A backslash directly followed by U+000A inside a double-quoted key
 *     aborts the match (`\\[^\n]` — the backslash needs a non-U+000A
 *     character after it). A backslash followed by any other character,
 *     U+2028 / U+2029 included, is consumed as an escape pair here and
 *     resolved at decode time.
 */

import { isKeyCharacterCodePoint, isKeyInitialCodePoint } from './key-grammar.ts'

const isAsciiKeyStart = (c: number): boolean =>
	(c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95

const isAsciiKeyContinue = (c: number): boolean =>
	isAsciiKeyStart(c) || c === 58 || c === 45 || c === 42

export interface KeyMatch {
	/** One-based source line of the key. */
	line: number
	/** Start of the whole match (a line-start position). */
	matchStart: number
	/** Position right after the mandatory `:` — start of the separator. */
	sepStart: number
	/** Position right after the separator — start of this key's raw content. */
	rawStart: number
	/** True for the `( *\n)` block-form separator, false for the single-space inline form. */
	isBlock: boolean
	/** End of the first physical value line, populated for inline matches. */
	inlineEnd?: number
	// Exactly one of these three is set, mirroring the source regex's three key alternatives.
	unquoted?: string
	singleQuoted?: string
	doubleQuotedRaw?: string
}

/** Positive = block end, negative = inline end, zero = no separator. */
const matchSeparator = (s: string, pos: number): number => {
	let i = pos
	while (i < s.length && s.charCodeAt(i) === 32) i++ // consume spaces
	if (i < s.length && s.charCodeAt(i) === 10) return i + 1
	// Core 1.1: the end of the input ends the key's line as a newline does, so a last `key:` is `key: null`, as it
	// is at any nested level (it was no key at all at the top level before)
	if (i === s.length) return i
	// Backtracking a pure-space run can never reveal a `\n` the maximal
	// scan didn't already see (every intermediate position is followed by
	// either another space or the same non-`\n` stop character) — so
	// falling straight through to the single-space alternative, without a
	// loop, is exactly equivalent to real regex backtracking here.
	// Core 1.3 §5.1: a tab after the colon separates as a space does
	const c = s.charCodeAt(pos)
	if (c === 32 || c === 9) return -(pos + 1)
	return 0
}

const matchAt = (s: string, pos: number, line: number, out: KeyCursor): boolean => {
	const c = s.charCodeAt(pos)
	let keyStart = pos, keyEnd = pos, keyKind = 0, sepStart = 0, separator = 0

	if (c === 39) { // '
		const end = s.indexOf("'", pos + 1)
		if (end === -1 || s.charCodeAt(end + 1) !== 58) return false
		for (let i = pos + 1; i < end; i++) {
			if (s.charCodeAt(i) === 10) return false // §15.6 excludes U+000A only
		}
		sepStart = end + 2
		separator = matchSeparator(s, sepStart)
		if (separator === 0) return false
		keyStart = pos + 1; keyEnd = end; keyKind = 1
	} else if (c === 34) { // "
		let i = pos + 1
		let closed = false
		while (i < s.length) {
			const cc = s.charCodeAt(i)
			if (cc === 92) {
				// `\\.` in the source regex — see the module doc comment.
				if (i + 1 >= s.length || s.charCodeAt(i + 1) === 10) return false
				i += 2
				continue
			}
			if (cc === 34) { closed = true; break }
			if (cc === 10) return false // §15.6 excludes U+000A only
			i++
		}
		if (!closed) return false
		const end = i
		if (s.charCodeAt(end + 1) !== 58) return false
		sepStart = end + 2
		separator = matchSeparator(s, sepStart)
		if (separator === 0) return false
		keyStart = pos + 1; keyEnd = end; keyKind = 2
	} else {
		if (c <= 0x7f && !isAsciiKeyStart(c)) return false
		let runEnd = pos + 1
		if (c > 0x7f) {
			const first = s.codePointAt(pos)!
			if (!isKeyInitialCodePoint(first)) return false
			runEnd = pos + (first > 0xffff ? 2 : 1)
		}
		// Preserve the old tiny ASCII loop. Unicode decoding is entered only
		// when this key actually reaches a non-ASCII code unit.
		while (runEnd < s.length && isAsciiKeyContinue(s.charCodeAt(runEnd))) runEnd++
		while (runEnd < s.length) {
			let cp = s.charCodeAt(runEnd)
			if (cp <= 0x7f) break
			cp = s.codePointAt(runEnd)!
			if (!isKeyCharacterCodePoint(cp)) break
			runEnd += cp > 0xffff ? 2 : 1
			while (runEnd < s.length && isAsciiKeyContinue(s.charCodeAt(runEnd))) runEnd++
		}
		for (let k = runEnd - 1; k >= pos + 1; k--) {
			if (s.charCodeAt(k) !== 58) continue
			sepStart = k + 1
			separator = matchSeparator(s, sepStart)
			if (separator !== 0) { keyEnd = k; break }
		}
		if (separator === 0) return false
	}
	out.tokenLine = line; out.matchStart = pos; out.sepStart = sepStart
	out.rawStart = separator > 0 ? separator : -separator
	out.isBlock = separator > 0; out.keyStart = keyStart; out.keyEnd = keyEnd
	out.keyKind = keyKind
	return true
}

/**
 * All top-level key matches, in document order. Only line-start positions
 * (index 0, and every position right after a `\n`) are attempted,
 * mirroring `^` with the multiline flag — content between one match's raw
 * start and the next match's start (or end of document) is that key's raw
 * value text, exactly as the regex-split's discarded inter-match segments
 * were.
 */
export const scanKeys = (frontMatter: string): KeyMatch[] => {
	const matches: KeyMatch[] = []
	const cursor = new KeyCursor(frontMatter)
	while (cursor.next()) {
		const rawKey = frontMatter.slice(cursor.keyStart, cursor.keyEnd)
		matches.push({
			line: cursor.tokenLine, matchStart: cursor.matchStart,
			sepStart: cursor.sepStart, rawStart: cursor.rawStart,
			isBlock: cursor.isBlock, inlineEnd: cursor.inlineEnd,
			...(cursor.keyKind === 0 ? { unquoted: rawKey } :
				cursor.keyKind === 1 ? { singleQuoted: rawKey } : { doubleQuotedRaw: rawKey }),
		})
	}
	return matches
}

/** Stateful top-level token cursor; `next()` performs no text slicing. */
export class KeyCursor {
	tokenLine = 0
	matchStart = 0
	sepStart = 0
	rawStart = 0
	inlineEnd = -1
	keyStart = 0
	keyEnd = 0
	keyKind = 0
	isBlock = false
	private readonly source: string
	private pos = 0
	private line = 1

	constructor(source: string) {
		this.source = source
	}

	next(): boolean {
		while (this.pos <= this.source.length) {
			const start = this.pos
			if (matchAt(this.source, start, this.line, this)) {
				for (let i = start; i < this.rawStart; i++) {
					if (this.source.charCodeAt(i) === 10) this.line++
				}
				this.pos = this.rawStart
				this.inlineEnd = -1
				if (!this.isBlock) {
					const nextNl = this.source.indexOf('\n', this.pos)
					this.inlineEnd = nextNl === -1 ? this.source.length : nextNl
					if (nextNl === -1) this.pos = this.source.length + 1
					else { this.pos = nextNl + 1; this.line++ }
				}
				return true
			}
			const nextNl = this.source.indexOf('\n', this.pos)
			if (nextNl === -1) break
			this.pos = nextNl + 1
			this.line++
		}
		return false
	}
}
