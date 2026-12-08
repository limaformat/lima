import type { Line } from './document.ts'
import { recover } from './errors.ts'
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
	// Locate the first nonempty line before assigning any indentation to blank lines.
	while (cursor.lineIndex < cursor.lines.length && /^[ \t]*$/.test(cursor.lines[cursor.lineIndex].text))
		cursor.lineIndex++
	const firstText = cursor.lineIndex
	const indent = cursor.lines[firstText]?.indent
	const margin = indent !== undefined && indent > k ? indent : Infinity
	while (cursor.lineIndex < cursor.lines.length) {
		const line = cursor.lines[cursor.lineIndex]
		if (line.indent < margin && !/^[ \t]*$/.test(line.text)) break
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
		// Every nonempty body line reaches the margin in spaces (step 1).
		if (/^ *\t[ \t]*$/.test(line.text))
			recover(ctx, 'INVALID_INDENTATION', line.number, 'tab on an empty block scalar line',
				{ warn: true, hint: 'Use only spaces on empty lines' })
		else if (i < firstText && line.text.length > margin)
			recover(ctx, 'INVALID_INDENTATION', line.number, 'excess indentation on a leading empty block scalar line',
				{ warn: true, hint: 'Use an empty line or align it with the first text line' })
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
