// The check of one file: its front matter as `splitFrontMatter` finds it and as `inspectCore` reads it, and what the
// rules of the checker say of that reading.
import { readFile, stat } from 'node:fs/promises'
import { inspectCore, splitFrontMatter, type InspectedDiagnostic, type SourcePosition } from '../../js/src/index.ts'
import type { FileFinding } from './finding.ts'
import { floatSpellingFinding } from './float-spelling.ts'
import { skillFindings } from './skills.ts'

// A Markdown file is read whole. The bound is on the file: the reader bounds the front matter itself (Lima §7).
const MAXIMUM_FILE_BYTES = 128 * 1024 * 1024

/**
 * The text of a file. A byte order mark stays in it, for the splitter passes over one and counts it in a column. A
 * file that is too large or that is not UTF-8 is an error whose message says so, as is one that cannot be read.
 */
export async function readText(path: string): Promise<string> {
	if ((await stat(path)).size > MAXIMUM_FILE_BYTES) throw new Error('is larger than 128 MiB')
	const bytes = await readFile(path)
	try {
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
	} catch {
		throw new Error('is not valid UTF-8')
	}
}

/**
 * What a Core diagnostic says, without what the finding carries beside its message. The reader writes a message as
 * `Lima: <detail> at line <line>`, then `. <hint>` where it has one (js/src/errors.ts). That line is the line of the
 * document, which the file has elsewhere.
 */
function detailOf({ message, line, hint }: InspectedDiagnostic): string {
	const start = 'Lima: '
	const end = ` at line ${line}${hint === undefined ? '' : `. ${hint}`}`
	if (!message.startsWith(start) || !message.endsWith(end)) throw new Error(`Expected a Core message with its line and hint, found ${JSON.stringify(message)}`)
	return message.slice(start.length, -end.length)
}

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
	const findings: FileFinding[] = inspection.diagnostics.map(diagnostic => ({
		...(diagnostic.position === 'document' ? { line: split.documentStartLine + diagnostic.line - 1 } : inFile(diagnostic.position)),
		severity: diagnostic.severity,
		ruleId: diagnostic.code,
		message: detailOf(diagnostic),
		...(diagnostic.hint === undefined ? {} : { hint: diagnostic.hint }),
	}))
	// The scalars of the inspection are those of the value: no quoted string, key, comment or block text is a float.
	for (const scalar of inspection.scalars) {
		const spelling = scalar.kind === 'float' ? floatSpellingFinding(scalar.spelling) : undefined
		if (spelling) findings.push({ ...inFile(scalar.span.start), severity: 'warning', ruleId: 'lint/float-spelling', ...spelling })
	}
	if (skillDirectory !== undefined && inspection.value) {
		// The opening fence is the first line, after a byte order mark if the file starts with one.
		const openingFence = { line: 1, column: source.startsWith('\uFEFF') ? 2 : 1 }
		for (const { position, ...finding } of skillFindings(inspection.value, inspection, skillDirectory))
			findings.push({ ...(position === 'opening fence' ? openingFence : inFile(position)), ...finding })
	}
	return findings
}
