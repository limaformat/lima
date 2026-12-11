package lima_test

import (
	"encoding/json"
	"strings"
	"testing"

	lima "github.com/limaformat/lima/go/v2"
)

// The decisions of the front matter fences companion (docs/front-matter-fences.md), one by one, through
// SplitFrontMatter. Its sections and steps are cited. The fences suite and the differential run against the
// TypeScript reference run through the probe.

func withoutFrontMatter(input string) lima.FrontMatterSplit {
	return lima.FrontMatterSplit{Kind: lima.FrontMatterNone, Body: input}
}

func withFrontMatter(document, body string, documentStart, documentEnd, bodyStart int) lima.FrontMatterSplit {
	return lima.FrontMatterSplit{Kind: lima.FrontMatterPresent, Document: document, Body: body, DocumentStartLine: 2,
		DocumentStart: documentStart, DocumentEnd: documentEnd, BodyStart: bodyStart}
}

// A finding without its hint, whose wording is free (§3).
func unclosed(column int) lima.FrontMatterSplit {
	return lima.FrontMatterSplit{Kind: lima.FrontMatterMalformed,
		Finding: lima.FrontMatterFinding{ID: "frontmatter/unclosed", Line: 1, Column: column}}
}

// The split of an input, with the hint of a finding checked and then left out: it asks for a closing --- (§2 step 5).
func split(t *testing.T, input string) lima.FrontMatterSplit {
	t.Helper()
	result := lima.SplitFrontMatter(input)
	if result.Kind == lima.FrontMatterMalformed {
		if !strings.HasPrefix(result.Finding.Hint, "Close the front matter with a line ---") {
			t.Errorf("SplitFrontMatter(%q): the hint %q does not ask for a closing ---", input, result.Finding.Hint)
		}
		result.Finding.Hint = ""
	}
	return result
}

func TestCRLFCROrLFEndsALine(t *testing.T) {
	for _, lineBreak := range []string{"\n", "\r\n", "\r"} {
		input := strings.Join([]string{"---", "a: 1", "---", "body", ""}, lineBreak)
		n := len(lineBreak)
		equal(t, split(t, input), withFrontMatter("a: 1"+lineBreak, "body"+lineBreak, 3+n, 7+2*n, 10+3*n))
	}
	// A lone CR ends a fence line among lines that end in LF.
	equal(t, split(t, "---\na: 1\n---\rbody\n"), withFrontMatter("a: 1\n", "body\n", 4, 9, 13))
	// No other character ends a line, so the fence line after one stays in its line of the document.
	for _, other := range []string{"\v", "\f", "\x1c", "\x1d", "\x1e", "\u0085", "\u2028", "\u2029"} {
		document := "a: 1" + other + "---\n"
		equal(t, split(t, "---\n"+document+"---\n"), withFrontMatter(document, "", 4, 4+len(document), 8+len(document)))
	}
}

func TestOneByteOrderMarkBeforeTheOpenerIsPassedOver(t *testing.T) {
	// The mark is three bytes and one code point: the offsets count its bytes, and the finding's column counts it once.
	equal(t, split(t, "\ufeff---\na: 1\n---\nbody"), withFrontMatter("a: 1\n", "body", 7, 12, 16))
	equal(t, split(t, "\ufeff---\na: 1\n"), unclosed(2))
	// Only one mark, and only on the first line.
	equal(t, split(t, "\ufeff\ufeff---\n---\n"), withoutFrontMatter("\ufeff\ufeff---\n---\n"))
	equal(t, split(t, "---\na: 1\n\ufeff---\n"), unclosed(1))
}

func TestThreeHyphensAndPaddingAloneMakeAFenceLine(t *testing.T) {
	// Spaces alone, tabs alone, or both in any order pad the opener and the closer.
	for _, padding := range []string{" ", "\t", " \t", "\t ", "  \t\t "} {
		n := len(padding)
		input := "---" + padding + "\na: 1\n---" + padding + "\nbody"
		equal(t, split(t, input), withFrontMatter("a: 1\n", "body", 4+n, 9+n, 13+2*n))
	}
	// A line near a fence is no fence line: it opens nothing as the first line, and stays in the document.
	for _, nearFence := range []string{
		// Another marker or another count of hyphens: the end of a YAML document, a thematic break, TOML's fence.
		"...", "***", "+++", "-", "--", "----",
		// Hyphens apart, or two and another character.
		"- - -", "-- -", "-\t--", "--x",
		// Other whitespace or a control after the hyphens, which pads no fence line.
		"---\v", "---\f", "---\x00", "---\u0085", "---\u00a0", "---\u3000", "---\ufeff",
		// An indent, or text after the hyphens or after the padding.
		" ---", "\t---", "---lima", "--- #", "---\tx",
	} {
		equal(t, split(t, nearFence+"\n---\n"), withoutFrontMatter(nearFence+"\n---\n"))
		document := "a: 1\n" + nearFence + "\n"
		equal(t, split(t, "---\n"+document+"---\n"), withFrontMatter(document, "", 4, 4+len(document), 8+len(document)))
	}
}

func TestOnlyTheFirstLineOpensAndTheFirstFenceLineCloses(t *testing.T) {
	// A fence line after a blank line or after prose opens nothing.
	equal(t, split(t, "\n---\na: 1\n---\n"), withoutFrontMatter("\n---\na: 1\n---\n"))
	equal(t, split(t, "# Notes\n---\na: 1\n---\n"), withoutFrontMatter("# Notes\n---\na: 1\n---\n"))
	// The first fence line after the opener closes, also the line right after it, and a later one is Markdown.
	equal(t, split(t, "---\na: 1\n---\nbody\n---\n"), withFrontMatter("a: 1\n", "body\n---\n", 4, 9, 13))
	equal(t, split(t, "---\n---\n---\n"), withFrontMatter("", "---\n", 4, 4, 8))
}

func TestTheDocumentKeepsTheLineBreakBeforeTheCloser(t *testing.T) {
	result := split(t, "---\nnote: >\n  folded\n---\nbody")
	equal(t, result, withFrontMatter("note: >\n  folded\n", "body", 4, 21, 25))
	// A folded body ends with the line break that ends its last line.
	page, err := lima.ParseCore(result.Document, lima.CoreOptions{Lenient: true})
	equal(t, err, nil)
	equal(t, page["note"], "folded\n")
	// A closing line at the end of the input closes, and the body starts after it.
	equal(t, split(t, "---\na: 1\n--- \t"), withFrontMatter("a: 1\n", "", 4, 9, 14))
}

func TestAnOpenerWithoutACloserIsMalformed(t *testing.T) {
	for _, input := range []string{"---", "---\n", "---\r\na: 1\r\n", "--- \t\na: 1\n----\n--- #\n...\n"} {
		equal(t, split(t, input), unclosed(1))
	}
}

func TestTheDocumentAndTheBodyAreTheInputAsItIs(t *testing.T) {
	// U+0000 stays, and a decomposed character stays decomposed.
	document, body := "name: Jose\u0301\x00\n", "\x00e\u0301\n"
	input := "---\n" + document + "---\n" + body
	equal(t, split(t, input), withFrontMatter(document, body, 4, 4+len(document), 8+len(document)))
	// A byte slice is copied: a change to it after the call reaches neither the document nor the body.
	file := []byte(input)
	result := lima.SplitFrontMatter(file)
	for i := range file {
		file[i] = '-'
	}
	equal(t, result, withFrontMatter(document, body, 4, 4+len(document), 8+len(document)))
}

func TestOffsetsCountBytes(t *testing.T) {
	// The worked example of §4. In UTF-16 code units the boundaries are 6, 23 and 28, and in code points 6, 22 and
	// 27. The byte order mark is three bytes and the emoji four.
	input := "\ufeff---\r\nkey: [\U0001F600, 1.10]\r\n---\r\nbody"
	result := split(t, input)
	equal(t, result, withFrontMatter("key: [\U0001F600, 1.10]\r\n", "body", 8, 27, 32))
	equal(t, input[result.DocumentStart:result.DocumentEnd], result.Document)
	equal(t, input[result.BodyStart:], result.Body)
	// The same bytes as a byte slice split at the same offsets.
	equal(t, lima.SplitFrontMatter([]byte(input)), lima.SplitFrontMatter(input))
}

// Go's types admit a string, a byte slice or a type defined on either, so the call error of a binding that takes
// any value cannot occur. The split takes every input of those types.
func TestEveryInputSplits(t *testing.T) {
	// A nil byte slice is the empty input, one empty line, which opens nothing.
	equal(t, lima.SplitFrontMatter([]byte(nil)), withoutFrontMatter(""))
	equal(t, lima.SplitFrontMatter(json.RawMessage("---\n---\n")), withFrontMatter("", "", 4, 4, 8))
	// Bytes that are not UTF-8 are neither checked nor changed. The reader refuses them in the document.
	result := split(t, "---\na: \xff\n---\n\xed\xa0\x80 body\n")
	equal(t, result, withFrontMatter("a: \xff\n", "\xed\xa0\x80 body\n", 4, 9, 13))
	_, err := lima.ParseCore(result.Document, lima.CoreOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidDocument, Line: 1})
	// On the first line they make no fence line, and neither does part of a byte order mark.
	equal(t, split(t, "---\xff\n---\n"), withoutFrontMatter("---\xff\n---\n"))
	equal(t, split(t, "\xef\xbb---\n---\n"), withoutFrontMatter("\xef\xbb---\n---\n"))
}
