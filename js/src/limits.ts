// §7. All maxima are inclusive.
import { LimaError, lineMessage, quotePreview, refuse, type Context } from './errors.ts'

export const DOCUMENT_BYTES = 65536
export const TOP_ENTRIES = 128
export const KEY_LENGTH = 128
export const STRING_LENGTH = 16384
export const DEPTH = 16
export const PARTIAL_COUNT = 128
export const PARTIAL_NODES = 4096
export const RESULT_NODES = 65536
export const EDGES = 8

// The limit of a key or a string names the offset of its occurrence in the line.
export function limit(quantity: string, maximum: number, line: number, source: string,
	site: { ctx: Context; at: number }): never {
	refuse(site.ctx, 'RESOURCE_LIMIT', line, site.at, `${quantity} exceeds ${maximum}: ${quotePreview(source)}`)
}

// A limit of the whole document is reported at line 1 and names no site (§10).
export function documentLimit(ctx: Context, quantity: string, maximum: number): never {
	const detail = `${quantity} exceeds ${maximum}`
	const error = new LimaError({ code: 'RESOURCE_LIMIT', line: 1, message: lineMessage(1, detail) })
	ctx.inspection?.documentLimit(error, detail)
	throw error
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
