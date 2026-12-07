import { skipSpace } from './chars.ts'
import type { Key } from './keys.ts'
import { LimaError } from './errors.ts'
import { DOCUMENT_BYTES, limit } from './limits.ts'

export interface Line {
	number: number
	text: string
	indent: number
	first: number
	topKey?: Key
}

// §2 step 3. Count without allocating until the original document passes both checks.
function documentBytes(input: string): number {
	if (!/[^\x00-\x7f]/.test(input)) return input.length
	let bytes = 0
	let number = 1
	let previous = ''
	for (const c of input) {
		const cp = c.codePointAt(0)!
		if (cp >= 0xd800 && cp <= 0xdfff) throw new LimaError({
			code: 'INVALID_DOCUMENT', line: number, message: `Lima: invalid Unicode scalar value at line ${number}`,
		})
		bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4
		if (c === '\r' || c === '\n' && previous !== '\r') number++
		previous = c
	}
	return bytes
}

export function documentLines(input: string, physicalLine?: (text: string) => void): Line[] {
	if (documentBytes(input) > DOCUMENT_BYTES) limit('document bytes', DOCUMENT_BYTES, 1)
	const lines: Line[] = []
	for (const raw of input.split(/\r\n|\r|\n/)) {
		physicalLine?.(raw)
		let end = raw.length
		while (end && raw[end - 1] === ' ') end--
		const text = raw.slice(0, end)
		let indent = 0
		while (text[indent] === ' ') indent++
		lines.push({ text, number: lines.length + 1, indent, first: skipSpace(text, indent, end) })
	}
	return lines
}
