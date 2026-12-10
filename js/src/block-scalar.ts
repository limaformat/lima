import { padding } from './chars.ts'
import type { Line } from './document.ts'
import { quotePreview, recover } from './errors.ts'
import { codePointCount, limit, STRING_LENGTH } from './limits.ts'
import type { Reader } from './reader.ts'
import { blockScalarHint } from './scalars.ts'
import { scanTokens, type Token } from './tokens.ts'
import type { Scalar } from './value.ts'

export interface Cursor {
	lines: Line[]
	lineIndex: number
}

/** The header of a block scalar: its line, and the offsets in it of its key and of the two ends of its marker. */
export interface Header {
	line: Line
	key: number
	start: number
	end: number
}

// The value of a block scalar while its lines are joined. Each retained line keeps its physical line and offset for
// its tokens (§9.1). A separator, the space or the line breaks that joining supplies, is outside every scanned span.
function joining(ctx: Reader, header: Header) {
	const pieces: string[] = []
	const tokens: Token[] = []
	let size = 0
	let units = 0
	let last: Line | undefined
	return {
		started: () => pieces.length > 0,
		// §7. The string is over the bound as soon as it would be if this line were its last, with the final break it
		// would then have.
		add(separator: string, text: string, line: Line, physical: number, finalBreak: string) {
			size += separator.length + codePointCount(text)
			if (size + finalBreak.length > STRING_LENGTH)
				limit('block scalar length', STRING_LENGTH, header.line.number, header.line.text.trim(), { ctx, at: header.key })
			if (ctx.references) tokens.push(...scanTokens(text, line, physical, units + separator.length))
			units += separator.length + text.length
			pieces.push(separator, text)
			last = line
		},
		// The scalar's text runs from its marker to the end of the last line that gave the value text.
		scalar(finalBreak: string): Scalar {
			ctx.editor?.tokens.push(...tokens)
			if (pieces.length > 0) pieces.push(finalBreak)
			const scalar: Scalar = { id: ctx.nextId++, kind: 'string', value: pieces.join(''), tokens }
			ctx.inspection?.scalar(scalar, header.line, header.start, last?.text.length ?? header.end, last)
			return scalar
		},
	}
}

// §5.3 steps 1–4. The body of a literal header is Lima's own.
export function literalScalar(cursor: Cursor, k: number, header: Header, ctx: Reader, marker: '|' | '|-'): Scalar {
	const { lines } = cursor
	const first = cursor.lineIndex
	// Locate the first nonempty line before assigning any indentation to blank lines.
	while (cursor.lineIndex < lines.length && /^[ \t]*$/.test(lines[cursor.lineIndex].text)) cursor.lineIndex++
	const firstText = cursor.lineIndex
	const indent = lines[firstText]?.indent
	const margin = indent !== undefined && indent > k ? indent : Infinity
	while (cursor.lineIndex < lines.length) {
		const line = lines[cursor.lineIndex]
		if (line.indent < margin && !/^[ \t]*$/.test(line.text)) break
		cursor.lineIndex++
	}
	// Step 2 visits every body line before any is joined, so its reports precede a length failure.
	for (let i = first; i < cursor.lineIndex; i++) {
		const line = lines[i]
		// Every nonempty body line reaches the margin in spaces (step 1).
		if (/^ *\t[ \t]*$/.test(line.text))
			recover(ctx, 'INVALID_INDENTATION', line.number, line.text.indexOf('\t'), 'tab on an empty block scalar line',
				{ hint: 'Use only spaces on empty lines' })
		else if (i < firstText && line.text.length > margin)
			recover(ctx, 'INVALID_INDENTATION', line.number, margin, 'excess indentation on a leading empty block scalar line',
				{ hint: 'Use an empty line or align it with the first text line' })
	}
	// Step 4. Clip supplies a final break, also at the end of input. Strip has none.
	const finalBreak = marker === '|' ? '\n' : ''
	const value = joining(ctx, header)
	let lastNonempty = false
	let pendingBreaks = 0
	for (let i = first; i < cursor.lineIndex; i++) {
		const line = lines[i]
		const content = line.indent < margin ? '' : line.text.slice(margin)
		if (content.length === 0) {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		// Step 3. A line that starts with the join marker continues the line before it.
		const join = content.startsWith('^^')
		const text = join ? content.slice(2) : content
		if (text.length === 0) continue
		const separator = join && lastNonempty ? ' ' : '\n'.repeat(pendingBreaks + (value.started() ? 1 : 0))
		value.add(separator, text, line, margin + content.length - text.length, finalBreak)
		lastNonempty = true
		pendingBreaks = 0
	}
	return value.scalar(finalBreak)
}

// §5.3 step 5. YAML 1.2.2 defines the extent and the value of a folded body, and this function follows YAML's text,
// with the key's offset as the parent indentation. Returns undefined where YAML rejects the body: nothing is
// consumed or reported then, and the caller reads the header as a scalar.
export function foldedScalar(cursor: Cursor, k: number, header: Header, ctx: Reader, marker: '>' | '>-'): Scalar | undefined {
	const { lines } = cursor
	const empty = /^ *$/
	// YAML §8.1.1.1. The first line that is not only spaces fixes the content indentation if it is deeper than the
	// parent, whatever its first character. An empty line before it with more spaces is an error.
	let firstText = cursor.lineIndex
	let longestEmpty = 0
	while (firstText < lines.length && empty.test(lines[firstText].text)) longestEmpty = Math.max(longestEmpty, lines[firstText++].text.length)
	const indent = lines[firstText]?.indent
	const margin = indent !== undefined && indent > k ? indent : Infinity
	if (longestEmpty > margin) return
	recover(ctx, 'UNSUPPORTED_YAML', header.line.number, header.start, `folded block scalar: ${quotePreview(marker)}`,
		{ hint: blockScalarHint })
	// YAML §8.1.1.2. Strip excludes the final break. Clip keeps the one that ends the last content line, and the last
	// line of the input may have none.
	const finalBreak = (last: number) => marker === '>-' || last === lines.length - 1 ? '' : '\n'
	const value = joining(ctx, header)
	let lastContent = firstText
	let lastSpaced = false
	let emptyLines = 0
	// A line with fewer leading spaces than the content has, and more than spaces, ends the scalar.
	for (; cursor.lineIndex < lines.length; cursor.lineIndex++) {
		const line = lines[cursor.lineIndex]
		if (line.indent < margin && !empty.test(line.text)) break
		const content = line.indent < margin ? '' : line.text.slice(margin)
		if (content.length === 0) {
			emptyLines++
			continue
		}
		// YAML §8.1.3. The break between two text lines folds into a space, and each empty line between them is a
		// break. Beside a line that starts with a space or tab every break stays.
		const spaced = padding(content, 0)
		const separator = !value.started() ? '\n'.repeat(emptyLines)
			: spaced || lastSpaced ? '\n'.repeat(emptyLines + 1)
			: emptyLines === 0 ? ' ' : '\n'.repeat(emptyLines)
		value.add(separator, content, line, margin, finalBreak(cursor.lineIndex))
		lastContent = cursor.lineIndex
		lastSpaced = spaced
		emptyLines = 0
	}
	return value.scalar(finalBreak(lastContent))
}
