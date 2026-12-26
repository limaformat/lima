// The check of one file: its front matter as `splitFrontMatter` finds it and as `inspectCore` reads it, and what the
// rules of the checker say of that reading.
import { splitFrontMatter, type FrontMatterSplit, type SourcePosition } from '../../js/src/index.ts'
import { inspectForms, type FormedDiagnostic } from '../../js/src/inspect.ts'
import { blockScalarHint } from '../../js/src/scalars.ts'
import { caretJoinFindings } from '../../js/tooling/caret-join.ts'
import { floatSpellingFinding } from '../../js/tooling/float-spelling.ts'
import { lineStarts, throughEdits, type TextEdit } from '../../js/tooling/text-edits.ts'
import { typedKeyFindings } from '../../js/tooling/typed-key.ts'
import { compactDateOffset, fixKeepsValue, type FixVerification, type FrontMatterReader, type Reading, type YamlFix, yamlFixes } from '../../js/tooling/yaml-fixes.ts'
import { yamlRefusedPlainFindings } from '../../js/tooling/yaml-refused-plain.ts'
import type { FileFinding } from './finding.ts'
import { skillFindings } from './skills.ts'

function yamlHint({ form, hint, position }: FormedDiagnostic, text: string): string | undefined {
	if (form === 'folded')
		return 'Keep the folded block or quote its folded text to preserve the value for YAML. lima check --fix writes a literal block when it preserves that value'
	if (hint === blockScalarHint)
		return 'Quote the intended text, or use | or |- under a mapping key when a literal block preserves the same value'
	if (form === 'date' && hint?.startsWith("Lima's spelling is ") && position !== 'document') {
		// Even a diagnostic for an overwritten value has its start. A timestamp can only run up to the
		// next comment, flow delimiter or line break.
		const spelling = /[^#,\]}\r\n]*/y
		spelling.lastIndex = position.offset
		if (compactDateOffset.test(spelling.exec(text)![0].trimEnd()))
			return 'Keep the compact offset or quote the original text to preserve the YAML string. A colon offset can make YAML read a timestamp'
	}
	return hint
}

/**
 * The findings of a file with this text, in the order: what Core reports as the reader delivers it, then the lint rules,
 * then the Agent Skills profile, if the file is a skill in the directory of the name given.
 */
export function checkText(source: string, skillDirectory: string | undefined, reader: FrontMatterReader): FileFinding[] {
	const split = splitFrontMatter(source)
	if (split.kind === 'none') {
		return skillDirectory === undefined ? [] : [{
			line: 1, severity: 'error', ruleId: 'skills/front-matter', message: 'a skill has front matter with its name and description',
			hint: 'Start the file with a line ---, the fields, and a line --- that closes them',
		}]
	}
	if (split.kind === 'malformed') {
		const { id, line, column, hint } = split.finding
		return [{ line, column, severity: 'error', ruleId: id, message: 'the front matter has no closing fence', hint }]
	}

	// The document holds whole lines of the file, so a column stays what it is (front matter fences §4).
	const inFile = ({ line, column }: SourcePosition) => ({ line: split.documentStartLine + line - 1, column })
	const inspection = inspectForms(split.document)
	// The message of a diagnostic names the line of the document. Its detail is the condition alone, and the finding
	// has the line of the file.
	const findings: FileFinding[] = inspection.diagnostics.map(diagnostic => {
		const hint = reader === 'yaml' ? yamlHint(diagnostic, split.document) : diagnostic.hint
		return {
			...(diagnostic.position === 'document' ? { line: split.documentStartLine + diagnostic.line - 1 } : inFile(diagnostic.position)),
			severity: diagnostic.severity,
			ruleId: diagnostic.code,
			message: diagnostic.detail,
			...(hint === undefined ? {} : { hint }),
		}
	})
	// The scalars of the inspection are those of the value: no quoted string, key, comment or block text is a float.
	for (const scalar of inspection.scalars) {
		const warning = floatSpellingFinding(scalar)
		if (warning) findings.push({ ...inFile(scalar.span.start), ...warning })
	}
	if (reader === 'yaml') {
		for (const { position, ...warning } of yamlRefusedPlainFindings(inspection, split.document))
			findings.push({ ...inFile(position), ...warning })
		for (const scalar of inspection.scalars) {
			for (const { position, ...warning } of caretJoinFindings(scalar)) findings.push({ ...inFile(position), ...warning })
		}
		for (const { position, ...warning } of typedKeyFindings(inspection, split.document))
			findings.push({ ...inFile(position), ...warning })
	}
	if (skillDirectory !== undefined && inspection.value) {
		// The opening fence is the first line, after a byte order mark if the file starts with one.
		const openingFence = { line: 1, column: source.startsWith('\uFEFF') ? 2 : 1 }
		for (const { position, ...finding } of skillFindings(inspection.value, inspection, skillDirectory))
			findings.push({ ...(position === 'opening fence' ? openingFence : inFile(position)), ...finding })
	}
	return findings
}

export interface FrontMatterEdit {
	document: string
	start: number
	end: number
	/** Edits in each pass use offsets in the front matter as the previous pass left it. */
	passes: (readonly TextEdit[])[]
	/** The number of passes made before the one in which References first withheld a fix. */
	blockedAfter?: number
}

/**
 * The edited document and its original offsets in the file. A pass removes at least one diagnostic, and one pass is
 * often all: a pair takes its braces together with the fixes of its key and its value. A later pass takes up what an
 * earlier one refused, on the text and the reading that the earlier one verified: a fix that fits the byte limit only
 * after another has made room.
 */
export function fixFrontMatter(split: Extract<FrontMatterSplit, { kind: 'present' }>,
	verification: FixVerification, reader: FrontMatterReader): FrontMatterEdit | undefined {
	const passes: (readonly TextEdit[])[] = []
	let document = split.document
	let reading: Reading | undefined
	let blockedAfter: number | undefined
	const select = (fix: YamlFix, text: string) => fixKeepsValue(fix, text, reader)
	// A pass without a read left verifies nothing, and the pass before it has counted what it leaves unchecked.
	do {
		const patch = yamlFixes(document, { verification, reading, select })
		if (verification.blockedByReferences) blockedAfter ??= passes.length
		if (patch.fixes.length === 0) break
		passes.push(patch.edits)
		document = patch.text
		reading = patch.reading
	} while (verification.remaining)
	if (passes.length) return { document, passes, start: split.documentStart, end: split.documentEnd, blockedAfter }
}

// A fix can remove blank lines and move the lines of a quoted value onto one. The References diagnostic names a line of
// the document it was read in, so the start of that line is followed through the edits: back to the original front
// matter, and from there through every pass if the file now holds them. That locates the line in the file the author
// sees: the original for a preview, or the written file after a successful fix.
export function referencesNotice(file: string, blocker: NonNullable<FixVerification['blockedByReferences']>,
	split: Extract<FrontMatterSplit, { kind: 'present' }>, edit: FrontMatterEdit | undefined, written: boolean): string {
	const { line, code, message } = blocker.diagnostic
	let location = file
	if (line !== undefined) {
		let offset = throughEdits(lineStarts(blocker.document)[line - 1], blocker.edits, true)
		for (const edits of (edit?.passes ?? []).slice(0, edit?.blockedAfter).reverse()) offset = throughEdits(offset, edits, true)
		let visible = split.document
		if (edit && written) {
			for (const edits of edit.passes) offset = throughEdits(offset, edits)
			visible = edit.document
		}
		location += ':' + (split.documentStartLine + lineStarts(visible).findLastIndex(start => start <= offset))
	}
	const detail = message.replace(/^Lima: /, '').replace(/ at line \d+$/, '')
	const subject = blocker.dateOnly ? 'date fix' : 'fixes'
	return `${location}: ${subject} blocked by References ${code}: ${detail}`
}
