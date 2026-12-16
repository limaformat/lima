// The probe puts this module behind the probe protocol of the corpus runner (corpus/lima-2/protocol.md): it reads
// one JSON request per line on standard input and writes one JSON response per line on standard output.
package main

import (
	"bufio"
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	lima "github.com/limaformat/lima/go/v2"
)

const (
	structOptions  = "the options are a struct in Go, so no other value can be passed"
	noAccessors    = "a Go struct field and a Go map member are values, without accessors or property attributes"
	denseSlices    = "a Go slice has no holes, accessors or extra properties"
	typedOption    = "the option is a typed struct field in Go, so no value of another type can be passed"
	omittedWhenNil = "nil is the omitted option in Go"
)

func partials(members map[string]any) lima.ParseOptions {
	return lima.ParseOptions{Partials: members}
}

// The corpus's named JavaScript fixtures (corpus/lima-2/README.md) as Go options, or the reason Go cannot express
// the call. A JavaScript number is a float, a symbol is a key that is not a string and an undefined option is a
// field left at its zero value.
var hostOptions = map[string]any{
	"null":                                func() lima.ParseOptions { return lima.ParseOptions{} },
	"undefined":                           func() lima.ParseOptions { return lima.ParseOptions{} },
	`{mode: "core", partials: undefined}`: func() lima.ParseOptions { return lima.ParseOptions{Mode: lima.ModeCore} },
	`{mode: "references", partials: undefined}`: func() lima.ParseOptions { return lima.ParseOptions{Mode: lima.ModeReferences} },
	"{partials: {p: new Date(-100)}}": func() lima.ParseOptions {
		return partials(map[string]any{"p": time.UnixMilli(-100)})
	},
	"{partials: {p: {[Symbol()]: 0}}}": func() lima.ParseOptions {
		return partials(map[string]any{"p": map[struct{}]any{{}: 0.0}})
	},
	"partial-cycle": func() lima.ParseOptions {
		p := map[string]any{}
		p["self"] = p
		return partials(map[string]any{"p": p})
	},
	"shared-partial": func() lima.ParseOptions {
		shared := map[string]any{"text": "${x}"}
		return partials(map[string]any{"p": []any{shared, shared}})
	},
	"partial-shared-node-budget": func() lima.ParseOptions {
		child := make([]any, 2047)
		for i := range child {
			child[i] = 0.0
		}
		return partials(map[string]any{"p": map[string]any{"a": child, "b": child}})
	},
	"partial-nested-beyond-wire-depth": func() lima.ParseOptions {
		var p any = 0.0
		for i := 0; i < 43; i++ {
			p = map[string]any{"k": p}
		}
		return partials(map[string]any{"p": p})
	},
	"[]":                              structOptions,
	"new (class Options {})()":        structOptions,
	"{partials: {[Symbol()]: 0}}":     "Partials is a map[string]any in Go, so the name of a partial is a string",
	"{get strict() { return false }}": noAccessors,
	"{get partials() { return {} }}":  noAccessors,
	`Object.defineProperty({}, "strict", {value: false})`: noAccessors,
	"partial-root-accessor":                               noAccessors,
	"partial-structural-mapping":                          "a Go map has no inherited or non-enumerable members",
	"partial-undefined":                                   "Go has no undefined value",
	"{partials: {p: Array(1)}}":                           denseSlices,
	"partial-hole-at-node-limit":                          denseSlices,
	"partial-array-symbol-and-hole":                       denseSlices,
	"partial-array-accessor":                              denseSlices,
	"partial-array-properties":                            denseSlices,
}

var hostNumbers = map[string]float64{
	"nan": math.NaN(), "infinity": math.Inf(1), "-infinity": math.Inf(-1), "-0": math.Copysign(0, -1),
}

// JavaScript's exceptional dates. A time.Time holds the instants of the years before 1 and after 9999. It holds no
// invalid date.
var hostDates = map[string]any{
	"year-underflow": time.Date(0, time.December, 31, 23, 59, 59, 0, time.UTC),
	"year-overflow":  time.Date(10000, time.January, 1, 0, 0, 0, 0, time.UTC),
	"invalid":        "a time.Time is always an instant",
}

// What this binding can express, by the protocol's feature names: true, or the reason it cannot.
func capabilities() map[string]any {
	features := map[string]any{
		"bytes":            true,
		"lone-surrogate":   true,
		"parseReferences":  true,
		"invalid-mode":     true,
		"core-partials":    true,
		"null-text":        "a Go string and a Go byte slice have no null: a nil []byte is the empty document",
		"splitFrontMatter": true,
		"stringifyCore":    true,
		"inherited-option": "a Go struct has no inherited members",
		"unknown-option":   "the options are a struct in Go, so an option that is not declared cannot be passed",
		"null:strict":      typedOption,
		"null:mode":        typedOption,
		"null:partials":    omittedWhenNil,
		"null:onWarning":   omittedWhenNil,
	}
	for _, name := range []string{"strict", "mode", "partials", "onWarning"} {
		features["mistyped:"+name] = typedOption
	}
	for expression, options := range hostOptions {
		features["host:"+expression] = expressible(options)
	}
	for name, fixture := range writerHosts {
		features["writer-host:"+name] = expressible(fixture)
	}
	for value := range hostNumbers {
		features["host-number:"+value] = true
	}
	for value, date := range hostDates {
		features["host-date:"+value] = expressible(date)
	}
	return features
}

// A fixture is a value, or the reason there is none.
func expressible(fixture any) any {
	if reason, inexpressible := fixture.(string); inexpressible {
		return reason
	}
	return true
}

// A value of a request or a response with its type, as the protocol writes every value.
type tagged struct {
	Type  string          `json:"type"`
	Value json.RawMessage `json:"value,omitempty"`
}

type request struct {
	ID            string  `json:"id"`
	Capabilities  bool    `json:"capabilities"`
	Entry         string  `json:"entry"`
	Text          *tagged `json:"text"`
	Bytes         *string `json:"bytes"`
	Options       *tagged `json:"options"`
	HostOptions   *string `json:"hostOptions"`
	InheritedMode *tagged `json:"inheritedMode"`
	Strict        *bool   `json:"strict"`
}

// JSON's null leaves a Go value as it is, without an error. A tagged value never holds null: the null value is
// {"type": "null"}, which holds no value.
func decode[T any](raw json.RawMessage, what string) (T, error) {
	var value T
	if string(raw) == "null" {
		return value, fmt.Errorf("malformed %s: null", what)
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		return value, fmt.Errorf("malformed %s %s: %w", what, raw, err)
	}
	return value, nil
}

// A tagged string of a request as a Go string. Text that is not well-formed arrives as UTF-16 code units, and a
// lone surrogate among them becomes the three bytes that UTF-8's scheme gives its number, as in the corpus's
// rawBytes: a Go string that is not UTF-8.
func hostString(value tagged) (string, error) {
	switch value.Type {
	case "string":
		return decode[string](value.Value, "string")
	case "code-units":
		digits, err := decode[string](value.Value, "code units")
		if err != nil {
			return "", err
		}
		encoded, err := hex.DecodeString(digits)
		if err != nil || len(encoded)%2 != 0 {
			return "", fmt.Errorf("malformed code units %q", digits)
		}
		units := make([]uint16, len(encoded)/2)
		for i := range units {
			units[i] = uint16(encoded[2*i])<<8 | uint16(encoded[2*i+1])
		}
		var text []byte
		for i := 0; i < len(units); i++ {
			unit := rune(units[i])
			if utf16.IsSurrogate(unit) {
				if i+1 < len(units) && utf16.DecodeRune(unit, rune(units[i+1])) != utf8.RuneError {
					text = utf8.AppendRune(text, utf16.DecodeRune(unit, rune(units[i+1])))
					i++
					continue
				}
				text = append(text, 0xe0|byte(unit>>12), 0x80|byte(unit>>6)&0x3f, 0x80|byte(unit)&0x3f)
				continue
			}
			text = utf8.AppendRune(text, unit)
		}
		return string(text), nil
	}
	return "", fmt.Errorf("expected a string, found %s", value.Type)
}

const instantLayout = "2006-01-02T15:04:05Z"

// A tagged value of a request as a Go value.
func hostValue(value tagged) (any, error) {
	return decodeHostValue(value, false)
}

func decodeHostValue(value tagged, ordered bool) (any, error) {
	switch value.Type {
	case "mapping":
		pairs, err := decode[[][]tagged](value.Value, "mapping")
		if err != nil {
			return nil, err
		}
		members := make(map[string]any, len(pairs))
		var entries lima.OrderedMapping
		for _, pair := range pairs {
			if len(pair) != 2 {
				return nil, errors.New("a mapping member must be a pair")
			}
			key, err := hostString(pair[0])
			if err != nil {
				return nil, err
			}
			if _, duplicate := members[key]; duplicate {
				return nil, fmt.Errorf("a mapping repeats the key %q", key)
			}
			child, err := decodeHostValue(pair[1], ordered)
			if err != nil {
				return nil, err
			}
			members[key] = child
			if ordered {
				entries = append(entries, lima.Pair{Key: key, Value: child})
			}
		}
		if ordered {
			return entries, nil
		}
		return members, nil
	case "sequence":
		elements, err := decode[[]tagged](value.Value, "sequence")
		if err != nil {
			return nil, err
		}
		items := make([]any, len(elements))
		for i, element := range elements {
			if items[i], err = decodeHostValue(element, ordered); err != nil {
				return nil, err
			}
		}
		return items, nil
	case "string", "code-units":
		return hostString(value)
	case "int":
		spelling, err := decode[string](value.Value, "int")
		if err != nil {
			return nil, err
		}
		integer, err := strconv.ParseInt(spelling, 10, 64)
		if err != nil || strconv.FormatInt(integer, 10) != spelling || integer > 1<<53-1 || integer < -(1<<53-1) {
			return nil, fmt.Errorf("malformed int %q", spelling)
		}
		return integer, nil
	case "float":
		return decode[float64](value.Value, "float")
	case "instant":
		spelling, err := decode[string](value.Value, "instant")
		if err != nil {
			return nil, err
		}
		return time.Parse(instantLayout, spelling)
	case "bool":
		return decode[bool](value.Value, "bool")
	case "null":
		return nil, nil
	case "host-number", "host-date":
		name, err := decode[string](value.Value, value.Type)
		if err != nil {
			return nil, err
		}
		if number, known := hostNumbers[name]; known && value.Type == "host-number" {
			return number, nil
		}
		if date, known := hostDates[name].(time.Time); known && value.Type == "host-date" {
			return date, nil
		}
		return nil, fmt.Errorf("the %s %q is not one this probe declares it can express", value.Type, name)
	}
	return nil, fmt.Errorf("unknown type %q", value.Type)
}

// The options of a call, from a named fixture or from the option names of the protocol, which are JavaScript's.
func callOptions(request *request) (lima.ParseOptions, error) {
	var options lima.ParseOptions
	if request.HostOptions != nil {
		fixture, expressible := hostOptions[*request.HostOptions].(func() lima.ParseOptions)
		if !expressible {
			return options, fmt.Errorf("the options %s are not ones this probe declares it can express", *request.HostOptions)
		}
		return fixture(), nil
	}
	if request.Options == nil {
		return options, nil
	}
	supplied, err := hostValue(*request.Options)
	if err != nil {
		return options, err
	}
	members, isMapping := supplied.(map[string]any)
	if !isMapping {
		return options, fmt.Errorf("the options are a %s, not a mapping", request.Options.Type)
	}
	for name, value := range members {
		switch value := value.(type) {
		case string:
			if name != "mode" {
				return options, inexpressible(name, value)
			}
			switch value {
			case "references":
				options.Mode = lima.ModeReferences
			case "core":
				options.Mode = lima.ModeCore
			default:
				// A mode Go can pass and the binding does not declare.
				options.Mode = lima.ParseMode(-1)
			}
		case map[string]any:
			if name != "partials" {
				return options, inexpressible(name, value)
			}
			options.Partials = value
		case bool:
			if name != "strict" {
				return options, inexpressible(name, value)
			}
			options.Lenient = !value
		default:
			return options, inexpressible(name, value)
		}
	}
	return options, nil
}

func inexpressible(name string, value any) error {
	return fmt.Errorf("the option %s with a %T is not one this probe declares it can express", name, value)
}

// The public call, through the entry point and with the kind of document the request names.
func call[Text string | []byte](entry string, input Text, options lima.ParseOptions) (map[string]any, error) {
	switch entry {
	case "parse":
		return lima.Parse(input, options)
	case "parseReferences":
		return lima.ParseReferences(input, options)
	case "parseCore":
		if options.Mode != lima.ModeReferences || options.Partials != nil {
			return nil, errors.New("ParseCore declares neither a mode nor partials")
		}
		return lima.ParseCore(input, lima.CoreOptions{Lenient: options.Lenient, OnWarning: options.OnWarning})
	}
	return nil, fmt.Errorf("unknown entry point %q", entry)
}

// A Go string as a tagged string: plain when it is well-formed, otherwise its UTF-16 code units, where each
// surrogate that UTF-8's scheme encodes is one unit. Any other byte that is not UTF-8 is a fault, and so is a high
// surrogate and a low one right after it, each encoded on its own: their units are those of the supplementary
// character they form, which hostString reads as that character.
func taggedString(text string) (tagged, error) {
	if utf8.ValidString(text) {
		value, err := json.Marshal(text)
		return tagged{Type: "string", Value: value}, err
	}
	var units []byte
	afterHighSurrogate := false
	for i := 0; i < len(text); {
		c, size := utf8.DecodeRuneInString(text[i:])
		if c == utf8.RuneError && size == 1 {
			if i+2 >= len(text) || text[i] != 0xed || text[i+1]&0xe0 != 0xa0 || text[i+2]&0xc0 != 0x80 {
				return tagged{}, fmt.Errorf("text that is neither UTF-8 nor an encoded surrogate: %q", text)
			}
			// The first byte of a unit is D8 to DB for a high surrogate and DC to DF for a low one.
			first := 0xd0 | text[i+1]>>2&0x0f
			if afterHighSurrogate && first >= 0xdc {
				return tagged{}, fmt.Errorf("text with a surrogate pair whose halves are encoded apart: %q", text)
			}
			afterHighSurrogate = first < 0xdc
			units = append(units, first, text[i+1]<<6|text[i+2]&0x3f)
			i += 3
			continue
		}
		afterHighSurrogate = false
		for _, unit := range utf16.Encode([]rune{c}) {
			units = append(units, byte(unit>>8), byte(unit))
		}
		i += size
	}
	value, err := json.Marshal(hex.EncodeToString(units))
	return tagged{Type: "code-units", Value: value}, err
}

func taggedInt(integer int64) tagged {
	return tagged{Type: "int", Value: json.RawMessage(strconv.Quote(strconv.FormatInt(integer, 10)))}
}

// A result as a tagged value, checking that it uses only the binding's representation.
func typed(value any) (tagged, error) {
	switch value := value.(type) {
	case nil:
		return tagged{Type: "null"}, nil
	case bool:
		return tagged{Type: "bool", Value: json.RawMessage(strconv.FormatBool(value))}, nil
	case string:
		return taggedString(value)
	case int64:
		if value > 1<<53-1 || value < -(1<<53-1) {
			return tagged{}, fmt.Errorf("integer outside the safe range in a result: %d", value)
		}
		return taggedInt(value), nil
	case float64:
		if math.IsNaN(value) || math.IsInf(value, 0) || value == 0 && math.Signbit(value) {
			return tagged{}, fmt.Errorf("float that Lima does not read in a result: %v", value)
		}
		number, err := json.Marshal(value)
		return tagged{Type: "float", Value: number}, err
	case time.Time:
		if value.Location() != time.UTC || value.Nanosecond() != 0 {
			return tagged{}, fmt.Errorf("instant is not a whole-second UTC time: %v", value)
		}
		spelling, err := json.Marshal(value.Format(instantLayout))
		return tagged{Type: "instant", Value: spelling}, err
	case []any:
		items := make([]tagged, len(value))
		for i, item := range value {
			var err error
			if items[i], err = typed(item); err != nil {
				return tagged{}, err
			}
		}
		sequence, err := json.Marshal(items)
		return tagged{Type: "sequence", Value: sequence}, err
	case map[string]any:
		pairs := make([][2]tagged, 0, len(value))
		for key, member := range value {
			var pair [2]tagged
			var err error
			if pair[0], err = taggedString(key); err != nil {
				return tagged{}, err
			}
			if pair[1], err = typed(member); err != nil {
				return tagged{}, err
			}
			pairs = append(pairs, pair)
		}
		mapping, err := json.Marshal(pairs)
		return tagged{Type: "mapping", Value: mapping}, err
	}
	return tagged{}, fmt.Errorf("unexpected %T in a result", value)
}

// A native diagnostic with tagged members. A field that contradicts its presence is a fault of the binding.
func diagnostic(d lima.Diagnostic) (map[string]tagged, error) {
	if d.Code == "" || d.Message == "" || d.Line < 0 || d.Column < 0 || d.Key != "" && !d.HasKey || d.Partial != "" && !d.HasPartial {
		return nil, fmt.Errorf("inconsistent diagnostic %+v", d)
	}
	members := map[string]tagged{}
	text := map[string]string{"code": string(d.Code), "message": d.Message}
	if d.Token != "" {
		text["token"] = d.Token
	}
	if d.HasKey {
		text["key"] = d.Key
	}
	if d.HasPartial {
		text["partial"] = d.Partial
	}
	if d.Path != "" {
		text["path"] = d.Path
	}
	for name, value := range text {
		var err error
		if members[name], err = taggedString(value); err != nil {
			return nil, err
		}
	}
	if d.Line != 0 {
		members["line"] = taggedInt(int64(d.Line))
	}
	if d.Column != 0 {
		members["column"] = taggedInt(int64(d.Column))
	}
	return members, nil
}

// The position of a boundary that the binding gives as a byte offset (§4 of the companion): its line is one more
// than the line breaks before it, and its column one more than the code points before it on that line. An offset
// that is none of the input, or that lies between a CR and its LF or within the bytes of a character, would convert
// to the position of another offset, so it is refused first. Each character of an input that hostString gives, an
// encoded surrogate too, starts at a byte that is no UTF-8 continuation byte.
func positionAt(input string, offset int, name string) (line, column int, err error) {
	switch {
	case offset < 0 || offset > len(input):
		return 0, 0, fmt.Errorf("%s %d is no offset of an input of %d bytes", name, offset, len(input))
	case offset > 0 && offset < len(input) && input[offset-1] == '\r' && input[offset] == '\n':
		return 0, 0, fmt.Errorf("%s %d lies between a CR and its LF", name, offset)
	case offset < len(input) && !utf8.RuneStart(input[offset]):
		return 0, 0, fmt.Errorf("%s %d lies inside a character", name, offset)
	}
	line, column = 1, 1
	for i := 0; i < offset; i++ {
		switch c := input[i]; {
		case c == '\n' || c == '\r' && (i+1 == len(input) || input[i+1] != '\n'):
			line, column = line+1, 1
		case utf8.RuneStart(c):
			column++
		}
	}
	return line, column, nil
}

func taggedPosition(line, column int) map[string]tagged {
	return map[string]tagged{"line": taggedInt(int64(line)), "column": taggedInt(int64(column))}
}

// The result with the members of its kind alone (§3 of the companion).
func membersOfItsKind(split lima.FrontMatterSplit) (lima.FrontMatterSplit, error) {
	own := lima.FrontMatterSplit{Kind: split.Kind}
	switch split.Kind {
	case lima.FrontMatterNone:
		own.Body = split.Body
	case lima.FrontMatterPresent:
		own.Document, own.Body, own.DocumentStartLine = split.Document, split.Body, split.DocumentStartLine
		own.DocumentStart, own.DocumentEnd, own.BodyStart = split.DocumentStart, split.DocumentEnd, split.BodyStart
	case lima.FrontMatterMalformed:
		own.Finding = split.Finding
	default:
		return own, fmt.Errorf("the result has the kind %q", split.Kind)
	}
	return own, nil
}

// A split as the protocol writes it, after the checks of the result as the binding returned it: it holds the members
// of its kind and every other member is empty. Every position of a document or a body comes from the binding's offset
// alone, and the result's document start line (§4 step 1) must be the line of the document's start. A finding has
// its hint, whose wording the binding's own tests check.
//
// The document and the body are the input at their offsets, and a none result's body is the whole input (§3 of the
// companion). They are compared as bytes before they are written: the wire writes a supplementary character and its
// two surrogates, each encoded on its own, as the same code units.
func splitResponse(input string, split lima.FrontMatterSplit) (map[string]any, error) {
	own, err := membersOfItsKind(split)
	if err != nil {
		return nil, err
	}
	if own != split {
		return nil, fmt.Errorf("a %s result holds a member of another kind: %+v", split.Kind, split)
	}
	response := map[string]any{}
	text := map[string]string{"kind": string(split.Kind)}
	switch split.Kind {
	case lima.FrontMatterNone:
		if split.Body != input {
			return nil, fmt.Errorf("the body %q of a none result is not the input", split.Body)
		}
		text["body"] = split.Body
	case lima.FrontMatterPresent:
		text["document"], text["body"] = split.Document, split.Body
		boundaries := map[string]int{"documentStart": split.DocumentStart, "documentEnd": split.DocumentEnd, "bodyStart": split.BodyStart}
		for name, offset := range boundaries {
			line, column, err := positionAt(input, offset, name)
			if err != nil {
				return nil, err
			}
			if name == "documentStart" && line != split.DocumentStartLine {
				return nil, fmt.Errorf("the result names %d as its document start line, and its document starts on line %d",
					split.DocumentStartLine, line)
			}
			response[name] = taggedPosition(line, column)
		}
		if split.DocumentStart > split.DocumentEnd {
			return nil, fmt.Errorf("the document starts at %d, after its end at %d", split.DocumentStart, split.DocumentEnd)
		}
		if split.Document != input[split.DocumentStart:split.DocumentEnd] || split.Body != input[split.BodyStart:] {
			return nil, fmt.Errorf("the document %q or the body %q is not the input at its offsets", split.Document, split.Body)
		}
	case lima.FrontMatterMalformed:
		finding := split.Finding
		if finding.Line < 1 || finding.Column < 1 || strings.TrimSpace(finding.Hint) == "" {
			return nil, fmt.Errorf("the finding %+v lacks a line or a column from 1, or a hint", finding)
		}
		members := taggedPosition(finding.Line, finding.Column)
		if members["id"], err = taggedString(finding.ID); err != nil {
			return nil, err
		}
		response["finding"] = members
	}
	for name, value := range text {
		if response[name], err = taggedString(value); err != nil {
			return nil, err
		}
	}
	return response, nil
}

// The members of a JSON text that is one object of exactly the given members, as raw values. answer has refused a
// member named twice.
func objectMembers(data []byte, names ...string) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return nil, fmt.Errorf("expected an object: %s", data)
	}
	members := map[string]json.RawMessage{}
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return nil, err
		}
		name, isName := token.(string)
		if !isName || !slices.Contains(names, name) {
			return nil, fmt.Errorf("the member %v is none of %v", token, names)
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return nil, err
		}
		members[name] = value
	}
	// The closing brace, and then nothing but whitespace.
	if _, err := decoder.Token(); err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, fmt.Errorf("text after the object: %s", data)
	}
	for _, name := range names {
		if members[name] == nil {
			return nil, fmt.Errorf("no member %q", name)
		}
	}
	return members, nil
}

// Whether a JSON string literal, which the decoder has accepted, escapes a surrogate that is not half of a pair: a
// high one not right before an escaped low one, or a low one not right after an escaped high one. Go's decoder reads
// it as U+FFFD.
func escapesALoneSurrogate(literal []byte) bool {
	afterHighSurrogate := false
	for i := 0; i < len(literal); i++ {
		unit := -1
		if literal[i] == '\\' && literal[i+1] == 'u' {
			value, _ := strconv.ParseUint(string(literal[i+2:i+6]), 16, 16)
			unit = int(value)
			i += 5
		} else if literal[i] == '\\' {
			// The escaped character, which may be a backslash.
			i++
		}
		lowSurrogate := unit >= 0xdc00 && unit <= 0xdfff
		if afterHighSurrogate != lowSurrogate {
			return true
		}
		afterHighSurrogate = unit >= 0xd800 && unit < 0xdc00
	}
	return afterHighSurrogate
}

// A split request is read strictly from its line (corpus/lima-2/protocol.md): one JSON object in UTF-8 of its id, its
// entry and the whole Markdown file as its text, each named once and nothing else, and a text of its type and value.
// The type matches the text: a string is well-formed text, and code units are text with a lone surrogate.
func respondSplit(line []byte) (map[string]any, error) {
	if !utf8.Valid(line) {
		return nil, errors.New("a split request is not UTF-8")
	}
	request, err := objectMembers(line, "id", "entry", "text")
	if err != nil {
		return nil, fmt.Errorf("a split request: %w", err)
	}
	if _, err := decode[string](request["id"], "id"); err != nil {
		return nil, err
	}
	text, err := objectMembers(request["text"], "type", "value")
	if err != nil {
		return nil, fmt.Errorf("the text of a split request: %w", err)
	}
	textType, err := decode[string](text["type"], "type")
	if err != nil {
		return nil, err
	}
	input, err := hostString(tagged{Type: textType, Value: text["value"]})
	switch {
	case err != nil:
		return nil, err
	case textType == "string" && escapesALoneSurrogate(text["value"]):
		return nil, fmt.Errorf("a string that escapes a lone surrogate, which code units carry: %s", text["value"])
	case textType == "code-units" && utf8.ValidString(input):
		return nil, fmt.Errorf("code units of well-formed text, which a string carries: %s", text["value"])
	}
	split, err := splitResponse(input, lima.SplitFrontMatter(input))
	if err != nil {
		return nil, err
	}
	return map[string]any{"split": split}, nil
}

// Only the public call's own error is a Lima error or a call error. Encoding its outcome is the probe's work, so
// warnings are collected as native diagnostics and encoded after the call, where a failure fails the probe.
func respond(request *request) (map[string]any, error) {
	if request.Capabilities {
		return map[string]any{"capabilities": capabilities()}, nil
	}
	if request.InheritedMode != nil {
		return nil, errors.New("the call needs a feature this probe declares it cannot express")
	}
	options, err := callOptions(request)
	if err != nil {
		return nil, err
	}
	var natives []lima.Diagnostic
	if request.Strict != nil {
		options.Lenient = !*request.Strict
		options.OnWarning = func(d lima.Diagnostic) { natives = append(natives, d) }
	}
	var result map[string]any
	switch {
	case request.Bytes != nil && request.Text == nil:
		document, malformed := hex.DecodeString(*request.Bytes)
		if malformed != nil {
			return nil, fmt.Errorf("malformed bytes: %w", malformed)
		}
		result, err = call(request.Entry, document, options)
	case request.Text != nil && request.Bytes == nil:
		document, malformed := hostString(*request.Text)
		if malformed != nil {
			return nil, malformed
		}
		result, err = call(request.Entry, document, options)
	default:
		return nil, errors.New("a request has either text or bytes")
	}
	// The call's own error is err from here on. An encoding failure is the probe's.
	warnings := make([]map[string]tagged, len(natives))
	for i, native := range natives {
		fields, fault := diagnostic(native)
		if fault != nil {
			return nil, fault
		}
		warnings[i] = fields
	}
	var refused *lima.LimaError
	var misused *lima.CallError
	switch {
	case err == nil:
		mapping, fault := typed(result)
		return map[string]any{"result": mapping, "warnings": warnings}, fault
	case errors.As(err, &refused):
		fields, fault := diagnostic(refused.Diagnostic)
		return map[string]any{"error": fields, "warnings": warnings}, fault
	case errors.As(err, &misused):
		message, fault := taggedString(misused.Error())
		return map[string]any{"callError": message, "warnings": warnings}, fault
	}
	return nil, fmt.Errorf("the call returned an error that is neither a LimaError nor a CallError: %w", err)
}

// Whether the first JSON value of a line names each member of each of its objects once, at any depth. Go's decoder
// keeps the last of a member named twice.
func eachMemberOnce(line []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(line))
	first, err := decoder.Token()
	if err != nil {
		return err
	}
	return membersOnce(decoder, first)
}

// Walk the value that starts with token: the members of an object, the items of an array, or a scalar.
func membersOnce(decoder *json.Decoder, token json.Token) error {
	if token != json.Delim('{') && token != json.Delim('[') {
		return nil
	}
	names := map[string]bool{}
	for decoder.More() {
		if token == json.Delim('{') {
			nameToken, err := decoder.Token()
			if err != nil {
				return err
			}
			name, isName := nameToken.(string)
			if !isName {
				return fmt.Errorf("an object member named by %v", nameToken)
			}
			if names[name] {
				return fmt.Errorf("the member %q is named twice", name)
			}
			names[name] = true
		}
		value, err := decoder.Token()
		if err != nil {
			return err
		}
		if err := membersOnce(decoder, value); err != nil {
			return err
		}
	}
	// The closing brace or bracket.
	_, err := decoder.Token()
	return err
}

// Decode a request line into value, refusing a member that the type of value does not declare.
func decodeLine(line []byte, value any) error {
	decoder := json.NewDecoder(bytes.NewReader(line))
	decoder.DisallowUnknownFields()
	return decoder.Decode(value)
}

// The response to one request line. A failure of the probe itself, a panic included, is an exception.
//
// The id and the entry point are read leniently first: the entry point chooses how the request is read, and the id
// names the response. The reading it chooses refuses whatever is malformed, a split request with an exception. A
// member named twice, at any depth, is an exception for every request.
func answer(line []byte) (response map[string]any) {
	var head struct {
		ID    string `json:"id"`
		Entry string `json:"entry"`
	}
	_ = json.NewDecoder(bytes.NewReader(line)).Decode(&head)
	var request request
	if head.Entry != "splitFrontMatter" && head.Entry != "stringifyCore" {
		if err := decodeLine(line, &request); err != nil {
			fmt.Fprintf(os.Stderr, "malformed request %s: %v\n", line, err)
			os.Exit(1)
		}
	}
	defer func() {
		if cause := recover(); cause != nil {
			response = map[string]any{"id": head.ID, "exception": fmt.Sprintf("panic: %v\n%s", cause, debug.Stack())}
		}
	}()
	err := eachMemberOnce(line)
	switch {
	case err != nil:
	case head.Entry == "splitFrontMatter":
		response, err = respondSplit(line)
	case head.Entry == "stringifyCore":
		response, err = respondWriter(line)
	default:
		response, err = respond(&request)
	}
	if err != nil {
		response = map[string]any{"exception": err.Error()}
	}
	response["id"] = head.ID
	return response
}

func main() {
	input := bufio.NewReader(os.Stdin)
	output := bufio.NewWriter(os.Stdout)
	encoder := json.NewEncoder(output)
	encoder.SetEscapeHTML(false)
	for {
		line, err := input.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			if err := encoder.Encode(answer(line)); err != nil {
				fmt.Fprintf(os.Stderr, "cannot write a response: %v\n", err)
				os.Exit(1)
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "cannot read a request: %v\n", err)
			os.Exit(1)
		}
	}
	if err := output.Flush(); err != nil {
		fmt.Fprintf(os.Stderr, "cannot write the responses: %v\n", err)
		os.Exit(1)
	}
}
