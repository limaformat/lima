// Source edits for the six YAML forms that non-strict Core reads. The reader names the form of each diagnostic
// (`YamlForm`, errors.ts), an occurrence without a safe edit included. All offsets are in the original document.
import { isDeepStrictEqual } from 'node:util'
import type { LimaDiagnostic } from '../src/errors.ts'
import { YAML_IMPLICIT_KEY } from '../src/keys.ts'
import { literalBody, quoteString } from '../src/writer.ts'
import { inspectForms, type CoreInspection, type FormedDiagnostic, type FormedInspection, type InspectedDiagnostic,
	type InspectedScalar } from '../src/inspect.ts'
import { floatSpellingFinding } from './float-spelling.ts'
import { readReferences, type ReferencesReading } from './references-reading.ts'
import { applyEdits, mergeEdits, offsetsThroughEdits, type TextEdit } from './text-edits.ts'

/** What one diagnostic proposes: the edits that end it and keep everything else, key and value of a pair included. */
export interface YamlFix {
	readonly diagnostic: FormedDiagnostic
	/** In the order of the text, none inside another. */
	readonly edits: readonly TextEdit[]
	readonly title: string
}

export const FRONT_MATTER_READERS = ['yaml', 'lima'] as const
export type FrontMatterReader = typeof FRONT_MATTER_READERS[number]
export const DEFAULT_FRONT_MATTER_READER: FrontMatterReader = 'yaml'

/** An offset with four digits at the end of a date-time spelling. */
export const compactDateOffset = /([+-]\d\d)(\d\d)$/
const joinMarker = '^^'

/** Whether a candidate can keep the value for the reader, before the usual read-back. */
export function fixKeepsValue(fix: YamlFix, text: string, reader: FrontMatterReader): boolean {
	if (reader === 'lima') return true
	if (fix.diagnostic.form === 'folded') return !fix.edits.some(edit => edit.replacement === joinMarker)
	if (fix.diagnostic.form === 'date') {
		const [edit] = fix.edits
		return !compactDateOffset.test(text.slice(edit.start, edit.end))
	}
	return true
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
		if (content.startsWith(joinMarker)) return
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
		if (join) edits.push({ start: lineStart + indent, end: lineStart + indent, replacement: joinMarker })
		blanks = []
	}
	return edits
}

/**
 * The two writers of a quoted value over several lines. A test puts another in the place of one: a faulty one, to
 * see that its text is refused, or a counting one, to see what is built.
 */
export const quotedWriters = {
	// Keep the author's quotes and escapes: the text of each line stays as it is, from the opening quote on the first
	// to the closing quote on the last, and only what stands between two of them is replaced. In double quotes a
	// folded line break can be written as \n.
	oneLine({ lines = [] }: InspectedScalar): TextEdit[] {
		return lines.slice(1).map((line, before) => ({ start: lines[before].span.end.offset, end: line.span.start.offset,
			replacement: line.separator.replaceAll('\n', '\\n') }))
	},
	// The header of a literal block and its body, each line with the indentation of the block.
	block(header: string, lines: readonly string[], indent: string, eol: string): string {
		return [header, ...lines.map(line => line && indent + line)].join(eol)
	},
}

// A keyed block header can keep final padding but cannot take a trailing comment. Every line of the body takes the
// indentation of its key, so a short value with many line breaks under a deep key makes a body many times its length.
// The length is added up before the body is built, in bytes of UTF-8, and a block that adds more of them than its
// quote has is not built: the value then has its one-line spelling alone. The quote is measured from its opening mark
// to its closing one, whatever padding follows it. So the blocks of a trial together add less than the document has,
// and the read-back refuses a trial that they take past the byte limit.
function quotedBlock(text: string, scalar: InspectedScalar, diagnostic: FormedDiagnostic,
	value: string, keyColumn: number, write: typeof quotedWriters.block): YamlFix | undefined {
	const body = literalBody(value)
	if (!body) return
	const suffix = /[ \t]*(?=[\r\n]|$)/y
	suffix.lastIndex = scalar.span.end.offset
	const padding = suffix.exec(text)?.[0]
	if (padding === undefined) return
	const indent = ' '.repeat(keyColumn + 1)
	const eol = scalar.spelling.match(/\r\n|\r|\n/)![0]
	const quote = Buffer.byteLength(scalar.spelling)
	let added = body.header.length - quote
	for (const line of body.lines) added += eol.length + (line ? indent.length + Buffer.byteLength(line) : 0)
	if (added > quote) return
	const replacement = write(body.header + padding, body.lines, indent, eol)
	return { diagnostic, title: 'Use a literal block scalar', edits: [{ start: scalar.span.start.offset, end: suffix.lastIndex, replacement }] }
}

// The spellings for one diagnostic, in the order the verifier should try them.
type Candidate = readonly YamlFix[]

function quotedFixes(text: string, scalar: InspectedScalar, diagnostic: FormedDiagnostic, keyColumn: number | undefined,
	writers: typeof quotedWriters): Candidate {
	const { span, lines = [] } = scalar
	const value = lines.map(line => line.separator + line.text).join('')
	// Keep the author's escape spellings. Only single quotes need rewriting to express a line break as \n.
	const keepSource = scalar.spelling.startsWith('"') || !value.includes('\n')
	const edits = keepSource ? writers.oneLine(scalar)
		: [{ start: span.start.offset, end: span.end.offset, replacement: quoteString(value) }]
	const oneLine = { diagnostic, edits, title: 'Write the value on one line' }
	const block = keyColumn === undefined ? undefined : quotedBlock(text, scalar, diagnostic, value, keyColumn, writers.block)
	return block ? [block, oneLine] : [oneLine]
}

// Lima's spelling of the value that the reader gave a spelling of YAML (§6 step 6). A number keeps its digits, so
// that every YAML reader still reads the type and the zero it read: it loses a plus sign, gains a zero after a
// point at its end, and is written in decimal where it was hexadecimal. A spelling that stayed a string has none.
function limaSpelling({ kind, spelling }: InspectedScalar, value: unknown): string | undefined {
	if (kind === 'null' || kind === 'bool') return String(value)
	if (kind === 'int' && spelling.startsWith('0x')) return String(value)
	if (kind === 'int' || kind === 'float') return spelling.replace(/^\+/, '').replace(/\.$/, '.0')
}

// What each diagnostic of a form proposes, in the order of delivery: one step for each diagnostic, with every key and
// scalar found by its place or its path. No candidate looks at another: a pair proposes its braces whatever its key
// and its value propose, and the merge of a trial puts the edits of all three in the order of the text. The first key
// of a sequence item proposes nothing: YAML reads a mapping there, where the author of a sentence with a colon meant
// a string, and the author decides.
function candidates(text: string, inspection: FormedInspection, writers: typeof quotedWriters): Candidate[] {
	const { diagnostics, keys, scalars, value } = inspection
	if (!value || !diagnostics.some(diagnostic => diagnostic.form)) return []
	const atStart = new Map(scalars.map(s => [s.span.start.offset, s]))
	const memberKeys = new Map(keys.map(k => [JSON.stringify(k.path), k]))
	const keyAt = new Map(keys.map(k => [k.span.start.offset, k]))
	const byPath = new Map(scalars.map(s => [JSON.stringify(s.path), s]))
	const fixes: Candidate[] = []
	for (const diagnostic of diagnostics) {
		const { position, form } = diagnostic
		if (position === 'document') continue
		const scalar = atStart.get(position.offset)
		const key = keyAt.get(position.offset)
		// A fraction of zeros names the same instant for YAML as for Lima, which reads whole seconds. Any other
		// fraction would change the value for a YAML reader, so it keeps its warning.
		const spelling = scalar?.spelling.replace(/\.0*(?!\d)/, '')
		if (form === 'date' && scalar?.kind === 'instant' && spelling !== undefined && !spelling.includes('.')) {
			// The reader already checked the calendar and the zone. Keep the author's clock and offset.
			const replacement = spelling.slice(0, 10) + 'T' + spelling.slice(11).replace(' ', '')
				.replace(compactDateOffset, '$1:$2')
			const edits = [{ start: position.offset, end: scalar.span.end.offset, replacement }]
			fixes.push([{ diagnostic, edits, title: 'Use the ISO date-time' }])
		} else if (form === 'folded' && scalar?.kind === 'string') {
			const folded = scalar.path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], value)
			const edits = literalEdits(text, scalar, folded as string)
			if (edits) fixes.push([{ diagnostic, edits, title: 'Use a literal block scalar' }])
		} else if (form === 'quoted' && scalar?.lines) {
			fixes.push(quotedFixes(text, scalar, diagnostic, memberKeys.get(JSON.stringify(scalar.path))?.span.start.column, writers))
		} else if (form === 'scalar' && scalar && !floatSpellingFinding(scalar)) {
			// A float whose digits the number does not keep has the warning of that rule, and its author decides there.
			const read = scalar.path.reduce<unknown>((node, name) => (node as Record<string, unknown>)[name], value)
			const replacement = limaSpelling(scalar, read)
			if (replacement === undefined) continue
			const edits = [{ start: position.offset, end: scalar.span.end.offset, replacement }]
			fixes.push([{ diagnostic, edits, title: "Use Lima's spelling" }])
		} else if (form === 'key' && key) {
			// The key of a member that the value holds, quoted as the canonical text quotes it (§13). The quotes and
			// the escapes lengthen the key, and a YAML reader refuses one whose colon they move past its bound. The
			// `yaml` of the syntax rule (yaml-syntax.ts) counts that bound in UTF-16 code units, of which a text has
			// no fewer than the characters that §3 step 4.7 counts: a quoted key that fits in code units fits both.
			const replacement = quoteString(key.path.at(-1)!)
			const padding = text.slice(key.span.end.offset, text.indexOf(':', key.span.end.offset))
			if ((replacement + padding).length > YAML_IMPLICIT_KEY) continue
			const edits = [{ start: position.offset, end: key.span.end.offset, replacement }]
			fixes.push([{ diagnostic, edits, title: 'Quote the key' }])
		} else if (form === 'pair') {
			// A recovered pair has one key and a scalar at that same path. A whole-item string fallback has no key.
			// The braces stand around the item as it is, and a value that no text spells is written out.
			const member = key && byPath.get(JSON.stringify(key.path))
			if (!member) continue
			const close = member.span.end.offset
			const edits = [
				{ start: position.offset, end: position.offset, replacement: '{' },
				{ start: close, end: close, replacement: member.spelling === '' ? ' null}' : '}' },
			]
			fixes.push([{ diagnostic, edits, title: 'Write the item as a flow mapping' }])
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

// What a trial leaves of the recoveries: every diagnostic but those of its fixes, each with its code and its detail at
// the offset where the edits leave it, as often as it is there. A count alone would not tell a fix that ends its own
// diagnostic from one that ends another, and the kind alone not one pair from the next. The order of delivery is no
// part of it: braces change it for the diagnostics inside them. A recovery at a character that an edit deletes, or
// inside a span that it replaces, has no offset in the edited text and none to be found at.
//
// With the reading, this is what a read-back guards. It does not tell which text a writer changed: that each of the
// six writers changes its own text alone is held by their tests.
function sameRecoveries(before: CoreInspection, after: CoreInspection, fixes: readonly YamlFix[], moved: Int32Array): boolean {
	const fixed = new Set<InspectedDiagnostic>(fixes.map(fix => fix.diagnostic))
	const left = before.diagnostics.filter(diagnostic => !fixed.has(diagnostic))
	if (left.length !== after.diagnostics.length) return false
	const recovery = ({ code, detail, position }: InspectedDiagnostic, through?: Int32Array) =>
		`${position === 'document' ? position : through ? through[position.offset] : position.offset} ${code} ${detail}`
	const open = new Map<string, number>()
	for (const diagnostic of left) {
		const at = recovery(diagnostic, moved)
		open.set(at, (open.get(at) ?? 0) + 1)
	}
	return after.diagnostics.every(diagnostic => {
		const at = recovery(diagnostic)
		const count = open.get(at)
		if (!count) return false
		open.set(at, count - 1)
		return true
	})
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

/** What a text reads as: in Core, and in References where a trial had to ask. */
export interface Reading {
	readonly inspection: FormedInspection
	readonly references?: ReferencesReading
}

/** Fixes that were read back together and keep the reading: one patch, to be applied whole. */
export interface YamlPatch {
	readonly fixes: readonly YamlFix[]
	/** The edits of the fixes in the order of the text. */
	readonly edits: readonly TextEdit[]
	/** The text with the edits made. */
	readonly text: string
	/** What that text reads as, for a pass that starts from it. Absent where no read reached the text. */
	readonly reading?: Reading
}

interface FixOptions {
	/** Select candidates against the text of the current pass, including when counting those left unchecked. */
	select?: (fix: YamlFix, text: string) => boolean
	/** What the text reads as, where the caller knows: from the patch of the pass before, or from its own inspection. */
	reading?: Reading
	verification?: FixVerification
	inspect?: (text: string) => FormedInspection
	references?: (text: string) => ReferencesReading
	writers?: typeof quotedWriters
}

const isDate = ([fix]: Candidate) => fix.diagnostic.form === 'date'

// The edits that change the text a reference inserts (§9.3): of a date, and of a boolean or a number of YAML, which
// are inserted in their source spelling. A null inserts nothing, however it is spelled.
const respells = (candidate: Candidate) => isDate(candidate) ||
	candidate[0].diagnostic.form === 'scalar' && candidate[0].edits[0].replacement !== 'null'

// The candidates of a text, and the trials that read some of them back. Nothing is returned without a read for the text.
function trials(text: string, { select, reading, verification = new FixVerification(), inspect = inspectForms,
	references: readBack = readReferences, writers = quotedWriters }: FixOptions) {
	const before = reading?.inspection ?? verification.read(() => inspect(text))
	if (!before) return
	const candidatesOf = (edited: string, inspection: FormedInspection) => {
		const groups = candidates(edited, inspection, writers)
		return select ? groups.map(group => group.filter(fix => select(fix, edited))).filter(group => group.length) : groups
	}
	let proposed = candidatesOf(text, before)
	// An edit can put an opener or a dollar pair into the text for the first time: in what it writes, or where that
	// meets the text beside it, as the join of two quoted lines does.
	const opener = /\$[$({]/
	const hasOpener = (fix: YamlFix) => fix.edits.some(({ start, end, replacement }) =>
		opener.test(text.slice(Math.max(start - 1, 0), start) + replacement + text.slice(end, end + 1)))
	const hasReferences = proposed.length > 0 && (opener.test(text) || proposed.some(group => group.some(hasOpener)))
	const references = hasReferences ? reading?.references ?? verification.read(() => readBack(text)) : undefined
	const known: Reading = { inspection: before, references }
	// A missing partial in non-strict mode warns and leaves its token as text, and so does a reference to a value that
	// holds one. So the reading cannot tell what a reference inserts once the caller supplies the partial: the spelling
	// of a date, a boolean or a number, which an edit changes. A hard evaluation error supplies no value to compare.
	const allowed = (candidate: Candidate) => !references?.missingPartial || !respells(candidate)
	if (hasReferences && !references) {
		verification.unchecked = proposed.length
		proposed = []
	} else if (references?.error) {
		verification.blockedByReferences ??= { diagnostic: references.error, document: text, edits: [], dateOnly: proposed.every(isDate) }
		proposed = []
	} else if (references?.missingPartial && proposed.some(respells)) {
		verification.blockedByReferences ??= { diagnostic: references.missingPartial, document: text, edits: [],
			dateOnly: proposed.filter(respells).every(isDate) }
		proposed = proposed.filter(allowed)
	}

	// Read back one spelling of each candidate of the batch, with the fixes already accepted. The result is the patch
	// on success, false for a refusal, or undefined for a read-back that References could not finish. The caller has a
	// read left for Core.
	const verify = (batch: Candidate[], accepted: readonly YamlFix[]): YamlPatch | false | undefined => {
		const fixes = accepted.concat(batch.map(([first]) => first))
		const edits = mergeEdits(fixes.map(fix => fix.edits), text.length)
		const edited = applyEdits(text, edits)
		const after = verification.read(() => inspect(edited))!
		if (!sameCoreValue(before, after) || !sameRecoveries(before, after, fixes, offsetsThroughEdits(edits, text.length))) return false
		if (!references) return { fixes, edits, text: edited, reading: { inspection: after } }
		const result = verification.read(() => readBack(edited))
		if (!result) return
		// A refused spelling with an alternative still has a possible fix.
		if (result.error && batch.length === 1 && batch[0].length === 1)
			verification.blockedByReferences ??= { diagnostic: result.error, document: edited, edits, dateOnly: isDate(batch[0]) }
		// The same value from other tokens is another document: it parts from this one as soon as a partial is
		// supplied, or as soon as one of two edits that cancel each other is made alone.
		if (!result.value || !isDeepStrictEqual(result.strings, references.strings) ||
			!isDeepStrictEqual(references.value, result.value)) return false
		return { fixes, edits, text: edited, reading: { inspection: after, references: result } }
	}

	// Try the batch whole. When it fails, try its halves in the order of delivery, and for one candidate alone its next
	// spelling. Each trial holds what the trials before it accepted. A trial is merged and its text built only while a
	// read is left for it: without one, the candidates that remain are left as they are.
	const together = (batch: Candidate[]) => {
		let patch: YamlPatch | undefined
		let refused = 0
		const batches = batch.length ? [batch] : []
		while (batches.length && verification.remaining) {
			const next = batches.pop()!
			const result = verify(next, patch?.fixes ?? [])
			if (result === undefined) break
			if (result) {
				patch = result
				refused = 0 // Earlier refusals were checked against different text.
			} else if (next.length > 1) {
				const middle = Math.floor(next.length / 2)
				batches.push(next.slice(middle), next.slice(0, middle))
			} else if (next[0].length > 1) {
				batches.push([next[0].slice(1)]) // Same diagnostic, next spelling.
			} else {
				refused++
			}
		}
		return { patch, refused }
	}
	return { known, proposed, allowed, candidatesOf, together }
}

/**
 * The selected fixes that keep the reading of the text when they are made together. They were read back as one
 * patch, and one of them alone can read otherwise: `separateYamlFixes` gives the fixes that stand by themselves.
 */
export function yamlFixes(text: string, options: FixOptions = {}): YamlPatch {
	const { verification = new FixVerification() } = options
	const trial = trials(text, { ...options, verification })
	if (!trial) return { fixes: [], edits: [], text }
	const { patch, refused } = trial.together(trial.proposed)
	// The CLI can expose another candidate on its next pass. Count it from the last successful read-back when no
	// read remains for that pass.
	if (!verification.remaining && trial.proposed.length) {
		const left = patch ? trial.candidatesOf(patch.text, patch.reading!.inspection).filter(trial.allowed).length : trial.proposed.length
		verification.unchecked = left - refused
	}
	return patch ?? { fixes: [], edits: [], text, reading: trial.known }
}

/**
 * Each selected fix that keeps the reading of the text when it alone is made, as an editor offers it: one action
 * for one diagnostic. Each has its own read-back. A fix that the reads do not reach is not returned, and is counted
 * as unchecked with those after it: also where the read that it lacks is the one that the inspection of the text took.
 */
export function separateYamlFixes(text: string, options: FixOptions = {}): YamlFix[] {
	const { verification = new FixVerification() } = options
	const trial = trials(text, { ...options, verification })
	if (!trial) return []
	const fixes: YamlFix[] = []
	let decided = 0
	for (const candidate of trial.proposed) {
		const { patch, refused } = trial.together([candidate])
		if (patch) fixes.push(...patch.fixes)
		else if (!refused) break
		decided++
	}
	verification.unchecked += trial.proposed.length - decided
	return fixes
}
