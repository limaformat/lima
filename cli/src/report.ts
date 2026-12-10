// The three output formats. A message and a path may hold any text of a file or of its name, and each format escapes
// what would break it. Every line ends with LF on every platform.
import type { Format } from './arguments.ts'
import { withSlashes } from './files.ts'
import type { Finding } from './finding.ts'

const sentence = ({ message, hint }: Finding): string => hint === undefined ? message : `${message}. ${hint}`

/**
 * Text that a terminal shows as it is, on its line: a control character, a line break or a bidirectional control,
 * which reorders what is shown, is written as its \u escape. The reader quotes text in a message the same way
 * (quoteText, js/src/errors.ts).
 */
export const onOneLine = (text: string): string =>
	text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Bidi_Control}]/gu, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

// One line for each finding, as compilers and yamllint's parsable format write theirs.
function text(findings: readonly Finding[]): string {
	return findings.map(finding => {
		const column = finding.column === undefined ? '' : `:${finding.column}`
		return onOneLine(`${finding.file}:${finding.line}${column}: ${finding.severity} ${finding.ruleId} ${sentence(finding)}`) + '\n'
	}).join('')
}

// Workflow commands of GitHub Actions, escaped as its toolkit escapes them (@actions/core, command.ts): the data of a
// command, and beyond that the value of a property.
const escapeData = (text: string): string => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
const escapeProperty = (text: string): string => escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C')

function github(findings: readonly Finding[]): string {
	return findings.map(finding => {
		const column = finding.column === undefined ? '' : `,col=${finding.column}`
		const properties = `file=${escapeProperty(withSlashes(finding.file))},line=${finding.line}${column},title=${escapeProperty(finding.ruleId)}`
		return `::${finding.severity} ${properties}::${escapeData(sentence(finding))}\n`
	}).join('')
}

// One object with every member of every finding: null where a finding has no column or no hint.
function json(findings: readonly Finding[]): string {
	return JSON.stringify({
		version: 1,
		findings: findings.map(({ file, line, column = null, severity, ruleId, message, hint = null }) =>
			({ file, line, column, severity, ruleId, message, hint })),
	}, null, 2) + '\n'
}

export const reporters: Record<Format, (findings: readonly Finding[]) => string> = { text, github, json }
