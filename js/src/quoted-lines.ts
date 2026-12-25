import type { Cursor } from './block-scalar.ts'
import { skipPadding, trimPadding } from './chars.ts'
import type { Line } from './document.ts'
import { quotePreview, recover } from './errors.ts'
import { quote, quoteEnd } from './keys.ts'
import { limit, STRING_LENGTH, tooLong } from './limits.ts'
import type { Token } from './tokens.ts'
import { quotedText, type QuotedLine, type Reader } from './reader.ts'
import type { Scalar } from './value.ts'

// §5.5. On recovery, a quoted value of a block entry or item that its line leaves open is the scalar YAML 1.2.2 reads
// over the following lines. Its extent and its folding are YAML's (§7.3.1, §7.3.2 and §6.5), and §3.1 finds the
// closing quote and decodes the text of each line. The quote stands at the offset start of the line opening, in a
// collection whose members stand at the offset p, and the cursor is at the line after it. Returns undefined where no
// such value begins or YAML rejects the scalar: nothing is consumed or reported then, and the caller reads the line
// alone.
export function quotedLines(cursor: Cursor, p: number, opening: Line, start: number, ctx: Reader): Scalar | undefined {
	const delimiter = opening.text[start]
	if (ctx.strict || !quote(delimiter)) return
	let close = quoteEnd(opening.text, start, opening.text.length)
	if (close < opening.text.length) return
	const { lines } = cursor
	// The source of each line's text, which starts after the offset before, and what joins it to the text so far.
	const pieces: { line: Line; before: number; end: number; separator: string }[] = []
	let line = opening
	let next = cursor.lineIndex
	let before = start
	let separator = ''
	for (; close === line.text.length; close = quoteEnd(line.text, before, line.text.length, delimiter)) {
		const text = line.text
		// YAML §6.5 drops the padding before a line break. A backslash in double quotes takes the character after it
		// (§3.1): padding it takes stays, and a line break it takes is no content (YAML §7.3.1).
		let end = trimPadding(text, before + 1, text.length)
		let backslashes = 0
		while (delimiter === '"' && end - backslashes > before + 1 && text[end - backslashes - 1] === '\\') backslashes++
		const escapedBreak = backslashes % 2 === 1 && end === text.length
		if (escapedBreak) end--
		else if (backslashes % 2 === 1) end++
		// A later line has a character of text before its next break (YAML production 115). One that holds only the
		// backslash of an escaped break has none.
		if (line.number > opening.number && end === before + 1) return
		pieces.push({ line, before, end, separator })
		// An empty line is a line break of the value. YAML's has the spaces of a text line, or nothing but spaces.
		let emptyLines = 0
		for (; next < lines.length && lines[next].contentStart === lines[next].text.length; next++, emptyLines++)
			if (lines[next].indent <= p && lines[next].indent < lines[next].text.length) return
		// The input ends inside the quotes, or a line of text has no more leading spaces than the collection's members.
		if (next === lines.length || lines[next].indent <= p) return
		line = lines[next++]
		before = line.contentStart - 1
		separator = emptyLines > 0 ? '\n'.repeat(emptyLines) : escapedBreak ? '' : ' '
	}
	// After the closing quote its line holds padding and a comment at most (§4.1 step 3).
	const after = skipPadding(line.text, close + 1, line.text.length)
	if (after < line.text.length && (line.text[after] !== '#' || after === close + 1)) return
	pieces.push({ line, before, end: close, separator })
	recover(ctx, 'INVALID_QUOTE', opening.number, start, `quoted value over several lines: ${quotePreview(opening.text.slice(start).trim())}`,
		{ hint: 'Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes', form: 'quoted' })
	const tokens: Token[] = []
	let offset = 0
	const read: QuotedLine[] = pieces.map(({ line, before, end, separator }) => {
		offset += separator.length
		const text = quotedText(ctx, line, before, end, delimiter, tokens, offset)
		offset += text.length
		return { line, start: before + 1, end, separator, text }
	})
	const value = read.map(piece => piece.separator + piece.text).join('')
	if (tooLong(value, STRING_LENGTH))
		limit('string length', STRING_LENGTH, opening.number, opening.text.slice(start), { ctx, at: start })
	cursor.lineIndex = next
	if (after < line.text.length) ctx.editor?.comment(line, after)
	ctx.editor?.tokens.push(...tokens)
	const scalar: Scalar = { id: ctx.nextId++, kind: 'string', value, tokens, quoted: true }
	ctx.inspection?.quotedLines(scalar, opening, start, line, close + 1, read)
	return scalar
}
