import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { codepointLength } from '../src/value.ts'

describe('codepointLength', () => {
	it('returns 0 for an empty string', () => {
		assert.strictEqual(codepointLength(''), 0)
	})

	it('matches .length for pure ASCII', () => {
		assert.strictEqual(codepointLength('Hello, World!'), 'Hello, World!'.length)
	})

	it('matches .length for accented Latin/Cyrillic/CJK BMP text (no surrogate pairs needed)', () => {
		const s = 'Über Café Привет 日本語'
		assert.strictEqual(codepointLength(s), s.length)
		assert.strictEqual(codepointLength(s), [...s].length)
	})

	it('counts an astral character (surrogate pair) as one code point, not two', () => {
		const emoji = '😀' // U+1F600, encoded as a UTF-16 surrogate pair
		assert.strictEqual(emoji.length, 2)
		assert.strictEqual(codepointLength(emoji), 1)
	})

	it('counts correctly when an astral character is mixed with plain text', () => {
		const s = 'before 😀 after'
		assert.strictEqual(codepointLength(s), [...s].length)
		assert.notStrictEqual(codepointLength(s), s.length)
	})

	it('counts correctly with multiple astral characters', () => {
		const s = '😀😁😂🤣'
		assert.strictEqual(codepointLength(s), 4)
		assert.strictEqual(codepointLength(s), [...s].length)
	})
})
