import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from 'js-yaml'
import { inspectCore } from '../src/index.ts'
import { caretJoinFindings } from '../tooling/caret-join.ts'

const warnings = (source: string) => inspectCore(source).scalars.flatMap(scalar => Array.from(caretJoinFindings(scalar)))

test('warns where Lima joins lines and YAML keeps the break and carets', () => {
	const source = 'd: |\n  first\n  ^^second\n'
	assert.equal(inspectCore(source).value?.d, 'first second\n')
	assert.equal((load(source) as { d: string }).d, 'first\n^^second\n')
	const [warning] = warnings(source)
	assert.equal(warning.ruleId, 'lint/caret-join')
	assert.deepEqual(warning.position, { line: 3, column: 3, offset: source.indexOf('^^') })
})

test('uses the literal margin and extent, including a first or empty join and a join after a blank', () => {
	const lines = ['a:', '  body: |-  ', '   ', '    ^^first', '     ^^extra space', '    after^^', '', '    ^^',
		'    ^^last', 'tail: ^^outside']
	for (const eol of ['\n', '\r\n', '\r']) {
		const source = lines.join(eol)
		assert.deepEqual(warnings(source).map(({ position }) => position), [4, 8, 9].map(line => ({
			line, column: 5, offset: lines.slice(0, line - 1).join(eol).length + eol.length + 4,
		})))
	}
})

test('leaves carets in folded and quoted values alone', () => {
	const source = ['folded: >-', '  ^^first', '  ^^second', 'quoted: "^^one"', 'multiline: "first', '  ^^second"'].join('\n')
	assert.deepEqual({ ...inspectCore(source).value }, { folded: '^^first ^^second', quoted: '^^one', multiline: 'first ^^second' })
	assert.deepEqual(warnings(source), [])
})

test('requires two carets at the margin', () => {
	assert.deepEqual(warnings('d: |\n  first\n  ^second'), [])
})

test('skips a tab-only blank line and counts only spaces toward the margin', () => {
	for (const first of ['\t', '  \tfirst']) {
		const source = `d: |\n${first}\n  ^^second`
		assert.deepEqual(warnings(source).map(({ position }) => position), [{ line: 3, column: 3, offset: source.indexOf('^^') }])
	}
})
