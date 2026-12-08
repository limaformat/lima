import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skipPadding, skipSpace, trimEnd, trimPadding } from '../src/chars.ts'
import { parseCore } from '../src/index.ts'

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

test('wide whitespace diagnostics name the character at the boundary', () => {
	for (const c of ['\v', '\f', '\u00a0', '\u1680', '\u2000', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff']) {
		const cp = 'U+' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
		for (const input of ['a: true' + c, 'a: b' + c + '#c', 'a' + c + ': b', 'a:\n  -' + c + 'b']) {
			assert.throws(() => parseCore(input), (e: Error) => e.message.includes(cp))
			const messages: string[] = []
			parseCore(input, { strict: false, onWarning: w => messages.push(w.message) })
			assert.equal(messages.length, 1)
			assert.ok(messages[0].includes(cp))
		}
	}
})
