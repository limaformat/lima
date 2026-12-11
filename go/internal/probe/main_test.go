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
	for _, fault := range []string{"\xff", "a\xed\xa0", "\xc0\xaf", "\xf4\x90\x80\x80"} {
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
	members, _ := json.Marshal(options)
	line, _ := json.Marshal(map[string]any{"id": "x", "entry": entry, "text": text(document), "strict": true,
		"options": tagged{Type: "mapping", Value: members}})
	return line
}

func variant(response map[string]any) string {
	var names []string
	for _, name := range []string{"result", "error", "callError", "exception", "warnings"} {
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
	}
	for _, c := range cases {
		response := answer(c.line)
		if response["id"] != "x" || variant(response) != c.want {
			t.Errorf("%s: answered %v, want %s", c.line, response, c.want)
		}
	}
}
