package lima_test

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"

	lima "github.com/limaformat/lima/go/v2"
)

// §10: a message names its subject, and §10.1 lists the hints. The corpus runner compares the structured fields of
// a diagnostic and not its text, so this binding checks its own messages here.

func deep(levels int) string {
	var document strings.Builder
	for level := 0; level < levels; level++ {
		document.WriteString(strings.Repeat(" ", 2*level) + "k:\n")
	}
	return document.String() + strings.Repeat(" ", 2*levels) + "k: 1"
}

func entries(count int) string {
	lines := make([]string, count)
	for i := range lines {
		lines[i] = fmt.Sprintf("k%d: 0", i)
	}
	return strings.Join(lines, "\n")
}

// The first diagnostic of a strict call, which must refuse the document.
func strictError(t *testing.T, document string, partials map[string]any) lima.Diagnostic {
	t.Helper()
	_, err := lima.Parse(document, lima.ParseOptions{Partials: partials})
	return refusal(t, err).Diagnostic
}

func TestAMessageNamesItsSubject(t *testing.T) {
	longInteger := strings.Repeat("9", 121)
	cases := []struct {
		document string
		partials map[string]any
		code     lima.LimaDiagnosticCode
		subjects []string
	}{
		// A document diagnostic names its line, and a date, number or escape its offending spelling.
		{"a: 1\nd: 2024-00-01", nil, lima.InvalidDate, []string{"at line 2", `"2024-00-01"`}},
		{"d: 2024-01-01 10:00\nx: 1", nil, lima.InvalidDate, []string{"at line 1", `"2024-01-01 10:00"`}},
		{"n: 18446744073709551616", nil, lima.InvalidNumber, []string{"at line 1", `"18446744073709551616"`}},
		{"n: [1, -2e-324]", nil, lima.InvalidNumber, []string{"at line 1", `"-2e-324"`}},
		{`a: "ok\n \a"`, nil, lima.InvalidEscape, []string{"at line 1", `"\\a"`}},
		{"a: 1\n\na: 2", nil, lima.DuplicateKey, []string{"at line 3", `"a"`}},
		{"\"k\\u00e9\": 1\nké: 2", nil, lima.DuplicateKey, []string{"at line 2", `"ké"`}},
		{"junk line", nil, lima.UnrecognizedLine, []string{"at line 1", `"junk line"`}},
		{"a:\n  - x\n  k: 1", nil, lima.InvalidIndentation, []string{"at line 3", `"k: 1"`}},
		{"x: [a, [b]", nil, lima.InvalidFlowSyntax, []string{"at line 1", `"[a, [b]"`}},
		{"x: [a, [b]]", nil, lima.InvalidFlowSyntax, []string{"at line 1", `"[b]"`}},
		{`x: "open`, nil, lima.InvalidQuote, []string{"at line 1", `"\"open"`}},
		{"x: True", nil, lima.UnsupportedYAML, []string{"at line 1", `"True"`}},
		{"x: a\u00a0", nil, lima.UnsupportedYAML, []string{"at line 1", "U+00A0"}},
		{"\u3000k: 1", nil, lima.UnsupportedYAML, []string{"at line 1", "U+3000"}},
		{"a: \xff", nil, lima.InvalidDocument, []string{"at line 1", "0xFF"}},
		// A spelling longer than 120 code points is shown by its first 120 and an ellipsis.
		{"n: " + longInteger, nil, lima.InvalidNumber, []string{"at line 1", `"` + longInteger[:120] + `…"`}},
		// A reference diagnostic names its token.
		{"a: 1\nb: see ${missing}", nil, lima.UnresolvedReference, []string{"at line 2", `"${missing}"`}},
		{"a: ${", nil, lima.InvalidReferenceSyntax, []string{"at line 1", "${"}},
		{"m: {}\na: see ${m}", nil, lima.InvalidInterpolation, []string{"at line 2", `"${m}"`}},
		{"a: [1]\nl:\n  - ${a}", nil, lima.InvalidReferenceShape, []string{"at line 3", `"${a}"`}},
		// A limit names its quantity and its maximum.
		{deep(17), nil, lima.ResourceLimit, []string{"at line 1", "depth", "16"}},
		{"#" + strings.Repeat("x", 65536), nil, lima.ResourceLimit, []string{"at line 1", "bytes", "65536"}},
		{entries(129), nil, lima.ResourceLimit, []string{"at line 1", "entries", "128"}},
		{"k: 1\nv: " + strings.Repeat("x", 16385), nil, lima.ResourceLimit, []string{"at line 2", "string length", "16384"}},
		{strings.Repeat("k", 129) + ": 1", nil, lima.ResourceLimit, []string{"at line 1", "key length", "128"}},
		{"k: |\n  " + strings.Repeat("x", 16385), nil, lima.ResourceLimit, []string{"at line 1", "block scalar length", "16384", `"k: |"`}},
		{"x: $(p)$(p)", map[string]any{"p": strings.Repeat("y", 9000)}, lima.ResourceLimit, []string{"at line 1", "16384", `"$(p)"`}},
		// A partial diagnostic names the partial, the path or the quantity.
		{"", map[string]any{"p": make([]float64, 4096)}, lima.InvalidPartial, []string{"nodes", "4096"}},
		{"", map[string]any{"bad.name": 1}, lima.InvalidPartial, []string{`"bad.name"`}},
		{"", map[string]any{"p": map[string]any{"k": math.NaN()}}, lima.InvalidPartial, []string{`"p.k"`, "NaN"}},
		{"", map[string]any{"p": []any{struct{}{}}}, lima.InvalidPartial, []string{`"p[0]"`, "struct {}"}},
		{"", map[string]any{"p": map[int]string{}}, lima.InvalidPartial, []string{`"p"`, "int"}},
		{"", map[string]any{"p": nested(16, map[string]any{})}, lima.InvalidPartial, []string{"depth", "16", `"p.k.k`}},
	}
	for _, c := range cases {
		refused := strictError(t, c.document, c.partials)
		if refused.Code != c.code {
			t.Errorf("%q: got %s, want %s", c.document, refused.Code, c.code)
		}
		for _, subject := range c.subjects {
			if !strings.Contains(refused.Message, subject) {
				t.Errorf("%q: the message %q does not name %s", c.document, refused.Message, subject)
			}
		}
		if !strings.HasPrefix(refused.Message, "Lima: ") {
			t.Errorf("%q: the message %q does not start with the format's name", c.document, refused.Message)
		}
	}
}

func TestAMessageCarriesItsHint(t *testing.T) {
	// The rows of §10.1, each with words its message must carry: in its hint, or before it where the message
	// names the character.
	cases := []struct {
		document string
		code     lima.LimaDiagnosticCode
		hint     []string
	}{
		{"a:\n\tb: 1", lima.InvalidIndentation, []string{"U+0009", "spaces"}},
		{"\u00a0k: 1", lima.UnsupportedYAML, []string{"U+00A0", "space or tab"}},
		{"\u2003junk", lima.UnrecognizedLine, []string{"U+2003", "spaces for indentation"}},
		{"key：value", lima.UnrecognizedLine, []string{"U+003A", "space, tab or line end"}},
		{"@my key: 1", lima.UnrecognizedLine, []string{"Quote a key containing whitespace"}},
		{"seo.title\t: x", lima.UnrecognizedLine, []string{`"seo:"`, `"title:"`, "indented below"}},
		{"<<: x", lima.UnrecognizedLine, []string{"merge keys are unsupported"}},
		{"%YAML 1.2", lima.UnrecognizedLine, []string{"directive", "front matter delimiters"}},
		{"---", lima.UnrecognizedLine, []string{"document marker", "front matter delimiters"}},
		{"...", lima.UnrecognizedLine, []string{"document marker", "front matter delimiters"}},
		{"a: text\n  more text", lima.InvalidIndentation, []string{"| or |-", "multiline"}},
		{`a: "open`, lima.InvalidQuote, []string{"same line", "| or |-"}},
		{"a: [x] y", lima.InvalidFlowSyntax, []string{"Quote the entire value"}},
		{"a: {k: [x] y}", lima.InvalidFlowSyntax, []string{"Quote the entire value"}},
		{"a: [x", lima.InvalidFlowSyntax, []string{"Close the collection", "dash items", "indented mapping entries"}},
		{"a: &anchor", lima.UnsupportedYAML, []string{"Quote the value"}},
		{"a: *alias", lima.UnsupportedYAML, []string{"Quote the value"}},
		{"a: !tag", lima.UnsupportedYAML, []string{"Quote the value"}},
		{"a: >\n  folded", lima.UnsupportedYAML, []string{"| or |-", "^^"}},
		{"a: |+\n  kept", lima.UnsupportedYAML, []string{"| or |-", "^^"}},
		{"a: |2\n  indented", lima.UnsupportedYAML, []string{"| or |-", "^^"}},
		{"a: | # note\n  text", lima.UnsupportedYAML, []string{"| or |-", "^^"}},
		{"a:\n  - |\n    text", lima.UnsupportedYAML, []string{"under a mapping key", "quote a one-line string"}},
		{"a:\n  - >-", lima.UnsupportedYAML, []string{"| or |-", "quote a one-line string"}},
		{"a: [|]", lima.UnsupportedYAML, []string{"| or |-", "quote a one-line string"}},
		{`a: "\ud83d\ude00"`, lima.InvalidEscape, []string{`\U`, "literally"}},
		{`a: "\udc00"`, lima.InvalidEscape, []string{`\U`, "literally"}},
		{`a: "\0"`, lima.InvalidEscape, []string{`\u0000`}},
		{"a: 2024-01-01 10:00", lima.InvalidDate, []string{"T", "Z or +01:00", ":00", "quote"}},
		{"a: 2024-01-01 10:00:00.5 +0100", lima.InvalidDate, []string{"2024-01-01T10:00:00+01:00", "fraction is dropped"}},
		{"a: 2024-01-01 10:00:00Z", lima.InvalidDate, []string{"2024-01-01T10:00:00Z"}},
		{"a: 2024-02-30 10:00:00 +0100", lima.InvalidDate, []string{"out of range", "quote"}},
		{"a: [k: v]", lima.InvalidFlowSyntax, []string{"Quote the item", "{key: value}"}},
		{"1.5: x", lima.UnsupportedYAML, []string{"Quote the key"}},
		{"my key: 1", lima.UnsupportedYAML, []string{"Quote the key"}},
		{"seo.title: x", lima.UnsupportedYAML, []string{"Quote the key", `"seo:"`, `"title:"`, "indented below"}},
		{"a:\n  - my key: 1", lima.UnsupportedYAML, []string{"Quote the key for a mapping", "quote the whole item for a string"}},
		{"a: ${", lima.InvalidReferenceSyntax, []string{"$$", "literal dollar"}},
		{"? a", lima.UnsupportedYAML, []string{"ordinary mapping entry"}},
		{"n: 9007199254740992", lima.InvalidNumber, []string{"Quote the value"}},
		{"x: True", lima.UnsupportedYAML, []string{"Quote the value", "Lima's spelling"}},
	}
	for _, c := range cases {
		refused := strictError(t, c.document, nil)
		if refused.Code != c.code {
			t.Errorf("%q: got %s, want %s: %s", c.document, refused.Code, c.code, refused.Message)
			continue
		}
		at := fmt.Sprintf(" at line %d. ", refused.Line)
		_, hint, found := strings.Cut(refused.Message, at)
		if !found {
			t.Errorf("%q: the message %q has no hint after its line", c.document, refused.Message)
			continue
		}
		if strings.TrimSpace(hint) == "" {
			t.Errorf("%q: the message %q has an empty hint", c.document, refused.Message)
		}
		for _, words := range c.hint {
			if !strings.Contains(refused.Message, words) {
				t.Errorf("%q: the message %q lacks %q", c.document, refused.Message, words)
			}
		}
	}
}

func TestADiagnosticWithoutAHintEndsAtItsLine(t *testing.T) {
	for _, document := range []string{"a: 1\na: 2", "a: 2024-13-01", "a: 1e999", "a:\n  - - x", "a: [x, , y]", "a: {k}"} {
		refused := strictError(t, document, nil)
		if !strings.HasSuffix(refused.Message, " at line "+strconv.Itoa(refused.Line)) {
			t.Errorf("%q: the message %q does not end at its line", document, refused.Message)
		}
	}
}

// A malformed key: none that §3 step 4 reads as a plain key candidate. It starts as a number does, with an indicator
// of YAML or with a document marker, it holds a tab or a character that YAML does not print, or it is the merge key.
func TestAMalformedKeyGetsTheApplicableHint(t *testing.T) {
	cases := []struct{ document, hint string }{
		{"+1_000: x", `Quote a key containing "+"`},
		{"2 words: x", "Quote a key containing whitespace"},
		{"1,000: x", `Quote a key containing ","`},
		{".v2: x", `Quote a key containing "."`},
		{"-.v2: x", `Quote a key containing "."`},
		{"-01:30: x", `Quote a key starting with "-"`},
		{"+-5: x", `Quote a key containing "+"`},
		{"---x: x", `Quote a key starting with "-"`},
		{"1.b: x", `Write "1:" with "b:" indented below it`},
		{"...: x", "YAML document marker. Strip surrounding front matter delimiters"},
		{"---: x", "YAML document marker. Strip surrounding front matter delimiters"},
		{"a🌱\u0085in: x", `Quote a key containing "🌱"`},
		{"*a+b: 1", `Quote a key containing "+"`},
		{"-1: 1", `Quote a key starting with "-"`},
		{"*a: 1", `Quote a key starting with "*"`},
		{"@bad /key: value", "Quote a key containing whitespace"},
		{"bad\tkey: value", "Quote a key containing whitespace"},
		{"--- a: x", "Quote a key containing whitespace"},
		{"1_0.5: x", `Write "1_0:" with "5:" indented below it`},
		{"a.b\t: x", `Write "a:" with "b:" indented below it`},
		{"a.01\t: x", `Quote a key containing "."`},
		{"a.bad\tkey: x", "Quote a key containing whitespace"},
		{"<<: x", "YAML merge keys are unsupported"},
		{"%a/b: x", "Remove the YAML directive and strip surrounding front matter delimiters"},
		{"a：b\tc: x", "Use U+003A followed by a space, tab or line end"},
		{"Autor/in", ""},
		{`"a/b"junk: x`, ""},
		{"{a: 1}", ""},
		{"{a/b: 1}", ""},
		{"[a: 1]", ""},
		{"{a b: 1}", "Quote a key containing whitespace"},
	}
	for _, c := range cases {
		t.Run(c.document, func(t *testing.T) {
			message := fmt.Sprintf("Lima: unrecognised line: %q at line 1", c.document)
			if c.hint != "" {
				message += ". " + c.hint
			}
			expected := lima.Diagnostic{Code: lima.UnrecognizedLine, Line: 1, Message: message}
			equal(t, strictError(t, c.document, nil), expected)
			var warnings []lima.Diagnostic
			parsed(t, c.document, lenient(&warnings))
			equal(t, warnings, []lima.Diagnostic{expected})
		})
	}
}

// §10.1. A part of 129 characters is no key of the nested form, whose line would be a RESOURCE_LIMIT (§7).
func TestADottedKeyGetsTheNestedFormOnlyWhereEachPartFitsTheKeyLength(t *testing.T) {
	hintOf := func(document string) string {
		_, hint, _ := strings.Cut(strictError(t, document, nil).Message, " at line 1. ")
		return hint
	}
	fits := strings.Repeat("a", 128)
	if nested := hintOf(fits + ".b\t: x"); !strings.HasPrefix(nested, `Write "aaa`) || !strings.HasSuffix(nested, `…" with "b:" indented below it`) {
		t.Fatalf("a part of 128 characters has the nested form, got %q", nested)
	}
	equal(t, hintOf(fits+"a.b\t: x"), `Quote a key containing "."`)
	equal(t, hintOf("b."+fits+"a\t: x"), `Quote a key containing "."`)
	if nested := hintOf(fits + ".b: x"); !strings.HasPrefix(nested, `Quote the key to keep its spelling, or write "aaa`) {
		t.Fatalf("a plain key with a part of 128 characters has the nested form, got %q", nested)
	}
	equal(t, hintOf(fits+"a.b: x"), "Quote the key to keep its spelling")
}

// §3 step 4 and §10.1. A plain key candidate is the key of its spelling with a warning, and the strict mode refuses it
// with the same diagnostic. The hint is to quote the key, for a dotted key with the nested form beside it, and for the
// first key of a sequence item with the other reading of the line.
func TestAPlainKeyIsReadWithItsHint(t *testing.T) {
	const quoteKey = "Quote the key to keep its spelling"
	const nested = quoteKey + `, or write "a:" with "b:" indented below it`
	cases := []struct {
		document, detail, hint string
		value                  map[string]any
	}{
		{"Autor+in: x", `plain YAML key: "Autor+in"`, quoteKey, map[string]any{"Autor+in": "x"}},
		{"Autor🌱/in: x", `plain YAML key: "Autor🌱/in"`, quoteKey, map[string]any{"Autor🌱/in": "x"}},
		{"long name: x", `plain YAML key: "long name"`, quoteKey, map[string]any{"long name": "x"}},
		{"/docs/a/: x", `plain YAML key: "/docs/a/"`, quoteKey, map[string]any{"/docs/a/": "x"}},
		{"-a: 1", `plain YAML key: "-a"`, quoteKey, map[string]any{"-a": int64(1)}},
		{":a: 1", `plain YAML key: ":a"`, quoteKey, map[string]any{":a": int64(1)}},
		{"a?: /", `plain YAML key: "a?"`, quoteKey, map[string]any{"a?": "/"}},
		{"a：b: x", `plain YAML key: "a：b"`, quoteKey, map[string]any{"a：b": "x"}},
		{"a.b: x", `plain YAML key: "a.b"`, nested, map[string]any{"a.b": "x"}},
		{"a.bad key: x", `plain YAML key: "a.bad key"`, quoteKey, map[string]any{"a.bad key": "x"}},
		// Strict mode refuses the nested form of a component that it reads as a typed scalar, so the hint leaves it out.
		{"a.01: x", `plain YAML key: "a.01"`, quoteKey, map[string]any{"a.01": "x"}},
		{"a.1e3: x", `plain YAML key: "a.1e3"`, quoteKey, map[string]any{"a.1e3": "x"}},
		{"-a1: 1", `plain YAML key: "-a1"`, quoteKey, map[string]any{"-a1": int64(1)}},
		{"+version2: 1", `plain YAML key: "+version2"`, quoteKey, map[string]any{"+version2": int64(1)}},
		{"m: {a.b: 1}", `plain YAML key: "a.b"`, nested, map[string]any{"m": map[string]any{"a.b": int64(1)}}},
		{"l:\n  - k: 1\n    bad key: x", `plain YAML key: "bad key"`, quoteKey,
			map[string]any{"l": []any{map[string]any{"k": int64(1), "bad key": "x"}}}},
		{"steps:\n  - Step one: mix", `plain YAML key in sequence item: "Step one"`,
			"Quote the key for a mapping, or quote the whole item for a string",
			map[string]any{"steps": []any{map[string]any{"Step one": "mix"}}}},
	}
	for _, c := range cases {
		t.Run(c.document, func(t *testing.T) {
			line := strings.Count(c.document, "\n") + 1
			message := fmt.Sprintf("Lima: %s at line %d. %s", c.detail, line, c.hint)
			expected := lima.Diagnostic{Code: lima.UnsupportedYAML, Line: line, Message: message}
			equal(t, strictError(t, c.document, nil), expected)
			var warnings []lima.Diagnostic
			equal(t, parsed(t, c.document, lenient(&warnings)), c.value)
			equal(t, warnings, []lima.Diagnostic{expected})
		})
	}
}

func TestAWarningCarriesTheMessageItsErrorWould(t *testing.T) {
	for _, document := range []string{"d: 2024-00-01", "n: 18446744073709551616", `a: "\a"`, "a: 1\na: 2", "junk line", "x: True",
		"x: ${gone}", "x: ${", "x: >\n  folded"} {
		var warnings []lima.Diagnostic
		parsed(t, document, lenient(&warnings))
		equal(t, warnings[0], strictError(t, document, nil))
	}
}

// §5.5: only the lenient mode reads a quoted value over several lines, so its warning is not the error of the strict
// mode, which reads the opening line alone. Both have the code and the line, and each names its cure.
func TestAQuotedValueOverSeveralLinesWarnsInItsOwnWords(t *testing.T) {
	document := "a: \"half\n  more\""
	var warnings []lima.Diagnostic
	equal(t, parsed(t, document, lenient(&warnings)), map[string]any{"a": "half more"})
	equal(t, warnings, []lima.Diagnostic{{Code: lima.InvalidQuote, Line: 1, Message: `Lima: quoted value over several lines: ` +
		`"\"half" at line 1. Use a literal block where the value fits, or write one line with \n for line breaks in double quotes`}})
	refused := strictError(t, document, nil)
	equal(t, fields(refused), fields(warnings[0]))
	if !strings.Contains(refused.Message, `unclosed quoted value: "\"half" at line 1. Close quoted values on the same line`) {
		t.Errorf("the strict message is %q", refused.Message)
	}
}

func TestAMessageShowsControlAndFormatCharactersEscaped(t *testing.T) {
	// A message is one line that a terminal shows as written: a line break, a bidirectional control and a byte
	// that is not UTF-8 appear as escapes.
	refused := strictError(t, "\"a\\n\u202eb\": 1\n\"a\\n\u202eb\": 2", nil)
	if !strings.Contains(refused.Message, `"a\n\u202eb"`) {
		t.Errorf("unexpected message %q", refused.Message)
	}
	_, err := lima.Parse("", lima.ParseOptions{Partials: map[string]any{"p\xff": 1}})
	if message := refusal(t, err).Message; !strings.Contains(message, `"p\xff"`) {
		t.Errorf("unexpected message %q", message)
	}
}
