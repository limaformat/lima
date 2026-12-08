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

// §4.1. A hash starts a comment at the value start or after space or tab.
export function startsComment(text: string, start: number, i: number, onWide?: (i: number) => void): boolean {
	if (text[i] !== '#') return false
	if (i === start || padding(text, i - 1)) return true
	if (white(text, i - 1)) onWide?.(i - 1)
	return false
}

// §4.1 step 3. A hash separated from a closing delimiter solely by whitespace starts a comment. Whitespace other
// than padding before it is then a value edge, diagnosed there.
export function commentAfterClose(text: string, close: number, i: number): boolean {
	return text[i] === '#' && i > close + 1 && skipSpace(text, close + 1, i) === i
}

export function commentStart(text: string, start: number, from: number, onWide?: (i: number) => void): number {
	for (let i = text.indexOf('#', from); i >= 0; i = text.indexOf('#', i + 1)) {
		if (startsComment(text, start, i, onWide)) return i
	}
	return text.length
}
