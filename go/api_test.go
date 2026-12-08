package lima_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	lima "github.com/limaformat/lima/go/v2"
)

// The binding's choices where §2 leaves them to the binding: signatures, call errors, results and diagnostics.

// The Lima error of a call that must be refused.
func refusal(t *testing.T, err error) *lima.LimaError {
	t.Helper()
	var refused *lima.LimaError
	if !errors.As(err, &refused) {
		t.Fatalf("expected a *LimaError, got %#v", err)
	}
	return refused
}

// Options of a non-strict call that collects its warnings.
func lenient(warnings *[]lima.Diagnostic) lima.ParseOptions {
	return lima.ParseOptions{Lenient: true, OnWarning: func(d lima.Diagnostic) { *warnings = append(*warnings, d) }}
}

// The fields of a diagnostic that a conformance runner compares: every one but the message.
func fields(d lima.Diagnostic) lima.Diagnostic {
	d.Message = ""
	return d
}

func fieldsOf(warnings []lima.Diagnostic) []lima.Diagnostic {
	compared := make([]lima.Diagnostic, len(warnings))
	for i, d := range warnings {
		compared[i] = fields(d)
	}
	return compared
}

func equal(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %#v\nwant %#v", got, want)
	}
}

func parsed(t *testing.T, input string, options lima.ParseOptions) map[string]any {
	t.Helper()
	result, err := lima.Parse(input, options)
	if err != nil {
		t.Fatalf("Parse(%q): %v", input, err)
	}
	return result
}

func TestZeroOptionsGiveEveryDefault(t *testing.T) {
	// The default mode resolves references, with no partials.
	equal(t, parsed(t, "x: ${y}\ny: 1", lima.ParseOptions{}), map[string]any{"x": int64(1), "y": int64(1)})
	// The default is strict.
	_, err := lima.Parse("junk", lima.ParseOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.UnrecognizedLine, Line: 1})
	_, err = lima.ParseCore("junk", lima.CoreOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.UnrecognizedLine, Line: 1})
	// Without a callback, a lenient call discards its warnings.
	equal(t, parsed(t, "a: 1\na: 2", lima.ParseOptions{Lenient: true}), map[string]any{"a": int64(2)})
	equal(t, lima.ModeReferences, lima.ParseMode(0))
}

func TestCoreKeepsReferenceSpellingsAsText(t *testing.T) {
	want := map[string]any{"a": int64(1), "b": "${a} $(p) $$"}
	core, err := lima.ParseCore("a: 1\nb: ${a} $(p) $$", lima.CoreOptions{})
	equal(t, err, nil)
	equal(t, core, want)
	equal(t, parsed(t, "a: 1\nb: ${a} $(p) $$", lima.ParseOptions{Mode: lima.ModeCore}), want)
}

func TestParseReferencesIsParse(t *testing.T) {
	options := lima.ReferencesOptions{Partials: map[string]any{"p": "q"}}
	result, err := lima.ParseReferences("a: $(p)", options)
	equal(t, err, nil)
	equal(t, result, parsed(t, "a: $(p)", options))
	_, err = lima.ParseReferences([]byte("a: ${b}"), lima.ReferencesOptions{})
	equal(t, refusal(t, err).Code, lima.UnresolvedReference)
}

func TestCallErrors(t *testing.T) {
	calls := map[string]lima.ParseOptions{
		"an unknown mode":                {Mode: lima.ParseMode(7)},
		"a negative mode":                {Mode: lima.ParseMode(-1)},
		"partials in Core mode":          {Mode: lima.ModeCore, Partials: map[string]any{"p": 1}},
		"an empty mapping in Core mode":  {Mode: lima.ModeCore, Partials: map[string]any{}},
		"a bad call before a bad name":   {Mode: lima.ModeCore, Partials: map[string]any{"bad.name": 1}},
		"a bad call before the warnings": {Mode: lima.ParseMode(2), Lenient: true, OnWarning: func(lima.Diagnostic) { panic("warned") }},
	}
	for name, options := range calls {
		// The call is checked before the partials and the document.
		_, err := lima.Parse("junk\xff", options)
		var misused *lima.CallError
		var refused *lima.LimaError
		if !errors.As(err, &misused) || errors.As(err, &refused) {
			t.Errorf("%s: expected a *CallError, got %#v", name, err)
			continue
		}
		option := "ParseOptions.Mode"
		if options.Partials != nil {
			option = "ParseOptions.Partials"
		}
		if !strings.HasPrefix(misused.Error(), "Lima: ") || !strings.Contains(misused.Error(), option) {
			t.Errorf("%s: the message %q does not name %s", name, misused.Error(), option)
		}
	}
	// A nil map supplies no partials, in either mode.
	equal(t, parsed(t, "a: 1", lima.ParseOptions{Mode: lima.ModeCore, Partials: nil}), map[string]any{"a": int64(1)})
	equal(t, parsed(t, "a: 1", lima.ParseOptions{Mode: lima.ModeReferences, Partials: nil}), map[string]any{"a": int64(1)})
}

func TestResultsUseGoValues(t *testing.T) {
	result := parsed(t, "i: 1\nf: 1.0\nb: true\nn: null\ns: text\nl: [1, 2.5]\nm: {a: x}\ne: []\no: {}\n"+
		"d: 2024-03-01T10:00:00+01:00\nz: -0.0\nbig: 9007199254740991", lima.ParseOptions{})
	equal(t, result, map[string]any{
		"i": int64(1), "f": float64(1), "b": true, "n": nil, "s": "text", "l": []any{int64(1), 2.5},
		"m": map[string]any{"a": "x"}, "e": []any{}, "o": map[string]any{},
		"d": time.Date(2024, 3, 1, 9, 0, 0, 0, time.UTC), "z": float64(0), "big": int64(1<<53 - 1),
	})
	instant := result["d"].(time.Time)
	if instant.Location() != time.UTC || instant.Nanosecond() != 0 {
		t.Errorf("an instant is a whole second in UTC: %v", instant)
	}
	if zero := result["z"].(float64); 1/zero < 0 {
		t.Error("Lima reads no negative zero")
	}
	// An empty sequence is an empty slice and no nil, so it prints as a list in every encoding.
	if result["e"].([]any) == nil || result["o"].(map[string]any) == nil {
		t.Error("an empty collection is not nil")
	}
}

func TestLimaErrorCarriesTheDiagnosticFields(t *testing.T) {
	_, err := lima.Parse("a: ${missing}", lima.ParseOptions{})
	refused := refusal(t, err)
	equal(t, fields(refused.Diagnostic),
		lima.Diagnostic{Code: lima.UnresolvedReference, Line: 1, Column: 4, Token: "${missing}"})
	equal(t, refused.Error(), refused.Message)
	// The fields are those of the embedded diagnostic, and a wrapped error still yields them.
	equal(t, refused.Code, refused.Diagnostic.Code)
	equal(t, refusal(t, fmt.Errorf("page.md: %w", err)), refused)

	_, err = lima.Parse("\"\": 1\n\"\": 2", lima.ParseOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.DuplicateKey, Line: 2, Key: "", HasKey: true})
	_, err = lima.Parse("", lima.ParseOptions{Partials: map[string]any{"": 1}})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidPartial, Partial: "", HasPartial: true})
	_, err = lima.Parse("", lima.ParseOptions{Partials: map[string]any{"p": []any{func() {}}}})
	equal(t, fields(refusal(t, err).Diagnostic),
		lima.Diagnostic{Code: lima.InvalidPartial, Partial: "p", HasPartial: true, Path: "p[0]"})
}

func TestWarningsReachTheCallbackInOrder(t *testing.T) {
	var warnings []lima.Diagnostic
	result := parsed(t, "a: 1\na: 2\nb: 2024-03-01T09:00\nc: ${", lenient(&warnings))
	equal(t, result, map[string]any{"a": int64(2), "b": "2024-03-01T09:00", "c": "${"})
	equal(t, fieldsOf(warnings), []lima.Diagnostic{
		{Code: lima.DuplicateKey, Line: 2, Key: "a", HasKey: true},
		{Code: lima.InvalidDate, Line: 3},
		{Code: lima.InvalidReferenceSyntax, Line: 4, Column: 4, Token: "${"},
	})
}

func TestWarningsBeforeAnErrorAreDelivered(t *testing.T) {
	var warnings []lima.Diagnostic
	_, err := lima.Parse("junk\nx: [a, [b]]", lenient(&warnings))
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidFlowSyntax, Line: 2})
	equal(t, fieldsOf(warnings), []lima.Diagnostic{{Code: lima.UnrecognizedLine, Line: 1}})
}

func TestTheYAMLFormsReadAsYAMLReadsThemAndEachWarns(t *testing.T) {
	var warnings []lima.Diagnostic
	source := "note: >-\n  one\n  two\n\n   three\nat: 2024-01-01 10:00:00.5 +0100\ntags: [a, k: \"x, y\"]\nr: ${gone}"
	equal(t, parsed(t, source, lenient(&warnings)), map[string]any{
		"note": "one two\n\n three", "at": time.Date(2024, 1, 1, 9, 0, 0, 0, time.UTC),
		"tags": []any{"a", map[string]any{"k": "x, y"}}, "r": "${gone}",
	})
	equal(t, fieldsOf(warnings), []lima.Diagnostic{
		{Code: lima.UnsupportedYAML, Line: 1},
		{Code: lima.InvalidDate, Line: 6},
		{Code: lima.InvalidFlowSyntax, Line: 7},
		{Code: lima.UnresolvedReference, Line: 8, Column: 4, Token: "${gone}"},
	})
}

func TestAFoldedBodyIsReadAsYAMLReadsIt(t *testing.T) {
	read := func(source string) any {
		t.Helper()
		return parsed(t, source, lima.ParseOptions{Lenient: true})["x"]
	}
	// Clip keeps the break that ends the last content line and supplies none at the end of input.
	equal(t, []any{read("x: >\n  a"), read("x: >\n  a\n"), read("x: >-\n  a\n")}, []any{"a", "a\n", "a"})
	equal(t, parsed(t, "n: 2\nx: >\n  ${n}", lima.ParseOptions{Lenient: true}), map[string]any{"n": int64(2), "x": int64(2)})
	// Only a line of spaces is empty: a tab is text, and the two spaces before it fix the indentation.
	equal(t, []any{read("x: >-\n  \t\n    a\n"), read("x: >-\n  \t\n")}, []any{"\t\n  a", "\t"})
	// The bound counts code points, and the final break is part of the string.
	long := strings.Repeat("樹", 16384)
	equal(t, read("x: >\n  "+long), long)
	_, err := lima.Parse("x: >\n  "+long+"\n", lima.ParseOptions{Lenient: true})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.ResourceLimit, Line: 1})
}

func TestAFoldedBodyThatYAMLRejectsLeavesTheHeaderAsAString(t *testing.T) {
	read := func(source string) (map[string]any, []lima.Diagnostic) {
		t.Helper()
		var warnings []lima.Diagnostic
		options := lenient(&warnings)
		result, err := lima.ParseCore(source, lima.CoreOptions{Lenient: true, OnWarning: options.OnWarning})
		equal(t, err, nil)
		return result, fieldsOf(warnings)
	}
	result, warnings := read("x: >\n   \n  # tail\nnext: field\n")
	equal(t, result, map[string]any{"x": ">", "next": "field"})
	equal(t, warnings, []lima.Diagnostic{{Code: lima.UnsupportedYAML, Line: 1}})
	result, warnings = read("x: >-\n    \n  a\n  b")
	equal(t, result, map[string]any{"x": ">-"})
	equal(t, warnings, []lima.Diagnostic{
		{Code: lima.UnsupportedYAML, Line: 1}, {Code: lima.InvalidIndentation, Line: 3}, {Code: lima.InvalidIndentation, Line: 4}})
	// No string is built from a rejected body, so a long line in it meets no string bound.
	result, _ = read("x: >\n   \n  " + strings.Repeat("a", 16385))
	equal(t, result, map[string]any{"x": ">"})
}

func TestBodyDiagnosticsPrecedeTheStringBound(t *testing.T) {
	source := "x: |-\n  " + strings.Repeat("a", 16385) + "\n\t\n"
	_, err := lima.ParseCore(source, lima.CoreOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidIndentation, Line: 3})
	var warnings []lima.Diagnostic
	_, err = lima.Parse(source, lenient(&warnings))
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.ResourceLimit, Line: 1})
	equal(t, fieldsOf(warnings), []lima.Diagnostic{{Code: lima.InvalidIndentation, Line: 3}})
}

func TestTheCallbackPanicPassesThroughTheCall(t *testing.T) {
	defer func() {
		equal(t, recover(), any(lima.DuplicateKey))
	}()
	lima.Parse("a: 1\na: 2", lima.ParseOptions{Lenient: true, OnWarning: func(d lima.Diagnostic) { panic(d.Code) }})
	t.Fatal("the panic of the callback was swallowed")
}

func TestACallbackPanicNeverBecomesAReturn(t *testing.T) {
	// With this setting a nil panic value stays nil, and recover reports it as it reports no panic at all.
	t.Setenv("GODEBUG", "panicnil=1")
	var none any
	for _, payload := range []any{none, "the caller's own", errors.New("the caller's own")} {
		callback := func(lima.Diagnostic) { panic(payload) }
		options := lima.ParseOptions{Lenient: true, OnWarning: callback}
		calls := map[string]func(){
			"Parse, while the lines are read":   func() { lima.Parse("?", options) },
			"Parse of bytes":                    func() { lima.Parse([]byte("?"), options) },
			"Parse, at an invalid opener":       func() { lima.Parse("x: ${", options) },
			"Parse, at an unresolved reference": func() { lima.Parse("x: ${missing}", options) },
			"ParseReferences":                   func() { lima.ParseReferences("?", options) },
			"ParseCore": func() {
				lima.ParseCore("?", lima.CoreOptions{Lenient: true, OnWarning: callback})
			},
		}
		for name, call := range calls {
			returned := false
			func() {
				defer func() {
					if cause := recover(); cause != payload {
						t.Errorf("%s: the panic value is %#v, not the callback's %#v", name, cause, payload)
					}
				}()
				call()
				returned = true
			}()
			if returned {
				t.Errorf("%s returned after its callback panicked with %#v", name, payload)
			}
		}
	}
}

// Document types of a caller's own.
type (
	frontMatter      string
	frontMatterBytes []byte
)

func TestDefinedStringAndByteSliceTypesAreDocuments(t *testing.T) {
	want := map[string]any{"x": int64(1)}
	fromText, err := lima.Parse(frontMatter("x: 1"), lima.ParseOptions{})
	equal(t, err, nil)
	equal(t, fromText, want)
	fromBytes, err := lima.ParseReferences(frontMatterBytes("x: 1"), lima.ReferencesOptions{})
	equal(t, err, nil)
	equal(t, fromBytes, want)
	fromRaw, err := lima.ParseCore(json.RawMessage("x: 1"), lima.CoreOptions{})
	equal(t, err, nil)
	equal(t, fromRaw, want)
	_, err = lima.Parse(frontMatterBytes("x: \xff"), lima.ParseOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidDocument, Line: 1})
}

// The bytes that a call allocates: the least of a few runs, since the runtime allocates beside the test.
func allocatedBytes(call func()) uint64 {
	least := uint64(math.MaxUint64)
	var before, after runtime.MemStats
	for run := 0; run < 5; run++ {
		runtime.ReadMemStats(&before)
		call()
		runtime.ReadMemStats(&after)
		least = min(least, after.TotalAlloc-before.TotalAlloc)
	}
	return least
}

func TestARefusedByteInputIsNotCopied(t *testing.T) {
	// Sixteen times the document bound, with CRLF and characters of two and three bytes.
	valid := bytes.Repeat([]byte("ä: €\r\n"), 1<<17)
	illFormed := append(bytes.Clone(valid), "b: \xff"...)
	cut := append(bytes.Clone(valid), "b: \xe2\x82"...)
	lastLine := 1<<17 + 1
	cases := []struct {
		name  string
		input []byte
		call  func(input []byte) error
		want  any
	}{
		{"an unknown mode", valid, func(input []byte) error {
			_, err := lima.Parse(input, lima.ParseOptions{Mode: lima.ParseMode(-1)})
			return err
		}, &lima.CallError{}},
		{"partials in Core mode", illFormed, func(input []byte) error {
			_, err := lima.Parse(input, lima.ParseOptions{Mode: lima.ModeCore, Partials: map[string]any{}})
			return err
		}, &lima.CallError{}},
		{"an invalid partial", illFormed, func(input []byte) error {
			_, err := lima.Parse(input, lima.ParseOptions{Partials: map[string]any{"bad.name": 1}})
			return err
		}, lima.Diagnostic{Code: lima.InvalidPartial, Partial: "bad.name", HasPartial: true}},
		{"too many bytes", valid, func(input []byte) error {
			_, err := lima.Parse(input, lima.ParseOptions{})
			return err
		}, lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}},
		{"too many bytes for Core", valid, func(input []byte) error {
			_, err := lima.ParseCore(input, lima.CoreOptions{Lenient: true})
			return err
		}, lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}},
		{"an ill-formed byte after the bound", illFormed, func(input []byte) error {
			_, err := lima.Parse(input, lima.ParseOptions{Lenient: true})
			return err
		}, lima.Diagnostic{Code: lima.InvalidDocument, Line: lastLine}},
		{"a sequence cut short after the bound", cut, func(input []byte) error {
			_, err := lima.ParseCore(input, lima.CoreOptions{})
			return err
		}, lima.Diagnostic{Code: lima.InvalidDocument, Line: lastLine}},
	}
	for _, c := range cases {
		err := c.call(c.input)
		if _, isCallError := c.want.(*lima.CallError); isCallError {
			var misused *lima.CallError
			if !errors.As(err, &misused) {
				t.Errorf("%s: expected a *CallError, got %#v", c.name, err)
			}
		} else {
			equal(t, fields(refusal(t, err).Diagnostic), c.want)
		}
		if allocated := allocatedBytes(func() { c.call(c.input) }); allocated > uint64(len(c.input))/16 {
			t.Errorf("%s: refusing %d bytes allocated %d bytes", c.name, len(c.input), allocated)
		}
	}
}

func TestAnAcceptedByteInputIsCopiedBeforeACallbackRuns(t *testing.T) {
	source := []byte("a: 1\na: 2\nb: text\nc: [x, y]")
	result, err := lima.Parse(source, lima.ParseOptions{Lenient: true, OnWarning: func(lima.Diagnostic) {
		for i := range source {
			source[i] = '#'
		}
	}})
	equal(t, err, nil)
	equal(t, result, map[string]any{"a": int64(2), "b": "text", "c": []any{"x", "y"}})
}

func TestAStringInputIsNotCopied(t *testing.T) {
	document := "a: " + strings.Repeat("x", 16000) + "\nb: " + strings.Repeat("ü", 8000)
	if allocated := allocatedBytes(func() { lima.Parse(document, lima.ParseOptions{}) }); allocated > uint64(len(document))/4 {
		t.Errorf("reading a string of %d bytes allocated %d bytes", len(document), allocated)
	}
}

func TestBytesReadLikeText(t *testing.T) {
	text := "title: Zoë\r\nlist:\r\n  - 樹\n"
	want := map[string]any{"title": "Zoë", "list": []any{"樹"}}
	fromBytes, err := lima.Parse([]byte(text), lima.ParseOptions{})
	equal(t, err, nil)
	equal(t, fromBytes, want)
	equal(t, parsed(t, text, lima.ParseOptions{}), want)
	core, err := lima.ParseCore(bytes.NewBufferString(text).Bytes(), lima.CoreOptions{})
	equal(t, err, nil)
	equal(t, core, want)
	// A nil byte slice is the empty document.
	empty, err := lima.Parse([]byte(nil), lima.ParseOptions{})
	equal(t, err, nil)
	equal(t, empty, map[string]any{})
	// A byte order mark stays U+FEFF: wide whitespace before the first key, reported and kept in its spelling.
	_, err = lima.Parse([]byte("\ufeffa: 1"), lima.ParseOptions{})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.UnsupportedYAML, Line: 1})
	marked, err := lima.Parse([]byte("\ufeffa: 1"), lima.ParseOptions{Lenient: true})
	equal(t, err, nil)
	equal(t, marked, map[string]any{"\ufeffa": int64(1)})
	// The result holds no part of the caller's bytes.
	source := []byte("k: value")
	kept, err := lima.Parse(source, lima.ParseOptions{})
	equal(t, err, nil)
	copy(source, "XXXXXXXX")
	equal(t, kept, map[string]any{"k": "value"})
}

func TestIllFormedInputIsReportedAtItsPhysicalLine(t *testing.T) {
	cases := []struct {
		source string
		line   int
	}{
		{"a: \xff", 1},
		{"a: 1\r\nb: 2\rc: \xc3", 3},
		// A surrogate that UTF-8's scheme encodes, as the corpus's byte fixtures hold it.
		{"a: 1\n\nb: \xed\xa0\x80", 3},
		// An overlong encoding, and a code point beyond U+10FFFF.
		{"a: \xc0\xaf", 1},
		{"a: 1\r\r\n\xf4\x90\x80\x80", 3},
		{"a: 1\r\n\rb: \xed\xbf\xbf", 3},
		// A sequence cut short by the end of the input, and by a line break.
		{"a: 1\nb: \xe2\x82", 2},
		{"a: \xe2\x82\nb: 1", 1},
		{"\x80", 1},
	}
	for _, c := range cases {
		for _, strict := range []bool{true, false} {
			_, err := lima.ParseCore(c.source, lima.CoreOptions{Lenient: !strict})
			equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidDocument, Line: c.line})
			_, err = lima.Parse([]byte(c.source), lima.ParseOptions{Lenient: !strict})
			equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidDocument, Line: c.line})
		}
	}
	// U+FFFD itself is a character like any other.
	equal(t, parsed(t, "a: \ufffd", lima.ParseOptions{}), map[string]any{"a": "\ufffd"})
}

func TestOversizedInputIsValidatedToItsEndBeforeTheByteLimit(t *testing.T) {
	// Ill-formed input beyond the first 65,536 bytes, after a character split across that boundary.
	head := "a: " + strings.Repeat("x", 65531) + "€" + strings.Repeat("\r\n", 3)
	cases := []struct {
		tail string
		want lima.Diagnostic
	}{
		{"b: \xff", lima.Diagnostic{Code: lima.InvalidDocument, Line: 4}},
		{"b: \xe2\x82", lima.Diagnostic{Code: lima.InvalidDocument, Line: 4}},
		{"b: 1", lima.Diagnostic{Code: lima.ResourceLimit, Line: 1}},
		{"b: " + strings.Repeat("\xed\xa0\x80", 100000), lima.Diagnostic{Code: lima.InvalidDocument, Line: 4}},
	}
	for _, c := range cases {
		_, err := lima.ParseCore(head+c.tail, lima.CoreOptions{})
		equal(t, fields(refusal(t, err).Diagnostic), c.want)
		_, err = lima.ParseCore([]byte(head+c.tail), lima.CoreOptions{Lenient: true})
		equal(t, fields(refusal(t, err).Diagnostic), c.want)
	}
}

func TestPartialsAreValidatedBeforeTheDocument(t *testing.T) {
	_, err := lima.Parse("\xff", lima.ParseOptions{Partials: map[string]any{"bad.name": 1}})
	equal(t, fields(refusal(t, err).Diagnostic),
		lima.Diagnostic{Code: lima.InvalidPartial, Partial: "bad.name", HasPartial: true})
}

func TestALongIntegerIsOutOfRangeAsAValueAndNeedsQuotesAsAKey(t *testing.T) {
	for _, digits := range []int{16, 17, 20, 4301, 16000} {
		integer := strings.Repeat("9", digits)
		_, err := lima.ParseCore("k: "+integer, lima.CoreOptions{})
		equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidNumber, Line: 1})
		var warnings []lima.Diagnostic
		equal(t, parsed(t, "k: -"+integer, lenient(&warnings)), map[string]any{"k": "-" + integer})
		equal(t, fieldsOf(warnings), []lima.Diagnostic{{Code: lima.InvalidNumber, Line: 1}})
		_, err = lima.ParseCore(integer+": v", lima.CoreOptions{})
		equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.UnsupportedYAML, Line: 1})
	}
	equal(t, parsed(t, "9007199254740991: -9007199254740991", lima.ParseOptions{}),
		map[string]any{"9007199254740991": int64(-(1<<53 - 1))})
}

func TestFloatsRoundToBinary64AndRefuseItsRange(t *testing.T) {
	equal(t, parsed(t, "a: 0.1\nb: 1e308\nc: 5e-324\nd: -0e0\ne: 0.0e-999\nf: 9007199254740993.0", lima.ParseOptions{}),
		map[string]any{"a": 0.1, "b": 1e308, "c": 5e-324, "d": float64(0), "e": float64(0), "f": 9007199254740992.0})
	for _, spelling := range []string{"1e309", "-1e309", "1e-400", "-2e-324", "0.1e-999"} {
		_, err := lima.ParseCore("n: "+spelling, lima.CoreOptions{})
		equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.InvalidNumber, Line: 1})
		lenient, err := lima.ParseCore("n: "+spelling, lima.CoreOptions{Lenient: true})
		equal(t, err, nil)
		equal(t, lenient, map[string]any{"n": spelling})
	}
}
