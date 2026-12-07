export type LimaDiagnosticCode =
	| 'INVALID_DOCUMENT'
	| 'INVALID_ESCAPE'
	| 'INVALID_QUOTE'
	| 'INVALID_DATE'
	| 'INVALID_NUMBER'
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

export class LimaError extends Error {
	declare readonly code: LimaDiagnosticCode
	readonly line?: number
	readonly column?: number
	declare readonly token?: string
	declare readonly key?: string
	declare readonly partial?: string
	declare readonly path?: string

	constructor(diagnostic: LimaDiagnostic) {
		super(diagnostic.message)
		this.name = 'LimaError'
		Object.assign(this, diagnostic)
	}
}

export type Diagnostic = LimaDiagnostic & { line: number }

export interface Context {
	strict: boolean
	onWarning?: (diagnostic: Diagnostic) => void
}

export function recover(ctx: Context, code: LimaDiagnosticCode, line: number, detail: string, warn = false, key?: string) {
	const diagnostic: Diagnostic = { code, line, message: `Lima: ${detail} at line ${line}` }
	if (key !== undefined) diagnostic.key = key
	if (ctx.strict) throw new LimaError(diagnostic)
	if (warn) ctx.onWarning?.(diagnostic)
}
