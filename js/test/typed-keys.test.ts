import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isKeyInitialCodePoint, isKeyCharacterCodePoint, isValidUnquotedKey } from '../src/key-grammar.ts'
import { keyAt } from '../src/keys.ts'
import { keyRequiresQuotes } from '../src/scalars.ts'

test('key classification with a prefix check agrees with the full scalar grammar', () => {
	const suffixes = ['', 'ield', 'rue', 'RUE', 'alse', 'ALSE', 'ull', 'ULL',
		'0', '01', 'o17', 'x1F', '.0', '1e3', '.Inf', 'NaN', '9999999999999999',
		'024-02-29', '024-02-29T12:00:00Z', '024-2-29 12:00']
	const initials = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
	for (const first of [...initials, 'é', '章', '𐐀']) {
		for (const suffix of suffixes) {
			const key = first + suffix
			assert.equal(keyAt(key + ': value', 0, key.length).typed, keyRequiresQuotes(key), key)
		}
	}
})

test('ASCII key validation agrees with the character rules at each position', () => {
	for (let code = 0; code <= 0x7f; code++) {
		const c = String.fromCharCode(code)
		assert.equal(isValidUnquotedKey(c + 'A'), isKeyInitialCodePoint(code))
		for (const slash of [false, true]) {
			assert.equal(isValidUnquotedKey('Z' + c, slash), isKeyCharacterCodePoint(code) || (slash && c === '/'))
		}
	}
})
