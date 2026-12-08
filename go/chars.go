package lima

import (
	"strings"
	"unicode/utf8"
)

// Scanners keep byte offsets at character boundaries so retained text is a slice of the source. A Go string is
// UTF-8: an ASCII delimiter occupies one byte and never occurs inside another character. Zero marks the end of
// the line, and no scanner looks for U+0000.
func lookAhead(text string, offset int) byte {
	if offset < len(text) {
		return text[offset]
	}
	return 0
}

func nextCodePoint(text string, offset int) int {
	_, size := utf8.DecodeRuneInString(text[offset:])
	return offset + size
}

// The first c at or after from, or -1. An offset past the end finds nothing.
func indexFrom(text string, c byte, from int) int {
	if from >= len(text) {
		return -1
	}
	i := strings.IndexByte(text[from:], c)
	if i < 0 {
		return -1
	}
	return from + i
}

// §1. The whitespace set.
func whitespace(c rune) bool {
	switch {
	case c == ' ' || c >= 0x09 && c <= 0x0d:
		return true
	// U+00A0 is the first non-ASCII whitespace character.
	case c < 0xa0:
		return false
	}
	return c == 0xa0 || c == 0x1680 || c >= 0x2000 && c <= 0x200a || c == 0x2028 || c == 0x2029 ||
		c == 0x202f || c == 0x205f || c == 0x3000 || c == 0xfeff
}

// The width in bytes of the whitespace character at offset, or zero when the character there is not whitespace.
func whiteAt(text string, offset int) int {
	c, size := utf8.DecodeRuneInString(text[offset:])
	if whitespace(c) {
		return size
	}
	return 0
}

// The width in bytes of the whitespace character that ends at offset, or zero.
func whiteBefore(text string, offset int) int {
	c, size := utf8.DecodeLastRuneInString(text[:offset])
	if whitespace(c) {
		return size
	}
	return 0
}

func white(text string, offset int) bool {
	return whiteAt(text, offset) > 0
}

func skipSpace(text string, start, end int) int {
	for start < end {
		width := whiteAt(text, start)
		if width == 0 {
			break
		}
		start += width
	}
	return start
}

func trimEnd(text string, start, end int) int {
	for end > start {
		width := whiteBefore(text, end)
		if width == 0 {
			break
		}
		end -= width
	}
	return end
}

// The text without the whitespace at both of its ends.
func trim(text string) string {
	start := skipSpace(text, 0, len(text))
	return text[start:trimEnd(text, start, len(text))]
}

func padding(text string, offset int) bool {
	c := lookAhead(text, offset)
	return c == ' ' || c == '\t'
}

func skipPadding(text string, start, end int) int {
	for start < end && padding(text, start) {
		start++
	}
	return start
}

func trimPadding(text string, start, end int) int {
	for end > start && padding(text, end-1) {
		end--
	}
	return end
}

// §1. An empty line contains only spaces and tabs, possibly none.
func emptyLine(text string) bool {
	return skipPadding(text, 0, len(text)) == len(text)
}

// §4.1 step 3. The comment boundary of one slice, found from left to right: a hash outside quoted regions starts a
// comment at the start of the slice or after padding. Other whitespace before a hash is text (§1), and its offset
// is reported to onWide.
type commentScan struct {
	start  int
	onWide func(offset int)
}

func startsComment(text string, scan *commentScan, i int) bool {
	if i == scan.start || padding(text, i-1) {
		return true
	}
	if width := whiteBefore(text, i); width > 0 && scan.onWide != nil {
		scan.onWide(i - width)
	}
	return false
}

// The first comment at or after from, or the line end.
func commentStart(text string, scan *commentScan, from int) int {
	for i := indexFrom(text, '#', from); i >= 0; i = indexFrom(text, '#', i+1) {
		if startsComment(text, scan, i) {
			return i
		}
	}
	return len(text)
}
