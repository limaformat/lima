// §7. All maxima are inclusive.
import { LimaError, lineMessage, quotePreview } from './errors.ts'

export const DOCUMENT_BYTES = 65536
export const TOP_ENTRIES = 128
export const KEY_LENGTH = 128
export const STRING_LENGTH = 16384
export const DEPTH = 16
export const PARTIAL_COUNT = 128
export const PARTIAL_NODES = 4096
export const RESULT_NODES = 65536
export const EDGES = 8

export function limit(quantity: string, maximum: number, line: number, source?: string): never {
	const detail = `${quantity} exceeds ${maximum}${source === undefined ? '' : `: ${quotePreview(source)}`}`
	throw new LimaError({ code: 'RESOURCE_LIMIT', line, message: lineMessage(line, detail) })
}

export function codePointCount(text: string): number {
	let n = 0
	for (const _ of text) n++
	return n
}

// An encoded string occupies at least one unit per code point.
export function tooLong(text: string, maximum: number): boolean {
	return text.length > maximum && codePointCount(text) > maximum
}
