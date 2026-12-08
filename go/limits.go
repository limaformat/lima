package lima

import (
	"fmt"
	"unicode/utf8"
)

// §7. All maxima are inclusive.
const (
	maxDocumentBytes = 65536
	maxTopEntries    = 128
	maxKeyLength     = 128
	maxStringLength  = 16384
	maxDepth         = 16
	maxPartialCount  = 128
	maxPartialNodes  = 4096
	maxResultNodes   = 65536
	maxEdges         = 8
)

// §6 step 3. The largest integer whose neighbours binary64 also represents exactly.
const maxSafeInteger = 1<<53 - 1

func limit(quantity string, maximum, line int) {
	overLimit(fmt.Sprintf("%s exceeds %d", quantity, maximum), line)
}

// A limit that shows the source text over it.
func limitOf(quantity string, maximum, line int, source string) {
	overLimit(fmt.Sprintf("%s exceeds %d: %s", quantity, maximum, quotePreview(source)), line)
}

func overLimit(detail string, line int) {
	refuse(Diagnostic{Code: ResourceLimit, Line: line, Message: lineMessage(line, detail, "")})
}

func codePointCount(text string) int {
	return utf8.RuneCountInString(text)
}

// An encoded string occupies at least one byte per code point.
func tooLong(text string, maximum int) bool {
	return len(text) > maximum && codePointCount(text) > maximum
}
