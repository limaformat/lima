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

// YAML 1.2.2 itself for a folded scalar under a top-level key, written from its productions and sharing no code with
// the reader: the text after the header line gives the value. §8.1.1.1 takes the indentation from the first line
// that is not only spaces, §8.1.3 folds text lines and keeps the breaks around lines that start with white space,
// and §8.1.1.2 keeps a final break under clip only where the last content line has one.
function yamlFolded(after: string, header: '>' | '>-'): string {
	const parts = after.split('\n')
	const lines = parts.map((text, i) => ({ text, terminated: i < parts.length - 1 }))
	if (parts.at(-1) === '') lines.pop()
	const blank = (text: string) => /^ *$/.test(text)
	const spaces = (text: string) => /^ */.exec(text)![0].length
	const first = lines.findIndex(line => !blank(line.text))
	const indent = first < 0 ? 0 : spaces(lines[first].text)
	// A top-level key has indentation zero, and content is indented by at least one space more.
	if (indent === 0) return ''
	let value = ''
	let empties = 0
	let previous: { spaced: boolean; terminated: boolean } | undefined
	for (const line of lines) {
		if (!blank(line.text) && spaces(line.text) < indent) break
		const content = line.text.slice(indent)
		if (content === '') {
			empties++
			continue
		}
		const spaced = /^[ \t]/.test(content)
		if (!previous) value += '\n'.repeat(empties)
		else if (spaced || previous.spaced) value += '\n'.repeat(empties + 1)
		else value += empties === 0 ? ' ' : '\n'.repeat(empties)
		value += content
		previous = { spaced, terminated: line.terminated }
		empties = 0
	}
	return header === '>' && previous?.terminated ? value + '\n' : value
}

// §5.3 step 5. Non-strict mode reads a folded body as YAML 1.2.2 does and reports nothing but the header: its lines
// and indentation, with a tab as content, its folding and its final break, with and without one at the end of input.
test('folded block scalars read as YAML 1.2.2 reads them', () => {
	// The two spellings of the end of input, stated from YAML's chomping rule itself.
	for (const [source, value] of [['value: >\n  a', 'a'], ['value: >\n  a\n', 'a\n'], ['value: >-\n  a', 'a'], ['value: >-\n  a\n', 'a'],
		['value: >\n  a\n  ', 'a\n'], ['value: >\n  a\n    ', 'a\n  '], ['value: >-\n  \t\n    a\n', '\t\n  a'], ['value: >-\n  \t\n', '\t']])
		assert.equal(parseCore(source, { strict: false }).value, value, JSON.stringify(source))
	let cases = 0
	for (const header of ['>', '>-'] as const) {
		for (const body of ['', '\n', '  a  ', '\n  a\t \n\n    b', '  a\n    ', '  a\n \n    \n  b  ', '  \tb\n  c', '    a\n  # detail',
			'  a\n  b\n  c', '  a\n\n  b\n\n\n  c', '  a\n   b\n  c', '  a\n\n   b\n\n  c', '  \n  a\n   \n   b\n\n   c\n  d',
			'  ^^a\n  ^^b', '\n\n  a\n  b\n\n', '  a\n  \tb\n\n  \tc\n  d', '  \t\n    a', '  \t', '\n  \t \n  a', '  a\n  \t\n  b',
			'  a\n   \t\n\n  b', ' a\n  \t\n b', '  a\n\n', '   a\n    \n   b\n     ']) {
			for (const ending of ['', '\n', '\n\n\n', '\nnext: field']) {
				const source = 'value: ' + header + '\n' + body + ending
				const warnings: Diagnostic[] = []
				assert.equal(parseCore(source, { strict: false, onWarning: w => warnings.push(w) }).value, yamlFolded(body + ending, header), JSON.stringify(source))
				assert.deepEqual(warnings.map(({ code, line }) => [code, line]), [['UNSUPPORTED_YAML', 1]], JSON.stringify(source))
				cases++
			}
		}
	}
	assert.equal(cases, 192)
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

// §5.3 step 2 and §7. Every body line is diagnosed before the lines are joined, so a report on a later line precedes
// the length of the string, in both kinds of body.
test('body diagnostics precede the string bound', () => {
	const long = 'a'.repeat(16385)
	assert.throws(() => parseCore(`x: |-\n  ${long}\n\t\n`), { code: 'INVALID_INDENTATION', line: 3 })
	for (const [source, expected] of [
		[`x: |-\n  ${long}\n\t\n`, [['INVALID_INDENTATION', 3]]],
		[`x: |\n     \n  ${long}\n  \t\n`, [['INVALID_INDENTATION', 2], ['INVALID_INDENTATION', 4]]],
		[`x: >-\n     \n  ${long}\n`, [['UNSUPPORTED_YAML', 1], ['INVALID_INDENTATION', 2]]],
	] as const) {
		const warnings: [string, number][] = []
		assert.throws(() => parseCore(source, { strict: false, onWarning: w => warnings.push([w.code, w.line]) }), { code: 'RESOURCE_LIMIT', line: 1 })
		assert.deepEqual(warnings, expected)
	}
})
