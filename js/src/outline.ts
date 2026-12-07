import { parse } from './api.ts'
import { readDocument } from './block.ts'
import type { Line } from './document.ts'
import { LimaError, type LimaDiagnostic } from './errors.ts'
import { separator } from './keys.ts'
import type { EditorEvents } from './reader.ts'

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

export interface LimaOutline {
	readonly offsetUnit: 'utf16-code-unit'
	readonly keys: readonly LimaOutlineKey[]
	readonly comments: readonly LimaSpan[]
	readonly diagnostics: readonly LimaDiagnostic[]
}

export function outline(input: string): LimaOutline {
	const diagnostics: LimaDiagnostic[] = []
	const keys: LimaOutlineKey[] = []
	const comments: LimaSpan[] = []
	const result: LimaOutline = { offsetUnit: 'utf16-code-unit', keys, comments, diagnostics }
	const seen = new Set<string>()
	function report(d: LimaDiagnostic) {
		const identity = JSON.stringify([d.code, d.line, d.key])
		if (!seen.has(identity)) {
			seen.add(identity)
			diagnostics.push(d)
		}
	}
	try { parse(input) }
	catch (error) {
		if (!(error instanceof LimaError)) throw error
		report({ ...error, message: error.message })
		if (error.code === 'RESOURCE_LIMIT' || error.code === 'INVALID_DOCUMENT') return result
	}

	// Keep editor spans relative to the BOM-free buffer, while the reader
	// still sees the BOM when recognising keys and reporting diagnostics.
	const origin = input.startsWith('\uFEFF') ? 1 : 0
	function point(line: Line, units: number): LimaPoint {
		const start = line.offset
		return { line: line.number, column: units + 1 - (line.number === 1 ? origin : 0), offset: start + units - origin }
	}
	const editor: EditorEvents = {
		path: [],
		mark: () => keys.length,
		rewind: mark => { keys.length = mark },
		key(line, key, name) {
			const start = point(line, key.colon)
			const units = separator(line.raw, key.colon) ? 2 : 1
			keys.push({ key: name, path: [...editor.path, name],
				span: { start: point(line, key.start), end: point(line, key.end) },
				separator: { start, end: { ...start, column: start.column + units, offset: start.offset + units } } })
		},
		comment(line, start) {
			const width = line.raw.length
			comments.push({ start: point(line, start),
				end: { line: line.number, column: width + 1 - (line.number === 1 ? origin : 0), offset: line.offset + width - origin } })
		},
	}
	try { readDocument(input, { nextId: 0, strict: false, onWarning: report, references: false, editor }) }
	catch (error) {
		if (!(error instanceof LimaError)) throw error
		report({ ...error, message: error.message })
		comments.length = keys.length = 0
	}
	return result
}
