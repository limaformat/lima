import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { nameFrom } from '../src/files.ts'
import { skillDirectory } from '../src/lima.ts'
import { findingsOf, inTree, lima, native, page, refusedLink } from './run.ts'

// The rules of the Agent Skills specification (docs/specification.mdx of github.com/agentskills/agentskills at commit
// 83021e2), each by a SKILL.md that breaks it. A place is the line and the column in the file.
type Found = [line: number, column: number | null, severity: string, ruleId: string, message: string, hint: string | null]

/** The findings of the profile for a file with these lines of front matter, and the exit status of the run. */
function skill(path: string, lines: string[], ...options: string[]): { status: number | null; found: Found[] } {
	return inTree({ [path]: page(...lines) }, root => {
		const run = lima(root, 'check', '--format', 'json', ...options)
		assert.strictEqual(run.stderr, '')
		const found = findingsOf(run).filter(finding => String(finding.ruleId).startsWith('skills/'))
		for (const finding of found) assert.strictEqual(finding.file, native(path))
		return { status: run.status, found: found.map(f => [f.line, f.column, f.severity, f.ruleId, f.message, f.hint] as Found) }
	})
}

const description = 'description: Shows what a skill looks like. Use it when writing one.'
const quote = 'Quote the value to keep its text'

describe('the Agent Skills profile', () => {
	test('a skill with its two required fields, and one with every field, has no finding', () => {
		assert.deepStrictEqual(skill('demo/SKILL.md', ['name: demo', description]), { status: 0, found: [] })
		assert.deepStrictEqual(skill('pdf-processing/SKILL.md', [
			'name: pdf-processing',
			'description: Extract PDF text, fill forms, merge files. Use when handling PDFs.',
			'license: Apache-2.0',
			'compatibility: Requires git, docker, jq, and access to the internet',
			'metadata:',
			'  author: example-org',
			'  version: "1.0"',
			'allowed-tools: Bash(git:*) Bash(jq:*) Read',
		]), { status: 0, found: [] })
	})

	test('a skill without front matter is an error of the whole file, and one whose front matter does not close has that error alone', () => {
		inTree({ 'demo/SKILL.md': '# Demo\n', 'open/SKILL.md': '---\nname: other\n' }, root => {
			const run = lima(root, 'check', '--format', 'json')
			assert.deepStrictEqual(findingsOf(run).map(f => [f.file, f.line, f.column, f.severity, f.ruleId]), [
				[native('demo/SKILL.md'), 1, null, 'error', 'skills/front-matter'],
				[native('open/SKILL.md'), 1, 1, 'error', 'frontmatter/unclosed'],
			])
			assert.strictEqual(run.status, 1)
		})
	})

	test('front matter that Core refuses has the error of Core, and nothing of the profile', () => {
		inTree({ 'demo/SKILL.md': page('name: [[other]]') }, root => {
			assert.deepStrictEqual(findingsOf(lima(root, 'check', '--format', 'json')).map(f => f.ruleId), ['INVALID_FLOW_SYNTAX'])
		})
	})

	test('name and description are required, and a missing one is reported at the opening fence', () => {
		assert.deepStrictEqual(skill('demo/SKILL.md', ['license: MIT']), { status: 1, found: [
			[1, 1, 'error', 'skills/name', 'the required field name is missing', null],
			[1, 1, 'error', 'skills/description', 'the required field description is missing', null],
		] })
	})

	test('name is a string, reported at its value, or at its key where the value is a collection', () => {
		for (const [value, kind, column, hint] of [
			['12', 'a number', 7, quote], ['1.5', 'a number', 7, quote], ['true', 'a boolean', 7, quote], ['2026-12-10', 'an instant', 7, quote],
			['null', 'null', 7, quote], ['', 'null', 6, quote], ['[demo]', 'a sequence', 1, null], ['{demo: 1}', 'a mapping', 1, null],
		] as const) {
			assert.deepStrictEqual(skill('demo/SKILL.md', [description, `name: ${value}`.trimEnd()]).found,
				[[3, column, 'error', 'skills/name', `name must be a string, not ${kind}`, hint]], value)
		}
	})

	test('name has 1 to 64 characters', () => {
		const longest = 'a'.repeat(64)
		assert.deepStrictEqual(skill(`${longest}/SKILL.md`, [`name: ${longest}`, description]).found, [])
		assert.deepStrictEqual(skill(`${longest}a/SKILL.md`, [`name: ${longest}a`, description]).found,
			[[2, 7, 'error', 'skills/name', 'name must have 1 to 64 characters, not 65', null]])
		assert.deepStrictEqual(skill('demo/SKILL.md', ['name: ""', description]).found,
			[[2, 7, 'error', 'skills/name', 'name must have 1 to 64 characters, not 0', null]])
	})

	test('name holds lowercase letters, digits and hyphens only, of any script', () => {
		for (const name of ['demo-2', '\u00FCbung-2', '\u6280\u80FD', 'a']) assert.deepStrictEqual(skill(`${name}/SKILL.md`, [`name: ${name}`, description]).found, [], name)
		for (const name of ['Demo', 'my_skill', 'my skill', 'pdf.tools', '\u00DCbung', 'a+b']) {
			assert.deepStrictEqual(skill(`${name}/SKILL.md`, [`name: ${name}`, description]).found,
				[[2, 7, 'error', 'skills/name', 'name may hold lowercase letters, digits and hyphens only', null]], name)
		}
	})

	test('name has no hyphen at its start or its end, and no two in a row', () => {
		for (const [name, message] of [
			['-demo', 'name must not start or end with a hyphen'],
			['demo-', 'name must not start or end with a hyphen'],
			['pdf--tools', 'name must not hold two hyphens in a row'],
		]) {
			// A name that starts with a hyphen is a string once it is quoted.
			assert.deepStrictEqual(skill(`${name}/SKILL.md`, [`name: "${name}"`, description]).found,
				[[2, 7, 'error', 'skills/name', message, null]], name)
		}
	})

	test('name is the name of the directory of the file, compared after NFKC normalisation', () => {
		assert.deepStrictEqual(skill('demo/SKILL.md', ['name: other', description]),
			{ status: 1, found: [[2, 7, 'error', 'skills/name', 'name must be the name of the directory of the file, "demo"', null]] })
		assert.deepStrictEqual(skill('skills/demo/SKILL.md', ['name: skills', description]).found,
			[[2, 7, 'error', 'skills/name', 'name must be the name of the directory of the file, "demo"', null]])
		// U+FB01 LATIN SMALL LIGATURE FI is fi after NFKC, and u with U+0308 COMBINING DIAERESIS is U+00FC.
		assert.deepStrictEqual(skill('pdf-fill/SKILL.md', ['name: pdf-\uFB01ll', description]), { status: 0, found: [] })
		assert.deepStrictEqual(skill('pdf-\uFB01ll/SKILL.md', ['name: pdf-fill', description]), { status: 0, found: [] })
		assert.deepStrictEqual(skill('u\u0308bung/SKILL.md', ['name: \u00FCbung', description]), { status: 0, found: [] })
		assert.deepStrictEqual(skill('pdf-fill/SKILL.md', ['name: pdf-fi11', description]).status, 1)
	})

	test('description is a string that is not blank, with at most 1024 characters', () => {
		const at = (value: string) => skill('demo/SKILL.md', ['name: demo', `description: ${value}`]).found
		assert.deepStrictEqual(at('12'), [[3, 14, 'error', 'skills/description', 'description must be a string, not a number', quote]])
		assert.deepStrictEqual(at('[a, b]'), [[3, 1, 'error', 'skills/description', 'description must be a string, not a sequence', null]])
		// Blank is what Python's str.strip() leaves nothing of, as skills-ref asks (validator.py, line 70). The strings are
		// lines of Lima, which reads their escapes. U+0085 and U+001C to U+001F are blank there and not to JavaScript's trim().
		for (const blank of ['""', '"   "', '"\\t\\n"', '"\\u0085"', '"\\u001c\\u001d\\u001e\\u001f"', '"\\u00a0\\u1680\\u2000\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000"'])
			assert.deepStrictEqual(at(blank), [[3, 14, 'error', 'skills/description', 'description must not be blank', null]], blank)
		// U+FEFF is blank to trim() and not to Python, and neither are U+200B and U+001B.
		for (const text of ['"\\uFEFF"', '"\\u200b"', '"\\u001b"', '" \\uFEFF "']) assert.deepStrictEqual(at(text), [], text)
		// The length is that of the text as it is, with what strip() would remove.
		assert.deepStrictEqual(at(`"  ${'a'.repeat(1020)}  "`), [])
		assert.deepStrictEqual(at(`"  ${'a'.repeat(1021)}  "`), [[3, 14, 'error', 'skills/description', 'description must have 1 to 1024 characters, not 1025', null]])
		// A character is a code point: 😀 is one, and two UTF-16 code units.
		assert.deepStrictEqual(at('😀'.repeat(1024)), [])
		assert.deepStrictEqual(at('😀'.repeat(1025)), [[3, 14, 'error', 'skills/description', 'description must have 1 to 1024 characters, not 1025', null]])
	})

	test('license and allowed-tools are strings', () => {
		assert.deepStrictEqual(skill('demo/SKILL.md', ['name: demo', description, 'license: 2.5', 'allowed-tools: [Read, Bash]']).found, [
			[4, 10, 'error', 'skills/license', 'license must be a string, not a number', quote],
			[5, 1, 'error', 'skills/allowed-tools', 'allowed-tools must be a string, not a sequence', null],
		])
	})

	test('compatibility is a string of 1 to 500 characters', () => {
		const at = (value: string) => skill('demo/SKILL.md', ['name: demo', description, `compatibility: ${value}`]).found
		assert.deepStrictEqual(at('x'.repeat(500)), [])
		assert.deepStrictEqual(at('x'.repeat(501)), [[4, 16, 'error', 'skills/compatibility', 'compatibility must have 1 to 500 characters, not 501', null]])
		assert.deepStrictEqual(at('""'), [[4, 16, 'error', 'skills/compatibility', 'compatibility must have 1 to 500 characters, not 0', null]])
		assert.deepStrictEqual(at('true'), [[4, 16, 'error', 'skills/compatibility', 'compatibility must be a string, not a boolean', quote]])
	})

	test('metadata is a mapping, and each member of it is a string, reported at the member', () => {
		assert.deepStrictEqual(skill('demo/SKILL.md', ['name: demo', description, 'metadata: text']).found,
			[[4, 11, 'error', 'skills/metadata', 'metadata must be a mapping of strings, not a string', null]])
		assert.deepStrictEqual(skill('demo/SKILL.md', ['name: demo', description, 'metadata: [a, b]']).found,
			[[4, 1, 'error', 'skills/metadata', 'metadata must be a mapping of strings, not a sequence', null]])
		assert.deepStrictEqual(skill('demo/SKILL.md', [
			'name: demo',
			description,
			'metadata:',
			'  author: example-org',
			'  version: 1.0',
			'  tags: [a, b]',
			'  7: seven',
			'  nested:',
			'    key: value',
			'  released: 2026-12-10',
			'  empty:',
		]), { status: 1, found: [
			[6, 12, 'error', 'skills/metadata', 'the member "version" of metadata must be a string, not a number', quote],
			[7, 3, 'error', 'skills/metadata', 'the member "tags" of metadata must be a string, not a sequence', null],
			[9, 3, 'error', 'skills/metadata', 'the member "nested" of metadata must be a string, not a mapping', null],
			[11, 13, 'error', 'skills/metadata', 'the member "released" of metadata must be a string, not an instant', quote],
			[12, 9, 'error', 'skills/metadata', 'the member "empty" of metadata must be a string, not null', quote],
		] })
	})

	test('a field that the specification does not name is a warning at its key that suggests metadata', () => {
		assert.deepStrictEqual(skill('demo/SKILL.md', ['version: "1.0"', 'name: demo', description, 'tags: [a, b]']), { status: 0, found: [
			[2, 1, 'warning', 'skills/unknown-field', 'the Agent Skills specification names no field "version"', 'Move it into metadata, or remove it'],
			[5, 1, 'warning', 'skills/unknown-field', 'the Agent Skills specification names no field "tags"', 'Move it into metadata, or remove it'],
		] })
	})
})

describe('which files the profile reads', () => {
	const broken = ['name: other', 'extra: 1']
	const rules = ['skills/name', 'skills/description', 'skills/unknown-field']
	const rulesOf = (path: string, ...options: string[]) => skill(path, broken, ...options).found.map(([, , , ruleId]) => ruleId)

	test('a file named SKILL.md, in any case of its letters, and no other file', () => {
		for (const name of ['SKILL.md', 'skill.md', 'Skill.MD']) assert.deepStrictEqual(rulesOf(`demo/${name}`), rules, name)
		for (const name of ['SKILLS.md', 'SKILL.mdx', 'my-SKILL.md', 'SKILL.md.txt', 'README.md']) assert.deepStrictEqual(rulesOf(`demo/${name}`, native(`demo/${name}`)), [], name)
	})

	// A file is a skill by the path that led to it, and of the directory on that path: an agent finds a skill where it
	// is linked. The file itself is one file, whatever leads to it.
	const found = (root: string, ...paths: string[]) =>
		findingsOf(lima(root, 'check', '--format', 'json', ...paths.map(native))).map(f => [f.file, f.ruleId, f.message])
	const named = (file: string, directory: string) => [native(file), 'skills/name', `name must be the name of the directory of the file, "${directory}"`]

	test('a SKILL.md that is a link to a file of another name is a skill of its directory, and a link of another name to a SKILL.md is none', { skip: refusedLink('file') }, () => {
		inTree({ 'shared/pdf.md': page('name: other', description), 'store/SKILL.md': page('name: other', description) }, root => {
			mkdirSync(join(root, 'demo'))
			symlinkSync(join(root, 'shared', 'pdf.md'), join(root, 'demo', 'SKILL.md'), 'file')
			symlinkSync(join(root, 'store', 'SKILL.md'), join(root, 'demo', 'notes.md'), 'file')
			assert.deepStrictEqual(found(root, 'demo/SKILL.md'), [named('demo/SKILL.md', 'demo')])
			assert.deepStrictEqual(found(root, 'shared/pdf.md'), [])
			// The link and the file are one file, under the first of the two names, which is the name of a skill.
			assert.deepStrictEqual(found(root, 'shared/pdf.md', 'demo/SKILL.md'), [named('demo/SKILL.md', 'demo')])
			assert.deepStrictEqual(found(root, 'demo/notes.md'), [])
			assert.deepStrictEqual(found(root, 'store/SKILL.md'), [named('store/SKILL.md', 'store')])
		})
	})

	test('a skill in a directory that is a link is checked against the name of the link, as a path of the command line', { skip: refusedLink('junction') }, () => {
		// The unknown field shows that the file is read as a skill where its name is right.
		inTree({ 'store/pdf-tools-1.2/SKILL.md': page('name: pdf-tools', description, 'extra: 1') }, root => {
			mkdirSync(join(root, 'skills'))
			symlinkSync(join(root, 'store', 'pdf-tools-1.2'), join(root, 'skills', 'pdf-tools'), 'junction')
			const unknown = (file: string) => [native(file), 'skills/unknown-field', 'the Agent Skills specification names no field "extra"']
			for (const path of ['skills/pdf-tools', 'skills/pdf-tools/SKILL.md'])
				assert.deepStrictEqual(found(root, path), [unknown('skills/pdf-tools/SKILL.md')], path)
			// A walk passes the link by and reaches the file in its own directory.
			const own = 'store/pdf-tools-1.2/SKILL.md'
			assert.deepStrictEqual(found(root, '.'), [named(own, 'pdf-tools-1.2'), unknown(own)])
		})
	})

	// The paths of Windows, where demo and DEMO are one directory. The name in the output is the path from the working
	// directory, which from inside that directory no longer says how the directory was typed.
	test('a skill is read by the path as it was typed, whatever working directory shortens its name in the output', () => {
		const typed = { path: 'C:\\work\\demo\\SKILL.md', reached: 'C:\\work\\DEMO\\skill.MD' }
		const files = ['C:\\work', 'C:\\work\\demo', 'D:\\'].map(workingDirectory => ({ ...typed, name: nameFrom(workingDirectory, typed.reached, win32) }))
		assert.deepStrictEqual(files.map(file => file.name), ['DEMO\\skill.MD', 'skill.MD', 'C:\\work\\DEMO\\skill.MD'])
		for (const file of files) {
			assert.strictEqual(skillDirectory(file, undefined, win32), 'DEMO', file.name)
			assert.strictEqual(skillDirectory(file, 'skills', win32), 'DEMO', file.name)
			assert.strictEqual(skillDirectory(file, 'none', win32), undefined, file.name)
		}
		// By its name alone, a file is no skill without the profile for every file, and a skill of its directory with it.
		const notes = { path: 'C:\\work\\demo\\notes.md', reached: 'C:\\work\\DEMO\\notes.md', name: 'notes.md' }
		assert.deepStrictEqual([skillDirectory(notes, undefined, win32), skillDirectory(notes, 'skills', win32)], [undefined, 'DEMO'])
		assert.strictEqual(nameFrom('C:\\work\\DEMO', 'C:\\work\\demo', win32), '.')
	})

	test('--profile none reads no file as a skill, and --profile skills every file', () => {
		assert.deepStrictEqual(rulesOf('demo/SKILL.md', '--profile', 'none'), [])
		assert.deepStrictEqual(rulesOf('demo/README.md', '--profile', 'skills'), rules)
		assert.deepStrictEqual(rulesOf('demo/SKILL.md', '--profile=skills'), rules)
		// With the profile, a file without front matter is an error, whatever its name.
		inTree({ 'demo/notes.md': '# Notes\n' }, root => {
			assert.deepStrictEqual(lima(root, 'check').status, 0)
			assert.deepStrictEqual(findingsOf(lima(root, 'check', '--format', 'json', '--profile', 'skills')).map(f => f.ruleId), ['skills/front-matter'])
		})
	})
})
