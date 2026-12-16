import { nextCodePoint } from './chars.ts'
import { UNICODE_KEY_RANGES } from './unicode-key-table.ts'

const unicodeKeyCategory = (codePoint: number): number => {
	let low = 0
	let high = UNICODE_KEY_RANGES.length / 3
	while (low < high) {
		const mid = (low + high) >>> 1
		const offset = mid * 3
		if (codePoint < UNICODE_KEY_RANGES[offset]!) high = mid
		else if (codePoint > UNICODE_KEY_RANGES[offset + 1]!) low = mid + 1
		else return UNICODE_KEY_RANGES[offset + 2]!
	}
	return 0
}

export const isKeyInitialCodePoint = (c: number): boolean => {
	if (c <= 0x7f) return c === 95 || c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122
	return (unicodeKeyCategory(c) & 5) !== 0 // L or N
}

export const isKeyCharacterCodePoint = (c: number): boolean => {
	if (c <= 0x7f) return isKeyInitialCodePoint(c) || c === 58 || c === 45 || c === 42
	return c === 0xb7 || unicodeKeyCategory(c) !== 0 // L, M or N
}

// Each ASCII letter, digit or underscore is valid at every key position.
export const asciiWordKey = /^[A-Za-z0-9_]+$/

export function isValidUnquotedKey(name: string, allowSlash = false): boolean {
	if (asciiWordKey.test(name)) return true
	if (name.length === 0) return false
	for (let offset = 0; offset < name.length;) {
		const cp = name.codePointAt(offset)!
		if (offset === 0 ? !isKeyInitialCodePoint(cp) : !isKeyCharacterCodePoint(cp) && !(allowSlash && cp === 47)) return false
		offset = nextCodePoint(name, offset)
	}
	return true
}
