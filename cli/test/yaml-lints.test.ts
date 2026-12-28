import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findingsOf, inTree, lima, native, page } from './run.ts'

const cases = [
	{ ruleId: 'lint/yaml-refused-plain', lines: ['title: @home'], line: 2, column: 8,
		hint: 'Quote the value so Lima and YAML both read it as text', syntaxError: 'Plain value cannot start with reserved character @' },
	{ ruleId: 'lint/caret-join', lines: ['body: |-', '  first', '  ^^second'], line: 4, column: 3,
		hint: 'Use a quoted value if Lima and YAML need to read the same text' },
	{ ruleId: 'lint/typed-key', lines: ['2024: year'], line: 2, column: 1,
		hint: 'Quote the key to keep it as text in typed mappings under the YAML 1.2 core schema. JavaScript objects use string keys' },
]

for (const { ruleId, lines, line, column, hint, syntaxError } of cases) {
	test(`${ruleId} reports an advisory warning in JSON and GitHub formats`, () => {
		inTree({ 'a.md': page(...lines) }, root => {
			const json = lima(root, 'check', '--format', 'json')
			assert.deepEqual([json.status, json.stderr], [syntaxError ? 1 : 0, ''])
			const findings = findingsOf(json)
			assert.deepEqual(findings.slice(1), syntaxError ? [
				{ file: 'a.md', line, column, severity: 'error', ruleId: 'yaml/syntax', message: syntaxError, hint: null },
			] : [])
			const { message, ...finding } = findings[0]
			assert.ok(typeof message === 'string' && message.length > 0)
			assert.deepEqual(finding, { file: 'a.md', line, column, severity: 'warning', ruleId, hint })
			const github = lima(root, 'check', '--format', 'github', '--fail-on-warnings')
			assert.deepEqual([github.status, github.stderr], [1, ''])
			const warning = `::warning file=a.md,line=${line},col=${column},title=${ruleId}::${message}. ${hint}\n`
			const error = syntaxError ? `::error file=a.md,line=${line},col=${column},title=yaml/syntax::${syntaxError}\n` : ''
			assert.equal(github.stdout, warning + error)
		})
	})
}

test('reports the lint warnings in rule order after Core diagnostics', () => {
	const lines = ['status: True', ...cases.toReversed().flatMap(example => example.lines), 'version: 1.10']
	inTree({ 'a.md': page(...lines) }, root => {
		const check = lima(root, 'check', '--format', 'json')
		assert.deepEqual([check.status, check.stderr], [1, ''])
		assert.deepEqual(findingsOf(check).map(({ ruleId }) => ruleId), [
			'UNSUPPORTED_YAML', 'lint/float-spelling', ...cases.map(({ ruleId }) => ruleId), 'yaml/syntax',
		])
	})
})

test('selects YAML compatibility warnings by reader, and always checks skills for YAML', () => {
	const source = page('name: demo', 'description: A skill.', 'status: True', 'version: 1.10', ...cases.flatMap(example => example.lines))
	const skill = native('demo/SKILL.md')
	const ordinary = native('demo/page.md')
	inTree({ 'demo/SKILL.md': source, 'demo/page.md': source }, root => {
		const check = (...args: string[]) => {
			const run = lima(root, 'check', '--format', 'json', ...args)
			assert.deepEqual([run.status, run.stderr], [1, ''])
			return findingsOf(run)
		}
		const yaml = check()
		assert.deepEqual(check('--reader=yaml'), yaml)
		const limaReader = check('--reader', 'lima')
		assert.deepEqual(limaReader.filter(({ file }) => file === ordinary).map(({ ruleId }) => ruleId), ['UNSUPPORTED_YAML', 'lint/float-spelling'])
		const skillFindings = (findings: ReturnType<typeof check>) => findings.filter(({ file }) => file === skill)
		assert.deepEqual(skillFindings(limaReader), skillFindings(yaml))
		const compatibilityRules = (findings: ReturnType<typeof check>) => findings.filter(({ ruleId }) =>
			ruleId === 'yaml/syntax' || cases.some(example => example.ruleId === ruleId)).map(({ ruleId }) => ruleId)
		const expected = [...cases.map(({ ruleId }) => ruleId), 'yaml/syntax']
		assert.deepEqual(compatibilityRules(skillFindings(limaReader)), expected)
		assert.ok(skillFindings(limaReader).some(({ ruleId }) => ruleId === 'skills/unknown-field'))
		assert.deepEqual(compatibilityRules(check('--profile', 'skills', ordinary)), expected)
		assert.deepEqual(compatibilityRules(check('--reader', 'lima', '--profile', 'none', skill)), expected)
	})
})
