import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from 'js-yaml'
import { parseCore } from '../src/api.ts'
import type { Diagnostic } from '../src/errors.ts'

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

// §5.3 step 5. YAML 1.2.2 defines a folded body, and the corpus holds the cases of the YAML test suite that decide
// its reading. This matrix adds breadth with js-yaml, which reads these documents as the suite does: lines and
// indentation, with a tab as content, folding and chomping. js-yaml differs in one place, which the compatibility
// tests pin: after a clip body whose last line ends the input it supplies a line break. Those documents are left out.
const foldedBodies = ['', '\n', '  a  ', '\n  a\t \n\n    b', '  a\n    ', '  a\n \n    \n  b  ', '  \tb\n  c', '    a\n  # detail',
	'  a\n  b\n  c', '  a\n\n  b\n\n\n  c', '  a\n   b\n  c', '  a\n\n   b\n\n  c', '  \n  a\n   \n   b\n\n   c\n  d',
	'  ^^a\n  ^^b', '\n\n  a\n  b\n\n', '  a\n  \tb\n\n  \tc\n  d', '  \t\n    a', '  \t', '\n  \t \n  a', '  a\n  \t\n  b',
	'  a\n   \t\n\n  b', ' a\n  \t\n b', '  a\n\n', '   a\n    \n   b\n     ', '  \n  # text\n # comment', ' \n  \n  # text']

test('folded block scalars agree with js-yaml', () => {
	let compared = 0
	for (const header of ['>', '>-']) {
		for (const body of foldedBodies) {
			for (const ending of ['', '\n', '\n\n\n', '\nnext: field\n']) {
				const source = 'value: ' + header + '\n' + body + ending
				if (header === '>' && !source.endsWith('\n')) continue
				const warnings: Diagnostic[] = []
				assert.deepEqual({ ...parseCore(source, { strict: false, onWarning: w => warnings.push(w) }) }, load(source), JSON.stringify(source))
				assert.deepEqual(warnings.map(({ code, line }) => [code, line]), [['UNSUPPORTED_YAML', 1]], JSON.stringify(source))
				compared++
			}
		}
	}
	assert.equal(compared, 186)
})

// A leading empty line with more spaces than the first content line: YAML 1.2.2 §8.1.1.1 rejects the body, as the
// YAML test suite and js-yaml do, also where that content line starts with a hash. Lima reads no body. The header
// is a string, and each line after it is read on its own: a deeper line is skipped with a warning, and an empty
// line or a comment is no content.
test('a folded body that YAML rejects leaves the header as a string', () => {
	const rejected: [body: string, skipped: number[]][] = [['   \n  a', [3]], ['    \n\n  a\n  b', [4, 5]], ['   \n  # tail', []],
		[' \n  \n   \n invalid', [5]], [' \n  \n   \n # comment', []], ['  \n   \n  a', [4]]]
	for (const header of ['>', '>-']) {
		for (const [body, skipped] of rejected) {
			for (const ending of ['', '\n', '\nnext: field\n']) {
				const source = 'value: ' + header + '\n' + body + ending
				assert.throws(() => load(source), JSON.stringify(source))
				assert.throws(() => parseCore(source), { code: 'UNSUPPORTED_YAML', line: 1 })
				const warnings: Diagnostic[] = []
				assert.deepEqual({ ...parseCore(source, { strict: false, onWarning: w => warnings.push(w) }) },
					ending.length > 1 ? { value: header, next: 'field' } : { value: header }, JSON.stringify(source))
				assert.deepEqual(warnings.map(({ code, line }) => [code, line]),
					[['UNSUPPORTED_YAML', 1], ...skipped.map(line => ['INVALID_INDENTATION', line])], JSON.stringify(source))
				assert.match(warnings[0].message, /\| or \|-.*\^\^/)
			}
		}
	}
	// No string is built from a rejected body, so a long line in it meets no string bound.
	const long = 'a'.repeat(16385)
	assert.deepEqual({ ...parseCore(`x: >-\n     \n  ${long}\n`, { strict: false }) }, { x: '>-' })
	assert.deepEqual({ ...parseCore(`x: >\n   \n  # ${long}\nnext: field\n`, { strict: false }) }, { x: '>', next: 'field' })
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
		const warnings: Diagnostic[] = []
		const folded = header === '>' || header === '>-'
		// On recovery only the two folded headers take the body. The line under any other header is skipped.
		assert.equal(parseCore(source, { strict: false, onWarning: w => warnings.push(w) }).value, folded ? 'body' : header)
		assert.deepEqual(warnings.map(({ code, line }) => [code, line]),
			folded ? [['UNSUPPORTED_YAML', 1]] : [['UNSUPPORTED_YAML', 1], ['INVALID_INDENTATION', 2]])
		assert.match(warnings[0].message, /\| or \|-.*\^\^/)
	}
})

// §5.3 step 5 and §7. The breaks and spaces that folding emits count toward the string bound, and the limit names
// the header's line after the header has warned.
test('a folded body is measured with the characters folding emits', () => {
	const line = 'x'.repeat(127)
	const body = (header: string, last: string) => `k: ${header}\n` + Array.from({ length: 127 }, () => '  ' + line).join('\n') + '\n  ' + last
	// 127 lines of 127 characters and a last line of 128, with 127 spaces between them: 16,384 in all.
	const fits = body('>-', 'y'.repeat(128))
	assert.equal(parseCore<{ k: string }>(fits, { strict: false }).k.length, 16384)
	const warnings: string[] = []
	assert.throws(() => parseCore(body('>-', 'y'.repeat(129)), { strict: false, onWarning: w => warnings.push(w.code) }),
		{ code: 'RESOURCE_LIMIT', line: 1 })
	assert.deepEqual(warnings, ['UNSUPPORTED_YAML'])
	// Clip counts the final break only where the input has it: the same lines fit at the end of input and are one
	// character too long with a line break after them, also when only empty lines follow.
	assert.equal(parseCore<{ k: string }>(body('>', 'y'.repeat(128)), { strict: false }).k.length, 16384)
	assert.equal(parseCore<{ k: string }>(body('>', 'y'.repeat(127)) + '\n', { strict: false }).k.length, 16384)
	for (const ending of ['\n', '\n\n', '\n  \nnext: 1'])
		assert.throws(() => parseCore(body('>', 'y'.repeat(128)) + ending, { strict: false }), { code: 'RESOURCE_LIMIT', line: 1 })
	// A kept break counts once for each empty line, and one more beside a more indented line.
	const kept = 'k: >\n  a\n\n\n  b\n   c\n  d'
	assert.equal(parseCore<{ k: string }>(kept, { strict: false }).k, 'a\n\nb\n c\nd')
	assert.equal(parseCore<{ k: string }>(kept + '\n', { strict: false }).k, 'a\n\nb\n c\nd\n')
})

// §5.3 step 2 and §7. Every line of a literal body is diagnosed before the lines are joined, so a report on a later
// line precedes the length of the string.
test('body diagnostics precede the string bound', () => {
	const long = 'a'.repeat(16385)
	assert.throws(() => parseCore(`x: |-\n  ${long}\n\t\n`), { code: 'INVALID_INDENTATION', line: 3 })
	for (const [source, expected] of [
		[`x: |-\n  ${long}\n\t\n`, [['INVALID_INDENTATION', 3]]],
		[`x: |\n     \n  ${long}\n  \t\n`, [['INVALID_INDENTATION', 2], ['INVALID_INDENTATION', 4]]],
	] as const) {
		const warnings: [string, number][] = []
		assert.throws(() => parseCore(source, { strict: false, onWarning: w => warnings.push([w.code, w.line]) }), { code: 'RESOURCE_LIMIT', line: 1 })
		assert.deepEqual(warnings, expected)
	}
})
