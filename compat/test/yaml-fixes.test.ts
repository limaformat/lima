import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCore } from '../../js/src/index.ts'
import { yamlFixes } from '../../js/tooling/yaml-fixes.ts'
import { comparisonValue, readReferenceYaml } from '../src/reference-yaml.ts'
import { sharedDocuments, wholeSeconds } from './shared-generator.ts'

test('a date fix drops only a fraction of zeros, which YAML reads as the same instant', () => {
	for (const date of ['2023-03-10T17:00:00.000Z', '2024-01-01 10:00:00.0 +01:00', '2024-01-01 10:00:00.00 Z']) {
		const source = `d: ${date}\n`
		const edited = yamlFixes(source).text
		assert.notEqual(edited, source)
		assert.deepEqual(comparisonValue(parseCore(edited)), readReferenceYaml(source), source)
	}
	for (const date of ['2023-03-10T17:00:00.250Z', '2024-01-01 10:00:00.001 +01:00'])
		assert.deepEqual(yamlFixes(`d: ${date}\n`).fixes, [], date)
})

test('the fix of a number keeps its digits, so that js-yaml reads the same number with the same zero', () => {
	for (const [spelling, lima] of [['+0.0000001', '0.0000001'], ['1000000000000000000000.', '1000000000000000000000.0'],
		['-0.', '-0.0'], ['+0.', '0.0'], ['0.', '0.0'], ['0x10', '16'], ['+3', '3']]) {
		const source = `k: ${spelling}\n`
		const edited = yamlFixes(source).text
		assert.equal(edited, `k: ${lima}\n`)
		const before = readReferenceYaml(source) as { k: unknown }, after = readReferenceYaml(edited) as { k: unknown }
		assert.equal(typeof before.k, 'number', source)
		assert.ok(Object.is(after.k, before.k), source)
	}
	assert.ok(Object.is((readReferenceYaml('k: -0.\n') as { k: unknown }).k, -0))
	// And as the items of a flow sequence: js-yaml reads each number of the type and with the zero that it read, and
	// Lima reads the number that it read.
	const source = 'x: [+0.0000001, 1000000000000000000000., -0.]\n'
	const edited = yamlFixes(source).text
	assert.equal(edited, 'x: [0.0000001, 1000000000000000000000.0, -0.0]\n')
	const numbers = (value: unknown) => (value as { x: unknown[] }).x
	for (const [before, after] of [[readReferenceYaml(source), readReferenceYaml(edited)], [parseCore(source, { strict: false }), parseCore(edited)]]) {
		assert.deepEqual(numbers(before).map(number => typeof number), ['number', 'number', 'number'])
		numbers(before).forEach((number, i) => assert.ok(Object.is(numbers(after)[i], number), String(number)))
	}
	assert.ok(Object.is(numbers(readReferenceYaml(edited))[2], -0))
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
			const edited = yamlFixes(source).text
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
		const { fixes, text: edited } = yamlFixes(source)
		if (!fixes.length) continue
		offered++
		const value = parseCore(edited)
		const context = JSON.stringify(source)
		assert.deepEqual(value, parseCore(source, { strict: false }), context)
		assert.deepEqual(comparisonValue(value), readReferenceYaml(source), context)
		assert.deepEqual(yamlFixes(edited).fixes, [])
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
		const edited = yamlFixes(source).text
		assert.equal(edited, expected)
		assert.deepEqual(comparisonValue(parseCore(edited)), readReferenceYaml(source), JSON.stringify(source))
	}
})

test('where js-yaml parts from YAML 1.2.2 in a quoted value, its fix keeps the value of YAML 1.2.2', () => {
	const source = 'k: "a\\\n\n  b"\n'
	const edited = yamlFixes(source).text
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
		const { fixes, text: edited } = yamlFixes(source, { select: fix => fix.diagnostic.form === 'quoted' })
		tally.quoted += document.quoted
		tally.fixed += fixes.length
		// A value with a line break takes a body or spells the break inside double quotes.
		tally.lineBreaks += fixes.filter(fix => fix.edits[0].replacement.startsWith('|') || fix.edits[0].replacement.includes('\\n')).length
		let open = 0
		const value = parseCore(edited, { strict: false, onWarning({ code }) {
			if (code === 'INVALID_QUOTE') open++
		} })
		assert.equal(open, document.quoted - fixes.length, context)
		assert.deepStrictEqual(comparisonValue(value), wholeSeconds(comparisonValue(readReferenceYaml(document.yaml))), context)
	}
	console.log(`quoted fixes seed ${seed}`, JSON.stringify(tally))
	assert.ok(tally.fixed === tally.quoted && tally.lineBreaks * 4 >= tally.quoted, JSON.stringify(tally))
})

// The generated documents hold the scalars of YAML and the plain keys too. Each fix of one ends its warning, the
// document then reads as js-yaml reads the original, and js-yaml reads the edited document as it read the original:
// these two fixes keep the value for a YAML reader as well. The first key of an object item has no fix.
for (const seed of [13, 37]) test(`the fixes of generated scalars and plain keys keep the reading of js-yaml, seed ${seed}`, () => {
	const tally = { scalars: 0, plainKeys: 0, itemKeys: 0, fixed: 0 }
	for (const document of sharedDocuments(seed, 1500)) {
		if (!document.scalars && !document.plainKeys) continue
		const { source } = document
		const context = `seed ${seed}, input ${JSON.stringify(source)}`
		const { fixes, text: edited } = yamlFixes(source, { select: fix => ['scalar', 'key'].includes(fix.diagnostic.form!) })
		tally.scalars += document.scalars
		tally.plainKeys += document.plainKeys
		tally.itemKeys += document.plainItemKeys
		tally.fixed += fixes.length
		assert.equal(fixes.length, document.scalars + document.plainKeys - document.plainItemKeys, context)
		let left = 0
		const value = parseCore(edited, { strict: false, onWarning({ message }) {
			if (/^Lima: (?:unsupported YAML scalar|plain YAML key)/.test(message)) left++
		} })
		assert.equal(left, document.plainItemKeys, context)
		assert.deepStrictEqual(comparisonValue(value), wholeSeconds(comparisonValue(readReferenceYaml(document.yaml))), context)
		// The reference reader takes an offset without its colon as text, in the original and in the edited document alike.
		assert.deepStrictEqual(readReferenceYaml(edited), readReferenceYaml(source), context)
	}
	console.log(`scalar and key fixes seed ${seed}`, JSON.stringify(tally))
	assert.ok(tally.scalars >= 100 && tally.plainKeys >= 100 && tally.itemKeys >= 10, JSON.stringify(tally))
})
