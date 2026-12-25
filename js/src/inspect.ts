// The Core inspection: what non-strict parseCore reads, with the place of every diagnostic, key and scalar as data.
// It is a tooling interface of this package, outside the language specification: a position, a severity and a hint
// are no §10 fields, and the conformance corpus does not test them.
import { argumentError } from './api.ts'
import { readDocument } from './block.ts'
import type { Line } from './document.ts'
import { LimaError, type Diagnostic, type YamlForm } from './errors.ts'
import { codePointCount } from './limits.ts'
import { reader, type InspectionEvents, type QuotedLine } from './reader.ts'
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
	/** What the message says between `Lima: ` and ` at line`: the condition without its line and without its hint. */
	readonly detail: string
	/** The hint that ends the message, where the reader gives one. */
	readonly hint?: string
}

/** The key of a mapping member of the returned value. */
export interface InspectedKey {
	/** The keys that lead to the member from the root, its own last, an item of a sequence by its index. */
	readonly path: readonly string[]
	/** The key as the input has it, a quoted key with its quotes. */
	readonly span: SourceSpan
}

/** One line of a quoted value that stands over several lines. */
export interface InspectedQuotedLine {
	/** The text of the value on this line: without the quotes, and without the padding that folding drops. */
	readonly span: SourceSpan
	/** What joins the text to that of the line before in the value: a space, line breaks or nothing. */
	readonly separator: string
	/** The text of the span as the value has it, its escapes decoded. */
	readonly text: string
}

/** A scalar of the returned value. */
export interface InspectedScalar {
	/** The keys that lead to the scalar from the root, an item of a sequence by its index. */
	readonly path: readonly string[]
	readonly kind: Scalar['kind']
	/** The text of the span as the input has it: empty for a null that no text spells. */
	readonly spelling: string
	/**
	 * From the first character of the scalar's text to the end of its last. A block scalar runs from its marker to
	 * the end of its body: to the start of the first line after it, or to the end of the input. A quoted value over
	 * several lines runs from its opening quote to its closing one.
	 */
	readonly span: SourceSpan
	/** Of a quoted value over several lines, each line that holds the opening quote, text or the closing quote. */
	readonly lines?: readonly InspectedQuotedLine[]
}

export interface CoreInspection<T extends Record<string, unknown> = Record<string, unknown>> {
	/** The mapping that `parseCore` returns. Absent where it throws: the last diagnostic is then its error. */
	readonly value?: T
	/** Every warning in the order of delivery, then the error, if any. */
	readonly diagnostics: readonly InspectedDiagnostic[]
	/** The key of every mapping member of the value in the order of the input. Empty without a value. */
	readonly keys: readonly InspectedKey[]
	/** The scalars of the value in the order of the input. Empty without a value. */
	readonly scalars: readonly InspectedScalar[]
}

/**
 * A diagnostic with the form of YAML that the reader named with it: of a recovery that a tool of this repository
 * repairs, or of the error that strict mode has in its place. It is no part of the package's interface.
 */
export type FormedDiagnostic = InspectedDiagnostic & { readonly form: YamlForm | undefined }

/** The inspection with the form of each diagnostic. It is no part of the package's interface. */
export interface FormedInspection extends CoreInspection {
	readonly diagnostics: readonly FormedDiagnostic[]
}

// A place runs from the offset start of its line to the offset end of the line last.
type Place = { line: Line; start: number; last: Line; end: number }

/**
 * Read a document as `parseCore(input, { strict: false })` does, and return its value, its diagnostics and the keys
 * and scalars of the value with their places. It stops at the first error, where `parseCore` throws.
 */
export function inspectCore<T extends Record<string, unknown> = Record<string, unknown>>(input: string): CoreInspection<T> {
	return inspect(input, false, diagnostic => diagnostic)
}

/**
 * What `inspectCore` returns, each diagnostic with its form: a tool that repairs a form asks the reader which it is.
 * It is no part of the package's interface.
 */
export function inspectForms(input: string): FormedInspection {
	return inspect(input, false, withForm)
}

/**
 * The error at which strict `parseCore` stops, with its place and its form, or nothing where it returns. A tool that
 * shows this one error finds the recovery of that form at that place in the inspection of the same text. It is no
 * part of the package's interface.
 */
export function strictCoreError(input: string): FormedDiagnostic | undefined {
	return inspect(input, true, withForm).diagnostics[0]
}

const withForm = (diagnostic: InspectedDiagnostic, form: YamlForm | undefined): FormedDiagnostic => ({ ...diagnostic, form })

// `finish` makes of a diagnostic what the caller returns: for a tool the diagnostic with its form, and for the package
// the diagnostic itself, which is built without a form and is not copied.
function inspect<T extends Record<string, unknown>, D extends InspectedDiagnostic>(input: string, strict: boolean,
	finish: (diagnostic: InspectedDiagnostic, form: YamlForm | undefined) => D): CoreInspection<T> & { readonly diagnostics: readonly D[] } {
	if (typeof input !== 'string') throw argumentError('input must be a string')
	const diagnostics: D[] = []
	// The place of a scalar, and the place of a member's key by the value of the member. A value that a later
	// duplicate replaces is no longer in the tree, and its places with it.
	const scalarPlaces = new Map<Scalar, Place>()
	const quotedLines = new Map<Scalar, QuotedLine[]>()
	const keyPlaces = new Map<Value, Place>()
	const sites: (Site & { position: { column: number } })[] = []
	let lines: Line[] = []
	let failure: { error: LimaError; detail: string; position: InspectedDiagnostic['position']; form: YamlForm | undefined } | undefined

	// A column counts code points (§1). It is filled in with all the others once the reading ends, so that each line
	// is counted once.
	function position(line: Line, physical: number): SourcePosition {
		const pending = { line: line.number, column: 0, offset: line.offset + physical }
		sites.push({ line, physical, position: pending })
		return pending
	}
	function report(severity: InspectedDiagnostic['severity'], diagnostic: Diagnostic, detail: string,
		place: InspectedDiagnostic['position'], hint?: string, form?: YamlForm) {
		diagnostics.push(finish({ ...diagnostic, severity, position: place, detail, ...(hint === undefined ? {} : { hint }) }, form))
	}
	const inspection: InspectionEvents = {
		lines(split) { lines = split },
		warning(diagnostic, detail, at, hint, form) {
			report('warning', diagnostic, detail, position(lines[diagnostic.line - 1], at), hint, form)
		},
		error(error, detail, at, form) { failure = { error, detail, position: position(lines[error.line! - 1], at), form } },
		documentLimit(error, detail) { failure = { error, detail, position: 'document', form: undefined } },
		// The reader refuses ill-formed text before it splits the lines (§2 step 3). The line of the offset starts after
		// the last line break before it.
		illFormed(error, detail, offset) {
			const start = Math.max(input.lastIndexOf('\n', offset), input.lastIndexOf('\r', offset)) + 1
			const column = codePointCount(input.slice(start, offset)) + 1
			failure = { error, detail, position: { line: error.line!, column, offset }, form: undefined }
		},
		scalar(scalar, line, start, end) { scalarPlaces.set(scalar, { line, start, last: line, end }) },
		// The body ends at the start of the line that follows it, or at the end of the input, where the last line ends.
		blockScalar(scalar, line, start, next) {
			const after = lines.at(next)
			const last = after ?? lines[lines.length - 1]
			scalarPlaces.set(scalar, { line, start, last, end: after ? 0 : last.text.length })
		},
		quotedLines(scalar, line, start, last, end, read) {
			scalarPlaces.set(scalar, { line, start, last, end })
			quotedLines.set(scalar, read)
		},
		member(value, line, key) { keyPlaces.set(value, { line, start: key.start, last: line, end: key.end }) },
	}

	let root: Mapping | undefined
	try {
		root = readDocument(input, reader({ strict, references: false, inspection })).root
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		// An error that non-strict Core throws carries its code, its line and its message, and no other field (§10).
		// What strict Core adds to one of its own, the key of a duplicate, is not reported.
		const diagnostic: Diagnostic = { code: error.code, line: error.line!, message: error.message }
		if (failure?.error !== error) throw new Error('Expected the detail and the place of a Core error', { cause: error })
		report('error', diagnostic, failure.detail, failure.position, undefined, failure.form)
	}

	const keys: InspectedKey[] = []
	const scalars: InspectedScalar[] = []
	function spanOf(place: Place | undefined): SourceSpan {
		if (!place) throw new Error('Expected the place of every key and of every scalar')
		return { start: position(place.line, place.start), end: position(place.last, place.end) }
	}
	function collect(value: Value, path: string[]) {
		if (value.kind === 'mapping') {
			for (const name in value.entries) {
				const member = value.entries[name]
				keys.push({ path: [...path, name], span: spanOf(keyPlaces.get(member)) })
				collect(member, [...path, name])
			}
		} else if (value.kind === 'array') value.items.forEach((item, index) => collect(item, [...path, String(index)]))
		else {
			const span = spanOf(scalarPlaces.get(value))
			const lines = quotedLines.get(value)?.map(({ line, start, end, separator, text }) =>
				({ span: spanOf({ line, start, last: line, end }), separator, text }))
			scalars.push({ path, kind: value.kind, spelling: input.slice(span.start.offset, span.end.offset), span,
				...(lines ? { lines } : {}) })
		}
	}
	if (root) collect(root, [])
	for (const [site, column] of withColumns(sites.sort(compareSites))) site.position.column = column
	// A mapping's members need not iterate in the order of the input: a numeric key comes first.
	const inOrder = (a: { span: SourceSpan }, b: { span: SourceSpan }) => a.span.start.offset - b.span.start.offset
	keys.sort(inOrder)
	scalars.sort(inOrder)
	return root ? { value: native(root) as T, diagnostics, keys, scalars } : { diagnostics, keys, scalars }
}
