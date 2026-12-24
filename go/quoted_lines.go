package lima

import "strings"

// The source of one line's text in a quoted value over several lines: it starts after the offset before, and
// separator joins it to the text so far.
type quotedPiece struct {
	line        *line
	before, end int
	separator   string
}

// §5.5. On recovery, a quoted value of a block entry or item that its line leaves open is the scalar YAML 1.2.2 reads
// over the following lines. Its extent and its folding are YAML's (§7.3.1, §7.3.2 and §6.5), and §3.1 finds the
// closing quote and decodes the text of each line. The quote stands at the offset start of the line opening, in a
// collection whose members stand at the offset p, and the cursor is at the line after it. Returns nil where no such
// value begins or YAML rejects the scalar: nothing is consumed or reported then, and the caller reads the line alone.
func quotedLines(cursor *cursor, p int, opening *line, start int, ctx *reader) *value {
	delimiter := lookAhead(opening.text, start)
	if ctx.strict || !quote(delimiter) {
		return nil
	}
	closing := quoteEnd(opening.text, start, len(opening.text))
	if closing < len(opening.text) {
		return nil
	}
	lines := cursor.lines
	var pieces []quotedPiece
	line := opening
	next := cursor.lineIndex
	before := start
	separator := ""
	for ; closing == len(line.text); closing = closingQuote(line.text, before, len(line.text), delimiter) {
		text := line.text
		// YAML §6.5 drops the padding before a line break. A backslash in double quotes takes the character after it
		// (§3.1): padding it takes stays, and a line break it takes is no content (YAML §7.3.1).
		end := trimPadding(text, before+1, len(text))
		backslashes := 0
		for delimiter == '"' && end-backslashes > before+1 && text[end-backslashes-1] == '\\' {
			backslashes++
		}
		escapedBreak := backslashes%2 == 1 && end == len(text)
		if escapedBreak {
			end--
		} else if backslashes%2 == 1 {
			end++
		}
		// A later line has a character of text before its next break (YAML production 115). One that holds only the
		// backslash of an escaped break has none.
		if line.number > opening.number && end == before+1 {
			return nil
		}
		pieces = append(pieces, quotedPiece{line, before, end, separator})
		// An empty line is a line break of the value. YAML's has the spaces of a text line, or nothing but spaces.
		emptyLines := 0
		for ; next < len(lines) && lines[next].contentStart == len(lines[next].text); next, emptyLines = next+1, emptyLines+1 {
			if lines[next].indent <= p && lines[next].indent < len(lines[next].text) {
				return nil
			}
		}
		// The input ends inside the quotes, or a line of text has no more leading spaces than the collection's members.
		if next == len(lines) || lines[next].indent <= p {
			return nil
		}
		line = lines[next]
		next++
		before = line.contentStart - 1
		switch {
		case emptyLines > 0:
			separator = strings.Repeat("\n", emptyLines)
		case escapedBreak:
			separator = ""
		default:
			separator = " "
		}
	}
	// After the closing quote its line holds padding and a comment at most (§4.1 step 3).
	after := skipPadding(line.text, closing+1, len(line.text))
	if after < len(line.text) && (line.text[after] != '#' || after == closing+1) {
		return nil
	}
	pieces = append(pieces, quotedPiece{line, before, closing, separator})
	refuseOrWarn(ctx, InvalidQuote, opening.number,
		"quoted value over several lines: "+quotePreview(trim(opening.text[start:])),
		"Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes")
	var tokens []*token
	var out strings.Builder
	for _, piece := range pieces {
		out.WriteString(piece.separator)
		out.WriteString(quotedText(ctx, piece.line, piece.before, piece.end, delimiter, &tokens, out.Len()))
	}
	if tooLong(out.String(), maxStringLength) {
		limitOf("string length", maxStringLength, opening.number, opening.text[start:])
	}
	cursor.lineIndex = next
	v := ctx.string(out.String())
	v.tokens = tokens
	v.quoted = true
	return v
}
