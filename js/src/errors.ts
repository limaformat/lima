import { nextCodePoint, skipPadding, skipSpace } from './chars.ts'
import { brandError, hasErrorBrand } from './error-brand.ts'

export type LimaDiagnosticCode =
	| 'INVALID_DOCUMENT'
	| 'INVALID_ESCAPE'
	| 'INVALID_QUOTE'
	| 'INVALID_DATE'
	| 'INVALID_NUMBER'
	| 'INVALID_REFERENCE_SYNTAX'
	| 'INVALID_REFERENCE_SHAPE'
	| 'INVALID_INDENTATION'
	| 'UNRECOGNIZED_LINE'
	| 'INVALID_FLOW_SYNTAX'
	| 'UNSUPPORTED_YAML'
	| 'DUPLICATE_KEY'
	| 'RESOURCE_LIMIT'
	| 'UNRESOLVED_REFERENCE'
	| 'INVALID_INTERPOLATION'
	| 'INVALID_PARTIAL'

export interface LimaDiagnostic {
	code: LimaDiagnosticCode
	message: string
	line?: number
	column?: number
	token?: string
	key?: string
	partial?: string
	path?: string
}

const limaErrorBrand = Symbol.for('@limaformat/lima/LimaError')

export class LimaError extends Error {
	declare readonly code: LimaDiagnosticCode
	// Own fields mask JavaScriptCore's source locations on Error.
	readonly line?: number
	readonly column?: number
	declare readonly token?: string
	declare readonly key?: string
	declare readonly partial?: string
	declare readonly path?: string

	static [Symbol.hasInstance](value: unknown): boolean {
		// Only LimaError accepts the brand across copies of this version. Subclasses check their own prototype.
		return this === LimaError && hasErrorBrand(value, limaErrorBrand) ||
			Function.prototype[Symbol.hasInstance].call(this, value)
	}

	constructor(diagnostic: LimaDiagnostic) {
		super(diagnostic.message)
		this.name = 'LimaError'
		brandError(this, limaErrorBrand)
		// Defined, not assigned: an assignment fails where Object.prototype has a field of that name that cannot be
		// written, and the error would not be made.
		for (const [field, value] of Object.entries(diagnostic))
			Object.defineProperty(this, field, { value, writable: true, enumerable: true, configurable: true })
	}
}

export type Diagnostic = LimaDiagnostic & { line: number }

/**
 * What a tool hears of a diagnostic beyond its language fields (inspect.ts): its detail, which is what its message says
 * between `Lima: ` and the line, the offset of its occurrence in its line, in UTF-16 code units, and its hint.
 * parseCore and parse pass no such listener.
 */
export interface DiagnosticEvents {
	warning(diagnostic: Diagnostic, detail: string, at: number, hint?: string): void
	error(error: LimaError, detail: string, at: number): void
	/** The error of a limit of the whole document, which stands at no place in a line (§10). */
	documentLimit(error: LimaError, detail: string): void
	/** The error of ill-formed text, which the reader refuses before it has lines: its offset is in the input. */
	illFormed(error: LimaError, detail: string, offset: number): void
}

// A listener is a field of the context's own, heard or not: one that the context lacked would be read from
// Object.prototype.
export interface Context {
	strict: boolean
	onWarning: ((diagnostic: Diagnostic) => void) | undefined
	inspection: DiagnosticEvents | undefined
}

export function quoteText(text: string): string {
	// JSON escapes quotes, backslashes, C0 controls and lone surrogates.
	return JSON.stringify(text).replace(/[\u007f-\u009f\u2028\u2029\p{Bidi_Control}]/gu,
		c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

const PREVIEW_LENGTH = 120

export function quotePreview(text: string): string {
	if (text.length <= PREVIEW_LENGTH) return quoteText(text)
	let end = 0
	for (let count = 0; count < PREVIEW_LENGTH && end < text.length; count++) end = nextCodePoint(text, end)
	return quoteText(end < text.length ? text.slice(0, end) + '…' : text)
}

export function lineMessage(line: number, detail: string, hint?: string): string {
	return `Lima: ${detail} at line ${line}${hint ? `. ${hint}` : ''}`
}

// §10. Strict mode refuses the condition. Non-strict mode warns and the caller applies the recovery. The occurrence
// stands at the offset at of its line. Only the record's own hint and key count: one that it lacks would be read from
// Object.prototype.
export function recover(ctx: Context, code: LimaDiagnosticCode, line: number, at: number, detail: string,
	extra?: { key?: string; hint?: string }) {
	const hint = extra && Object.hasOwn(extra, 'hint') ? extra.hint : undefined
	const key = extra && Object.hasOwn(extra, 'key') ? extra.key : undefined
	const message = lineMessage(line, detail, hint)
	const diagnostic: Diagnostic = key === undefined ? { code, line, message } : { code, line, message, key }
	if (ctx.strict) throw new LimaError(diagnostic)
	ctx.inspection?.warning(diagnostic, detail, at, hint)
	ctx.onWarning?.(diagnostic)
}

// §10. Both modes refuse the condition, which stands at the offset at of its line.
export function refuse(ctx: Context, code: LimaDiagnosticCode, line: number, at: number, detail: string): never {
	const error = new LimaError({ code, line, message: lineMessage(line, detail) })
	ctx.inspection?.error(error, detail, at)
	throw error
}

/** The scanner has delimited a run of whitespace, from start to end. Report its first non-padding character. */
export function checkPadding(text: string, start: number, end: number, ctx: Context, line: number) {
	const first = skipPadding(text, start, end)
	if (first < end) {
		if (skipSpace(text, first, end) !== end) throw new Error('Expected whitespace at a padding boundary')
		const cp = text.charCodeAt(first).toString(16).toUpperCase().padStart(4, '0')
		recover(ctx, 'UNSUPPORTED_YAML', line, first, `U+${cp} in structural whitespace`,
			{ hint: 'Use a space or tab for padding, or quote the text' })
	}
}
