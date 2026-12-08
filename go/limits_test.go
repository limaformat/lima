package lima_test

import (
	"fmt"
	"strings"
	"testing"

	lima "github.com/limaformat/lima/go/v2"
)

// §7 in Go's terms: a string is bytes, the document bound counts them and every other length counts code points.

func refusedAt(t *testing.T, document string, want lima.Diagnostic, subject string) {
	t.Helper()
	for _, lenient := range []bool{false, true} {
		_, err := lima.Parse(document, lima.ParseOptions{Lenient: lenient})
		refused := refusal(t, err)
		equal(t, fields(refused.Diagnostic), want)
		if !strings.Contains(refused.Message, subject) {
			t.Fatalf("the message %q does not name %q", refused.Message, subject)
		}
	}
}

func TestTheDocumentBoundCountsBytes(t *testing.T) {
	limit := lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}
	equal(t, parsed(t, "#"+strings.Repeat("x", 65535), lima.ParseOptions{}), map[string]any{})
	refusedAt(t, "#"+strings.Repeat("x", 65536), limit, "document bytes")
	// 32,768 code points in 65,536 bytes fit, and one more byte does not.
	equal(t, parsed(t, "#"+strings.Repeat("é", 32767)+"x", lima.ParseOptions{}), map[string]any{})
	refusedAt(t, "#"+strings.Repeat("é", 32767)+"xx", limit, "document bytes")
	_, err := lima.ParseCore([]byte("#"+strings.Repeat("é", 32768)), lima.CoreOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), limit)
	// The bound precedes every line: a document over it is not read.
	refusedAt(t, "junk\n#"+strings.Repeat("x", 65536), limit, "document bytes")
}

func TestLengthsCountCodePoints(t *testing.T) {
	// A key of 128 code points in 384 bytes, unquoted and decoded from a quoted spelling.
	key := strings.Repeat("樹", 128)
	equal(t, parsed(t, key+": 1\nm: {"+key+": 2}", lima.ParseOptions{}),
		map[string]any{key: int64(1), "m": map[string]any{key: int64(2)}})
	equal(t, parsed(t, `"`+strings.Repeat(`\u6a39`, 128)+`": 1`, lima.ParseOptions{}), map[string]any{key: int64(1)})
	refusedAt(t, "a: 1\n"+key+"樹: 1", lima.Diagnostic{Code: lima.ResourceLimit, Line: 2}, "key length")
	refusedAt(t, `"`+strings.Repeat(`\u6a39`, 129)+`": 1`, lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}, "key length")

	// A string of 16,384 code points: plain, quoted with escapes, in a block scalar and after interpolation.
	text := strings.Repeat("é", 16384)
	equal(t, parsed(t, "v: "+text, lima.ParseOptions{}), map[string]any{"v": text})
	refusedAt(t, "v: "+text+"é", lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}, "string length")
	equal(t, parsed(t, `v: "`+strings.Repeat(`\t`, 16384)+`"`, lima.ParseOptions{}), map[string]any{"v": strings.Repeat("\t", 16384)})
	refusedAt(t, `v: "`+strings.Repeat(`\t`, 16385)+`"`, lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}, "string length")
	equal(t, parsed(t, "a: 1\nv: |\n  "+text[:2*16383], lima.ParseOptions{}), map[string]any{"a": int64(1), "v": text[:2*16383] + "\n"})
	refusedAt(t, "a: 1\nv: |\n  "+text, lima.Diagnostic{Code: lima.ResourceLimit, Line: 2}, "block scalar length")
	half := strings.Repeat("é", 8192)
	equal(t, parsed(t, "h: "+half+"\nv: ${h}${h}", lima.ParseOptions{})["v"], text)
	refusedAt(t, "h: "+half+"\nv: ${h}${h}é", lima.Diagnostic{Code: lima.ResourceLimit, Line: 2, Column: 4, Token: "${h}"}, "16384")
}

func TestTopLevelEntriesAreCountedBeforeAnyLineIsRead(t *testing.T) {
	// 128 entries fit, duplicates and invalid values included in the count.
	lines := strings.Split(entries(128), "\n")
	equal(t, len(parsed(t, strings.Join(lines, "\n"), lima.ParseOptions{})), 128)
	limit := lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}
	refusedAt(t, "junk\nk0: \"\\q\"\n"+strings.Join(lines, "\n"), limit, "top-level entries")
	// A nested entry and a comment are no top-level entries.
	equal(t, len(parsed(t, strings.Join(lines[:127], "\n")+"\n# note\nlast:\n  k: 1\n  l: 2\n", lima.ParseOptions{})), 128)
	refusedAt(t, strings.Join(lines, "\n")+"\n\"q\": 1", limit, "top-level entries")
}

func TestTheDepthOfTheCoreTreeIsCheckedLast(t *testing.T) {
	result := parsed(t, deep(16), lima.ParseOptions{})
	levels := 0
	for value, isMapping := any(result), true; isMapping; levels++ {
		value, isMapping = value.(map[string]any)["k"].(map[string]any)
	}
	equal(t, levels, 17)
	refusedAt(t, deep(17), lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}, "container depth")
	// A local error in a later line precedes the depth of the tree.
	_, err := lima.Parse(deep(17)+"\njunk", lima.ParseOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.UnrecognizedLine, Line: 19})
}

// The deepest nesting the byte limit allows, as mapping levels and as object items in compact sequences.
func deepestDocuments() []string {
	fill := func(first []string, lineAt func(i int) string) string {
		lines, size := first, 0
		for _, line := range first {
			size += len(line) + 1
		}
		for i := 0; size+len(lineAt(i))+1 <= 65536; i++ {
			lines = append(lines, lineAt(i))
			size += len(lineAt(i)) + 1
		}
		return strings.Join(lines, "\n")
	}
	return []string{
		fill(nil, func(i int) string { return strings.Repeat(" ", i) + "k:" }),
		fill([]string{"k:"}, func(i int) string { return strings.Repeat(" ", 2*i) + "- k:" }),
	}
}

func TestTheDeepestDocumentReadsToItsDepthError(t *testing.T) {
	for _, document := range deepestDocuments() {
		refusedAt(t, document, lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}, "container depth")
	}
}

// Top-level mappings a0, a1, … with 15 nested levels each, the deepest holding the next of leaves.
func chainedMappings(leaves []string) string {
	var lines []string
	for i, leaf := range leaves {
		lines = append(lines, fmt.Sprintf("a%d:", i))
		for level := 1; level < 16; level++ {
			lines = append(lines, strings.Repeat(" ", level)+"m:")
		}
		lines = append(lines, strings.Repeat(" ", 16)+"k: "+leaf)
	}
	return strings.Join(lines, "\n")
}

func TestReferencesResolveAcrossDeepValues(t *testing.T) {
	deepest := func(value any) any {
		for {
			mapping, isMapping := value.(map[string]any)
			if !isMapping {
				return value
			}
			if next, has := mapping["m"]; has {
				value = next
			} else {
				value = mapping["k"]
			}
		}
	}
	// Each mapping refers to the next one from its deepest level, and the last reference is unresolved.
	result := parsed(t, chainedMappings([]string{"${a1}", "${a2}", "${missing}"}), lima.ParseOptions{Lenient: true})
	equal(t, []any{deepest(result["a0"]), deepest(result["a1"]), deepest(result["a2"])}, []any{"${a1}", "${a2}", "${missing}"})
	// Resolved, eight such references nest the mappings far beyond the depth limit before it is checked.
	leaves := []string{"${a1}", "${a2}", "${a3}", "${a4}", "${a5}", "${a6}", "${a7}", "${a8}", "end"}
	_, err := lima.Parse(chainedMappings(leaves), lima.ParseOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.ResourceLimit, Line: 17, Column: 20, Token: "${a1}"})
}
