import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockCursor } from '../src/block-cursor.ts'

describe('BlockCursor', () => {
	test('reports UTF-16 spans without splitting astral content', () => {
		const source = '  😀 value\n\tkey\n'
		const cursor = new BlockCursor(source, 0, source.length)
		assert.strictEqual(cursor.next(), true)
		assert.strictEqual(source.slice(cursor.contentStart, cursor.lineEnd), '😀 value')
		assert.strictEqual(cursor.indent, 2)
		assert.strictEqual(cursor.next(), true)
		// a leading tab is two spaces by then (§3); one that reached the cursor would start the content
		assert.strictEqual(source.slice(cursor.contentStart, cursor.lineEnd), '\tkey')
	})

	test('indents by spaces only; other whitespace starts the content, except on a blank or comment line', () => {
		for (const cp of [0x09, 0x0b, 0x0c, 0xa0, 0x1680, 0x2000, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]) {
			const ws = String.fromCharCode(cp)
			const source = ` ${ws}key\n ${ws}\n ${ws}# note\n`
			const cursor = new BlockCursor(source, 0, source.length)
			assert.strictEqual(cursor.next(), true)
			assert.strictEqual(cursor.contentStart, 1)
			assert.strictEqual(cursor.asciiIndent, 1)
			assert.strictEqual(cursor.indent, 1)
			assert.strictEqual(cursor.next(), true)
			assert.strictEqual(cursor.empty, true)
			assert.strictEqual(cursor.next(), true)
			assert.strictEqual(cursor.firstCode, 35)
		}
	})

})
