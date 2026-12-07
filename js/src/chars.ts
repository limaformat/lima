// Scanners keep offsets at character boundaries so retained text is a slice
// of the source. Stepping between characters depends on the string's encoding.
export function next(text: string, offset: number): number {
	return offset + (text.codePointAt(offset)! > 0xffff ? 2 : 1)
}

function previous(text: string, end: number): number {
	const last = text.charCodeAt(end - 1)
	return end - (last >= 0xdc00 && last <= 0xdfff ? 2 : 1)
}

export const isTrimWhitespace = (c: number): boolean =>
	c === 0x0009 || (c >= 0x000a && c <= 0x000d) || c === 0x0020 || c === 0x00a0 ||
	c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
	c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff

export function white(text: string, offset: number): boolean {
	return isTrimWhitespace(text.codePointAt(offset)!)
}

export function skipSpace(text: string, start: number, end: number): number {
	while (start < end && white(text, start)) start = next(text, start)
	return start
}

export function trimEnd(text: string, start: number, end: number): number {
	while (end > start) {
		const last = previous(text, end)
		if (!white(text, last)) break
		end = last
	}
	return end
}

// §4.1. A hash starts a comment at the value start or after whitespace.
export function startsComment(text: string, start: number, i: number): boolean {
	return text[i] === '#' && (i === start || white(text, previous(text, i)))
}

export function commentStart(text: string, start: number, from: number): number {
	for (let i = text.indexOf('#', from); i >= 0; i = text.indexOf('#', i + 1)) {
		if (startsComment(text, start, i)) return i
	}
	return text.length
}
