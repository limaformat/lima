package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"unicode/utf8"

	lima "github.com/limaformat/lima/go/v2"
)

var writerHosts = map[string]any{
	"writer-native-map-order": func() any {
		child := map[string]bool{"z": true, "a": true, "a10": true, "a2": true}
		return map[string]any{"z": true, "a": child, "a10": true, "a2": true}
	},
	"writer-repeated-pair": func() any {
		return map[string]any{"rows": []any{lima.OrderedMapping{{Key: "a", Value: true}, {Key: "a", Value: false}}}}
	},
	"writer-float32": func() any { return map[string]float32{"v": 0.1} },
	"writer-root-cycle": func() any {
		root := map[string]any{}
		root["self"] = root
		return root
	},
	"writer-depth-cycle": func() any {
		child := map[string]any{}
		var leaf any = child
		for depth := 1; depth < 16; depth++ {
			leaf = map[string]any{"k": leaf}
		}
		child["k"] = leaf
		return map[string]any{"v": leaf}
	},
	"writer-non-string-map-key": func() any {
		return map[string]any{"v": map[any]any{"bad": struct{}{}, 42: nil}}
	},
	"writer-non-string-key-at-depth": func() any { return nonStringKeyAtDepth(16) },
	"writer-depth-before-key":        func() any { return nonStringKeyAtDepth(17) },
	"writer-integer-unsafe":          func() any { return map[string]int64{"v": 1 << 53} },
	"writer-float-nonfinite":         func() any { return map[string]float64{"v": math.Inf(1)} },
	"writer-number-negative-zero":    func() any { return map[string]float64{"v": math.Copysign(0, -1)} },

	"writer-root-count-before-keys": "Go maps have no symbol properties",
	"writer-cross-realm":            "Go types do not belong to realms",
	"writer-cross-realm-date":       "Go types do not belong to realms",
	"writer-cross-realm-map":        "Go types do not belong to realms",
	"writer-detached-date-map":      "Go values have no prototypes",
	"writer-host-exception":         "reading a Go map calls no host code",
	"writer-number-subclass":        "Go numbers have no CoreNumber wrapper or subclasses",
	"writer-integer-fraction":       "a Go integer kind cannot hold a fraction",
	"writer-number-string":          "Go numbers have no CoreNumber wrapper",
	"writer-number-boolean":         "Go numbers have no CoreNumber wrapper",
	"writer-number-kind":            "Go numbers have no CoreNumber wrapper",
	"writer-float-inexact-integer":  "this fixture uses Python's conversion of arbitrary integers",
	"writer-dict-subclass":          "exact dict representation is specific to Python",
	"writer-list-subclass":          "exact list representation is specific to Python",
	"writer-datetime-subclass":      "exact datetime representation is specific to Python",
}

func nonStringKeyAtDepth(depth int) any {
	var child any = map[int]any{42: nil}
	for level := 1; level < depth; level++ {
		child = map[string]any{"k": child}
	}
	return map[string]any{"v": child}
}

func respondWriter(line []byte) (map[string]any, error) {
	var request struct {
		ID      string          `json:"id"`
		Entry   string          `json:"entry"`
		Args    json.RawMessage `json:"args"`
		Host    *string         `json:"host"`
		Reading *tagged         `json:"reading"`
	}
	if err := decodeLine(line, &request); err != nil {
		return nil, err
	}
	var root any
	var reading *tagged
	switch {
	case request.Args != nil && request.Host == nil && request.Reading == nil:
		args, err := decode[[]tagged](request.Args, "writer arguments")
		if err != nil {
			return nil, err
		}
		if len(args) != 1 {
			return writerText("callError", "StringifyCore requires one mapping argument")
		}
		root, err = decodeHostValue(args[0], true)
		if err != nil {
			return nil, err
		}
		reading = &args[0]
	case request.Host != nil && request.Args == nil:
		if fixture, ok := writerHosts[*request.Host].(func() any); ok {
			root = fixture()
		} else if fixture, ok := hostOptions[*request.Host].(func() lima.ParseOptions); ok {
			root = fixture().Partials
		} else {
			return nil, fmt.Errorf("unavailable writer host fixture %q", *request.Host)
		}
		reading = request.Reading
	default:
		return nil, errors.New("a writer request supplies args or a named host fixture")
	}
	text, err := lima.StringifyCore(root)
	var callError *lima.CallError
	var writeError *lima.CoreWriteError
	switch {
	case errors.As(err, &callError):
		return writerText("callError", callError.Message)
	case errors.As(err, &writeError):
		return writerFailure(writeError)
	case err != nil:
		return nil, err
	}
	if reading == nil {
		return nil, errors.New("writer success has no input to check")
	}
	expected, err := hostValue(*reading)
	if err != nil {
		return nil, err
	}
	var warnings []lima.Diagnostic
	actual, err := lima.ParseCore(text, lima.CoreOptions{OnWarning: func(d lima.Diagnostic) { warnings = append(warnings, d) }})
	if err != nil {
		return nil, fmt.Errorf("strict Core refused the written text: %w", err)
	}
	if len(warnings) != 0 || !reflect.DeepEqual(actual, expected) {
		return nil, errors.New("the strict Core reading differs from the typed writer input")
	}
	return writerText("text", text)
}

func writerText(name, text string) (map[string]any, error) {
	if name == "text" && !utf8.ValidString(text) {
		return nil, errors.New("writer result is not well-formed")
	}
	encoded, err := taggedString(text)
	return map[string]any{name: encoded}, err
}

func writerFailure(err *lima.CoreWriteError) (map[string]any, error) {
	path := make([]tagged, 0, len(err.Path))
	for _, part := range err.Path {
		t, err := typedPath(part)
		if err != nil {
			return nil, err
		}
		path = append(path, t)
	}
	code, e := taggedString(string(err.Code))
	if e != nil {
		return nil, e
	}
	message, e := taggedString(err.Message)
	if e != nil {
		return nil, e
	}
	return map[string]any{"writeError": map[string]any{"code": code, "message": message, "path": path}}, nil
}

func typedPath(part any) (tagged, error) {
	switch value := part.(type) {
	case int:
		return taggedInt(int64(value)), nil
	case string:
		return taggedString(value)
	default:
		return tagged{}, fmt.Errorf("invalid writer path component %T", part)
	}
}
