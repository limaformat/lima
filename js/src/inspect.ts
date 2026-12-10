// The Core inspection: what non-strict parseCore reads, with the place of every diagnostic and of every scalar as
// data. It is a tooling interface of this package, outside the language specification: a position, a severity and a
// hint are no §10 fields, and the conformance corpus does not test them.
import { argumentError } from './api.ts'
import { readDocument } from './block.ts'
import type { Line } from './document.ts'
import { LimaError, type Diagnostic } from './errors.ts'
import { codePointCount } from './limits.ts'
import type { InspectionEvents } from './reader.ts'
import { compareSites, withColumns, type Site } from './result.ts'
import { native, type Mapping, type Scalar, type Value } from './value.ts'

/** A place in the input, as `splitFrontMatter` gives its boundaries. */
export interface SourcePosition {
	/** One-based physical line. */
	readonly line: number
	/** One-based column in Unicode code points. */
	readonly column: number
	/** Zero-based offset in UTF-16 code units from the start of the input. */
	readonly offset: number
}

export interface SourceSpan {
	readonly start: SourcePosition
	/** Exclusive end. */
	readonly end: SourcePosition
}

/** A diagnostic of non-strict `parseCore` with its language fields unchanged, and what a tool adds to them. */
export type InspectedDiagnostic = Diagnostic & {
	/** A warning that `onWarning` receives, or the error that `parseCore` throws. */
	readonly severity: 'warning' | 'error'
	/** The place of the occurrence, or `'document'` for a condition of the whole document, which has no column. */
	readonly position: SourcePosition | 'document'
	/** The hint that ends the message, where the reader gives one. */
	readonly hint?: string
}

/** A scalar of the returned value. */
export interface InspectedScalar {
	/** The keys that lead to the scalar from the root, an item of a sequence by its index. */
	readonly path: readonly string[]
	readonly kind: Scalar['kind']
	/** The text of the span as the input has it: empty for a null that no text spells. */
	readonly spelling: string
	/** From the first character of the scalar's text to the end of its last. A block scalar starts at its marker. */
	readonly span: SourceSpan
}

export interface CoreInspection<T extends Record<string, unknown> = Record<string, unknown>> {
	/** The mapping that `parseCore` returns. Absent where it throws: the last diagnostic is then its error. */
	readonly value?: T
	/** Every warning in the order of delivery, then the error, if any. */
	readonly diagnostics: readonly InspectedDiagnostic[]
	/** The scalars of the value in the order of the input. Empty without a value. */
	readonly scalars: readonly InspectedScalar[]
}

type Place = { line: Line; start: number; end: number; last: Line }

// The reader refuses ill-formed text before it splits the lines (§2 step 3), at the first lone surrogate.
function illFormed(input: string, line: number): SourcePosition {
	const offset = input.search(/\p{Surrogate}/u)
	const start = Math.max(input.lastIndexOf('\n', offset), input.lastIndexOf('\r', offset)) + 1
	return { line, column: codePointCount(input.slice(start, offset)) + 1, offset }
}

/**
 * Read a document as `parseCore(input, { strict: false })` does, and return its value, its diagnostics and the
 * scalars of the value with their places. It stops at the first error, where `parseCore` throws.
 */
export function inspectCore<T extends Record<string, unknown> = Record<string, unknown>>(input: string): CoreInspection<T> {
	if (typeof input !== 'string') throw argumentError('input must be a string')
	const diagnostics: InspectedDiagnostic[] = []
	const places = new Map<Scalar, Place>()
	const sites: (Site & { position: { column: number } })[] = []
	let lines: Line[] = []
	let failure: { error: LimaError; at: number } | undefined

	// A column counts code points (§1). It is filled in with all the others once the reading ends, so that each line
	// is counted once.
	function position(line: Line, physical: number): SourcePosition {
		const pending = { line: line.number, column: 0, offset: line.offset + physical }
		sites.push({ line, physical, position: pending })
		return pending
	}
	function report(severity: InspectedDiagnostic['severity'], diagnostic: Diagnostic,
		place: InspectedDiagnostic['position'], hint?: string) {
		diagnostics.push({ ...diagnostic, severity, position: place, ...(hint === undefined ? {} : { hint }) })
	}
	const inspection: InspectionEvents = {
		lines(split) { lines = split },
		warning(diagnostic, at, hint) { report('warning', diagnostic, position(lines[diagnostic.line - 1], at), hint) },
		error(error, at) { failure = { error, at } },
		scalar(scalar, line, start, end, last = line) { places.set(scalar, { line, start, end, last }) },
	}

	let root: Mapping | undefined
	try {
		root = readDocument(input, { nextId: 0, references: false, strict: false, inspection }).root
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		// An error that non-strict Core throws carries its code, its line and its message, and no other field (§10).
		const diagnostic: Diagnostic = { code: error.code, line: error.line!, message: error.message }
		if (failure?.error === error) report('error', diagnostic, position(lines[diagnostic.line - 1], failure.at))
		else if (error.code === 'INVALID_DOCUMENT') report('error', diagnostic, illFormed(input, diagnostic.line))
		// Any other error that names no place is a limit of the whole document (§10).
		else if (error.code !== 'RESOURCE_LIMIT') throw new Error('Expected the place of a Core error', { cause: error })
		else report('error', diagnostic, 'document')
	}

	const scalars: InspectedScalar[] = []
	function collect(value: Value, path: string[]) {
		if (value.kind === 'mapping') for (const key in value.entries) collect(value.entries[key], [...path, key])
		else if (value.kind === 'array') value.items.forEach((item, index) => collect(item, [...path, String(index)]))
		else {
			const place = places.get(value)
			if (!place) throw new Error('Expected the place of every scalar')
			const span = { start: position(place.line, place.start), end: position(place.last, place.end) }
			scalars.push({ path, kind: value.kind, spelling: input.slice(span.start.offset, span.end.offset), span })
		}
	}
	if (root) collect(root, [])
	for (const [site, column] of withColumns(sites.sort(compareSites))) site.position.column = column
	scalars.sort((a, b) => a.span.start.offset - b.span.start.offset)
	return root ? { value: native(root) as T, diagnostics, scalars } : { diagnostics, scalars }
}
