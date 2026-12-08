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

// §2 step 3. A Go string holds any bytes. Report the first byte that is not part of a well-formed UTF-8 sequence,
// which includes each byte of an encoded surrogate, at its physical line.
func checkEncoding(input string) {
	if utf8.ValidString(input) {
		return
	}
	line := 1
	for offset := 0; offset < len(input); {
		c, size := utf8.DecodeRuneInString(input[offset:])
		if c == utf8.RuneError && size == 1 {
			refuse(Diagnostic{Code: InvalidDocument, Line: line,
				Message: lineMessage(line, fmt.Sprintf("ill-formed UTF-8: byte 0x%02X", input[offset]), "")})
		}
		if c == '\n' || c == '\r' && lookAhead(input, offset+1) != '\n' {
			line++
		}
		offset += size
	}
}

func documentLines(input string) []*line {
	checkEncoding(input)
	if len(input) > maxDocumentBytes {
		limit("document bytes", maxDocumentBytes, 1)
	}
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
