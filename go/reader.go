package lima

import "strings"

// The state of one call: the caller's strictness and warning callback, the identifiers of the nodes read so far,
// and whether the call recognises references.
type reader struct {
	nodes
	strict     bool
	onWarning  func(Diagnostic)
	references bool
}

// Every plain spelling, including a recovery, retains precisely this slice.
func plain(ctx *reader, line *line, start, end int) *value {
	text := line.text[start:end]
	if tooLong(text, maxStringLength) {
		limitOf("string length", maxStringLength, line.number, text)
	}
	v := ctx.string(text)
	if ctx.references && strings.IndexByte(text, '$') >= 0 {
		v.tokens = scanTokens(text, line, start, 0)
	}
	return v
}
