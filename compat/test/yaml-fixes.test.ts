import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCore } from '../../js/src/index.ts'
import { applyFixes, yamlFixes } from '../../js/tooling/yaml-fixes.ts'
import { comparisonValue, readReferenceYaml } from '../src/reference-yaml.ts'

test('a date fix drops only a fraction of zeros, which YAML reads as the same instant', () => {
	for (const date of ['2023-03-10T17:00:00.000Z', '2024-01-01 10:00:00.0 +01:00', '2024-01-01 10:00:00.00 Z']) {
		const source = `d: ${date}\n`
		const edited = applyFixes(source, yamlFixes(source))
		assert.notEqual(edited, source)
		assert.deepEqual(comparisonValue(parseCore(edited)), readReferenceYaml(source), source)
	}
	for (const date of ['2023-03-10T17:00:00.250Z', '2024-01-01 10:00:00.001 +01:00'])
		assert.deepEqual(yamlFixes(`d: ${date}\n`), [], date)
})

test('literal fixes preserve trailing padding in the YAML value', () => {
	for (const eol of ['\n', '\r\n']) for (const header of ['>', '>-']) {
		for (const [body, literalBody] of [
			[['  last  '], ['  last  ']],
			[['  one  ', '  two'], ['  one  ', '  ^^two']],
			[['  last\t'], ['  last\t']],
			[['  one', '   ', '  two'], ['  one', '   ', '  two']],
		]) {
			const source = ['summary: ' + header, ...body, ''].join(eol)
			const expected = ['summary: ' + header.replace('>', '|'), ...literalBody, ''].join(eol)
			const edited = applyFixes(source, yamlFixes(source))
			const context = JSON.stringify(source)
			assert.equal(edited, expected, context)
			assert.deepEqual(comparisonValue(parseCore(edited)), readReferenceYaml(source), context)
		}
	}
})

test('each offered fix of a generated body matches the original value in Lima and YAML', () => {
	let generated = 0, offered = 0
	for (const eol of ['\n', '\r\n']) for (const header of ['>', '>-'])
	for (const leading of [[], ['']]) for (const trailing of [[], ['', ' ']])
	for (const middle of [[], [''], ['', ''], ['    deep'], ['  \ttext'], ['  ^^carets'], ['   '], ['  ends '], ['  ends\t'], ['  \t']])
	for (const first of ['  one', '  one ', '  one\t', '  ^^first']) for (const last of ['  last', '  last ', '  last\t']) {
		const source = ['summary: ' + header, ...leading, first, ...middle, last, ...trailing, 'after: 1'].join(eol)
		generated++
		const fixes = yamlFixes(source)
		if (!fixes.length) continue
		offered++
		const edited = applyFixes(source, fixes)
		const value = parseCore(edited)
		const context = JSON.stringify(source)
		assert.deepEqual(value, parseCore(source, { strict: false }), context)
		assert.deepEqual(comparisonValue(value), readReferenceYaml(source), context)
		assert.deepEqual(yamlFixes(edited), [])
	}
	assert.deepEqual({ generated, offered }, { generated: 1920, offered: 1152 })
})
