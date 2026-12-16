import { lookAhead, skipPadding, skipSpace } from './chars.ts'
import { blockKey, type Key } from './keys.ts'
import { LimaError, lineMessage, quoteText, type Context } from './errors.ts'
import { DOCUMENT_BYTES, TOP_ENTRIES, documentLimit } from './limits.ts'

export interface Line {
	number: number
	text: string
	indent: number
	contentStart: number
	offset: number
	topKey?: Key
}

// Capturing the separator keeps its physical width alongside each line.
const lineBreak = /(\r\n|\r|\n)/g

// §2 step 3. Count bytes without encoding a second copy of the input.
export function unicodeBytes(input: string, ctx: Context): number {
	let bytes = 0
	let offset = 0
	for (const c of input) {
		const cp = c.codePointAt(0)!
		if (cp >= 0xd800 && cp <= 0xdfff) {
			let line = 1
			for (const match of input.matchAll(lineBreak)) {
				if (match.index >= offset) break
				line++
			}
			const detail = `invalid Unicode scalar value: ${quoteText(c)}`
			const error = new LimaError({ code: 'INVALID_DOCUMENT', line, message: lineMessage(line, detail) })
			ctx.inspection?.illFormed(error, detail, offset)
			throw error
		}
		bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4
		offset += c.length
	}
	return bytes
}

export function documentBytes(input: string, ctx: Context): number {
	// Speed only: for ASCII the code-unit count equals the UTF-8 byte count.
	return /[^\x00-\x7f]/.test(input) ? unicodeBytes(input, ctx) : input.length
}

export function documentLines(input: string, ctx: Context): Line[] {
	if (documentBytes(input, ctx) > DOCUMENT_BYTES) documentLimit(ctx, 'document bytes', DOCUMENT_BYTES)
	const lines: Line[] = []
	// LF needs no captured separators because every line break has the same width.
	const hasCarriageReturn = input.includes('\r')
	const parts = hasCarriageReturn ? input.split(lineBreak) : input.split('\n')
	const stride = hasCarriageReturn ? 2 : 1
	let offset = 0, count = 0
	for (let i = 0; i < parts.length; i += stride) {
		// Structural readers trim their slices. Literal bodies need the physical text.
		const text = parts[i]
		let indent = 0
		while (lookAhead(text, indent) === ' ') indent++
		const contentStart = skipPadding(text, indent, text.length)
		// §2 step 4. Speed only: reuse the lexical key in the block reader.
		const topKey = contentStart === 0 ? blockKey(text, skipSpace(text, 0, text.length), 0) : undefined
		if (topKey?.valid && ++count > TOP_ENTRIES) documentLimit(ctx, 'top-level entries', TOP_ENTRIES)
		lines.push({ topKey, text, number: lines.length + 1, indent, offset, contentStart })
		offset += text.length + (hasCarriageReturn ? parts[i + 1]?.length ?? 0 : 1)
	}
	return lines
}
