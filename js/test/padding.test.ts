import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skipPadding, skipSpace, trimEnd, trimPadding, white } from '../src/chars.ts'
import { checkPadding } from '../src/errors.ts'
import { parseCore } from '../src/index.ts'
import { reader } from '../src/reader.ts'

test('the whitespace fast path agrees with the full character class', () => {
	for (let code = 0; code <= 0xffff; code++) {
		const character = String.fromCharCode(code)
		assert.equal(white(character, 0), /\s/.test(character), 'U+' + code.toString(16))
	}
	assert.equal(white('', 0), false)
})

test('padding and whitespace scans stay inside the specified slice', () => {
	const text = '  \t\u00a0 \t '
	for (let start = 0; start <= text.length; start++) {
		for (let end = start; end <= text.length; end++) {
			const slice = text.slice(start, end)
			assert.equal(skipSpace(text, start, end), end - slice.trimStart().length)
			assert.equal(trimEnd(text, start, end), start + slice.trimEnd().length)
			assert.equal(skipPadding(text, start, end), end - slice.replace(/^[ \t]+/, '').length)
			assert.equal(trimPadding(text, start, end), start + slice.replace(/[ \t]+$/, '').length)
		}
	}
})

test('a padding boundary contains only whitespace', () => {
	for (const run of ['x', ' \t\u00a0x']) {
		for (const strict of [true, false]) {
			assert.throws(() => checkPadding(run, 0, run.length, reader({ strict, references: false }), 1), /Expected whitespace at a padding boundary/)
		}
	}
})

test('wide whitespace diagnostics name the character at the boundary', () => {
	for (const c of ['\v', '\f', '\u00a0', '\u1680', '\u2000', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff']) {
		const cp = 'U+' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
		for (const input of ['a: true' + c, 'a: b' + c + '#c', 'a' + c + ': b', 'a:\n  -' + c + 'b']) {
			assert.throws(() => parseCore(input), (e: Error) => e.message.includes(cp))
			const messages: string[] = []
			parseCore(input, { strict: false, onWarning: w => { if (w.code === 'UNSUPPORTED_YAML') messages.push(w.message) } })
			assert.equal(messages.length, 1)
			assert.ok(messages[0].includes(cp))
		}
	}
})

// §4.1 step 3. Each hash after a matched closer asks whether only whitespace follows that closer. Reading that run
// again for every hash would be quadratic in a valid document; the first hash settles it.
test('the comment scan reads the whitespace after a closer once, however many hashes follow', () => {
	const read = String.prototype.charCodeAt
	for (const n of [512, 2048]) {
		const text = 'k: [a{}' + ' '.repeat(n) + 'x' + '#'.repeat(n) + ']'
		let reads = 0
		String.prototype.charCodeAt = function (this: string, i: number) {
			reads++
			return read.call(this, i)
		}
		try {
			assert.deepEqual(parseCore(text).k, ['a{}' + ' '.repeat(n) + 'x' + '#'.repeat(n)])
		} finally {
			String.prototype.charCodeAt = read
		}
		assert.ok(reads <= 2 * text.length, `${reads} character reads for ${text.length} characters`)
	}
})
