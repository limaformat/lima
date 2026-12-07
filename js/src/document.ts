import { skipSpace } from './chars.ts'
import { LimaError } from './errors.ts'
import { DOCUMENT_BYTES, limit } from './limits.ts'

export interface Line {
	number: number
	chars: string[]
	indent: number
	first: number
}

// §2 step 3. Count without allocating until the original document passes both checks.
export function documentLines(input: string, physicalLine?: (text: string) => void): Line[] {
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
	if (bytes > DOCUMENT_BYTES) limit('document bytes', DOCUMENT_BYTES, 1)
	const lines: Line[] = []
	for (const raw of input.split(/\r\n|\r|\n/)) {
		physicalLine?.(raw)
		const chars = Array.from(raw)
		while (chars.at(-1) === ' ') chars.pop()
		let indent = 0
		while (chars[indent] === ' ') indent++
		lines.push({ chars, number: lines.length + 1, indent, first: skipSpace(chars, indent, chars.length) })
	}
	return lines
}
