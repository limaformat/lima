import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCore } from '../../js/src/index.ts'
import { applyFixes, yamlFixes, yamlForm } from '../../js/tooling/yaml-fixes.ts'
import { comparisonValue, readReferenceYaml } from '../src/reference-yaml.ts'
import { sharedDocuments, wholeSeconds } from './shared-generator.ts'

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

test('the fix of a quoted value over several lines reads in strict Lima as js-yaml reads the original', () => {
	for (const [source, expected] of [
		["intro: 'A sentence that its author\n  wrapped by hand.'\n", "intro: 'A sentence that its author wrapped by hand.'\n"],
		['k: "a\\tb\\\\ \t\n  \\u00e9 \\"q\\"" # note\n', 'k: "a\\tb\\\\ \\u00e9 \\"q\\"" # note\n'],
		['k: "one \\\n  two\\\n  three"\n', 'k: "one twothree"\n'],
		["list:\r\n  - 'it''s\r\n    here'\r\n  - k: \"one\r\n       two\"\r\n", "list:\r\n  - 'it''s here'\r\n  - k: \"one two\"\r\n"],
		['d: "First line\n  second line.\n\n  Second paragraph \\\n  goes on.\n\n\n  Third."\nn: 1\n',
			'd: |-\n  First line second line.\n  Second paragraph goes on.\n\n  Third.\nn: 1\n'],
		["a:\n  b: 'one\n\n   it''s two\n\n   '\n", 'a:\n  b: |\n    one\n    it\'s two\n'],
	]) {
		const edited = applyFixes(source, yamlFixes(source))
		assert.equal(edited, expected)
		assert.deepEqual(comparisonValue(parseCore(edited)), readReferenceYaml(source), JSON.stringify(source))
	}
})

test('where js-yaml parts from YAML 1.2.2 in a quoted value, its fix keeps the value of YAML 1.2.2', () => {
	const source = 'k: "a\\\n\n  b"\n'
	const edited = applyFixes(source, yamlFixes(source))
	assert.equal(edited, 'k: |-\n  a\n  b\n')
	assert.deepEqual(comparisonValue(parseCore(edited)), { k: 'a\nb' })
	assert.deepEqual(comparisonValue(readReferenceYaml(source)), { k: 'ab' })
})

// The generated documents of the shared grammar hold quoted values over several lines among the other forms. Each
// fix of one ends its warning, and the document then reads as js-yaml reads the original.
for (const seed of [13, 37]) test(`the fixes of generated quoted values keep the reading of js-yaml, seed ${seed}`, () => {
	const tally = { quoted: 0, fixed: 0, lineBreaks: 0 }
	for (const document of sharedDocuments(seed, 1500)) {
		if (!document.quoted) continue
		const { source } = document
		const context = `seed ${seed}, input ${JSON.stringify(source)}`
		const fixes = yamlFixes(source, { select: fix => yamlForm(fix.diagnostic) === 'quoted' })
		tally.quoted += document.quoted
		tally.fixed += fixes.length
		// A value with a line break takes a body or spells the break inside double quotes.
		tally.lineBreaks += fixes.filter(fix => fix.edits[0].replacement.startsWith('|') || fix.edits[0].replacement.includes('\\n')).length
		let open = 0
		const value = parseCore(applyFixes(source, fixes), { strict: false, onWarning({ code }) {
			if (code === 'INVALID_QUOTE') open++
		} })
		assert.equal(open, document.quoted - fixes.length, context)
		assert.deepStrictEqual(comparisonValue(value), wholeSeconds(comparisonValue(readReferenceYaml(document.yaml))), context)
	}
	console.log(`quoted fixes seed ${seed}`, JSON.stringify(tally))
	assert.ok(tally.fixed === tally.quoted && tally.lineBreaks * 4 >= tally.quoted, JSON.stringify(tally))
})
