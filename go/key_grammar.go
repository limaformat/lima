package lima

import "unicode/utf8"

// The general category of a code point beyond ASCII as the key grammar needs it: 1 for a letter, 2 for a mark,
// 4 for a number and 0 for any other. The table holds the first and last code point of each range and its category.
func unicodeKeyCategory(codePoint rune) uint32 {
	low, high := 0, len(unicodeKeyRanges)/3
	for low < high {
		mid := (low + high) / 2
		offset := mid * 3
		switch {
		case uint32(codePoint) < unicodeKeyRanges[offset]:
			high = mid
		case uint32(codePoint) > unicodeKeyRanges[offset+1]:
			low = mid + 1
		default:
			return unicodeKeyRanges[offset+2]
		}
	}
	return 0
}

func isKeyInitialCodePoint(c rune) bool {
	if c <= 0x7f {
		return c == '_' || c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
	}
	return unicodeKeyCategory(c)&5 != 0 // L or N
}

func isKeyCharacterCodePoint(c rune) bool {
	if c <= 0x7f {
		return isKeyInitialCodePoint(c) || c == ':' || c == '-' || c == '*'
	}
	return c == 0xb7 || unicodeKeyCategory(c) != 0 // L, M or N
}

// §3. A partial name also takes a slash after its first character (§8.1).
func isValidUnquotedKey(name string, allowSlash bool) bool {
	if len(name) == 0 {
		return false
	}
	for offset := 0; offset < len(name); {
		c, size := utf8.DecodeRuneInString(name[offset:])
		if offset == 0 {
			if !isKeyInitialCodePoint(c) {
				return false
			}
		} else if !isKeyCharacterCodePoint(c) && !(allowSlash && c == '/') {
			return false
		}
		offset += size
	}
	return true
}
