// §1. Offsets into these arrays are both character indices and physical columns minus one.
export const isTrimWhitespace = (c: number): boolean =>
	c === 0x0009 || (c >= 0x000a && c <= 0x000d) || c === 0x0020 || c === 0x00a0 ||
	c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
	c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff

export function white(c: string): boolean {
	return isTrimWhitespace(c.codePointAt(0)!)
}

export function skipSpace(chars: string[], start: number, end: number): number {
	while (start < end && white(chars[start])) start++
	return start
}

export function trimEnd(chars: string[], start: number, end: number): number {
	while (end > start && white(chars[end - 1])) end--
	return end
}
