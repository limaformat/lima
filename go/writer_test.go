package lima_test

import (
	"errors"
	"fmt"
	"math"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	lima "github.com/limaformat/lima/go/v2"
)

func written(t *testing.T, input any, want string) {
	t.Helper()
	got, err := lima.StringifyCore(input)
	if err != nil || got != want {
		t.Fatalf("StringifyCore = %q, %v; want %q", got, err, want)
	}
}

func writingError(t *testing.T, input any, code lima.CoreWriteCode, path []any, message string) {
	t.Helper()
	text, err := lima.StringifyCore(input)
	var refused *lima.CoreWriteError
	if text != "" || !errors.As(err, &refused) || refused.Code != code ||
		!reflect.DeepEqual(refused.Path, path) || !strings.Contains(refused.Message, message) {
		t.Fatalf("StringifyCore = %q, %#v; want %s at %v containing %q", text, err, code, path, message)
	}
}

func TestWriterNativeMapOrder(t *testing.T) {
	type key string
	child := map[key]bool{"z": true, "𐐀": true, "a2": true, "é": true, "a": true, "a10": true}
	input := map[key]any{"z": true, "a": child, "a10": true, "a2": true}
	written(t, input, "a:\n  a: true\n  a10: true\n  a2: true\n  z: true\n  é: true\n  𐐀: true\na10: true\na2: true\nz: true\n")
}

func TestWriterNativeMapSequenceItem(t *testing.T) {
	written(t, map[string]any{"rows": []map[string]int{{"b": 2, "a": 1}}}, "rows:\n  - a: 1\n    b: 2\n")
}

func TestWriterNamedOrderedMappings(t *testing.T) {
	type FrontMatter lima.OrderedMapping
	item := FrontMatter{{Key: "z", Value: 1}, {Key: "a", Value: 2}}
	t.Run("root", func(t *testing.T) {
		written(t, item, "z: 1\na: 2\n")
	})
	t.Run("child", func(t *testing.T) {
		written(t, map[string]any{"v": item}, "v:\n  z: 1\n  a: 2\n")
		written(t, map[string]any{"v": []FrontMatter{item}}, "v:\n  - z: 1\n    a: 2\n")
	})
	t.Run("empty", func(t *testing.T) {
		written(t, FrontMatter(nil), "")
		written(t, map[string]any{"v": FrontMatter{}}, "v: {}\n")
	})
	t.Run("slice of Pair", func(t *testing.T) {
		written(t, []lima.Pair(item), "z: 1\na: 2\n")
	})
}

func TestWriterPairArraysAndMaps(t *testing.T) {
	pair := lima.Pair{Key: "a", Value: 1}
	array := [2]lima.Pair{pair, {Key: "b", Value: 2}}
	writingError(t, map[string]any{"v": array}, lima.CoreWriteInvalidValue, []any{"v", 0}, "unrepresentable")
	written(t, map[string]any{"v": [0]lima.Pair{}}, "v: []\n")
	writingError(t, map[string]lima.Pair{"v": pair}, lima.CoreWriteInvalidValue, []any{"v"}, "unrepresentable")
}

func TestWriterOrderedPairsAtEveryLevel(t *testing.T) {
	row := lima.OrderedMapping{{Key: "z", Value: 1}, {Key: "a", Value: 1.0}}
	input := lima.OrderedMapping{
		{Key: "z", Value: []lima.OrderedMapping{row}},
		{Key: "a", Value: map[string]lima.OrderedMapping{"sorted": row}},
	}
	written(t, input, "z:\n  - z: 1\n    a: 1.0\na:\n  sorted:\n    z: 1\n    a: 1.0\n")
}

func TestWriterRepeatedKeyAtLaterOccurrence(t *testing.T) {
	ordered := lima.OrderedMapping{{Key: "z", Value: math.NaN()}, {Key: "z"}}
	writingError(t, ordered, lima.CoreWriteInvalidValue, []any{"z"}, "finite")
	ordered[0].Value, ordered[1].Value = nil, math.NaN()
	input := map[string]any{"rows": []lima.OrderedMapping{ordered}}
	writingError(t, input, lima.CoreWriteInvalidValue, []any{"rows", 0}, "repeated")
}

func TestWriterNativeKinds(t *testing.T) {
	type fraction float32
	type truth bool
	input := map[string][8]any{"v": {fraction(0.1), float64(0.1), math.Copysign(0, -1), uint64(1<<53 - 1),
		int64(-(1<<53 - 1)), truth(true), nil, time.Date(2026, 12, 15, 19, 0, 0, 0, time.FixedZone("west", -5*3600))}}
	want := "v:\n  - 0.10000000149011612\n  - 0.1\n  - 0.0\n  - 9007199254740991\n  - -9007199254740991\n  - true\n  - null\n  - 2026-12-16\n"
	written(t, input, want)
	read, err := lima.ParseCore(want, lima.CoreOptions{})
	if err != nil || read["v"].([]any)[0] != float64(float32(0.1)) {
		t.Fatalf("strict Core read %v, %v", read, err)
	}
	writingError(t, map[string]uint64{"v": 1 << 53}, lima.CoreWriteInvalidValue, []any{"v"}, "safe range")
	writingError(t, map[string]int64{"v": -(1 << 53)}, lima.CoreWriteInvalidValue, []any{"v"}, "safe range")
	writingError(t, map[string]struct{}{"v": {}}, lima.CoreWriteInvalidValue, []any{"v"}, "unrepresentable")
	writingError(t, map[string]complex64{"v": 1}, lima.CoreWriteInvalidValue, []any{"v"}, "unrepresentable")
}

func TestWriterIntegerKinds(t *testing.T) {
	for _, test := range []struct {
		value any
		text  string
	}{
		{int(-1), "-1"}, {int8(-128), "-128"}, {int16(-32768), "-32768"}, {int32(-2147483648), "-2147483648"},
		{int64(-9007199254740991), "-9007199254740991"}, {uint(1), "1"}, {uint8(255), "255"},
		{uint16(65535), "65535"}, {uint32(4294967295), "4294967295"}, {uint64(9007199254740991), "9007199254740991"},
		{uintptr(2), "2"},
	} {
		t.Run(reflect.TypeOf(test.value).String(), func(t *testing.T) {
			written(t, map[string]any{"v": test.value}, "v: "+test.text+"\n")
		})
	}
}

func TestWriterIntegerBounds(t *testing.T) {
	inside := int64(9007199254740991)
	outside := inside + 1
	type integerBound struct{ accepted, rejected any }
	bounds := []integerBound{
		{inside, outside}, {-inside, -outside}, {uint64(inside), uint64(outside)},
	}
	if strconv.IntSize == 64 {
		bounds = append(bounds,
			integerBound{int(inside), int(outside)},
			integerBound{int(-inside), int(-outside)},
			integerBound{uint(inside), uint(outside)},
			integerBound{uintptr(inside), uintptr(outside)},
		)
	}
	for _, bound := range bounds {
		t.Run(reflect.TypeOf(bound.accepted).String(), func(t *testing.T) {
			written(t, map[string]any{"v": bound.accepted}, "v: "+fmt.Sprint(bound.accepted)+"\n")
			writingError(t, map[string]any{"v": bound.rejected}, lima.CoreWriteInvalidValue, []any{"v"}, "safe range")
		})
	}
}

func TestWriterNilAndEmptyCollections(t *testing.T) {
	for _, root := range []any{nil, []any{}, true} {
		text, err := lima.StringifyCore(root)
		var call *lima.CallError
		if text != "" || !errors.As(err, &call) {
			t.Fatalf("StringifyCore(%v) = %q, %v; want a call error", root, text, err)
		}
	}
	written(t, map[string]any(nil), "")
	written(t, lima.OrderedMapping(nil), "")
	written(t, map[string]any{"a": [0]string{}, "b": []any(nil), "c": map[string]int(nil), "d": lima.OrderedMapping(nil)},
		"a: []\nb: []\nc: {}\nd: {}\n")
}

func TestWriterCycleIdentityAndSharing(t *testing.T) {
	leaf := map[string]bool{"ok": true}
	items := []any{leaf}
	written(t, map[string]any{"a": items, "b": items}, "a:\n  - ok: true\nb:\n  - ok: true\n")
	row := make(lima.OrderedMapping, 2)
	row[0] = lima.Pair{Key: "first", Value: true}
	row[1] = lima.Pair{Key: "second", Value: row[:1]}
	written(t, row, "first: true\nsecond:\n  first: true\n")
	row[1].Value = row
	writingError(t, row, lima.CoreWriteInvalidValue, []any{"second"}, "cyclic")
}

func TestWriterKeyValidationPrecedesChildren(t *testing.T) {
	badKey := map[int]any{}
	writingError(t, badKey, lima.CoreWriteInvalidValue, nil, "key must be a string")
	writingError(t, map[string]any{"v": badKey}, lima.CoreWriteInvalidValue, []any{"v"}, "key must be a string")
	for i := 0; i < 129; i++ {
		badKey[i] = math.NaN()
	}
	writingError(t, badKey, lima.CoreWriteResourceLimit, nil, "top-level entries exceeds 128")
}

// §13 step 5.8. A key that holds a slash is a name and is written plain; one that starts with a slash is quoted.
func TestWriterWritesAKeyThatHoldsASlashPlain(t *testing.T) {
	value := map[string]any{"Autor/in": "x", "path": "/a", "/b": "z"}
	text := "\"/b\": z\nAutor/in: x\npath: \"/a\"\n"
	written(t, value, text)
	for _, document := range []string{text, "\"Autor/in\": x\npath: \"/a\"\n\"/b\": z"} {
		read, err := lima.ParseCore(document, lima.CoreOptions{})
		if err != nil || !reflect.DeepEqual(read, value) {
			t.Fatalf("strict Core read %v, %v from %q", read, err, document)
		}
	}
}

func TestWriterLimitMessages(t *testing.T) {
	writingError(t, map[string]string{"v": strings.Repeat("a", 16_385)}, lima.CoreWriteResourceLimit, []any{"v"}, "string length exceeds 16384")
	writingError(t, map[string]any{strings.Repeat("é", 129): nil}, lima.CoreWriteResourceLimit, nil, "mapping key length exceeds 128")
	writingError(t, map[string]string{"v": strings.Repeat("\x00", 11_000)}, lima.CoreWriteResourceLimit, nil, "document bytes exceeds 65536")
	var nested any = map[string]any{}
	path := make([]any, 17)
	for i := range path {
		path[i] = "k"
		nested = map[string]any{"k": nested}
	}
	writingError(t, map[string]any{"k": nested}, lima.CoreWriteResourceLimit, path, "container depth exceeds 16")
}
