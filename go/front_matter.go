package lima

import "strings"

// Front matter fences 1.0 (https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md): split a
// Markdown file at its front matter fences. Lima reads the text between them, and this companion says where they
// stand. The sections and steps in this file are the companion's.

// FrontMatterKind is the kind of a split (§3).
type FrontMatterKind string

// The kinds of §3.
const (
	// FrontMatterNone is a file whose first line opens no front matter.
	FrontMatterNone FrontMatterKind = "none"
	// FrontMatterPresent is a file with front matter between two fence lines.
	FrontMatterPresent FrontMatterKind = "present"
	// FrontMatterMalformed is a file whose front matter no fence line closes.
	FrontMatterMalformed FrontMatterKind = "malformed"
)

// FrontMatterFinding is the finding of an opening fence that no fence closes (§2 step 5).
type FrontMatterFinding struct {
	// ID is "frontmatter/unclosed".
	ID string
	// Line is the one-based line of the first hyphen of the opening fence.
	Line int
	// Column is the one-based column of that hyphen in code points: 2 after a byte order mark.
	Column int
	// Hint asks for a closing ---. Its wording is not part of the contract.
	Hint string
}

// FrontMatterSplit is the result of SplitFrontMatter (§3). Kind says which fields are set, and every field that its
// kind does not list holds its zero value: FrontMatterNone sets Body, FrontMatterPresent every field but Finding, and
// FrontMatterMalformed sets Finding.
//
// Offsets count bytes from the start of the input, and an end is exclusive: input[DocumentStart:DocumentEnd] is the
// document and input[BodyStart:] the body, for a string and for a byte slice.
type FrontMatterSplit struct {
	Kind FrontMatterKind
	// Document is the text between the fence lines, with the line break before the closing line.
	Document string
	// Body is the Markdown: the whole input for FrontMatterNone, and the text after the closing line and its line
	// break for FrontMatterPresent.
	Body string
	// DocumentStartLine is the one-based line of the input on which the document starts.
	DocumentStartLine int
	DocumentStart     int
	DocumentEnd       int
	BodyStart         int
	Finding           FrontMatterFinding
}

const frontMatterHint = "Close the front matter with a line ---, or write a thematic break at the start of the Markdown as ***"

// SplitFrontMatter splits a Markdown file at its front matter fences, in one pass over its physical lines (§2). The
// input is the whole file, a string or a byte slice, or a value of a type defined on either. A byte slice is copied,
// and the document and the body are strings.
//
// The split reads line breaks, hyphens, spaces, tabs and a leading byte order mark, and neither checks nor changes
// the rest of the text: bytes that are not UTF-8 stay in the document or the body, and ParseCore refuses them in the
// document. A diagnostic at line l of the document lies at line DocumentStartLine + l - 1 of the input, in the same
// column (§4).
func SplitFrontMatter[Text ~string | ~[]byte](input Text) FrontMatterSplit {
	text := string(input)
	openerEnd, documentStart := physicalLine(text, 0)
	// Step 2: one byte order mark is passed over, on the first line only.
	opener := text[:openerEnd]
	byteOrderMark := strings.HasPrefix(opener, "\ufeff")
	if !fenceLine(strings.TrimPrefix(opener, "\ufeff")) {
		return FrontMatterSplit{Kind: FrontMatterNone, Body: text}
	}
	// Step 3: the first fence line after the opener closes, also the line right after it.
	for start := documentStart; start < len(text); {
		end, next := physicalLine(text, start)
		if fenceLine(text[start:end]) {
			return FrontMatterSplit{
				Kind:     FrontMatterPresent,
				Document: text[documentStart:start],
				Body:     text[next:],
				// The opener is line 1.
				DocumentStartLine: 2,
				DocumentStart:     documentStart,
				DocumentEnd:       start,
				BodyStart:         next,
			}
		}
		start = next
	}
	// Step 5 and §4 step 4: the byte order mark is one code point before the first hyphen.
	column := 1
	if byteOrderMark {
		column = 2
	}
	return FrontMatterSplit{Kind: FrontMatterMalformed,
		Finding: FrontMatterFinding{ID: "frontmatter/unclosed", Line: 1, Column: column, Hint: frontMatterHint}}
}

// Step 1. The end of the text of the line that starts at start, and the start of the line after it: a line ends at
// CRLF, CR, LF or the end of the input.
func physicalLine(text string, start int) (end, next int) {
	end = start
	for end < len(text) && text[end] != '\n' && text[end] != '\r' {
		end++
	}
	switch {
	case lookAhead(text, end) == '\r' && lookAhead(text, end+1) == '\n':
		return end, end + 2
	case end < len(text):
		return end, end + 1
	}
	return end, end
}

// Step 2: three hyphens followed by spaces and tabs only, the whole of a line without its line break.
func fenceLine(line string) bool {
	return strings.TrimRight(line, " \t") == "---"
}
