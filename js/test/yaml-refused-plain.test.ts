import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CORE_SCHEMA, load, YAMLException } from 'js-yaml'
import { inspectCore, LimaError, parseCore } from '../src/index.ts'
import { yamlRefusedPlainFindings } from '../tooling/yaml-refused-plain.ts'

const places = {
	value: (spelling: string) => `x: ${spelling}`,
	item: (spelling: string) => `x:\n  - ${spelling}`,
	key: (spelling: string) => `${spelling}: x`,
}
const warnings = (source: string) => Array.from(yamlRefusedPlainFindings(inspectCore(source), source))

test('finds every refused spelling in a block value, item and apparent key', () => {
	const common = ['%a', '%', '% a', '>a', '> a', '@a', '@', '@ a', '`a', '`', '` a', '|a', '| a']
	const refused = {
		value: [...common, '-', '- a', 'a: b', 'a : b', 'a:', ':', ': a'],
		item: common,
		key: ['a: b', 'a : b'],
	}
	for (const place of ['value', 'item', 'key'] as const) for (const spelling of refused[place]) {
		const source = places[place](spelling)
		const [warning, ...others] = warnings(source)
		assert.ok(warning, source)
		assert.deepEqual(others, [], source)
		assert.equal(warning.ruleId, 'lint/yaml-refused-plain')
		assert.equal(warning.position.offset, place === 'value' ? 3 : place === 'item' ? 7 : source.indexOf('b'))
	}
})

test('agrees with js-yaml on printable ASCII in eight positions, subject to the YAML productions', () => {
	// YAML 1.2.2 [126] ns-plain-first excludes the [22] c-indicators in this set. js-yaml accepts them in blocks.
	const forbiddenInitial = new Set([',a', ',', ', a', ']a', ']', '] a', '}a', '}', '} a'])
	// These apparent keys are whole-line comments. load expects one document and throws on an empty stream.
	const emptyStream = new Set(['#a', '#', '# a'])
	for (let code = 32; code <= 126; code++) {
		const c = String.fromCharCode(code)
		for (const spelling of [`${c}a`, `a${c}b`, `a ${c}b`, `a${c} b`, `a ${c} b`, `a${c}`, c, `${c} a`]) {
			for (const [place, document] of Object.entries(places)) {
				const source = document(spelling)
				let quiet = true
				try { parseCore(source, { strict: true }) } catch (error) {
					if (!(error instanceof LimaError)) throw error
					quiet = false
				}
				let yamlRefuses = false
				try { load(source, { schema: CORE_SCHEMA }) } catch (error) {
					if (!(error instanceof YAMLException)) throw error
					yamlRefuses = true
				}
				const example = JSON.stringify(source)
				let refused = yamlRefuses
				if (place !== 'key' && forbiddenInitial.has(spelling)) {
					assert.equal(yamlRefuses, false, example)
					refused = true
				} else if (place === 'key' && emptyStream.has(spelling)) {
					assert.equal(yamlRefuses, true, example)
					refused = false
				}
				assert.equal(warnings(source).length, Number(quiet && refused), example)
			}
		}
	}
})

test('uses YAML separation and header syntax within a block value', () => {
	for (const spelling of ['a:\tb', '-\ta', ':\ta', '|0', '|--', '|-#a', '>+ a', '12:30: pm', 'a:b: c'])
		assert.equal(warnings(`x: ${spelling}`).length, 1, spelling)
	for (const spelling of ['"a: b"', "'@a'", 'a:b', 'a#b', '-a', ':a', '?a', 'a -', 'a %', 'a @', 'a `', '100%',
		'a #b', 'a\t#b', '|', '|-  ', '|\n  a', '|-\n  a', '>\n  a', '|+\n  a', '|2-\n  a', '| # a'])
		assert.deepEqual(warnings(`x: ${spelling}`), [], spelling)
	assert.deepEqual(warnings('a:: x\nitems: [@a, |a]\nmapping: {a: - a}\nobjects:\n  -\tkey: v'), [])
})

test('finds a block value before a comment or line break and after trimming trailing padding', () => {
	for (const source of ['x: @a # c', 'x: @a  # c', 'x: @a\r\ny: 1\r\n', 'x: @a \n'])
		assert.deepEqual(warnings(source).map(({ position }) => position), [{ line: 1, column: 4, offset: 3 }], source)
})

test('checks the YAML printable character range inside plain scalars', () => {
	for (const control of ['\u0007', '\u000b', '\u000c', '\u001f', '\u007f', '\u0080', '\u009f', '\ufffe', '\uffff']) {
		const source = `x: a${control}b`
		assert.throws(() => load(source, { schema: CORE_SCHEMA }), YAMLException)
		assert.deepEqual(warnings(source).map(({ hint }) => hint), ['Double-quote the value and escape the non-printable characters'],
			JSON.stringify(source))
	}
	assert.deepEqual(warnings('x: a\tb\u0085c\u00a0d😀'), [])
})

test('leaves a diagnosed spelling to the reader and still checks a value after a diagnosed key', () => {
	for (const source of ['x: ? a', 'x: &anchor text', 'x: @a\u00a0# b', 'x:\n  - : a', 'x:\n  - |']) {
		assert.ok(inspectCore(source).diagnostics.length > 0, source)
		assert.deepEqual(warnings(source), [], source)
	}
	assert.equal(warnings('007: @a').length, 1)
	const keyAndValue = '007: @a\u00a0'
	assert.deepEqual(inspectCore(keyAndValue).diagnostics.map(({ position }) => position), [
		{ line: 1, column: 1, offset: 0 }, { line: 1, column: 8, offset: 7 },
	])
	assert.deepEqual(warnings(keyAndValue), [])
})
