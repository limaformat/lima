import { lookAhead, skipSpace } from './chars.ts'
import { blockKey, type Key } from './keys.ts'
import { LimaError, lineMessage, quoteText } from './errors.ts'
import { DOCUMENT_BYTES, TOP_ENTRIES, limit } from './limits.ts'

export interface Line {
	number: number
	text: string
	indent: number
	contentStart: number
	offset: number
	raw: string
	topKey?: Key
}

// Capturing the separator keeps its physical width alongside each line.
const lineBreak = /(\r\n|\r|\n)/g

// §2 step 3. Count bytes without encoding a second copy of the input.
export function unicodeBytes(input: string): number {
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
			throw new LimaError({ code: 'INVALID_DOCUMENT', line,
				message: lineMessage(line, `invalid Unicode scalar value: ${quoteText(c)}`) })
		}
		bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4
		offset += c.length
	}
	return bytes
}

export function documentBytes(input: string): number {
	// Speed only: for ASCII the code-unit count equals the UTF-8 byte count.
	return /[^\x00-\x7f]/.test(input) ? unicodeBytes(input) : input.length
}

export function documentLines(input: string): Line[] {
	if (documentBytes(input) > DOCUMENT_BYTES) limit('document bytes', DOCUMENT_BYTES, 1)
	const lines: Line[] = []
	const parts = input.split(lineBreak)
	let offset = 0, count = 0
	for (let i = 0; i < parts.length; i += 2) {
		const raw = parts[i]
		let end = raw.length
		while (end > 0 && raw[end - 1] === ' ') end--
		const text = raw.slice(0, end)
		let indent = 0
		while (lookAhead(text, indent) === ' ') indent++
		const contentStart = skipSpace(text, indent, end)
		// §2 step 4. Speed only: reuse the lexical key in the block reader.
		const topKey = contentStart === 0 ? blockKey(text, 0) : undefined
		if (topKey?.valid && ++count > TOP_ENTRIES) limit('top-level entries', TOP_ENTRIES, 1)
		lines.push({ topKey, text, number: lines.length + 1, indent, raw, offset, contentStart })
		if (i + 1 < parts.length) offset += raw.length + parts[i + 1].length
	}
	return lines
}
