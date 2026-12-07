import { lookAhead } from './chars.ts'
import type { Line } from './document.ts'
import { codePointCount, limit, STRING_LENGTH } from './limits.ts'
import type { Reader } from './reader.ts'
import { scanTokens, type Token } from './tokens.ts'
import type { Scalar } from './value.ts'

export interface Cursor {
	lines: Line[]
	lineIndex: number
}

// §5.3. Keep the physical line and offset until its retained text is
// appended. An inserted space or newline is outside every scanned span.
export function blockScalar(cursor: Cursor, k: number, header: Line, ctx: Reader, marker: '|' | '|-'): Scalar {
	const body: { line: Line; empty: boolean }[] = []
	let margin = Infinity
	while (cursor.lineIndex < cursor.lines.length) {
		const line = cursor.lines[cursor.lineIndex]
		const empty = /^[ \t]*$/.test(line.text)
		if (!empty) {
			if (line.indent < k || line.indent === k && line.text[k] !== '\t') break
			margin = Math.min(margin, line.indent)
		}
		body.push({ line, empty })
		cursor.lineIndex++
	}
	const output: string[] = []
	const tokens: Token[] = []
	const finalBreak = marker === '|' ? '\n' : ''
	let size = finalBreak.length
	let outputUnits = 0
	let lastNonempty = false
	let pendingBreaks = 0
	for (const { line, empty } of body) {
		if (empty) {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		let start = margin
		const join = line.text[start] === '^' && lookAhead(line.text, start + 1) === '^'
		if (join) start += 2
		if (start === line.text.length) continue
		const joined = join && lastNonempty
		const gap = joined ? 1 : pendingBreaks + (output.length > 0 ? 1 : 0)
		const text = line.text.slice(start)
		size += gap + codePointCount(text)
		if (size > STRING_LENGTH) limit('block scalar length', STRING_LENGTH, header.number, header.text.trim())
		output.push(joined ? ' ' : '\n'.repeat(gap))
		if (ctx.references) tokens.push(...scanTokens(text, line, start, outputUnits + gap))
		outputUnits += gap + text.length
		output.push(text)
		lastNonempty = true
		pendingBreaks = 0
	}
	ctx.editor?.tokens.push(...tokens)
	if (output.length) output.push(finalBreak)
	return { id: ctx.nextId++, kind: 'string', value: output.join(''), tokens }
}
