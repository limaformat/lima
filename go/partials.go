package lima

import (
	"fmt"
	"reflect"
	"sort"
	"unicode/utf8"
)

// §8.1. Go host values end at this boundary. A partial is read by the kind of each value, through reflection that
// calls no method of the caller: a nil interface is null, a string kind is a string, a boolean kind a boolean, an
// integer kind an integer, a floating-point kind a float, a time.Time an instant, a slice or array a sequence and a
// map with a string kind as its key type a mapping. A nil slice or map is an empty collection. Every other value,
// such as a pointer, a struct, a function or a map with another key type, is refused and never converted. Go has
// no accessors, holes or non-enumerable members, so the descriptor checks of §8.1 have nothing to inspect.

func invalidPartial(message string) {
	refuse(Diagnostic{Code: InvalidPartial, Message: "Lima: " + message})
}

func invalidName(message, partial string) {
	refuse(Diagnostic{Code: InvalidPartial, Partial: partial, HasPartial: true,
		Message: fmt.Sprintf("Lima: %s: %s", message, quotePreview(partial))})
}

func invalidValue(message, partial, path string) {
	refuse(Diagnostic{Code: InvalidPartial, Partial: partial, HasPartial: true, Path: path,
		Message: fmt.Sprintf("Lima: %s at %s", message, quotePreview(path))})
}

func validText(text string, maximum int) bool {
	return utf8.ValidString(text) && !tooLong(text, maximum)
}

type partialReader struct {
	ids       *nodes
	count     int
	ancestors map[collection]bool
}

func member(state *partialReader, parentIsSequence bool, host reflect.Value, partial, path string, level int) *value {
	if state.count++; state.count > maxPartialNodes {
		invalidPartial(fmt.Sprintf("partial nodes exceed %d", maxPartialNodes))
	}
	for host.IsValid() && host.Kind() == reflect.Interface {
		host = host.Elem()
	}
	kind, known := hostKind(host)
	if !known {
		invalidValue("unrepresentable value of type "+host.Type().String(), partial, path)
	}
	switch kind {
	case kindString:
		text := host.String()
		if !validText(text, maxStringLength) {
			invalidValue(fmt.Sprintf("invalid string (maximum %d characters): %s", maxStringLength, quotePreview(text)), partial, path)
		}
		return state.ids.string(text)
	case kindBool:
		v := state.ids.node(kindBool)
		v.boolean = host.Bool()
		return v
	case kindInt:
		integer, safe := hostInteger(host)
		if !safe {
			invalidValue("integer outside the safe range", partial, path)
		}
		return integerValue(state.ids, integer)
	case kindFloat:
		float, finite := hostFloat(host)
		if !finite {
			invalidValue("unrepresentable value "+fmt.Sprint(float), partial, path)
		}
		v := state.ids.node(kindFloat)
		v.float = positiveZero(float)
		return v
	case kindInstant:
		// Partials use the instant rounded down to whole seconds.
		_, seconds, inRange := hostInstant(host)
		if !inRange {
			invalidValue("invalid instant: outside the years 0001 to 9999", partial, path)
		}
		return state.ids.instant(seconds, "")
	case kindArray, kindMapping:
		return members(state, parentIsSequence, host, partial, path, level)
	case kindNull:
		// A nil interface holds no value.
		return state.ids.null()
	default:
		invalidValue(fmt.Sprintf("unsupported host value kind %d", kind), partial, path)
		return nil
	}
}

func integerValue(ids *nodes, integer int64) *value {
	v := ids.node(kindInt)
	v.integer = integer
	return v
}

// §8.1 steps 3–4. The members of a sequence in order, and those of a mapping in the order of their keys.
func members(state *partialReader, parentIsSequence bool, host reflect.Value, partial, path string, level int) *value {
	isMap := host.Kind() == reflect.Map
	if parentIsSequence && !isMap {
		invalidValue("direct array element is an array", partial, path)
	}
	// An array is a value of its own and cannot contain itself.
	var identity collection
	if host.Kind() != reflect.Array {
		identity = collectionIdentity(host)
		if state.ancestors[identity] {
			invalidValue("cyclic partial", partial, path)
		}
	}
	if level > maxDepth {
		invalidValue(fmt.Sprintf("partial depth exceeds %d", maxDepth), partial, path)
	}
	if host.Kind() != reflect.Array {
		state.ancestors[identity] = true
		defer delete(state.ancestors, identity)
	}
	if !isMap {
		array := state.ids.sequence()
		for i := 0; i < host.Len(); i++ {
			array.items = append(array.items, member(state, true, host.Index(i), partial, fmt.Sprintf("%s[%d]", path, i), level+1))
		}
		return array
	}
	if host.Type().Key().Kind() != reflect.String {
		invalidValue("non-string partial key of type "+host.Type().Key().String(), partial, path)
	}
	record := state.ids.mapping()
	key := reflect.New(host.Type().Key()).Elem()
	for _, name := range reachableKeys(host, key, maxPartialNodes-state.count+1) {
		if !validText(name, maxKeyLength) {
			invalidValue(fmt.Sprintf("invalid key (maximum %d characters): %s", maxKeyLength, quotePreview(name)), partial, path)
		}
		key.SetString(name)
		record.set(name, member(state, false, host.MapIndex(key), partial, path+"."+name, level+1))
	}
	return record
}

// §8.1 step 2. The first keys of a host mapping in code-point order, reach of them at most: one for each node the
// budget still has, and one more. Each member is charged a node after its key is validated, so the key after the
// budget's last node is the last that can decide a diagnostic, and no later member is read. A mapping of any size
// is ranged over once while at most twice that many keys are held. key is a settable value of the mapping's key
// type, which takes each key in turn.
func reachableKeys(host, key reflect.Value, reach int) []string {
	keys := make([]string, 0, min(host.Len(), 2*reach))
	for members := host.MapRange(); members.Next(); {
		key.SetIterKey(members)
		keys = append(keys, key.String())
		if len(keys) == 2*reach {
			sort.Strings(keys)
			keys = keys[:reach]
		}
	}
	sort.Strings(keys)
	return keys[:min(len(keys), reach)]
}

// §8.1. Validate and copy the partials: the count, then every name in code-point order, then every value in that
// order. Go compares strings by their bytes, which is code-point order in UTF-8.
func copyPartials(ids *nodes, partials map[string]any) *value {
	if len(partials) > maxPartialCount {
		invalidPartial(fmt.Sprintf("partial count exceeds %d", maxPartialCount))
	}
	ordered := make([]string, 0, len(partials))
	for name := range partials {
		ordered = append(ordered, name)
	}
	sort.Strings(ordered)
	for _, name := range ordered {
		if !validText(name, maxKeyLength) || !isValidUnquotedKey(name, true) {
			invalidName(fmt.Sprintf("invalid partial name (maximum %d characters)", maxKeyLength), name)
		}
	}
	result := ids.mapping()
	state := &partialReader{ids: ids, ancestors: map[collection]bool{}}
	for _, name := range ordered {
		result.set(name, member(state, false, reflect.ValueOf(partials[name]), name, name, 1))
	}
	return result
}
