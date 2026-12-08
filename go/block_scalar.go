package lima

import (
	"math"
	"strings"
)

type cursor struct {
	lines     []*line
	lineIndex int
}

// The margin of a block scalar whose body has no line that fixes one.
const noMargin = math.MaxInt

// The value of a block scalar while its lines are joined. Each retained line keeps its physical line and offset for
// its tokens (§9.1). A separator, the space or the line breaks that joining supplies, is outside every scanned span.
type joining struct {
	ctx    *reader
	header *line
	pieces []string
	tokens []*token
	// The length so far in code points, and in bytes.
	size  int
	bytes int
}

func (j *joining) started() bool {
	return len(j.pieces) > 0
}

// §7. The string is over the bound as soon as it would be if this line were its last, with the final break it would
// then have.
func (j *joining) add(separator, text string, line *line, physical int, finalBreak string) {
	j.size += len(separator) + codePointCount(text)
	if j.size+len(finalBreak) > maxStringLength {
		limitOf("block scalar length", maxStringLength, j.header.number, trim(j.header.text))
	}
	if j.ctx.references {
		j.tokens = append(j.tokens, scanTokens(text, line, physical, j.bytes+len(separator))...)
	}
	j.bytes += len(separator) + len(text)
	j.pieces = append(j.pieces, separator, text)
}

func (j *joining) scalar(finalBreak string) *value {
	if j.started() {
		j.pieces = append(j.pieces, finalBreak)
	}
	v := j.ctx.string(strings.Join(j.pieces, ""))
	v.tokens = j.tokens
	return v
}

// The margin a body takes from the indentation of its first text line, which must be deeper than the key's offset.
func bodyMargin(lines []*line, firstText, k int) int {
	if firstText < len(lines) && lines[firstText].indent > k {
		return lines[firstText].indent
	}
	return noMargin
}

// §5.3 steps 1–4. The body of a literal header is Lima's own.
func literalScalar(cursor *cursor, k int, header *line, ctx *reader, marker string) *value {
	lines := cursor.lines
	first := cursor.lineIndex
	// Locate the first nonempty line before assigning any indentation to blank lines.
	for cursor.lineIndex < len(lines) && emptyLine(lines[cursor.lineIndex].text) {
		cursor.lineIndex++
	}
	firstText := cursor.lineIndex
	margin := bodyMargin(lines, firstText, k)
	for cursor.lineIndex < len(lines) {
		line := lines[cursor.lineIndex]
		if line.indent < margin && !emptyLine(line.text) {
			break
		}
		cursor.lineIndex++
	}
	// Step 2 visits every body line before any is joined, so its reports precede a length failure.
	for i := first; i < cursor.lineIndex; i++ {
		line := lines[i]
		// Every nonempty body line reaches the margin in spaces (step 1).
		if emptyLine(line.text) && strings.IndexByte(line.text, '\t') >= 0 {
			refuseOrWarn(ctx, InvalidIndentation, line.number, "tab on an empty block scalar line",
				"Use only spaces on empty lines")
		} else if i < firstText && len(line.text) > margin {
			refuseOrWarn(ctx, InvalidIndentation, line.number, "excess indentation on a leading empty block scalar line",
				"Use an empty line or align it with the first text line")
		}
	}
	// Step 4. Clip supplies a final break, also at the end of input. Strip has none.
	finalBreak := ""
	if marker == "|" {
		finalBreak = "\n"
	}
	value := &joining{ctx: ctx, header: header}
	lastNonempty := false
	pendingBreaks := 0
	for i := first; i < cursor.lineIndex; i++ {
		line := lines[i]
		content := ""
		if line.indent >= margin {
			content = line.text[margin:]
		}
		if len(content) == 0 {
			pendingBreaks++
			lastNonempty = false
			continue
		}
		// Step 3. A line that starts with the join marker continues the line before it.
		join := strings.HasPrefix(content, "^^")
		text := strings.TrimPrefix(content, "^^")
		if len(text) == 0 {
			continue
		}
		separator := " "
		if !join || !lastNonempty {
			breaks := pendingBreaks
			if value.started() {
				breaks++
			}
			separator = strings.Repeat("\n", breaks)
		}
		value.add(separator, text, line, margin+len(content)-len(text), finalBreak)
		lastNonempty = true
		pendingBreaks = 0
	}
	return value.scalar(finalBreak)
}

// §5.3 step 5. YAML 1.2.2 defines the extent and the value of a folded body, and this function follows YAML's text,
// with the key's offset as the parent indentation. Returns nil where YAML rejects the body: nothing is consumed or
// reported then, and the caller reads the header as a scalar.
func foldedScalar(cursor *cursor, k int, header *line, ctx *reader, marker string) *value {
	lines := cursor.lines
	// A line of spaces only, possibly none.
	empty := func(line *line) bool { return line.indent == len(line.text) }
	// YAML §8.1.1.1. The first line that is not only spaces fixes the content indentation if it is deeper than the
	// parent, whatever its first character. An empty line before it with more spaces is an error.
	firstText := cursor.lineIndex
	longestEmpty := 0
	for ; firstText < len(lines) && empty(lines[firstText]); firstText++ {
		longestEmpty = max(longestEmpty, len(lines[firstText].text))
	}
	margin := bodyMargin(lines, firstText, k)
	if longestEmpty > margin {
		return nil
	}
	refuseOrWarn(ctx, UnsupportedYAML, header.number, "folded block scalar: "+quotePreview(marker), blockScalarHint)
	// YAML §8.1.1.2. Strip excludes the final break. Clip keeps the one that ends the last content line, and the last
	// line of the input may have none.
	finalBreak := func(last int) string {
		if marker == ">-" || last == len(lines)-1 {
			return ""
		}
		return "\n"
	}
	value := &joining{ctx: ctx, header: header}
	lastContent := firstText
	lastSpaced := false
	emptyLines := 0
	// A line with fewer leading spaces than the content has, and more than spaces, ends the scalar.
	for ; cursor.lineIndex < len(lines); cursor.lineIndex++ {
		line := lines[cursor.lineIndex]
		if line.indent < margin && !empty(line) {
			break
		}
		content := ""
		if line.indent >= margin {
			content = line.text[margin:]
		}
		if len(content) == 0 {
			emptyLines++
			continue
		}
		// YAML §8.1.3. The break between two text lines folds into a space, and each empty line between them is a
		// break. Beside a line that starts with a space or tab every break stays.
		spaced := padding(content, 0)
		var separator string
		switch {
		case !value.started():
			separator = strings.Repeat("\n", emptyLines)
		case spaced || lastSpaced:
			separator = strings.Repeat("\n", emptyLines+1)
		case emptyLines == 0:
			separator = " "
		default:
			separator = strings.Repeat("\n", emptyLines)
		}
		value.add(separator, content, line, margin, finalBreak(cursor.lineIndex))
		lastContent = cursor.lineIndex
		lastSpaced = spaced
		emptyLines = 0
	}
	return value.scalar(finalBreak(lastContent))
}
