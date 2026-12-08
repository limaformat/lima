import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from 'js-yaml'
import { parseCore } from '../src/api.ts'

test('literal block whitespace and chomping agree with js-yaml', () => {
	for (const header of ['|', '|-']) {
		assert.deepEqual({ ...parseCore('value: ' + header + '\n   ') }, load('value: ' + header + '\n   '))
		for (const body of ['', '\n', '  a  ', '\n  a\t \n\n    b',
			'  a\n    ', '  a\n \n    \n  b  ', '  \tb\n  c', '    a\n  # detail', '  a\n\t# detail']) {
			for (const ending of ['', '\n', '\n\n\n', '\nnext: field']) {
				const source = 'value: ' + header + '\n' + body + ending
				assert.deepEqual({ ...parseCore(source) }, load(source), source)
			}
		}
	}
})

test('leading empty lines can reach the indentation of the first text line', () => {
	for (const marker of ['|', '|-']) {
		for (const width of [1, 2, 3]) {
			const source = 'value: ' + marker + '\n' + ' '.repeat(width) + '\n  body'
			if (width <= 2) {
				assert.deepEqual({ ...parseCore(source) }, load(source))
			} else {
				assert.throws(() => load(source))
				assert.throws(() => parseCore(source), { code: 'INVALID_INDENTATION', line: 2 })
				assert.equal(parseCore(source, { strict: false }).value, ' \nbody' + (marker === '|' ? '\n' : ''))
			}
		}
	}
})

test('a shorter leading tab that YAML reads as content needs explicit indentation', () => {
	for (const marker of ['|', '|-']) {
		for (const body of ['  \t  ', '  \t \n    b']) {
			for (const ending of ['', '\n', '\n\n\n', '\nnext: field']) {
				const source = 'value: ' + marker + '\n' + body + ending
				assert.match((load(source) as { value: string }).value, /^\t/)
				assert.throws(() => parseCore(source), { code: 'INVALID_INDENTATION', line: 2 })
				assert.equal(parseCore(source, { strict: false }).value,
					body.includes('b') ? '\nb' + (marker === '|' ? '\n' : '') : '')
			}
		}
	}
})

test('a whitespace-only literal line with a tab warns even when YAML agrees on the value', () => {
	for (const marker of ['|', '|-']) {
		for (const body of ['  a\n \n  \t\n    \n  b  ', '  \t \n  b', '    a\n  \t']) {
			for (const ending of ['', '\n', '\n\n\n', '\nnext: field']) {
				const source = 'value: ' + marker + '\n' + body + ending
				const line = source.slice(0, source.indexOf('\t')).split('\n').length
				assert.throws(() => parseCore(source), { code: 'INVALID_INDENTATION', line })
				const warnings: number[] = []
				const value = parseCore(source, { strict: false, onWarning: d => warnings.push(d.line!) })
				assert.deepEqual({ ...value }, load(source))
				assert.deepEqual(warnings, [line])
			}
		}
	}
})

test('the final LF counts toward the block scalar length limit', () => {
	const full = 'x'.repeat(16384)
	assert.equal(parseCore('value: |-\n  ' + full).value, full)
	assert.equal(parseCore('value: |\n  ' + full.slice(1)).value, full.slice(1) + '\n')
	for (const strict of [true, false]) {
		assert.throws(() => parseCore('title: test\nvalue: |\n  ' + full, { strict }),
			{ code: 'RESOURCE_LIMIT', line: 2 })
		assert.throws(() => parseCore('value: |-\n  ' + full + ' ', { strict }),
			{ code: 'RESOURCE_LIMIT', line: 1 })
	}
})

test('keep, folded and explicit indentation headers report the literal alternatives', () => {
	for (const header of ['|+', '|2', '|-2', '|2-', '>', '>-', '>+', '>2', '>+2', '>2-']) {
		const source = 'value: ' + header + '\n  body'
		assert.throws(() => parseCore(source), { code: 'UNSUPPORTED_YAML', line: 1, message: /\| or \|-.*\^\^/ })
		assert.equal(parseCore(source, { strict: false }).value, header)
	}
})
