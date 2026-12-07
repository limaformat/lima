import type { Line } from './document.ts'
import { limit, STRING_LENGTH } from './limits.ts'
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
		const empty = line.chars.every(c => c === ' ' || c === '\t')
		if (!empty) {
			if (line.indent < k || line.indent === k && line.chars[k] !== '\t') break
			margin = Math.min(margin, line.indent)
		}
		body.push({ line, empty })
		cursor.next++
	}
	const output: string[] = []
	const tokens: Token[] = []
	let size = 0
	let lastNonempty = false
	let pendingBreaks = 0
	for (const { line, empty } of body) {
		if (empty) {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		let start = margin
		const join = line.chars[start] === '^' && line.chars[start + 1] === '^'
		if (join) start += 2
		if (start === line.chars.length) continue
		const joined = join && lastNonempty
		const gap = joined ? 1 : pendingBreaks + (output.length ? 1 : 0)
		if (size + gap + line.chars.length - start > STRING_LENGTH) limit('block scalar length', STRING_LENGTH, header)
		output.push(joined ? ' ' : '\n'.repeat(gap))
		size += gap
		const chars = line.chars.slice(start)
		if (ctx.references) tokens.push(...scanTokens(chars, line.number, start + 1, size))
		size += chars.length
		output.push(chars.join(''))
		lastNonempty = true
		pendingBreaks = 0
	}
	return { kind: 'string', value: output.join(''), tokens }
}
