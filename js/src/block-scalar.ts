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
	const first = cursor.lineIndex
	let margin = Infinity
	while (cursor.lineIndex < cursor.lines.length) {
		const line = cursor.lines[cursor.lineIndex]
		const empty = /^[ \t]*$/.test(line.text)
		if (!empty && (line.indent < k || line.indent === k && line.text[k] !== '\t')) break
		if (!empty || line.indent > k && line.text[line.indent] === '\t')
			margin = Math.min(margin, line.indent)
		cursor.lineIndex++
	}
	const output: string[] = []
	const tokens: Token[] = []
	const finalBreak = marker === '|' ? '\n' : ''
	let size = finalBreak.length
	let outputUnits = 0
	let lastNonempty = false
	let pendingBreaks = 0
	for (let i = first; i < cursor.lineIndex; i++) {
		const line = cursor.lines[i]
		const content = line.indent < margin ? '' : line.text.slice(margin)
		if (content.length === 0) {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		const join = content.startsWith('^^')
		const text = join ? content.slice(2) : content
		if (text.length === 0) continue
		const joined = join && lastNonempty
		const gap = joined ? 1 : pendingBreaks + (output.length > 0 ? 1 : 0)
		size += gap + codePointCount(text)
		if (size > STRING_LENGTH) limit('block scalar length', STRING_LENGTH, header.number, header.text.trim())
		output.push(joined ? ' ' : '\n'.repeat(gap))
		if (ctx.references) tokens.push(...scanTokens(text, line, margin + (join ? 2 : 0), outputUnits + gap))
		outputUnits += gap + text.length
		output.push(text)
		lastNonempty = true
		pendingBreaks = 0
	}
	ctx.editor?.tokens.push(...tokens)
	if (output.length) output.push(finalBreak)
	return { id: ctx.nextId++, kind: 'string', value: output.join(''), tokens }
}
