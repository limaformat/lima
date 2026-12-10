import { parse } from './api.ts'
import { readDocument } from './block.ts'
import type { Line } from './document.ts'
import { LimaError, type LimaDiagnostic } from './errors.ts'
import { referenceTargets } from './evaluate.ts'
import type { Token } from './tokens.ts'
import type { Mapping, Value } from './value.ts'
import { separator } from './keys.ts'
import { reader, type EditorEvents } from './reader.ts'

export interface LimaPoint {
	/** One-based source line. */
	readonly line: number
	/** One-based column in UTF-16 code units. */
	readonly column: number
	/** UTF-16 code units from the start of the BOM-free input. */
	readonly offset: number
}

export interface LimaSpan {
	readonly start: LimaPoint
	/** Exclusive end. */
	readonly end: LimaPoint
}

export interface LimaOutlineKey {
	readonly key: string
	readonly path: readonly string[]
	readonly span: LimaSpan
	readonly separator: LimaSpan
}

export interface LimaOutlineReference {
	readonly kind: 'document' | 'partial' | 'escape'
	readonly token: string
	readonly span: LimaSpan
	/** The selected source key and its value kind, when resolution can be verified. */
	readonly target?: { readonly key: LimaOutlineKey; readonly kind: Value['kind'] } | 'needs-partials'
}

export interface LimaOutline {
	readonly offsetUnit: 'utf16-code-unit'
	readonly keys: readonly LimaOutlineKey[]
	readonly references: readonly LimaOutlineReference[]
	readonly comments: readonly LimaSpan[]
	readonly diagnostics: readonly LimaDiagnostic[]
}

export function outline(input: string): LimaOutline {
	const diagnostics: LimaDiagnostic[] = []
	const keys: LimaOutlineKey[] = []
	const comments: LimaSpan[] = []
	const tokens: Token[] = []
	const references: LimaOutlineReference[] = []
	const definitions = new Map<Value, LimaOutlineKey>()
	const result: LimaOutline = { offsetUnit: 'utf16-code-unit', keys, comments, references, diagnostics }
	const seen = new Set<string>()
	function report(d: LimaDiagnostic) {
		const identity = JSON.stringify([d.code, d.line, d.column, d.key])
		if (!seen.has(identity)) {
			seen.add(identity)
			diagnostics.push(d)
		}
	}
	try { parse(input) }
	catch (error) {
		if (!(error instanceof LimaError)) throw error
		report({ ...error, message: error.message })
		if (error.code === 'INVALID_DOCUMENT' || error.code === 'RESOURCE_LIMIT' && !error.token) return result
	}

	// Keep editor spans relative to the BOM-free buffer, while the reader
	// still sees the BOM when recognising keys and reporting diagnostics.
	const origin = input.startsWith('\uFEFF') ? 1 : 0
	// A position inside the byte order mark, which the editor's buffer lacks, is the buffer's start.
	function point(line: Line, at: number): LimaPoint {
		const lead = line.number === 1 ? origin : 0
		const units = Math.max(at, lead)
		return { line: line.number, column: units + 1 - lead, offset: line.offset + units - origin }
	}
	const editor: EditorEvents = {
		path: [],
		incomplete: false,
		tokens,
		mark: () => [keys.length, tokens.length],
		rewind: ([keyCount, tokenCount]) => { keys.length = keyCount; tokens.length = tokenCount },
		key(line, key, name) {
			const start = point(line, key.colon)
			const units = separator(line.text, key.colon) ? 2 : 1
			const entry = { key: name, path: [...editor.path, name],
				span: { start: point(line, key.start), end: point(line, key.end) },
				separator: { start, end: { ...start, column: start.column + units, offset: start.offset + units } } }
			keys.push(entry)
			return value => { definitions.set(value, entry) }
		},
		comment(line, start) {
			comments.push({ start: point(line, start), end: point(line, line.text.length) })
		},
	}
	const ctx = reader({ strict: false, references: true, onWarning: report, editor })
	let root: Mapping
	try { root = readDocument(input, ctx).root }
	catch (error) {
		if (!(error instanceof LimaError)) throw error
		report({ ...error, message: error.message })
		comments.length = keys.length = 0
		return result
	}
	if (!tokens.length) return result

	// An unreadable collection or an expansion limit leaves the physical
	// tokens available for hover, without claiming their targets resolve.
	let targets
	if (!editor.incomplete) {
		try { targets = referenceTargets(root, ctx, tokens) }
		catch (error) {
			if (!(error instanceof LimaError)) throw error
			report({ ...error, message: error.message })
			comments.length = keys.length = 0
		}
	}
	for (const { kind, token, line, physical } of tokens) {
		if (kind === 'invalid') continue
		const value = targets?.get(token)
		const target = value && (value === 'needs-partials' ? value : { key: definitions.get(value)!, kind: value.kind })
		references.push({
			kind, token, target,
			span: { start: point(line, physical), end: point(line, physical + token.length) },
		})
	}
	return result
}
