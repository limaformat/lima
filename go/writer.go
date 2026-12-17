package lima

import (
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Pair is a mapping entry for the Core writer.
type Pair struct {
	Key   string
	Value any
}

// OrderedMapping writes entries in their listed order. Each key must be distinct.
type OrderedMapping []Pair

var (
	orderedMappingType = reflect.TypeOf(OrderedMapping(nil))
	pairType           = orderedMappingType.Elem()
)

func isOrderedMapping(host reflect.Value) bool {
	return host.Kind() == reflect.Slice && host.Type().Elem() == pairType
}

func isWriteMapping(host reflect.Value) bool {
	return host.Kind() == reflect.Map || isOrderedMapping(host)
}

// CoreWriteCode is the stable, machine-readable code of a canonical write failure (§13).
type CoreWriteCode string

const (
	CoreWriteInvalidValue  CoreWriteCode = "INVALID_VALUE"
	CoreWriteResourceLimit CoreWriteCode = CoreWriteCode(ResourceLimit)
)

// CoreWriteError is a §13 validation failure. Path holds string keys and int indices from the root.
type CoreWriteError struct {
	Code    CoreWriteCode
	Message string
	Path    []any
}

func (e *CoreWriteError) Error() string { return e.Message }

// StringifyCore writes a mapping as canonical strict Core (§13). Native maps write in ascending key order.
func StringifyCore(mapping any) (string, error) {
	root := reflect.ValueOf(mapping)
	if !isWriteMapping(root) {
		return "", &CallError{Message: "StringifyCore requires one mapping argument"}
	}
	if root.Len() > maxTopEntries {
		return "", writeLimit(nil, "top-level entries", maxTopEntries)
	}
	writer := coreWriter{active: map[collection]bool{}}
	if err := writer.checkMappingKeys(root); err != nil {
		return "", err
	}
	writer.active[collectionIdentity(root)] = true
	if err := writer.mapping(root, "", ""); err != nil {
		return "", err
	}
	return writer.output.String(), nil
}

func writeLimit(path []any, quantity string, maximum int) *CoreWriteError {
	return &CoreWriteError{Code: CoreWriteResourceLimit, Message: fmt.Sprintf("%s exceeds %d", quantity, maximum), Path: path}
}

func writeEscaped(c rune) bool {
	return c <= 0x1f || c >= 0x7f && c <= 0xa0 || c == 0x2028 || c == 0x2029 ||
		c == 0xfeff || c == 0xfffe || c == 0xffff
}

func writePlain(text string) bool {
	initial, _ := utf8.DecodeRuneInString(text)
	if initial != '$' && (!isKeyInitialCodePoint(initial) || initial >= '0' && initial <= '9') {
		return false
	}
	if whiteBefore(text, len(text)) != 0 || strings.HasSuffix(text, ":") || strings.Contains(text, ": ") {
		return false
	}
	switch text {
	case "y", "Y", "n", "N", "yes", "Yes", "YES", "no", "No", "NO", "on", "On", "ON",
		"off", "Off", "OFF", "true", "True", "TRUE", "false", "False", "FALSE", "null", "Null", "NULL":
		return false
	}
	previous := ' '
	for _, c := range text {
		if writeEscaped(c) || c == '#' && whitespace(previous) {
			return false
		}
		previous = c
	}
	return true
}

func writeQuote(text string) string {
	var out strings.Builder
	out.Grow(len(text) + 2)
	out.WriteByte('"')
	for _, c := range text {
		switch c {
		case '"':
			out.WriteString(`\"`)
		case '\\':
			out.WriteString(`\\`)
		case '\b':
			out.WriteString(`\b`)
		case '\t':
			out.WriteString(`\t`)
		case '\n':
			out.WriteString(`\n`)
		case '\f':
			out.WriteString(`\f`)
		case '\r':
			out.WriteString(`\r`)
		default:
			if writeEscaped(c) {
				const hex = "0123456789ABCDEF"
				out.WriteString(`\u`)
				out.WriteByte(hex[c>>12])
				out.WriteByte(hex[c>>8&15])
				out.WriteByte(hex[c>>4&15])
				out.WriteByte(hex[c&15])
			} else {
				out.WriteRune(c)
			}
		}
	}
	out.WriteByte('"')
	return out.String()
}

func writeLiteral(text string) (header, body string) {
	if !strings.Contains(text, "\n") {
		return "", ""
	}
	body, clip := strings.CutSuffix(text, "\n")
	if body == "" || strings.HasSuffix(body, "\n") || strings.HasPrefix(strings.TrimLeft(body, "\n"), " ") {
		return "", ""
	}
	for _, line := range strings.Split(body, "\n") {
		if strings.HasSuffix(line, " ") || strings.HasPrefix(line, "^^") || strings.ContainsFunc(line, writeEscaped) {
			return "", ""
		}
	}
	if clip {
		return "|", body
	}
	return "|-", body
}

type coreWriter struct {
	output strings.Builder
	active map[collection]bool
	path   []any
}

func (w *coreWriter) invalid(message string) *CoreWriteError {
	return &CoreWriteError{Code: CoreWriteInvalidValue, Message: message, Path: w.path}
}

func (w *coreWriter) checkText(text, quantity string, maximum int) error {
	if !utf8.ValidString(text) {
		return w.invalid(quantity + " contains invalid UTF-8")
	}
	if tooLong(text, maximum) {
		return writeLimit(w.path, quantity, maximum)
	}
	return nil
}

func (w *coreWriter) line(parts ...string) error {
	size := w.output.Len() + 1
	for _, part := range parts {
		size += len(part)
	}
	if size > maxDocumentBytes {
		return writeLimit(nil, "document bytes", maxDocumentBytes)
	}
	for _, part := range parts {
		w.output.WriteString(part)
	}
	w.output.WriteByte('\n')
	return nil
}

func (w *coreWriter) checkMappingKeys(host reflect.Value) error {
	if host.Kind() == reflect.Map && host.Type().Key().Kind() != reflect.String {
		return w.invalid("mapping key must be a string")
	}
	return nil
}

func (w *coreWriter) mapping(host reflect.Value, padding, start string) error {
	if isOrderedMapping(host) {
		seen := map[string]bool{}
		for _, pair := range host.Convert(orderedMappingType).Interface().(OrderedMapping) {
			if seen[pair.Key] {
				return w.invalid("repeated mapping key: " + quotePreview(pair.Key))
			}
			seen[pair.Key] = true
			if err := w.entry(pair.Key, padding, start, func() reflect.Value { return reflect.ValueOf(pair.Value) }); err != nil {
				return err
			}
			start = padding
		}
		return nil
	}
	key := reflect.New(host.Type().Key()).Elem()
	// Each successful member emits at least one byte. No key beyond the next one after that budget can fail first.
	for _, name := range reachableKeys(host, key, maxDocumentBytes-w.output.Len()+1) {
		key.SetString(name)
		if err := w.entry(name, padding, start, func() reflect.Value { return host.MapIndex(key) }); err != nil {
			return err
		}
		start = padding
	}
	return nil
}

func (w *coreWriter) entry(key, padding, start string, value func() reflect.Value) error {
	if err := w.checkText(key, "mapping key length", maxKeyLength); err != nil {
		return err
	}
	// §13 step 5.8. A key that holds a slash stays quoted: its canonical bytes are frozen within Lima 2.x.
	spelling := key
	if !writePlain(key) || !isValidUnquotedKey(key) || strings.Contains(key, "/") {
		spelling = writeQuote(key)
	}
	w.path = append(w.path, key)
	if err := w.value(value(), padding, start+spelling+":", false); err != nil {
		return err
	}
	w.path = w.path[:len(w.path)-1]
	return nil
}

func (w *coreWriter) container(host reflect.Value, padding, prefix string, inSequence bool) error {
	mapping := isWriteMapping(host)
	if inSequence && !mapping {
		return w.invalid("direct sequence element is a sequence")
	}
	if host.Kind() != reflect.Array {
		identity := collectionIdentity(host)
		if w.active[identity] {
			return w.invalid("cyclic value")
		}
		w.active[identity] = true
		defer delete(w.active, identity)
	}
	if len(w.path) > maxDepth {
		return writeLimit(w.path, "container depth", maxDepth)
	}
	if err := w.checkMappingKeys(host); err != nil {
		return err
	}
	if host.Len() == 0 {
		if mapping {
			return w.line(prefix, " {}")
		}
		return w.line(prefix, " []")
	}
	childPadding := padding + "  "
	if !inSequence {
		if err := w.line(prefix); err != nil {
			return err
		}
	}
	if mapping {
		start := childPadding
		if inSequence {
			start = prefix + " "
		}
		return w.mapping(host, childPadding, start)
	}
	itemPrefix := childPadding + "-"
	for i := 0; i < host.Len(); i++ {
		w.path = append(w.path, i)
		if err := w.value(host.Index(i), childPadding, itemPrefix, true); err != nil {
			return err
		}
		w.path = w.path[:len(w.path)-1]
	}
	return nil
}

func (w *coreWriter) string(text, padding, prefix string, inSequence bool) error {
	if err := w.checkText(text, "string length", maxStringLength); err != nil {
		return err
	}
	if !inSequence {
		header, body := writeLiteral(text)
		if header != "" {
			if err := w.line(prefix, " ", header); err != nil {
				return err
			}
			for _, line := range strings.Split(body, "\n") {
				var err error
				if line == "" {
					err = w.line()
				} else {
					err = w.line(padding, "  ", line)
				}
				if err != nil {
					return err
				}
			}
			return nil
		}
	}
	if !writePlain(text) {
		text = writeQuote(text)
	}
	return w.line(prefix, " ", text)
}

func (w *coreWriter) value(host reflect.Value, padding, prefix string, inSequence bool) error {
	if host.Kind() == reflect.Interface {
		host = host.Elem()
	}
	kind, known := hostKind(host)
	if !known {
		return w.invalid("unrepresentable value of type " + host.Type().String())
	}
	var text string
	switch kind {
	case kindString:
		return w.string(host.String(), padding, prefix, inSequence)
	case kindBool:
		text = strconv.FormatBool(host.Bool())
	case kindInt:
		number, safe := hostInteger(host)
		if !safe {
			return w.invalid("integer outside the safe range")
		}
		text = strconv.FormatInt(number, 10)
	case kindFloat:
		number, finite := hostFloat(host)
		if !finite {
			return w.invalid("expected a finite float")
		}
		text = floatText(number)
		if !strings.ContainsAny(text, ".e") {
			text += ".0"
		}
	case kindInstant:
		instant, seconds, inRange := hostInstant(host)
		if !inRange {
			return w.invalid("instant outside UTC years 0001–9999")
		}
		if instant.Nanosecond() != 0 {
			return w.invalid("expected a whole-second instant")
		}
		instant = instant.UTC()
		if seconds%86400 == 0 {
			text = instant.Format("2006-01-02")
		} else {
			text = instant.Format("2006-01-02T15:04:05Z")
		}
	case kindMapping, kindArray:
		return w.container(host, padding, prefix, inSequence)
	case kindNull:
		text = "null"
	default:
		return w.invalid(fmt.Sprintf("unsupported host value kind %d", kind))
	}
	return w.line(prefix, " ", text)
}
