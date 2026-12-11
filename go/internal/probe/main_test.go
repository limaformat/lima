package main

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
	"time"

	lima "github.com/limaformat/lima/go/v2"
)

// The probe reports only the public call's own error as a Lima error or a call error. Anything that goes wrong
// while it decodes a request or encodes an outcome fails the probe.

func text(value string) tagged {
	raw, _ := json.Marshal(value)
	return tagged{Type: "string", Value: raw}
}

func codeUnits(digits string) tagged {
	raw, _ := json.Marshal(digits)
	return tagged{Type: "code-units", Value: raw}
}

func TestEveryFeatureIsExpressibleOrHasAReason(t *testing.T) {
	features := capabilities()
	for feature, value := range features {
		if reason, isReason := value.(string); value != true && (!isReason || strings.TrimSpace(reason) == "") {
			t.Errorf("%s is neither true nor a reason: %#v", feature, value)
		}
	}
	for _, feature := range []string{"bytes", "lone-surrogate", "null-text", "parseReferences", "splitFrontMatter", "inherited-option",
		"unknown-option", "invalid-mode", "core-partials", "null:strict", "null:mode", "null:partials", "null:onWarning",
		"mistyped:strict", "mistyped:mode", "mistyped:partials", "mistyped:onWarning", "host:null", "host-number:nan",
		"host-date:invalid"} {
		if _, declared := features[feature]; !declared {
			t.Errorf("%s is not declared", feature)
		}
	}
}

func TestTextThatIsNotWellFormedCrossesTheWireAsCodeUnits(t *testing.T) {
	cases := []struct {
		wire tagged
		host string
	}{
		{text("plain é 樹 😀"), "plain é 樹 😀"},
		// A lone high surrogate, a lone low one, and a pair in the wrong order.
		{codeUnits("0061d800"), "a\xed\xa0\x80"},
		{codeUnits("dfff0062"), "\xed\xbf\xbfb"},
		{codeUnits("dc00d800"), "\xed\xb0\x80\xed\xa0\x80"},
		// A surrogate pair beside a lone surrogate is one character.
		{codeUnits("d83dde00d800"), "😀\xed\xa0\x80"},
		{codeUnits("d800d83dde00"), "\xed\xa0\x80😀"},
		// A high and a low surrogate with a character between them are two lone ones.
		{codeUnits("d8000061dc00"), "\xed\xa0\x80a\xed\xb0\x80"},
	}
	for _, c := range cases {
		host, err := hostString(c.wire)
		if err != nil || host != c.host {
			t.Errorf("hostString(%s) = %q, %v; want %q", c.wire.Value, host, err, c.host)
		}
		wire, err := taggedString(c.host)
		if err != nil || !reflect.DeepEqual(wire, c.wire) {
			t.Errorf("taggedString(%q) = %s %s, %v; want %s %s", c.host, wire.Type, wire.Value, err, c.wire.Type, c.wire.Value)
		}
	}
	// A high surrogate and a low one right after it, each encoded on its own, would write the code units of the
	// character they form: 😀 here, and U+10000.
	for _, fault := range []string{"\xff", "a\xed\xa0", "\xc0\xaf", "\xf4\x90\x80\x80", "\xed\xa0\xbd\xed\xb8\x80", "a\xed\xa0\x80\xed\xb0\x80b"} {
		if wire, err := taggedString(fault); err == nil {
			t.Errorf("taggedString(%q) = %s %s; want a fault", fault, wire.Type, wire.Value)
		}
	}
	for _, malformed := range []tagged{codeUnits("d8"), codeUnits("zz00"), {Type: "int", Value: json.RawMessage(`"1"`)}} {
		if host, err := hostString(malformed); err == nil {
			t.Errorf("hostString(%s %s) = %q; want a fault", malformed.Type, malformed.Value, host)
		}
	}
}

func TestAResultOutsideTheBindingsRepresentationFailsTheProbe(t *testing.T) {
	for _, value := range []any{
		1, int32(1), float32(1), []string{"a"}, map[string]string{"a": "b"}, int64(1 << 53), math.NaN(), math.Inf(-1),
		math.Copysign(0, -1), time.Unix(0, 1).UTC(), time.Unix(0, 0).In(time.FixedZone("", 3600)), "\xff",
		map[string]any{"\xff": 1}, []any{struct{}{}},
		// 😀 as two surrogates encoded apart, in a string, a key and an item.
		"\xed\xa0\xbd\xed\xb8\x80", map[string]any{"\xed\xa0\xbd\xed\xb8\x80": int64(1)}, []any{"a\xed\xa0\xbd\xed\xb8\x80"},
	} {
		if wire, err := typed(value); err == nil {
			t.Errorf("typed(%#v) = %s %s; want a fault", value, wire.Type, wire.Value)
		}
	}
	wire, err := typed(map[string]any{"k": []any{nil, true, "s", int64(-7), 2.5, time.Unix(-1, 0).UTC()}})
	want := `[[{"type":"string","value":"k"},{"type":"sequence","value":[{"type":"null"},{"type":"bool","value":true},` +
		`{"type":"string","value":"s"},{"type":"int","value":"-7"},{"type":"float","value":2.5},` +
		`{"type":"instant","value":"1969-12-31T23:59:59Z"}]}]]`
	if err != nil || wire.Type != "mapping" || string(wire.Value) != want {
		t.Errorf("typed = %s %s, %v", wire.Type, wire.Value, err)
	}
}

func TestADiagnosticThatContradictsItselfFailsTheProbe(t *testing.T) {
	for _, d := range []lima.Diagnostic{
		{Message: "m"}, {Code: lima.InvalidDate}, {Code: lima.InvalidDate, Message: "m", Line: -1},
		{Code: lima.DuplicateKey, Message: "m", Line: 1, Key: "k"},
		{Code: lima.InvalidPartial, Message: "m", Partial: "p"},
		{Code: lima.InvalidPartial, Message: "m", Partial: "p\xff", HasPartial: true},
	} {
		if members, err := diagnostic(d); err == nil {
			t.Errorf("diagnostic(%+v) = %v; want a fault", d, members)
		}
	}
	members, err := diagnostic(lima.Diagnostic{Code: lima.DuplicateKey, Message: "m", Line: 2, HasKey: true})
	if err != nil || len(members) != 4 || string(members["key"].Value) != `""` || string(members["line"].Value) != `"2"` {
		t.Errorf("diagnostic = %v, %v", members, err)
	}
}

func requestLine(entry, document string, options ...[2]tagged) []byte {
	// No options is an empty mapping, which JSON writes as [] and not as null.
	members, _ := json.Marshal(append([][2]tagged{}, options...))
	line, _ := json.Marshal(map[string]any{"id": "x", "entry": entry, "text": text(document), "strict": true,
		"options": tagged{Type: "mapping", Value: members}})
	return line
}

func variant(response map[string]any) string {
	var names []string
	for _, name := range []string{"result", "error", "callError", "split", "exception", "warnings"} {
		if _, has := response[name]; has {
			names = append(names, name)
		}
	}
	return strings.Join(names, " ")
}

func TestOnlyTheCallsOwnErrorIsAnOutcome(t *testing.T) {
	mode := func(name string) [2]tagged { return [2]tagged{text("mode"), text(name)} }
	cases := []struct {
		line []byte
		want string
	}{
		{requestLine("parse", "a: 1"), "result warnings"},
		{requestLine("parseReferences", "a: ${b}"), "error warnings"},
		{requestLine("parseCore", "junk"), "error warnings"},
		{requestLine("parse", "a: 1", mode("yaml")), "callError warnings"},
		{requestLine("parse", "a: 1", mode("core"), [2]tagged{text("partials"), {Type: "mapping", Value: json.RawMessage("[]")}}), "callError warnings"},
		// A call Go cannot make is the probe's failure and no outcome of the binding.
		{requestLine("parseCore", "a: 1", mode("core")), "exception"},
		{requestLine("parse", "a: 1", [2]tagged{text("extra"), text("x")}), "exception"},
		{requestLine("parse", "a: 1", [2]tagged{text("mode"), {Type: "null"}}), "exception"},
		{requestLine("parseYaml", "a: 1"), "exception"},
		{[]byte(`{"id":"x","entry":"parse","strict":true}`), "exception"},
		{[]byte(`{"id":"x","entry":"parse","text":{"type":"string","value":"a: 1"},"hostOptions":"[]"}`), "exception"},
		{[]byte(`{"id":"x","entry":"parse","text":{"type":"string","value":"a: 1"},"inheritedMode":{"type":"string","value":"core"}}`), "exception"},
		// A split request has its text and nothing else, and only a split answers it.
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"string","value":"---\n"}}`), "split"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"code-units","value":"d800"}}`), "split"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"null"}}`), "exception"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":null}`), "exception"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"string","value":null}}`), "exception"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","bytes":"2d2d2d"}`), "exception"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"string","value":"---"},"strict":true}`), "exception"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"string","value":"---"},"strict":null}`), "exception"},
		{[]byte(`{"id":"x","entry":"splitFrontMatter","text":{"type":"string","value":"---"},"capabilities":false}`), "exception"},
		// A member named twice, at any depth, is refused: Go's decoder would keep the last of them.
		{[]byte(`{"id":"x","entry":"splitFrontMatter","entry":"parse","text":{"type":"string","value":"a: 1"},"strict":true}`), "exception"},
		{[]byte(`{"id":"x","id":"x","entry":"parse","text":{"type":"string","value":"a: 1"},"strict":true}`), "exception"},
		{[]byte(`{"id":"x","entry":"parse","text":{"type":"string","value":"junk","value":"a: 1"},"strict":true}`), "exception"},
		{[]byte(`{"id":"x","entry":"parse","text":{"type":"string","value":"a: 1"},` +
			`"options":{"type":"mapping","value":[[{"type":"string","value":"mode","value":"strict"},{"type":"bool","value":true}]]}}`), "exception"},
		// No tagged value is null: a null mapping is no empty one.
		{[]byte(`{"id":"x","entry":"parse","text":{"type":"string","value":"a: 1"},"options":{"type":"mapping","value":null}}`), "exception"},
	}
	for _, c := range cases {
		response := answer(c.line)
		if response["id"] != "x" || variant(response) != c.want {
			t.Errorf("%s: answered %v, want %s", c.line, response, c.want)
		}
		// The probe refuses a call it cannot make with a message, and does not fail on it.
		if exception, _ := response["exception"].(string); strings.HasPrefix(exception, "panic:") {
			t.Errorf("%s: the probe panicked: %.200s", c.line, exception)
		}
	}
}

func TestAPositionCountsLineBreaksAndCodePoints(t *testing.T) {
	// The worked example of the companion's §4, whose byte order mark is three bytes and whose emoji is four. The 1 of
	// 1.10 is at line 2, column 10.
	input := "\ufeff---\r\nkey: [\U0001F600, 1.10]\r\n---\r\nbody"
	// A lone CR ends a line, and a surrogate that UTF-8's scheme encodes is one code point.
	breaks := "a\rb\r\n\xed\xa0\x80c"
	for _, c := range []struct {
		input        string
		offset       int
		line, column int
	}{
		{input, 0, 1, 1}, {input, 8, 2, 1}, {input, 20, 2, 10}, {input, 27, 3, 1}, {input, 32, 4, 1}, {input, len(input), 4, 5},
		{breaks, 2, 2, 1}, {breaks, 5, 3, 1}, {breaks, 8, 3, 2},
	} {
		if line, column, err := positionAt(c.input, c.offset, "offset"); err != nil || line != c.line || column != c.column {
			t.Errorf("positionAt(%q, %d) = %d, %d, %v; want %d, %d", c.input, c.offset, line, column, err, c.line, c.column)
		}
	}
	// An offset that would convert to the position of another offset is refused: one outside the input, one between
	// a CR and its LF, and one inside the byte order mark, the emoji or an encoded surrogate.
	for _, c := range []struct {
		input  string
		offset int
	}{{input, -1}, {input, len(input) + 1}, {input, 7}, {breaks, 4}, {input, 1}, {input, 15}, {breaks, 6}} {
		if line, column, err := positionAt(c.input, c.offset, "offset"); err == nil {
			t.Errorf("positionAt(%q, %d) = %d, %d; want a fault", c.input, c.offset, line, column)
		}
	}
}

func TestASplitThatContradictsItsKindFailsTheProbe(t *testing.T) {
	input := "---\r\na: 1\r\n---\r\nbody"
	none := lima.FrontMatterSplit{Kind: lima.FrontMatterNone, Body: input}
	present := lima.FrontMatterSplit{Kind: lima.FrontMatterPresent, Document: "a: 1\r\n", Body: "body", DocumentStartLine: 2,
		DocumentStart: 5, DocumentEnd: 11, BodyStart: 16}
	malformed := lima.FrontMatterSplit{Kind: lima.FrontMatterMalformed,
		Finding: lima.FrontMatterFinding{ID: "frontmatter/unclosed", Line: 1, Column: 1, Hint: "Close it with ---"}}
	with := func(split lima.FrontMatterSplit, change func(*lima.FrontMatterSplit)) lima.FrontMatterSplit {
		change(&split)
		return split
	}
	for name, split := range map[string]lima.FrontMatterSplit{
		"no kind":                    {Body: input},
		"an unknown kind":            {Kind: "partial", Body: input},
		"a none with a document":     with(none, func(s *lima.FrontMatterSplit) { s.Document = "a" }),
		"a none with an offset":      with(none, func(s *lima.FrontMatterSplit) { s.BodyStart = 1 }),
		"a present with a finding":   with(present, func(s *lima.FrontMatterSplit) { s.Finding.Hint = "h" }),
		"a malformed with a body":    with(malformed, func(s *lima.FrontMatterSplit) { s.Body = "b" }),
		"a malformed with a line":    with(malformed, func(s *lima.FrontMatterSplit) { s.DocumentStartLine = 2 }),
		"no document start line":     with(present, func(s *lima.FrontMatterSplit) { s.DocumentStartLine = 0 }),
		"another start line":         with(present, func(s *lima.FrontMatterSplit) { s.DocumentStartLine = 3 }),
		"an offset past the input":   with(present, func(s *lima.FrontMatterSplit) { s.BodyStart = len(input) + 1 }),
		"a negative offset":          with(present, func(s *lima.FrontMatterSplit) { s.DocumentEnd = -1 }),
		"an offset inside a CRLF":    with(present, func(s *lima.FrontMatterSplit) { s.DocumentEnd = 10 }),
		"a finding at line 0":        with(malformed, func(s *lima.FrontMatterSplit) { s.Finding.Line = 0 }),
		"a finding at column 0":      with(malformed, func(s *lima.FrontMatterSplit) { s.Finding.Column = 0 }),
		"a finding without a hint":   with(malformed, func(s *lima.FrontMatterSplit) { s.Finding.Hint = "" }),
		"a finding with a blank one": with(malformed, func(s *lima.FrontMatterSplit) { s.Finding.Hint = " \t" }),
	} {
		if response, err := splitResponse(input, split); err == nil {
			t.Errorf("%s: answered %v; want a fault", name, response)
		}
	}
	// Each kind as the protocol writes it: a position for each offset, and no hint.
	for _, c := range []struct {
		split lima.FrontMatterSplit
		want  string
	}{
		{none, `{"body":{"type":"string","value":"---\r\na: 1\r\n---\r\nbody"},"kind":{"type":"string","value":"none"}}`},
		{present, `{"body":{"type":"string","value":"body"},` +
			`"bodyStart":{"column":{"type":"int","value":"1"},"line":{"type":"int","value":"4"}},` +
			`"document":{"type":"string","value":"a: 1\r\n"},` +
			`"documentEnd":{"column":{"type":"int","value":"1"},"line":{"type":"int","value":"3"}},` +
			`"documentStart":{"column":{"type":"int","value":"1"},"line":{"type":"int","value":"2"}},` +
			`"kind":{"type":"string","value":"present"}}`},
		{malformed, `{"finding":{"column":{"type":"int","value":"1"},"id":{"type":"string","value":"frontmatter/unclosed"},` +
			`"line":{"type":"int","value":"1"}},"kind":{"type":"string","value":"malformed"}}`},
	} {
		response, err := splitResponse(input, c.split)
		wire, _ := json.Marshal(response)
		if err != nil || string(wire) != c.want {
			t.Errorf("splitResponse(%+v) = %s, %v; want %s", c.split, wire, err, c.want)
		}
	}
}

// A supplementary character and its two surrogates, each encoded on its own as UTF-8's scheme encodes a lone one,
// write the same code units. A split that changed one into the other would reach the wire unchanged, so the probe
// compares the document and the body with the input at their offsets before it writes them.
func TestASplitThatChangesItsTextFailsTheProbe(t *testing.T) {
	input := "---\n\U0001F600: 1\n---\n\U0001F600\xed\xa0\x80"
	encodedApart := "\xed\xa0\xbd\xed\xb8\x80"
	none := lima.FrontMatterSplit{Kind: lima.FrontMatterNone, Body: input}
	present := lima.FrontMatterSplit{Kind: lima.FrontMatterPresent, Document: "\U0001F600: 1\n", Body: "\U0001F600\xed\xa0\x80",
		DocumentStartLine: 2, DocumentStart: 4, DocumentEnd: 12, BodyStart: 16}
	for _, split := range []lima.FrontMatterSplit{none, present} {
		if response, err := splitResponse(input, split); err != nil {
			t.Errorf("splitResponse(%+v) = %v, %v; want a response", split, response, err)
		}
	}
	apart := func(text string) string { return strings.ReplaceAll(text, "\U0001F600", encodedApart) }
	for name, split := range map[string]lima.FrontMatterSplit{
		"a none whose body changed": {Kind: lima.FrontMatterNone, Body: apart(input)},
		"a present whose document changed": {Kind: lima.FrontMatterPresent, Document: apart(present.Document), Body: present.Body,
			DocumentStartLine: 2, DocumentStart: 4, DocumentEnd: 12, BodyStart: 16},
		"a present whose body changed": {Kind: lima.FrontMatterPresent, Document: present.Document, Body: apart(present.Body),
			DocumentStartLine: 2, DocumentStart: 4, DocumentEnd: 12, BodyStart: 16},
		"a document that starts after its end": {Kind: lima.FrontMatterPresent, Document: present.Document, Body: present.Body,
			DocumentStartLine: 2, DocumentStart: 8, DocumentEnd: 4, BodyStart: 16},
	} {
		if response, err := splitResponse(input, split); err == nil {
			t.Errorf("%s: answered %v; want a fault", name, response)
		}
	}
	// The true split of a file that holds the two surrogates encoded apart is refused as well: the code units of its
	// body would name the character.
	for _, file := range []string{apart(input), "---\n" + encodedApart + "\n---\n"} {
		if response, err := splitResponse(file, lima.SplitFrontMatter(file)); err == nil {
			t.Errorf("splitResponse(%q) = %v; want a fault", file, response)
		}
	}
}

func TestASplitRequestIsReadStrictly(t *testing.T) {
	const text = `"text":{"type":"string","value":"---\n"}`
	request := func(members string) []byte {
		return []byte(`{"id":"x","entry":"splitFrontMatter",` + members + `}`)
	}
	cases := []struct {
		line []byte
		want string
	}{
		{request(text), "split"},
		{[]byte(`{"text":{"value":"---\n","type":"string"},"entry":"splitFrontMatter","id":"x"}` + " \t\n"), "split"},
		// A string escapes a surrogate pair, and code units carry a lone surrogate.
		{request(`"text":{"type":"string","value":"\ud83d\ude00"}`), "split"},
		{request(`"text":{"type":"code-units","value":"d83dde00d800"}`), "split"},
		// An escaped backslash before u is text.
		{request(`"text":{"type":"string","value":"\\ud800"}`), "split"},
		// The id is required, a string, and named once, as every member is.
		{[]byte(`{"entry":"splitFrontMatter",` + text + `}`), "exception"},
		{[]byte(`{"id":null,"entry":"splitFrontMatter",` + text + `}`), "exception"},
		{[]byte(`{"id":1,"entry":"splitFrontMatter",` + text + `}`), "exception"},
		{request(`"id":"x",` + text), "exception"},
		{request(`"entry":"splitFrontMatter",` + text), "exception"},
		{request(text + `,` + text), "exception"},
		{request(`"text":{"type":"string","type":"string","value":"---"}`), "exception"},
		{request(`"text":{"type":"string","value":"---","value":"---"}`), "exception"},
		// No other member, in the request or in its text, and no text without its value.
		{request(text + `,"extra":1`), "exception"},
		{request(`"text":{"type":"string","value":"---","extra":1}`), "exception"},
		{request(`"text":{"type":"string"}`), "exception"},
		// One JSON value on a line.
		{append(request(text), ` {}`...), "exception"},
		{append(request(text), ` x`...), "exception"},
		// A string is well-formed text, and code units are text with a lone surrogate.
		{request(`"text":{"type":"string","value":"\ud800"}`), "exception"},
		{request(`"text":{"type":"string","value":"a\ude00"}`), "exception"},
		{request(`"text":{"type":"string","value":"\ud83dx"}`), "exception"},
		{request(`"text":{"type":"code-units","value":"002d002d002d"}`), "exception"},
		{request(`"text":{"type":"code-units","value":"d83dde00"}`), "exception"},
		// A request is UTF-8, which a JSON decoder would read as U+FFFD.
		{request(`"text":{"type":"string","value":"` + "\xff" + `"}`), "exception"},
	}
	for _, c := range cases {
		response := answer(c.line)
		exception, _ := response["exception"].(string)
		if variant(response) != c.want || strings.HasPrefix(exception, "panic:") {
			t.Errorf("%s: answered %.300v, want %s", c.line, response, c.want)
		}
	}
}

func TestAnObjectHasExactlyItsMembers(t *testing.T) {
	members, err := objectMembers([]byte(` {"b": [1, {"a": 2}], "a": null} `+"\n"), "a", "b")
	if err != nil || string(members["a"]) != "null" || string(members["b"]) != `[1, {"a": 2}]` {
		t.Errorf("objectMembers = %q, %v", members, err)
	}
	for _, data := range []string{`{"a": 1}`, `{"a": 1, "b": 2, "c": 3}`, `{"a": 1, "b": 2} 3`, `[]`, `"a"`} {
		if members, err := objectMembers([]byte(data), "a", "b"); err == nil {
			t.Errorf("objectMembers(%s) = %q; want a fault", data, members)
		}
	}
}

func TestEachObjectNamesEachMemberOnce(t *testing.T) {
	// A name may recur in another object, nested or beside, and a string value may spell a name.
	for _, line := range []string{`{"a": {"a": 1, "b": [{"a": 1}, {"a": 2}]}, "b": "a"}`, `[{"a": 1}, {"a": 1}]`, `"a"`, `{}`} {
		if err := eachMemberOnce([]byte(line)); err != nil {
			t.Errorf("eachMemberOnce(%s) = %v", line, err)
		}
	}
	for _, line := range []string{`{"a": 1, "a": 1}`, `{"a": {"b": 1, "c": 2, "b": 1}}`, `{"a": [1, [{"b": null, "b": null}]]}`, `[{"a": 1, "a": 2}]`} {
		if err := eachMemberOnce([]byte(line)); err == nil {
			t.Errorf("eachMemberOnce(%s) = nil; want a fault", line)
		}
	}
}
