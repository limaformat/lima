// The check of one file: its front matter as `splitFrontMatter` finds it and as `inspectCore` reads it, and what the
// rules of the checker say of that reading.
import { inspectCore, splitFrontMatter, type FrontMatterSplit, type SourcePosition } from '../../js/src/index.ts'
import { floatSpellingFinding } from '../../js/tooling/float-spelling.ts'
import { applyEdits, type FixVerification, yamlFixes, type TextEdit } from '../../js/tooling/yaml-fixes.ts'
import type { FileFinding } from './finding.ts'
import { skillFindings } from './skills.ts'

/**
 * The findings of a file with this text, in the order: what Core reports as the reader delivers it, then the floats,
 * then the Agent Skills profile, if the file is a skill in the directory of the name given.
 */
export function checkText(source: string, skillDirectory: string | undefined): FileFinding[] {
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
	const inspection = inspectCore(split.document)
	// The message of a diagnostic names the line of the document. Its detail is the condition alone, and the finding
	// has the line of the file.
	const findings: FileFinding[] = inspection.diagnostics.map(diagnostic => ({
		...(diagnostic.position === 'document' ? { line: split.documentStartLine + diagnostic.line - 1 } : inFile(diagnostic.position)),
		severity: diagnostic.severity,
		ruleId: diagnostic.code,
		message: diagnostic.detail,
		...(diagnostic.hint === undefined ? {} : { hint: diagnostic.hint }),
	}))
	// The scalars of the inspection are those of the value: no quoted string, key, comment or block text is a float.
	for (const scalar of inspection.scalars) {
		const warning = floatSpellingFinding(scalar)
		if (warning) findings.push({ ...inFile(scalar.span.start), ...warning })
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
	passes: TextEdit[][]
}

/** The edited document and its original offsets in the file. A pass removes at least one diagnostic. For example,
 * once a loose date-time in an implicit pair is fixed, the pair's member is clean and its braces can be added.
 */
export function fixFrontMatter(split: Extract<FrontMatterSplit, { kind: 'present' }>,
	verification: FixVerification): FrontMatterEdit | undefined {
	const passes: TextEdit[][] = []
	let document = split.document
	for (;;) {
		const fixes = yamlFixes(document, { verification })
		if (fixes.length === 0) break
		const edits = fixes.flatMap(fix => fix.edits)
		passes.push(edits)
		document = applyEdits(document, edits)
	}
	if (passes.length) return { document, passes, start: split.documentStart, end: split.documentEnd }
}

// Edits can delete blank lines, but every nonblank line survives in order. Locate the References token in
// the file the author sees: the original for a preview, or the written file after a successful fix.
export function referencesNotice(file: string, blocker: NonNullable<FixVerification['blockedByReferences']>,
	document: string, startLine: number): string {
	const { line, code, message } = blocker.diagnostic
	let location = file
	if (line !== undefined) {
		let index = line - 1
		if (document !== blocker.document) {
			const nonblankLines = (text: string) => text.split(/\r\n|\r|\n/).flatMap((s, i) => /[^ \t]/.test(s) ? [i] : [])
			const ordinal = nonblankLines(blocker.document).indexOf(index)
			index = nonblankLines(document)[ordinal]
			if (index === undefined) throw new Error('Expected the References diagnostic line to survive YAML fixes')
		}
		location += ':' + (startLine + index)
	}
	const detail = message.replace(/^Lima: /, '').replace(/ at line \d+$/, '')
	const subject = blocker.dateOnly ? 'date fix' : 'fixes'
	return `${location}: ${subject} blocked by References ${code}: ${detail}`
}
