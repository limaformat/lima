package lima

import "strings"

// The state of one call: the caller's strictness and warning callback, the identifiers of the nodes read so far,
// and whether the call recognises references.
type reader struct {
	nodes
	strict     bool
	onWarning  func(Diagnostic)
	references bool
	// Whether the caller's callback is running. A panic then is the caller's, and the entry point leaves it alone.
	inCallback bool
}

// Hand a warning to the caller's callback. Without a callback the warning goes nowhere (§2).
func (ctx *reader) warn(diagnostic Diagnostic) {
	if ctx.onWarning == nil {
		return
	}
	ctx.inCallback = true
	ctx.onWarning(diagnostic)
	ctx.inCallback = false
}

// Decode a quoted line, scanning only its uninterrupted runs of source characters.
func quotedText(ctx *reader, line *line, before, end int, delimiter byte, tokens *[]*token, offset int) string {
	var scan func(string, int, int)
	if ctx.references {
		scan = func(run string, physical, decoded int) {
			*tokens = append(*tokens, scanTokens(run, line, physical, offset+decoded)...)
		}
	}
	return decodeRegion(line.text, before, end, delimiter, ctx, line.number, scan)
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
