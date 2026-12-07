import type { Line } from './document.ts'
import { length, limit, STRING_LENGTH } from './limits.ts'
import type { Reader } from './reader.ts'
import { scanTokens, type Token } from './tokens.ts'
import type { Scalar } from './value.ts'

export interface Cursor {
	lines: Line[]
	next: number
}

// §5.3. Keep the physical line and offset until its retained text is
// appended. An inserted space or newline is outside every scanned span.
export function blockScalar(cursor: Cursor, k: number, header: number, ctx: Reader): Scalar {
	const body: { line: Line; empty: boolean }[] = []
	let margin = Infinity
	while (cursor.next < cursor.lines.length) {
		const line = cursor.lines[cursor.next]
		const empty = /^[ \t]*$/.test(line.text)
		if (!empty) {
			if (line.indent < k || line.indent === k && line.text[k] !== '\t') break
			margin = Math.min(margin, line.indent)
		}
		body.push({ line, empty })
		cursor.next++
	}
	const output: string[] = []
	const tokens: Token[] = []
	let size = 0
	let offset = 0
	let lastNonempty = false
	let pendingBreaks = 0
	for (const { line, empty } of body) {
		if (empty) {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		let start = margin
		const join = line.text[start] === '^' && line.text[start + 1] === '^'
		if (join) start += 2
		if (start === line.text.length) continue
		const joined = join && lastNonempty
		const gap = joined ? 1 : pendingBreaks + (output.length ? 1 : 0)
		const text = line.text.slice(start)
		size += gap + length(text)
		if (size > STRING_LENGTH) limit('block scalar length', STRING_LENGTH, header)
		output.push(joined ? ' ' : '\n'.repeat(gap))
		if (ctx.references) tokens.push(...scanTokens(text, line, start, offset + gap))
		offset += gap + text.length
		output.push(text)
		lastNonempty = true
		pendingBreaks = 0
	}
	return { kind: 'string', value: output.join(''), tokens }
}
