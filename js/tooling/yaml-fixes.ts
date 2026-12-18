// Source edits for the four YAML forms that non-strict Core reads. All offsets are in the original document.
import { isDeepStrictEqual } from 'node:util'
import { parse } from '../src/api.ts'
import { LimaError, type LimaDiagnostic } from '../src/errors.ts'
import { DOCUMENT_BYTES } from '../src/limits.ts'
import { inspectCore, type CoreInspection, type InspectedDiagnostic, type InspectedKey, type InspectedScalar, type SourceSpan }
	from '../src/inspect.ts'
import { floatSpellingFinding } from './float-spelling.ts'

export interface TextEdit {
	readonly start: number
	readonly end: number
	readonly replacement: string
}

export interface YamlFix {
	readonly diagnostic: InspectedDiagnostic
	/** The text that the edits lie in. */
	readonly span: SourceSpan
	readonly edits: readonly TextEdit[]
	readonly title: string
}

/** Copy the gaps between edits verbatim, over the document or just one editor replacement range. */
export function applyEdits(text: string, edits: readonly TextEdit[], start = 0, end = text.length): string {
	const parts: string[] = []
	let copied = start
	for (const edit of edits) {
		if (edit.start < copied) throw new Error('Overlapping YAML fixes')
		parts.push(text.slice(copied, edit.start), edit.replacement)
		copied = edit.end
	}
	return parts.join('') + text.slice(copied, end)
}

export function applyFixes(text: string, fixes: readonly YamlFix[]): string {
	return applyEdits(text, fixes.flatMap(fix => fix.edits))
}

/**
 * Where an offset of a text stands once the edits are made in it, or with `back` where an offset of the edited text
 * stood before them. An offset inside a replaced span or inside its replacement is the start of the other.
 */
export function throughEdits(offset: number, edits: readonly TextEdit[], back = false): number {
	let delta = 0
	for (const edit of edits) {
		const start = back ? edit.start + delta : edit.start
		if (offset < start) break
		if (offset < (back ? start + edit.replacement.length : edit.end)) return back ? edit.start : start + delta
		delta += edit.replacement.length - (edit.end - edit.start)
	}
	return back ? offset - delta : offset + delta
}

// Follow the folded value between successive pieces of source text. The only body edits are a join before
// content and the removal of blank lines where the literal needs fewer physical breaks.
function literalEdits(text: string, scalar: InspectedScalar, value: string): TextEdit[] | undefined {
	const { spelling, span } = scalar
	// A less-indented whitespace line containing a tab can stand just outside the folded span. A literal would
	// take it into the body and warn. Spaces-only lines are already part of the folded span.
	if (/^ *\t[ \t]*(?:[\r\n]|$)/.test(text.slice(span.end.offset))) return
	const lines = spelling.split(/(\r\n|\r|\n)/)
	const first = lines.find((line, i) => i >= 2 && i % 2 === 0 && /[^ ]/.test(line))
	const start = span.start.offset
	if (first === undefined) return [{ start, end: start + 1, replacement: '|' }]
	const strip = spelling.startsWith('>-')
	const marker = value.endsWith('\n') ? '|' : '|-'
	const edits = [{ start, end: start + (strip ? 2 : 1), replacement: marker }]
	const indent = first.search(/[^ ]/)
	let offset = start + lines[0].length + lines[1].length
	let blanks: number[] = []
	let at = 0
	for (let i = 2; i < lines.length; i += 2) {
		const line = lines[i]
		const lineStart = offset
		offset += line.length + (lines[i + 1]?.length ?? 0)
		// A literal reads a line of only padding as empty and warns at a tab in it, so the read-back would refuse
		// the fix. Refuse it here, as above for the line after the span, so that it spends no verification read.
		if (/^[ \t]*$/.test(line) && line.includes('\t')) return
		const content = line.slice(indent)
		if (content === '') {
			blanks.push(lineStart)
			continue
		}
		if (content.startsWith('^^')) return
		const from = at
		while (value[at] === '\n') at++
		const breaks = at - from
		const join = from > 0 && breaks === 0
		if (join) {
			if (value[at] !== ' ') return
			at++
		}
		if (!value.startsWith(content, at)) return
		at += content.length
		// After the first piece, the preceding physical line already supplies one break.
		const blankLines = from === 0 ? breaks : Math.max(0, breaks - 1)
		if (blankLines < blanks.length) edits.push({ start: blanks[blankLines], end: lineStart, replacement: '' })
		if (join) edits.push({ start: lineStart + indent, end: lineStart + indent, replacement: '^^' })
		blanks = []
	}
	return edits
}

// A quoted value over several lines whose value has no line break stays quoted: its lines move onto the opening line
// as they are written, each joined by what folding put between them. That spelling reads alike in YAML and in Lima.
function oneLineEdit(text: string, { lines = [], span }: InspectedScalar): TextEdit {
	const pieces = lines.map((line, i) => (i === 0 ? '' : line.separator) + text.slice(line.span.start.offset, line.span.end.offset))
	const quote = text[span.start.offset]
	return { start: span.start.offset, end: span.end.offset, replacement: quote + pieces.join('') + quote }
}

// A value with a line break reads best as a literal block scalar, which stands under a mapping key (§5.3). Each line
// of the quoted value stays a line of the body, with its escapes decoded: a line that folding joined by a space
// starts with the join marker, one after an escaped line break continues the line before it, and each empty line was
// one line break. The body stands two spaces deeper than the key.
function literalBlockEdit(text: string, { lines = [], span }: InspectedScalar, key: InspectedKey): TextEdit | undefined {
	// Padding after the closing quote would become text of the last body line, and a header takes no comment.
	let end = span.end.offset
	while (text[end] === ' ' || text[end] === '\t') end++
	if (end < text.length && text[end] !== '\r' && text[end] !== '\n') return
	const body: string[] = []
	for (const [i, { separator, text: decoded }] of lines.entries()) {
		const [first, ...later] = decoded.split('\n')
		if (i === 0) body.push(first)
		else if (separator === '') body[body.length - 1] += first
		else if (separator === ' ') body.push('^^' + first)
		else body.push(...Array<string>(separator.length - 1).fill(''), first)
		body.push(...later)
	}
	// Clip keeps one final line break and strip none (§5.3 step 4), so the empty lines that end the body say nothing.
	const marker = body.at(-1) === '' ? '|' : '|-'
	while (body.at(-1) === '') body.pop()
	const lineBreak = /\r\n|\r|\n/g
	lineBreak.lastIndex = lines[0].span.end.offset
	const eol = lineBreak.exec(text)![0]
	const indent = ' '.repeat(key.span.start.column + 1)
	return { start: span.start.offset, end, replacement: [marker, ...body.map(line => line === '' ? '' : indent + line)].join(eol) }
}

// Where no literal block scalar can stand, in a sequence item or before a comment, a value with a line break goes on
// one line in double quotes. A JSON string is such a spelling (§3.1), each line break of the value as \n.
function escapedLineEdit({ lines = [], span }: InspectedScalar): TextEdit {
	const value = lines.map(line => line.separator + line.text).join('')
	return { start: span.start.offset, end: span.end.offset, replacement: JSON.stringify(value) }
}

/** The four recovery diagnostics, including occurrences for which there is no safe edit. */
export function yamlForm({ code, detail }: InspectedDiagnostic) {
	if (code === 'INVALID_DATE' && detail.startsWith('timestamp outside')) return 'date'
	if (code === 'INVALID_FLOW_SYNTAX' && detail === 'implicit mapping in flow sequence') return 'pair'
	if (code === 'UNSUPPORTED_YAML' && detail.startsWith('folded block scalar:')) return 'folded'
	if (code === 'INVALID_QUOTE' && detail.startsWith('quoted value over several lines:')) return 'quoted'
}

function candidates(text: string, inspection: CoreInspection): YamlFix[] {
	const { diagnostics, keys, scalars, value } = inspection
	if (!value || !diagnostics.some(yamlForm)) return []
	const atStart = new Map(scalars.map(s => [s.span.start.offset, s]))
	const keyAt = new Map(keys.map(k => [k.span.start.offset, k]))
	const keyOf = new Map(keys.map(k => [JSON.stringify(k.path), k]))
	const byPath = new Map(scalars.map(s => [JSON.stringify(s.path), s]))
	const ordered = diagnostics.flatMap(diagnostic => diagnostic.position === 'document' ? [] : [{ diagnostic, position: diagnostic.position }])
		.sort((a, b) => a.position.offset - b.position.offset)
	const fixes: YamlFix[] = []
	for (const [i, { diagnostic, position }] of ordered.entries()) {
		const form = yamlForm(diagnostic)
		const scalar = atStart.get(position.offset)
		// A fraction of zeros names the same instant for YAML as for Lima, which reads whole seconds. Any other
		// fraction would change the value for a YAML reader, so it keeps its warning.
		const spelling = scalar?.spelling.replace(/\.0*(?!\d)/, '')
		if (form === 'date' && scalar?.kind === 'instant' && spelling !== undefined && !spelling.includes('.')) {
			// The reader already checked the calendar and the zone. Keep the author's clock and offset.
			const replacement = spelling.slice(0, 10) + 'T' + spelling.slice(11).replace(' ', '')
				.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')
			const edits = [{ start: position.offset, end: scalar.span.end.offset, replacement }]
			fixes.push({ diagnostic, span: scalar.span, edits, title: 'Use the ISO date-time' })
		} else if (form === 'folded' && scalar?.kind === 'string') {
			const folded = scalar.path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], value)
			const edits = literalEdits(text, scalar, folded as string)
			if (edits) fixes.push({ diagnostic, span: scalar.span, edits, title: 'Use a literal block scalar' })
		} else if (form === 'quoted' && scalar?.lines) {
			// An item of a sequence has no key, and so no literal block scalar.
			const key = keyOf.get(JSON.stringify(scalar.path))
			const hasLineBreak = scalar.lines.some(line => line.separator.includes('\n') || line.text.includes('\n'))
			const literal = hasLineBreak && key ? literalBlockEdit(text, scalar, key) : undefined
			const edit = literal ?? (hasLineBreak ? escapedLineEdit(scalar) : oneLineEdit(text, scalar))
			// An editor replaces the span of a fix: the literal's ends after the padding that it removes.
			const { start, end } = scalar.span
			const span = { start, end: { line: end.line, column: end.column + edit.end - end.offset, offset: edit.end } }
			fixes.push({ diagnostic, span, edits: [edit], title: literal ? 'Use a literal block scalar' : 'Write the value on one line' })
		} else if (form === 'pair') {
			// A recovered pair has one key and a scalar at that same path. A whole-item string fallback has no key.
			const key = keyAt.get(position.offset)
			const member = key && byPath.get(JSON.stringify(key.path))
			if (!member || floatSpellingFinding(member)) continue
			const span = { start: position, end: member.span.end }
			// A second finding anywhere in this item belongs to its key or value. Include one at the key's start.
			const previous = ordered[i - 1]?.position
			const next = ordered[i + 1]?.position
			if (previous?.offset === position.offset || next && next.offset < span.end.offset) continue
			const edits = [
				{ start: position.offset, end: position.offset, replacement: '{' },
				{ start: span.end.offset, end: span.end.offset, replacement: member.spelling === '' ? ' null}' : '}' },
			]
			fixes.push({ diagnostic, span, edits, title: 'Write the item as a flow mapping' })
		}
	}
	return fixes
}

// Native numbers alone lose int versus float, and JS enumerates integer keys before other keys. The inspection
// supplies the missing kinds and the paths of the keys in source order. Native equality compares instants by time.
export function sameCoreValue(a: CoreInspection, b: CoreInspection): boolean {
	return a.value !== undefined && b.value !== undefined && isDeepStrictEqual(a.value, b.value) &&
		isDeepStrictEqual(a.keys.map(k => k.path), b.keys.map(k => k.path)) &&
		isDeepStrictEqual(a.scalars.map(s => [s.path, s.kind]), b.scalars.map(s => [s.path, s.kind]))
}

// A missing partial in non-strict mode warns and leaves its token as text. It cannot tell us how a caller's
// supplied value would interpolate a date. A hard evaluation error supplies no comparison value at all.
function referenceValue(text: string, evaluate: typeof parse) {
	let missingPartial: LimaDiagnostic | undefined
	try {
		const value = evaluate(text, { strict: false, onWarning(d) {
			if (d.code === 'UNRESOLVED_REFERENCE' && d.token?.startsWith('$(')) missingPartial ??= d
		} })
		return { value, missingPartial }
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		return { error }
	}
}

/** Shared by every fix pass for one file, or by all quick fixes in one editor request. */
export const MAX_FIX_READS = 32

export class FixVerification {
	remaining = MAX_FIX_READS
	/** Candidates still awaiting a decision against the last verified text when reads ran out. */
	unchecked = 0
	/**
	 * The first References diagnostic that withheld a fix, and the document it was read in: the text given to
	 * `yamlFixes` with `edits` made in it.
	 */
	blockedByReferences?: { diagnostic: LimaDiagnostic; document: string; edits: readonly TextEdit[]; dateOnly: boolean }

	read<T>(reader: () => T): T | undefined {
		if (!this.remaining) return
		this.remaining--
		return reader()
	}
}

interface FixOptions {
	select?: (fix: YamlFix) => boolean
	inspection?: CoreInspection
	verification?: FixVerification
	inspect?: (text: string) => CoreInspection
	evaluate?: typeof parse
}

/** Verify selected edits together. When a batch fails, try its halves in source order while reads remain. */
export function yamlFixes(text: string, { select, inspection, verification = new FixVerification(),
	inspect = inspectCore, evaluate = parse }: FixOptions = {}): YamlFix[] {
	const before = inspection ?? verification.read(() => inspect(text))
	if (!before) return []
	let proposed = candidates(text, before)
	if (select) {
		// Each action can be applied on its own, even if another selected edit would shrink the document.
		const size = Buffer.byteLength(text)
		proposed = proposed.filter(fix => select(fix) && size + fix.edits.reduce((delta, edit) =>
			delta + Buffer.byteLength(edit.replacement) - Buffer.byteLength(text.slice(edit.start, edit.end)), 0) <= DOCUMENT_BYTES)
	}
	if (!proposed.length) return []
	const hasReferences = text.includes('${') || text.includes('$(')
	const references = hasReferences ? verification.read(() => referenceValue(text, evaluate)) : undefined
	if (hasReferences && !references) {
		verification.unchecked = proposed.length
		return []
	}
	const isDate = (fix: YamlFix) => yamlForm(fix.diagnostic) === 'date'
	if (references?.error) {
		verification.blockedByReferences ??= { diagnostic: references.error, document: text, edits: [], dateOnly: proposed.every(isDate) }
		return []
	}
	const allowed = (fix: YamlFix) => !references?.missingPartial || !isDate(fix)
	if (references?.missingPartial && proposed.some(isDate)) {
		verification.blockedByReferences ??= { diagnostic: references.missingPartial, document: text, edits: [], dateOnly: true }
		proposed = proposed.filter(allowed)
	}

	const accepted: YamlFix[] = []
	// Return the inspected result on success, false for a refusal, or undefined for an unfinished read-back.
	const verify = (batch: YamlFix[]) => {
		const fixes = accepted.concat(batch)
		const edited = applyFixes(text, fixes)
		const after = verification.read(() => inspect(edited))
		if (!after) return
		if (after.diagnostics.length !== before.diagnostics.length - fixes.length || !sameCoreValue(before, after)) return false
		if (references) {
			const result = verification.read(() => referenceValue(edited, evaluate))
			if (!result) return
			if (result.error && batch.length === 1) verification.blockedByReferences ??= { diagnostic: result.error, document: edited,
				edits: fixes.flatMap(fix => fix.edits), dateOnly: isDate(batch[0]) }
			if (!result.value || Boolean(result.missingPartial) !== Boolean(references.missingPartial) ||
				!isDeepStrictEqual(references.value, result.value)) return false
		}
		return { edited, after }
	}
	let lastVerified
	let refused = 0
	const batches = proposed.length ? [proposed] : []
	while (batches.length) {
		const batch = batches.pop()!
		const result = verify(batch)
		if (result === undefined) break
		if (result) {
			accepted.push(...batch)
			lastVerified = result
			refused = 0 // Earlier refusals were checked against different text.
		} else if (batch.length > 1) {
			const middle = Math.floor(batch.length / 2)
			batches.push(batch.slice(middle), batch.slice(0, middle))
		} else {
			refused++
		}
	}
	// The CLI can expose another candidate on its next pass. Count it from the last successful read-back
	// when no read remains for that pass, including when a date edit has just made its enclosing pair eligible.
	if (!select && !verification.remaining) {
		const left = lastVerified ? candidates(lastVerified.edited, lastVerified.after).filter(allowed).length : proposed.length
		verification.unchecked = left - refused
	}
	return accepted
}
