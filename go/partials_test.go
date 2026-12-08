package lima_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	lima "github.com/limaformat/lima/go/v2"
)

// §8.1 with Go host values: kinds, numeric kinds, instants, order, budgets and paths.

// The fields of the INVALID_PARTIAL error that refuses the partials.
func refusedPartials(t *testing.T, partials map[string]any) lima.Diagnostic {
	t.Helper()
	_, err := lima.Parse("", lima.ParseOptions{Partials: partials})
	refused := fields(refusal(t, err).Diagnostic)
	if refused.Code != lima.InvalidPartial || refused.Line != 0 || refused.Column != 0 || refused.Token != "" || refused.HasKey {
		t.Fatalf("expected an INVALID_PARTIAL without a position, got %+v", refused)
	}
	return refused
}

// The expected fields for the partial set as a whole, for a name, and for a value at a path.
var wholeSet = lima.Diagnostic{Code: lima.InvalidPartial}

func name(partial string) lima.Diagnostic {
	return lima.Diagnostic{Code: lima.InvalidPartial, Partial: partial, HasPartial: true}
}

func at(partial, path string) lima.Diagnostic {
	return lima.Diagnostic{Code: lima.InvalidPartial, Partial: partial, HasPartial: true, Path: path}
}

// A partial copied whole into the result.
func copied(t *testing.T, partial any) any {
	t.Helper()
	return parsed(t, "x: $(p)", lima.ParseOptions{Partials: map[string]any{"p": partial}})["x"]
}

type (
	title   string
	celsius float32
	level   uint8
	flag    bool
	stamp   time.Time
)

// A reader that called a method of a partial would stop the test.
type loud string

func (loud) String() string               { panic("the reader ran caller code") }
func (loud) Error() string                { panic("the reader ran caller code") }
func (loud) MarshalJSON() ([]byte, error) { panic("the reader ran caller code") }
func (loud) MarshalText() ([]byte, error) { panic("the reader ran caller code") }

func TestAPartialIsReadByTheKindOfItsValues(t *testing.T) {
	var none map[string]int
	var empty []string
	cases := []struct{ partial, want any }{
		{nil, nil},
		{"text", "text"},
		{title("named"), "named"},
		{loud("quiet"), "quiet"},
		{json.Number("1.50"), "1.50"},
		{true, true},
		{flag(false), false},
		{int(-3), int64(-3)},
		{int8(-8), int64(-8)},
		{int16(16), int64(16)},
		{int32(32), int64(32)},
		{int64(-(1<<53 - 1)), int64(-(1<<53 - 1))},
		{uint(3), int64(3)},
		{level(255), int64(255)},
		{uint16(16), int64(16)},
		{uint32(32), int64(32)},
		{uint64(1<<53 - 1), int64(1<<53 - 1)},
		{uintptr(7), int64(7)},
		{90 * time.Second, int64(90_000_000_000)},
		{2.5, 2.5},
		{float32(0.5), 0.5},
		{celsius(0.1), float64(float32(0.1))},
		{7.0, 7.0},
		{time.Date(2024, 3, 1, 7, 15, 30, 999_999_999, time.FixedZone("", -(5*60+30)*60)), time.Date(2024, 3, 1, 12, 45, 30, 0, time.UTC)},
		{[]any{1, 1.0, "a", nil}, []any{int64(1), 1.0, "a", nil}},
		{[]string{"a", "b"}, []any{"a", "b"}},
		{[2]int{1, 2}, []any{int64(1), int64(2)}},
		{[]byte("hi"), []any{int64('h'), int64('i')}},
		{map[string]any{"k": []any{map[string]any{}}}, map[string]any{"k": []any{map[string]any{}}}},
		{map[string]int{"a": 1}, map[string]any{"a": int64(1)}},
		{map[title][]float64{"a": {1}}, map[string]any{"a": []any{1.0}}},
		{map[loud]loud{"k": "v"}, map[string]any{"k": "v"}},
		{map[string]*int{}, map[string]any{}},
		// A nil slice or map is an empty collection, as it is everywhere in Go.
		{none, map[string]any{}},
		{empty, []any{}},
		{[]any(nil), []any{}},
	}
	for _, c := range cases {
		t.Run(fmt.Sprintf("%T", c.partial), func(t *testing.T) { equal(t, copied(t, c.partial), c.want) })
	}
}

func TestEveryOtherValueIsRefusedAtItsPath(t *testing.T) {
	number := 1
	now := time.Now()
	values := []any{
		&number, &now, new(any), (*int)(nil), struct{}{}, struct{ Name string }{"x"}, stamp(now),
		errors.New("x"), func() {}, make(chan int), complex(1, 2), complex64(1),
		map[int]string{}, map[any]any{"k": 1}, map[bool]any{}, map[struct{}]any{{}: 0},
	}
	for _, value := range values {
		t.Run(fmt.Sprintf("%T", value), func(t *testing.T) {
			equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"k": value}}), at("p", "p.k"))
			equal(t, refusedPartials(t, map[string]any{"p": []any{0, value}}), at("p", "p[1]"))
		})
	}
	// Typed collections are read by their elements in the same way.
	equal(t, refusedPartials(t, map[string]any{"p": []*int{nil}}), at("p", "p[0]"))
	equal(t, refusedPartials(t, map[string]any{"p": map[string]struct{}{"k": {}}}), at("p", "p.k"))
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"k": []any{map[int]int{2: 0}}}}), at("p", "p.k[0]"))
}

func TestNumericKindsSurvivePureCopies(t *testing.T) {
	result := parsed(t, "i: $(i)\nf: $(f)\nb: $(b)\nl: $(l)\nm: $(m)\nn: ${m.k}", lima.ParseOptions{
		Partials: map[string]any{"i": 7, "f": 7.0, "b": true, "l": []any{1, 1.0}, "m": map[string]any{"k": 2}}})
	equal(t, result, map[string]any{"i": int64(7), "f": 7.0, "b": true, "l": []any{int64(1), 1.0},
		"m": map[string]any{"k": int64(2)}, "n": int64(2)})
}

func TestIntegersAreLimitedToTheSafeRange(t *testing.T) {
	equal(t, refusedPartials(t, map[string]any{"p": int64(1 << 53)}), at("p", "p"))
	equal(t, refusedPartials(t, map[string]any{"p": []int64{-(1 << 53)}}), at("p", "p[0]"))
	equal(t, refusedPartials(t, map[string]any{"p": uint64(1 << 53)}), at("p", "p"))
	equal(t, refusedPartials(t, map[string]any{"p": uint64(math.MaxUint64)}), at("p", "p"))
	equal(t, refusedPartials(t, map[string]any{"p": int64(math.MinInt64)}), at("p", "p"))
}

func TestNonFiniteFloatsAreRefused(t *testing.T) {
	for _, value := range []any{math.NaN(), math.Inf(1), math.Inf(-1), float32(math.Inf(1))} {
		equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"x": []any{value}}}), at("p", "p.x[0]"))
	}
}

func TestNegativeZeroBecomesZero(t *testing.T) {
	result := parsed(t, "x: $(p)\ny: [$(p)]\nz: <$(p)>", lima.ParseOptions{Partials: map[string]any{"p": math.Copysign(0, -1)}})
	if math.Signbit(result["x"].(float64)) || math.Signbit(result["y"].([]any)[0].(float64)) {
		t.Errorf("a negative zero survived: %v", result)
	}
	equal(t, result["z"], "<0>")
}

func TestInstantsAreFlooredToTheSecondInUTC(t *testing.T) {
	result := parsed(t, "a: $(a)\nb: $(b)\nc: $(c)\nd: $(d)", lima.ParseOptions{Partials: map[string]any{
		"a": time.Unix(-1, 900_000_000),
		"b": time.Date(9999, 12, 31, 23, 59, 59, 999_999_999, time.UTC),
		"c": time.Time{},
		"d": time.Date(1, 1, 1, 1, 0, 0, 0, time.FixedZone("", 3600)),
	}})
	equal(t, result, map[string]any{
		"a": time.Date(1969, 12, 31, 23, 59, 59, 0, time.UTC),
		"b": time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
		"c": time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC),
		"d": time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC),
	})
	for _, instant := range result {
		if instant.(time.Time).Location() != time.UTC {
			t.Errorf("an instant is in UTC: %v", instant)
		}
	}
}

func TestInstantsOfUTCYearsOutside1To9999AreRefused(t *testing.T) {
	for _, value := range []time.Time{
		time.Date(0, 12, 31, 23, 59, 59, 999_999_999, time.UTC),
		time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Date(1, 1, 1, 0, 0, 0, 0, time.FixedZone("", 60)),
		time.Date(9999, 12, 31, 23, 59, 0, 0, time.FixedZone("", -60)),
		// The first second of the year -292277022399, which is beyond a 32-bit int.
		time.Unix(-9223372028715321600, 0),
	} {
		equal(t, refusedPartials(t, map[string]any{"p": value}), at("p", "p"))
	}
}

func TestSuppliedScalarsInterpolateByTheirKind(t *testing.T) {
	result := parsed(t, "x: $(i) $(b) [$(n)] $(d) $(e) $(l)", lima.ParseOptions{Partials: map[string]any{
		"i": -42, "b": false, "n": nil, "d": time.Date(50, 3, 1, 9, 0, 0, 0, time.UTC),
		"e": time.Date(2024, 3, 1, 10, 0, 0, 0, time.FixedZone("", 3600)), "l": []any{1, 2.5, "a", true, nil},
	}})
	equal(t, result, map[string]any{"x": "-42 false [] 0050-03-01T09:00:00Z 2024-03-01T09:00:00Z 1, 2.5, a, true, "})
}

func TestSuppliedFloatsInterpolateAsECMAScriptSpellsThem(t *testing.T) {
	// The sum of the two binary64 values, which a constant expression would compute exactly.
	tenth, fifth := 0.1, 0.2
	cases := []struct {
		value float64
		text  string
	}{
		{0, "0"}, {3, "3"}, {-0.5, "-0.5"}, {2.5, "2.5"}, {tenth + fifth, "0.30000000000000004"},
		{1e20, "100000000000000000000"}, {1e21, "1e21"}, {123456789012345680000, "123456789012345680000"},
		{1.5e21, "1.5e21"}, {0.000001, "0.000001"}, {1e-7, "1e-7"}, {1.5e-7, "1.5e-7"}, {5e-324, "5e-324"},
		{1.7976931348623157e308, "1.7976931348623157e308"}, {1 << 53, "9007199254740992"}, {-1e-7, "-1e-7"},
		{123.456, "123.456"}, {1e16, "10000000000000000"}, {0.00001234, "0.00001234"}, {-1.25e-9, "-1.25e-9"},
		{999999999999999900000, "999999999999999900000"}, {100, "100"}, {4.35, "4.35"},
	}
	for _, c := range cases {
		partials := map[string]any{"p": c.value}
		equal(t, parsed(t, "x: [$(p)]", lima.ParseOptions{Partials: partials}), map[string]any{"x": []any{c.value}})
		equal(t, parsed(t, "x: <$(p)>", lima.ParseOptions{Partials: partials}), map[string]any{"x": "<" + c.text + ">"})
	}
	// A float32 is the binary64 value it converts to exactly.
	equal(t, parsed(t, "x: <$(p)>", lima.ParseOptions{Partials: map[string]any{"p": float32(0.1)}}),
		map[string]any{"x": "<0.10000000149011612>"})
}

func TestAnInterpolatedArrayStopsAtTheStringBound(t *testing.T) {
	_, err := lima.Parse("x: see $(p)", lima.ParseOptions{Partials: map[string]any{
		"p": []string{strings.Repeat("x", 9000), strings.Repeat("y", 9000)}}})
	equal(t, fields(refusal(t, err).Diagnostic), lima.Diagnostic{Code: lima.ResourceLimit, Line: 1, Column: 8, Token: "$(p)"})
	// The bound counts code points: 9000 + 2 + 7381 + 1 of them, in more bytes.
	atBound := parsed(t, "x: =$(p)", lima.ParseOptions{Partials: map[string]any{
		"p": []string{strings.Repeat("樹", 9000), strings.Repeat("y", 7381)}}})["x"]
	equal(t, atBound, "="+strings.Repeat("樹", 9000)+", "+strings.Repeat("y", 7381))
}

func TestNamesAndKeysAreVisitedInCodePointOrder(t *testing.T) {
	nan := math.NaN()
	// UTF-16 code units would order U+10000 (D800 DC00) before U+FFFF.
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"\U00010000": nan, "￿": nan}}), at("p", "p.￿"))
	equal(t, refusedPartials(t, map[string]any{"b": nan, "a": nan}), at("a", "a"))
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"b": [][]int{{0}}, "a": [][]int{{0}}}}), at("p", "p.a[0]"))
	equal(t, refusedPartials(t, map[string]any{"ab": nan, "a": nan}), at("a", "a"))
	equal(t, refusedPartials(t, map[string]any{"p": map[title]any{"é": nan, "z": nan, "Z": nan}}), at("p", "p.Z"))
}

func TestAllNamesAreCheckedBeforeAnyValue(t *testing.T) {
	nan := math.NaN()
	equal(t, refusedPartials(t, map[string]any{"a": nan, "z.z": 1}), name("z.z"))
	equal(t, refusedPartials(t, map[string]any{"a": nan, "\xed\xa0\x80": 1}), name("\xed\xa0\x80"))
	equal(t, refusedPartials(t, map[string]any{"a": nan, "caf\xe9": 1}), name("caf\xe9"))
	equal(t, refusedPartials(t, map[string]any{strings.Repeat("k", 129): 1}), name(strings.Repeat("k", 129)))
	equal(t, refusedPartials(t, map[string]any{"": 1}), name(""))
	equal(t, refusedPartials(t, map[string]any{"/a": 1}), name("/a"))
	equal(t, refusedPartials(t, map[string]any{"people/a": nan, "_b": 1}), at("people/a", "people/a"))
	// A name is measured in code points, and takes a slash after its first character.
	equal(t, parsed(t, "x: $(é/a)", lima.ParseOptions{Partials: map[string]any{"é/a": 1, strings.Repeat("é", 128): 1}}),
		map[string]any{"x": int64(1)})
}

func TestPathsKeepKeysVerbatim(t *testing.T) {
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"": map[string]any{"x.y": []any{nil, map[string]any{"[0]": math.NaN()}}}}}),
		at("p", "p..x.y[1].[0]"))
}

func TestInvalidKeysAndStringsAreRefused(t *testing.T) {
	// A key at the mapping that holds it, a string at its own path.
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"k": map[string]any{"\xff": 0}}}), at("p", "p.k"))
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{strings.Repeat("k", 129): 0}}), at("p", "p"))
	equal(t, refusedPartials(t, map[string]any{"p": []string{"x", "y\xed\xb0\x80"}}), at("p", "p[1]"))
	equal(t, refusedPartials(t, map[string]any{"p": strings.Repeat("x", 16385)}), at("p", "p"))
	// Both bounds count code points.
	long := strings.Repeat("樹", 16384)
	equal(t, parsed(t, "x: $(p)", lima.ParseOptions{Partials: map[string]any{
		"p": long, "q": map[string]any{strings.Repeat("é", 128): ""}}}), map[string]any{"x": long})
}

func TestSequencesHoldNoDirectSequencesAndCollectionsNoCycles(t *testing.T) {
	equal(t, refusedPartials(t, map[string]any{"p": []any{1, []any{2}}}), at("p", "p[1]"))
	equal(t, refusedPartials(t, map[string]any{"p": [][]int{{1}}}), at("p", "p[0]"))
	equal(t, refusedPartials(t, map[string]any{"p": [1][1]int{}}), at("p", "p[0]"))
	equal(t, refusedPartials(t, map[string]any{"p": []any{[]any(nil)}}), at("p", "p[0]"))

	cycle := map[string]any{"a": []any{nil}}
	cycle["a"].([]any)[0] = cycle
	equal(t, refusedPartials(t, map[string]any{"p": cycle}), at("p", "p.a[0]"))
	self := map[string]any{}
	self["self"] = self
	equal(t, refusedPartials(t, map[string]any{"p": self}), at("p", "p.self"))
	// A slice that holds itself through a mapping is refused where it occurs again. A shorter view of it is
	// another sequence, whose first element is the mapping again.
	items := []any{nil, 1}
	items[0] = map[string]any{"again": items}
	equal(t, refusedPartials(t, map[string]any{"p": items}), at("p", "p[0].again"))
	items[0] = map[string]any{"head": items[:1]}
	equal(t, refusedPartials(t, map[string]any{"p": items}), at("p", "p[0].head[0]"))
	// The partial set itself can be a member of a partial.
	set := map[string]any{}
	set["p"] = set
	equal(t, refusedPartials(t, set), at("p", "p.p"))
}

// A value in count single-member mappings with key k.
func nested(count int, value any) any {
	for i := 0; i < count; i++ {
		value = map[string]any{"k": value}
	}
	return value
}

func TestDepthIsReportedAtTheFirstExcessContainer(t *testing.T) {
	equal(t, parsed(t, "", lima.ParseOptions{Partials: map[string]any{"p": nested(15, map[string]any{})}}), map[string]any{})
	equal(t, refusedPartials(t, map[string]any{"p": nested(16, map[string]any{})}), at("p", "p"+strings.Repeat(".k", 16)))
	equal(t, refusedPartials(t, map[string]any{"p": []any{nested(15, map[string]any{})}}), at("p", "p[0]"+strings.Repeat(".k", 15)))
	// A scalar is no container: 16 mappings hold one.
	equal(t, parsed(t, "", lima.ParseOptions{Partials: map[string]any{"p": nested(16, 0)}}), map[string]any{})
}

func TestSharedValuesCountOncePerOccurrence(t *testing.T) {
	// A mapping holding the same slice twice: 1 + 2 × (1 + 2046) nodes fit, 1 + 2 × (1 + 2047) exceed 4096.
	fits, exceeds := make([]int, 2046), make([]int, 2047)
	equal(t, parsed(t, "", lima.ParseOptions{Partials: map[string]any{"p": map[string]any{"a": fits, "b": fits}}}), map[string]any{})
	equal(t, refusedPartials(t, map[string]any{"p": map[string]any{"a": exceeds, "b": exceeds}}), wholeSet)
	// The budget is one for all partials together.
	equal(t, parsed(t, "", lima.ParseOptions{Partials: map[string]any{"a": make([]int, 2047), "b": make([]int, 2047)}}), map[string]any{})
	equal(t, refusedPartials(t, map[string]any{"a": make([]int, 2047), "b": make([]int, 2048)}), wholeSet)
	shared := map[string]any{"s": 1}
	equal(t, copied(t, []any{shared, shared}), []any{map[string]any{"s": int64(1)}, map[string]any{"s": int64(1)}})
}

// A mapping of count members with the keys k00000, k00001 and so on, each holding zero.
func wide(count int) map[string]any {
	members := make(map[string]any, count)
	for i := 0; i < count; i++ {
		members[fmt.Sprintf("k%05d", i)] = 0
	}
	return members
}

func with(members map[string]any, key string, value any) map[string]any {
	members[key] = value
	return members
}

func TestAMappingIsReadAsFarAsTheNodeBudgetReaches(t *testing.T) {
	overlong := strings.Repeat("z", 129)
	// The mapping is one node. Its members take the other 4,095, and the key after them is validated before the
	// charge for its value fails.
	equal(t, parsed(t, "", lima.ParseOptions{Partials: map[string]any{"p": wide(4095)}}), map[string]any{})
	equal(t, refusedPartials(t, map[string]any{"p": with(wide(4095), overlong, 0)}), at("p", "p"))
	equal(t, refusedPartials(t, map[string]any{"p": with(wide(4096), overlong, 0)}), wholeSet)
	// An earlier partial leaves this one 94 members.
	equal(t, refusedPartials(t, map[string]any{"a": make([]int, 4000), "p": with(wide(94), overlong, 0)}), at("p", "p"))
	equal(t, refusedPartials(t, map[string]any{"a": make([]int, 4000), "p": with(wide(95), overlong, 0)}), wholeSet)
	// In a larger mapping, of any size, the 4,095th member is the last whose value is read and the 4,096th the last
	// whose key is.
	for _, count := range []int{4096, 8191, 8192, 8193, 20000} {
		equal(t, refusedPartials(t, map[string]any{"p": with(wide(count), "a", make(chan int))}), at("p", "p.a"))
		equal(t, refusedPartials(t, map[string]any{"p": with(wide(count), "k04093x", make(chan int))}), at("p", "p.k04093x"))
		equal(t, refusedPartials(t, map[string]any{"p": with(wide(count), "k04094x", make(chan int))}), wholeSet)
		equal(t, refusedPartials(t, map[string]any{"p": with(wide(count), "a"+overlong, 0)}), at("p", "p"))
		equal(t, refusedPartials(t, map[string]any{"p": with(wide(count), "k04094"+overlong, 0)}), at("p", "p"))
		equal(t, refusedPartials(t, map[string]any{"p": with(wide(count), "k04095"+overlong, 0)}), wholeSet)
	}
}

func TestAnOversizedMappingTakesStorageByTheNodeBudget(t *testing.T) {
	oversized := map[string]any{"p": with(wide(65536), "a", make(chan int))}
	equal(t, refusedPartials(t, oversized), at("p", "p.a"))
	// Less than a quarter of one string header for each member.
	allocated := allocatedBytes(func() { lima.Parse("", lima.ParseOptions{Partials: oversized}) })
	if allocated > 65536*16/4 {
		t.Errorf("refusing a mapping of 65,537 members at its first one allocated %d bytes", allocated)
	}
}

func TestThePartialCountIsLimitedAndUnusedPartialsAreValidated(t *testing.T) {
	set := map[string]any{}
	for i := 0; i < 128; i++ {
		set[fmt.Sprintf("p%d", i)] = i
	}
	equal(t, parsed(t, "", lima.ParseOptions{Partials: set}), map[string]any{})
	// The count precedes every name.
	set["bad.name"] = 0
	equal(t, refusedPartials(t, set), wholeSet)
	_, err := lima.Parse("a: 1", lima.ParseOptions{Partials: map[string]any{"unused": math.NaN()}})
	equal(t, fields(refusal(t, err).Diagnostic), at("unused", "unused"))
	// An empty set is a set: a reference into it is unresolved.
	_, err = lima.Parse("a: $(p)", lima.ParseOptions{Partials: map[string]any{}})
	equal(t, refusal(t, err).Code, lima.UnresolvedReference)
}

func TestResultsAreCopiesOfTheSuppliedValues(t *testing.T) {
	list := []any{1, map[string]any{"k": "v"}}
	supplied := map[string]any{"list": list, "map": map[string]any{"a": []int{2}}}
	result := copied(t, supplied)
	list[0] = 9
	list[1].(map[string]any)["k"] = "changed"
	supplied["new"] = true
	equal(t, result, map[string]any{"list": []any{int64(1), map[string]any{"k": "v"}}, "map": map[string]any{"a": []any{int64(2)}}})
	// Two copies of one partial are values of their own.
	twice := parsed(t, "x: $(p)\ny: $(p)", lima.ParseOptions{Partials: map[string]any{"p": []any{"a"}}})
	twice["x"].([]any)[0] = "changed"
	equal(t, twice["y"], []any{"a"})
}

func TestAResultIsAPartial(t *testing.T) {
	first := parsed(t, "title: Notes\nwhen: 2024-03-01\ntags: [a, 2, 2.5, null, true]\nmore: {k: v}", lima.ParseOptions{})
	second := parsed(t, "page: $(page)\nline: $(page.title) on $(page.when) with $(page.tags)", lima.ParseOptions{
		Partials: map[string]any{"page": first}})
	equal(t, second["page"], any(first))
	equal(t, second["line"], "Notes on 2024-03-01T00:00:00Z with a, 2, 2.5, , true")
}

func TestTextOfAPartialIsNotReadForReferences(t *testing.T) {
	equal(t, parsed(t, "a: 1\nx: $(p)\ny: <$(p)>", lima.ParseOptions{Partials: map[string]any{"p": "${a} $$ $(p) ${"}}),
		map[string]any{"a": int64(1), "x": "${a} $$ $(p) ${", "y": "<${a} $$ $(p) ${>"})
}
