package lima

import (
	"fmt"
	"unicode/utf8"
)

type line struct {
	number       int
	text         string
	indent       int
	contentStart int
	topKey       *key
}

// §2 step 3. The text of a document: well-formed UTF-8 within the document bound. A Go string and a byte slice hold
// any bytes. An input over the bound is refused whatever it holds, so it is examined where it stands and never
// copied. An input within the bound is copied before it is checked: the readers keep slices of the text, and a
// caller can change a byte slice while its callback runs.
func documentText[Text ~string | ~[]byte](input Text) string {
	if len(input) > maxDocumentBytes {
		checkEncoding(input)
		limit("document bytes", maxDocumentBytes, 1)
	}
	text := string(input)
	// Speed only: most text is well-formed, and the search for a line follows a whole-text check that failed.
	if !utf8.ValidString(text) {
		checkEncoding(text)
	}
	return text
}

// Report the first byte that is not part of a well-formed UTF-8 sequence, which includes each byte of an encoded
// surrogate, at its physical line. A sequence is decoded from a copy of its four bytes at most, so the input can
// be a string or a byte slice of any size.
func checkEncoding[Text ~string | ~[]byte](input Text) {
	line := 1
	var sequence [utf8.UTFMax]byte
	for offset := 0; offset < len(input); {
		size := 1
		if c := input[offset]; c >= utf8.RuneSelf {
			var decoded rune
			decoded, size = utf8.DecodeRune(sequence[:copy(sequence[:], input[offset:])])
			if decoded == utf8.RuneError && size == 1 {
				refuse(Diagnostic{Code: InvalidDocument, Line: line,
					Message: lineMessage(line, fmt.Sprintf("ill-formed UTF-8: byte 0x%02X", c), "")})
			}
		} else if c == '\n' || c == '\r' && (offset+1 == len(input) || input[offset+1] != '\n') {
			line++
		}
		offset += size
	}
}

// The lines of a text that documentText has accepted.
func documentLines(input string) []*line {
	var lines []*line
	count := 0
	for start, end := 0, 0; end <= len(input); end++ {
		if end < len(input) && input[end] != '\n' && input[end] != '\r' {
			continue
		}
		// Structural readers trim their slices. Literal bodies need the physical text.
		text := input[start:end]
		indent := 0
		for lookAhead(text, indent) == ' ' {
			indent++
		}
		contentStart := skipPadding(text, indent, len(text))
		// §2 step 4. Speed only: reuse the lexical key in the block reader.
		var topKey *key
		if contentStart == 0 {
			topKey = blockKey(text, skipSpace(text, 0, len(text)), 0)
		}
		if topKey != nil && topKey.valid {
			if count++; count > maxTopEntries {
				limit("top-level entries", maxTopEntries, 1)
			}
		}
		lines = append(lines, &line{topKey: topKey, text: text, number: len(lines) + 1, indent: indent, contentStart: contentStart})
		// CRLF is one line break.
		if lookAhead(input, end) == '\r' && lookAhead(input, end+1) == '\n' {
			end++
		}
		start = end + 1
	}
	return lines
}
