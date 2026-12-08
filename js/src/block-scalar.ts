import { padding } from './chars.ts'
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
export function blockScalar(cursor: Cursor, k: number, header: Line, ctx: Reader, marker: '|' | '|-' | '>' | '>-'): Scalar {
	const { lines } = cursor
	const folded = marker[0] === '>'
	// Steps 1 and 5. A line of spaces and tabs is empty in a literal body. A folded body takes its lines as YAML does:
	// only a line of spaces is empty there, so a line with a tab is text or ends the body.
	const empty = folded ? /^ *$/ : /^[ \t]*$/
	const first = cursor.lineIndex
	// Locate the first nonempty line before assigning any indentation to blank lines.
	while (cursor.lineIndex < lines.length && empty.test(lines[cursor.lineIndex].text)) cursor.lineIndex++
	const firstText = cursor.lineIndex
	const indent = lines[firstText]?.indent
	const margin = indent !== undefined && indent > k ? indent : Infinity
	while (cursor.lineIndex < lines.length) {
		const line = lines[cursor.lineIndex]
		if (line.indent < margin && !empty.test(line.text)) break
		cursor.lineIndex++
	}
	// Step 2 visits every body line before any is joined, so its reports precede a length failure.
	for (let i = first; i < cursor.lineIndex; i++) {
		const line = lines[i]
		// Every nonempty body line reaches the margin in spaces (step 1).
		if (!folded && /^ *\t[ \t]*$/.test(line.text))
			recover(ctx, 'INVALID_INDENTATION', line.number, 'tab on an empty block scalar line',
				{ hint: 'Use only spaces on empty lines' })
		else if (i < firstText && line.text.length > margin)
			recover(ctx, 'INVALID_INDENTATION', line.number, 'excess indentation on a leading empty block scalar line',
				{ hint: 'Use an empty line or align it with the first text line' })
	}
	// Steps 4 and 5. Strip keeps no final break and literal clip supplies one. Folded clip keeps the break that ends
	// the last retained line, as YAML does: the last line of the input has none.
	const finalBreak = (last: number) => marker.length === 2 || folded && last === lines.length - 1 ? '' : '\n'
	const output: string[] = []
	const tokens: Token[] = []
	let size = 0
	let outputUnits = 0
	let lastRetained = first
	let lastNonempty = false
	let lastIndented = false
	let pendingBreaks = 0
	for (let i = first; i < cursor.lineIndex; i++) {
		const line = lines[i]
		const content = line.indent < margin ? '' : line.text.slice(margin)
		if (content.length === 0) {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		let text = content
		let separator
		if (folded) {
			// Step 5. A line break next to a more indented line stays. Any other single break folds into a space.
			const indented = padding(content, 0)
			separator = output.length === 0 ? '\n'.repeat(pendingBreaks)
				: indented || lastIndented ? '\n'.repeat(pendingBreaks + 1)
				: pendingBreaks === 0 ? ' ' : '\n'.repeat(pendingBreaks)
			lastIndented = indented
		} else {
			// Step 3. The join marker has meaning only in a literal body.
			const join = content.startsWith('^^')
			if (join) text = content.slice(2)
			if (text.length === 0) continue
			separator = join && lastNonempty ? ' ' : '\n'.repeat(pendingBreaks + (output.length > 0 ? 1 : 0))
		}
		size += separator.length + codePointCount(text)
		// The string is over the bound as soon as it would be if this line were its last.
		if (size + finalBreak(i).length > STRING_LENGTH) limit('block scalar length', STRING_LENGTH, header.number, header.text.trim())
		output.push(separator)
		if (ctx.references) tokens.push(...scanTokens(text, line, margin + content.length - text.length, outputUnits + separator.length))
		outputUnits += separator.length + text.length
		output.push(text)
		lastRetained = i
		lastNonempty = true
		pendingBreaks = 0
	}
	ctx.editor?.tokens.push(...tokens)
	if (output.length) output.push(finalBreak(lastRetained))
	return { id: ctx.nextId++, kind: 'string', value: output.join(''), tokens }
}
