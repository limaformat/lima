import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { findingsOf, inTree, lima, native } from './run.ts'

// A place in a file is a line and a column in code points, and a byte order mark is a character of the first line
// (front matter fences §4). The files have a byte order mark, CRLF line breaks, and a character outside the Basic
// Multilingual Plane, which is two UTF-16 code units and four bytes, before each finding in the document.
const BOM = '\uFEFF'
const files = {
	'float.md': `${BOM}---\r\nkey: [😀, 1.10]\r\n---\r\nbody`,
	'core.md': `${BOM}---\r\nfirst: 1\r\n"😀": [😀, True]\r\nlast: [😀, [x]]\r\n---\r\nbody\r\n`,
	'unclosed.md': `${BOM}---\r\nkey: [😀, 1.10]\r\n`,
	'demo/SKILL.md': `${BOM}---\r\n"😀": 1\r\nname: [😀, 😀]\r\nmetadata: {"😀": 😀, n: 1}\r\n---\r\n`,
}
const places = [
	['core.md', 3, 10, 'warning', 'UNSUPPORTED_YAML'],
	['core.md', 4, 11, 'error', 'INVALID_FLOW_SYNTAX'],
	['demo/SKILL.md', 3, 1, 'error', 'skills/name'],
	['demo/SKILL.md', 1, 2, 'error', 'skills/description'],
	['demo/SKILL.md', 4, 23, 'error', 'skills/metadata'],
	['demo/SKILL.md', 2, 1, 'warning', 'skills/unknown-field'],
	['float.md', 2, 10, 'warning', 'lint/float-spelling'],
	['unclosed.md', 1, 2, 'error', 'frontmatter/unclosed'],
] as const

describe('the place of a finding after a byte order mark, CRLF line breaks and a supplementary character', () => {
	test('json', () => {
		inTree(files, root => {
			const found = findingsOf(lima(root, 'check', '--format', 'json'))
			assert.deepStrictEqual(found.map(finding => [finding.file, finding.line, finding.column, finding.severity, finding.ruleId]),
				places.map(([file, ...place]) => [native(file), ...place]))
		})
	})

	test('text', () => {
		inTree(files, root => {
			const lines = lima(root, 'check').stdout.split('\n')
			assert.deepStrictEqual(lines.map(line => line.split(' ', 3).join(' ')), [
				...places.map(([file, line, column, severity, ruleId]) => `${native(file)}:${line}:${column}: ${severity} ${ruleId}`),
				'',
			])
		})
	})

	test('github', () => {
		inTree(files, root => {
			const commands = lima(root, 'check', '--format', 'github').stdout.split('\n')
			assert.deepStrictEqual(commands.map(command => command.split('::', 2).join('::')), [
				...places.map(([file, line, column, severity, ruleId]) => `::${severity} file=${file},line=${line},col=${column},title=${ruleId}`),
				'',
			])
		})
	})

	test('the findings end their lines with LF, whatever the line breaks of the files are', () => {
		inTree(files, root => {
			for (const format of ['text', 'github', 'json']) assert.ok(!lima(root, 'check', '--format', format).stdout.includes('\r'), format)
		})
	})
})
