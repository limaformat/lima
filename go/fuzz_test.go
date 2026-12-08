package lima_test

import (
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	lima "github.com/limaformat/lima/go/v2"
)

// What every call owes its caller, whatever the document. The gate reads the seed documents below. Run
// go test -fuzz FuzzParse to search for more.

type outcome struct {
	result   map[string]any
	refused  *lima.LimaError
	warnings []lima.Diagnostic
}

func read[Text string | []byte](t *testing.T, document Text, references, strict bool) outcome {
	t.Helper()
	var o outcome
	onWarning := func(d lima.Diagnostic) { o.warnings = append(o.warnings, d) }
	var err error
	if references {
		o.result, err = lima.Parse(document, lima.ParseOptions{Lenient: !strict, OnWarning: onWarning,
			Partials: map[string]any{"p": []any{1, 2.5, "s"}, "m": map[string]any{"k": "v"}}})
	} else {
		o.result, err = lima.ParseCore(document, lima.CoreOptions{Lenient: !strict, OnWarning: onWarning})
	}
	if err != nil {
		o.refused = refusal(t, err)
		if o.result != nil {
			t.Fatalf("an error came with a result: %v", o.result)
		}
		checkDiagnostic(t, o.refused.Diagnostic)
	} else if o.result == nil {
		t.Fatal("a call returned neither a mapping nor an error")
	}
	for _, warning := range o.warnings {
		checkDiagnostic(t, warning)
	}
	return o
}

func checkDiagnostic(t *testing.T, d lima.Diagnostic) {
	t.Helper()
	if d.Code == "" || !strings.HasPrefix(d.Message, "Lima: ") || !utf8.ValidString(d.Message) {
		t.Fatalf("malformed diagnostic %+v", d)
	}
	if d.Line < 1 || d.Column < 0 || (d.Column > 0) != (d.Token != "") || d.HasPartial || d.Path != "" {
		t.Fatalf("a document diagnostic has a line, a column with its token, and no partial: %+v", d)
	}
}

// A result holds only the binding's values, and text that is UTF-8.
func checkValue(t *testing.T, value any) {
	t.Helper()
	switch value := value.(type) {
	case nil, bool, int64, float64:
	case string:
		if !utf8.ValidString(value) {
			t.Fatalf("a string that is not UTF-8: %q", value)
		}
	case time.Time:
		if value.Location() != time.UTC || value.Nanosecond() != 0 || value.Year() < 1 || value.Year() > 9999 {
			t.Fatalf("an instant outside Lima's: %v", value)
		}
	case []any:
		for _, item := range value {
			checkValue(t, item)
		}
	case map[string]any:
		for key, member := range value {
			checkValue(t, key)
			checkValue(t, member)
		}
	default:
		t.Fatalf("unexpected %T in a result", value)
	}
}

func FuzzParse(f *testing.F) {
	for _, seed := range []string{
		"", "a: 1", "title: Hello\ntags: [a, b]\ndraft: false\n", "a:\n  b:\n    - c: 1\n      d: 2\n    - e\n",
		"k: |\n  one\n  ^^two\n\n  three\n", "k: >-\n  folded\n   more\n\n  last\n", "a: ${b}\nb: [1, 2]\nc: see ${b} and $(p) $$ ${",
		"x: $(m.k)\ny: ${x} ${y}\nz: ${z}", "a: \"q\\n\\u00e9\\ud800\"\n'b''c': 'it''s'\n", "a: {k: v, l: [1, 2]}\nb: [k: v, {m: n}]",
		"d: 2024-02-29T23:59:59+14:00\ne: 2024-01-01 10:00:00.5 +0100\nf: 1e400\ng: -0\nh: 0x10\ni: ~",
		"\ufeffa: 1\r\nb: 2\rc: 3", "a\u00a0: 1\n- x\n\tb: 2\n? k\n<<: m\n--- \n", "a: [x] y\nb: [x\nc: {k}\nd: [, x,]\ne: [[x]]",
		"a: 1 # c\nb: x#y\nc: \"x\" # c\nd: [a, b] # c\n# c\n", "a:\n- 1\n- - 2\n- [3]\n- |\n- k: v\n   l: w\n", "a: \xff", "a: \xed\xa0\x80",
		"😀: 🎉\n樹: ${😀}", "a: &x 1\nb: *x\nc: !t v\nd: |+\ne: >2\n", strings.Repeat("a:\n", 3) + strings.Repeat(" ", 40) + "b: 1",
		// §4.1 step 2. Non-strict mode scans a quote after the colon of a sequence item as a region, so the two
		// modes can report different conditions for one item.
		"x: [: \"]0", "x: [k: \"\u00a0#\"]",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, document string) {
		for _, references := range []bool{true, false} {
			strict := read(t, document, references, true)
			lenient := read(t, document, references, false)
			if !utf8.ValidString(document) {
				for _, o := range []outcome{strict, lenient} {
					if o.refused == nil || o.refused.Code != lima.InvalidDocument || len(o.warnings) != 0 {
						t.Fatalf("ill-formed input is refused as such before anything else: %+v", o)
					}
				}
			}
			if len(strict.warnings) != 0 {
				t.Fatalf("a strict call warned: %+v", strict.warnings)
			}
			// §2. A non-strict call returns a value that strict mode would refuse only after a warning, and the
			// value of a document that strict mode accepts without one.
			switch {
			case strict.refused == nil:
				if lenient.refused != nil || len(lenient.warnings) != 0 || !reflect.DeepEqual(strict.result, lenient.result) {
					t.Fatalf("strict accepted the document and non-strict read it differently: %+v", lenient)
				}
				checkValue(t, strict.result)
			case lenient.refused == nil:
				if len(lenient.warnings) == 0 {
					t.Fatalf("non-strict recovered from %+v without a warning", strict.refused)
				}
				checkValue(t, lenient.result)
			}
			// Bytes read like text.
			for _, isStrict := range []bool{true, false} {
				text, raw := read(t, document, references, isStrict), read(t, []byte(document), references, isStrict)
				if !reflect.DeepEqual(text, raw) {
					t.Fatalf("bytes read differently from text: %+v, %+v", text, raw)
				}
			}
		}
		// Without a dollar sign a document has no reference, and both readers agree on it.
		if !strings.Contains(document, "$") {
			for _, isStrict := range []bool{true, false} {
				if core, full := read(t, document, false, isStrict), read(t, document, true, isStrict); !reflect.DeepEqual(core, full) {
					t.Fatalf("the readers disagree on a document without references: %+v, %+v", core, full)
				}
			}
		}
	})
}
