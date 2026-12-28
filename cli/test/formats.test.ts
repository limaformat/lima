import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sep } from 'node:path'
import { reporters } from '../src/report.ts'
import { findingsOf, inTree, lima, native, page } from './run.ts'

// One file for each kind of finding: Core warnings with and without a hint and the float rule, the profile's errors
// and its warning, a file the profile asks front matter of, a Core error at a place and one of the whole document,
// and front matter that does not close.
const files = {
	'core.md': page('draft: True', 'draft: 1.50'),
	'demo/SKILL.md': page('name: other', 'extra: 1'),
	'empty/SKILL.md': '# No front matter\n',
	'error.md': page('a: [[1]]'),
	'limit.md': page(...Array.from({ length: 129 }, (_, index) => `k${index}: v`)),
	'unclosed.md': '---\ntitle: x\n',
}

const unclosedHint = 'Close the front matter with a line ---, or write a thematic break at the start of the Markdown as ***'
const frontMatterHint = 'Start the file with a line ---, the fields, and a line --- that closes them'
const expected = [
	{ file: 'core.md', line: 2, column: 8, severity: 'warning', ruleId: 'UNSUPPORTED_YAML', message: 'unsupported YAML scalar: "True"', hint: "Quote the value or use Lima's spelling" },
	{ file: 'core.md', line: 3, column: 1, severity: 'warning', ruleId: 'DUPLICATE_KEY', message: 'duplicate key: "draft"', hint: null },
	{ file: 'core.md', line: 3, column: 8, severity: 'warning', ruleId: 'lint/float-spelling', message: '1.50 reads as the number 1.5', hint: 'Quote the value if its spelling matters: "1.50"' },
	{ file: 'core.md', line: 3, column: 1, severity: 'error', ruleId: 'yaml/syntax', message: 'Map keys must be unique', hint: null },
	{ file: 'demo/SKILL.md', line: 2, column: 7, severity: 'error', ruleId: 'skills/name', message: 'name must be the name of the directory of the file, "demo"', hint: null },
	{ file: 'demo/SKILL.md', line: 1, column: 1, severity: 'error', ruleId: 'skills/description', message: 'the required field description is missing', hint: null },
	{ file: 'demo/SKILL.md', line: 3, column: 1, severity: 'warning', ruleId: 'skills/unknown-field', message: 'the Agent Skills specification names no field "extra"', hint: 'Move it into metadata, or remove it' },
	{ file: 'empty/SKILL.md', line: 1, column: null, severity: 'error', ruleId: 'skills/front-matter', message: 'a skill has front matter with its name and description', hint: frontMatterHint },
	{ file: 'error.md', line: 2, column: 5, severity: 'error', ruleId: 'INVALID_FLOW_SYNTAX', message: 'forbidden nested collection: "[1]"', hint: null },
	{ file: 'limit.md', line: 2, column: null, severity: 'error', ruleId: 'RESOURCE_LIMIT', message: 'top-level entries exceeds 128', hint: null },
	{ file: 'unclosed.md', line: 1, column: 1, severity: 'error', ruleId: 'frontmatter/unclosed', message: 'the front matter has no closing fence', hint: unclosedHint },
]

describe('every kind of finding in every format', () => {
	test('text writes one line for each finding, with the hint after the message and no column for a whole document', () => {
		inTree(files, root => {
			const run = lima(root, 'check')
			assert.strictEqual(run.stdout, [
				`core.md:2:8: warning UNSUPPORTED_YAML unsupported YAML scalar: "True". Quote the value or use Lima's spelling`,
				`core.md:3:1: warning DUPLICATE_KEY duplicate key: "draft"`,
				`core.md:3:8: warning lint/float-spelling 1.50 reads as the number 1.5. Quote the value if its spelling matters: "1.50"`,
				'core.md:3:1: error yaml/syntax Map keys must be unique',
				`${native('demo/SKILL.md')}:2:7: error skills/name name must be the name of the directory of the file, "demo"`,
				`${native('demo/SKILL.md')}:1:1: error skills/description the required field description is missing`,
				`${native('demo/SKILL.md')}:3:1: warning skills/unknown-field the Agent Skills specification names no field "extra". Move it into metadata, or remove it`,
				`${native('empty/SKILL.md')}:1: error skills/front-matter a skill has front matter with its name and description. ${frontMatterHint}`,
				`error.md:2:5: error INVALID_FLOW_SYNTAX forbidden nested collection: "[1]"`,
				`limit.md:2: error RESOURCE_LIMIT top-level entries exceeds 128`,
				`unclosed.md:1:1: error frontmatter/unclosed the front matter has no closing fence. ${unclosedHint}`,
				'',
			].join('\n'))
			assert.deepStrictEqual([run.status, run.stderr], [1, ''])
			// Text is the format without the option too.
			assert.strictEqual(lima(root, 'check', '--format', 'text').stdout, run.stdout)
		})
	})

	test('github writes a workflow command for each finding, with / in the path on every system', () => {
		inTree(files, root => {
			const run = lima(root, 'check', '--format=github')
			assert.strictEqual(run.stdout, [
				`::warning file=core.md,line=2,col=8,title=UNSUPPORTED_YAML::unsupported YAML scalar: "True". Quote the value or use Lima's spelling`,
				`::warning file=core.md,line=3,col=1,title=DUPLICATE_KEY::duplicate key: "draft"`,
				`::warning file=core.md,line=3,col=8,title=lint/float-spelling::1.50 reads as the number 1.5. Quote the value if its spelling matters: "1.50"`,
				'::error file=core.md,line=3,col=1,title=yaml/syntax::Map keys must be unique',
				`::error file=demo/SKILL.md,line=2,col=7,title=skills/name::name must be the name of the directory of the file, "demo"`,
				`::error file=demo/SKILL.md,line=1,col=1,title=skills/description::the required field description is missing`,
				`::warning file=demo/SKILL.md,line=3,col=1,title=skills/unknown-field::the Agent Skills specification names no field "extra". Move it into metadata, or remove it`,
				`::error file=empty/SKILL.md,line=1,title=skills/front-matter::a skill has front matter with its name and description. ${frontMatterHint}`,
				`::error file=error.md,line=2,col=5,title=INVALID_FLOW_SYNTAX::forbidden nested collection: "[1]"`,
				`::error file=limit.md,line=2,title=RESOURCE_LIMIT::top-level entries exceeds 128`,
				`::error file=unclosed.md,line=1,col=1,title=frontmatter/unclosed::the front matter has no closing fence. ${unclosedHint}`,
				'',
			].join('\n'))
			assert.deepStrictEqual([run.status, run.stderr], [1, ''])
		})
	})

	test('json writes one object with every member of every finding, null for a column or a hint that is absent', () => {
		inTree(files, root => {
			const run = lima(root, 'check', '--format', 'json')
			assert.deepStrictEqual(JSON.parse(run.stdout), { version: 1, findings: expected.map(finding => ({ ...finding, file: native(finding.file) })) })
			assert.ok(run.stdout.endsWith('\n}\n'), 'the object ends the output, with a line end')
			assert.deepStrictEqual([run.status, run.stderr], [1, ''])
		})
	})

	test('a run without findings writes nothing as text and as github, and an empty list as json', () => {
		inTree({ 'fine.md': page('title: Fine', 'ratio: 0.5'), 'plain.md': '# No front matter\n' }, root => {
			for (const format of ['text', 'github']) assert.deepStrictEqual(lima(root, 'check', '--format', format), { status: 0, stdout: '', stderr: '' })
			const run = lima(root, 'check', '--format', 'json')
			assert.deepStrictEqual([JSON.parse(run.stdout), run.status], [{ version: 1, findings: [] }, 0])
		})
	})
})

// The key of the finding holds what a workflow command gives a meaning to, and a line break. Its string is a line of
// Lima, in which \n is the line break.
const awkwardKey = '50%: a,b\nc::d'
const skill = { 'demo/SKILL.md': page('name: demo', 'description: A demonstration.', `${JSON.stringify(awkwardKey)}: 1`) }
const unknownField = (key: string) => `the Agent Skills specification names no field "${key}". Move it into metadata, or remove it`

describe('text of a file in a message and in a path', () => {
	test('a message keeps its text in json, stays on its line as text, and is escaped as the data of a workflow command', () => {
		inTree(skill, root => {
			assert.strictEqual(findingsOf(lima(root, 'check', '--format', 'json'))[0].message, `the Agent Skills specification names no field "${awkwardKey}"`)
			assert.strictEqual(lima(root, 'check').stdout,
				`${native('demo/SKILL.md')}:4:1: warning skills/unknown-field ${unknownField('50%: a,b\\u000ac::d')}\n`)
			assert.strictEqual(lima(root, 'check', '--format', 'github').stdout,
				`::warning file=demo/SKILL.md,line=4,col=1,title=skills/unknown-field::${unknownField('50%25: a,b%0Ac::d')}\n`)
		})
	})

	test('a path with % and , is escaped as the value of a property', () => {
		inTree({ 'half 50%,done/a.md': page('v: 1.0') }, root => {
			const run = lima(root, 'check', '--format', 'github')
			assert.strictEqual(run.stdout,
				'::warning file=half 50%25%2Cdone/a.md,line=2,col=4,title=lint/float-spelling::1.0 reads as the number 1. Quote the value if its spelling matters: "1.0"\n')
			assert.strictEqual(lima(root, 'check').stdout.split(':')[0], native('half 50%,done/a.md'))
		})
	})

	// A bidirectional control reorders what a terminal shows after it, so that a name can show as another. The name of
	// the directory is in the path and in the message, which quotes it.
	test('a bidirectional control in a path and in a message is written as its escape as text, and kept in json', () => {
		const [override, isolate] = [String.fromCodePoint(0x202e), String.fromCodePoint(0x2067)]
		inTree({ [`demo${override}/SKILL.md`]: page('name: demo', 'description: A demonstration.'), [`unread${isolate}.md`]: new Uint8Array([0xff]) }, root => {
			const text = lima(root, 'check')
			assert.strictEqual(text.stdout,
				`${native('demo\\u202e/SKILL.md')}:2:7: error skills/name name must be the name of the directory of the file, "demo\\u202e"\n`)
			assert.strictEqual(text.stderr, 'lima: unread\\u2067.md: is not valid UTF-8\n')
			const [finding] = findingsOf(lima(root, 'check', '--format', 'json'))
			assert.deepStrictEqual([finding.file, finding.message],
				[native(`demo${override}/SKILL.md`), `name must be the name of the directory of the file, "demo${override}"`])
		})
	})

	// Only Windows has such a path: from a working directory on one volume, no relative path leads to a file on another.
	test('github names a file on another volume by its absolute path with /, its colon escaped as in every property', () => {
		const finding = { file: ['D:', 'docs', 'a.md'].join(sep), line: 3, severity: 'error' as const, ruleId: 'DUPLICATE_KEY', message: 'duplicate key: "a"' }
		assert.strictEqual(reporters.github([finding]), '::error file=D%3A/docs/a.md,line=3,title=DUPLICATE_KEY::duplicate key: "a"\n')
	})

	const noSuchName = process.platform === 'win32' && 'Windows takes no colon and no line break in the name of a file'
	test('a path with a colon and line breaks is escaped as the value of a property, and stays on its line as text', { skip: noSuchName }, () => {
		inTree({ 'a:b\nc\rd.md': page('v: 1.0'), 'unread\n.md': new Uint8Array([0xff]) }, root => {
			const finding = '1.0 reads as the number 1. Quote the value if its spelling matters: "1.0"'
			const github = lima(root, 'check', '--format', 'github')
			assert.strictEqual(github.stdout, `::warning file=a%3Ab%0Ac%0Dd.md,line=2,col=4,title=lint/float-spelling::${finding}\n`)
			const text = lima(root, 'check')
			assert.strictEqual(text.stdout, `a:b\\u000ac\\u000dd.md:2:4: warning lint/float-spelling ${finding}\n`)
			// What goes to standard error names a path on one line too.
			assert.strictEqual(text.stderr, 'lima: unread\\u000a.md: is not valid UTF-8\n')
			assert.strictEqual(findingsOf(lima(root, 'check', '--format', 'json'))[0].file, 'a:b\nc\rd.md')
		})
	})
})
