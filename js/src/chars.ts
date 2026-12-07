// Scanners keep offsets at character boundaries so retained text is a slice
// of the source. Stepping between characters depends on the string's encoding.
// ASCII delimiters occupy one code unit. The empty string marks end of line.
export function lookAhead(text: string, offset: number): string {
	return offset < text.length ? text[offset] : ''
}

export function nextCodePoint(text: string, offset: number): number {
	return offset + (text.codePointAt(offset)! > 0xffff ? 2 : 1)
}

export const isTrimWhitespace = (c: number): boolean =>
	c === 0x0009 || (c >= 0x000a && c <= 0x000d) || c === 0x0020 || c === 0x00a0 ||
	c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
	c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff

// Every §1 whitespace character occupies one UTF-16 unit. Both halves of
// any supplementary character therefore fail this test.
export function white(text: string, offset: number): boolean {
	return isTrimWhitespace(text.charCodeAt(offset))
}

export function skipSpace(text: string, start: number, end: number): number {
	while (start < end && white(text, start)) start++
	return start
}

export function trimEnd(text: string, start: number, end: number): number {
	while (end > start && white(text, end - 1)) end--
	return end
}

// §4.1. A hash starts a comment at the value start or after whitespace.
export function startsComment(text: string, start: number, i: number): boolean {
	return text[i] === '#' && (i === start || white(text, i - 1))
}

export function commentStart(text: string, start: number, from: number): number {
	for (let i = text.indexOf('#', from); i >= 0; i = text.indexOf('#', i + 1)) {
		if (startsComment(text, start, i)) return i
	}
	return text.length
}
