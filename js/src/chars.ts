// Scanners keep offsets at character boundaries so retained text is a slice
// of the source. Stepping between characters depends on the string's encoding.
// ASCII delimiters occupy one code unit. The empty string marks end of line.
export function lookAhead(text: string, offset: number): string {
	return offset < text.length ? text[offset] : ''
}

export function nextCodePoint(text: string, offset: number): number {
	return offset + (text.codePointAt(offset)! > 0xffff ? 2 : 1)
}

// ECMAScript whitespace and line terminators are exactly the §1 whitespace set.
export function white(text: string, offset: number): boolean {
	const code = text.charCodeAt(offset)
	// U+00A0 is the first non-ASCII whitespace character.
	if (code >= 0xa0) return /\s/.test(text[offset])
	return code === 0x20 || code >= 0x09 && code <= 0x0d
}

export function skipSpace(text: string, start: number, end: number): number {
	while (start < end && white(text, start)) start++
	return start
}

export function trimEnd(text: string, start: number, end: number): number {
	while (end > start && white(text, end - 1)) end--
	return end
}

export function padding(text: string, offset: number): boolean {
	return text[offset] === ' ' || text[offset] === '\t'
}

export function skipPadding(text: string, start: number, end: number): number {
	while (start < end && padding(text, start)) start++
	return start
}

export function trimPadding(text: string, start: number, end: number): number {
	while (end > start && padding(text, end - 1)) end--
	return end
}

// §4.1 step 3. The comment boundary of one slice, found from left to right. A hash starts a comment at the start of
// the slice, after padding, or after a genuine close followed solely by whitespace: the quote that ended a quoted
// region, or a closer that matched its opener. Other whitespace before a hash goes to onWide. A scan asks about each
// hash outside quoted regions in source order. The first hash after a close settles that close, so each run of
// whitespace after a close is read once.
export type CommentScan = { start: number; close?: number; onWide?: (i: number) => void }

export function startsComment(text: string, scan: CommentScan, i: number): boolean {
	const { close } = scan
	scan.close = undefined
	if (close !== undefined && i > close + 1 && skipSpace(text, close + 1, i) === i) return true
	if (i === scan.start || padding(text, i - 1)) return true
	if (white(text, i - 1)) scan.onWide?.(i - 1)
	return false
}

// The first comment at or after from, or the line end.
export function commentStart(text: string, scan: CommentScan, from: number): number {
	for (let i = text.indexOf('#', from); i >= 0; i = text.indexOf('#', i + 1)) {
		if (startsComment(text, scan, i)) return i
	}
	return text.length
}
