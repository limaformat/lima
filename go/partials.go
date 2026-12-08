package lima

import (
	"fmt"
	"math"
	"reflect"
	"sort"
	"time"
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

// A collection on the path from a partial's root to the value being read. A map is one object. A slice is a view
// of an array, and the same view again, with the same first element and length, is the same sequence.
type collection struct {
	kind    reflect.Kind
	pointer uintptr
	length  int
}

type partialReader struct {
	ids       *nodes
	count     int
	ancestors map[collection]bool
}

var timeType = reflect.TypeOf(time.Time{})

func member(state *partialReader, parentIsSequence bool, host reflect.Value, partial, path string, level int) *value {
	if state.count++; state.count > maxPartialNodes {
		invalidPartial(fmt.Sprintf("partial nodes exceed %d", maxPartialNodes))
	}
	for host.IsValid() && host.Kind() == reflect.Interface {
		host = host.Elem()
	}
	// A nil interface holds no value.
	if !host.IsValid() {
		return state.ids.null()
	}
	switch host.Kind() {
	case reflect.String:
		text := host.String()
		if !validText(text, maxStringLength) {
			invalidValue(fmt.Sprintf("invalid string (maximum %d characters): %s", maxStringLength, quotePreview(text)), partial, path)
		}
		return state.ids.string(text)
	case reflect.Bool:
		v := state.ids.node(kindBool)
		v.boolean = host.Bool()
		return v
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		integer := host.Int()
		if integer < -maxSafeInteger || integer > maxSafeInteger {
			invalidValue("integer outside the safe range", partial, path)
		}
		return integerValue(state.ids, integer)
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr:
		integer := host.Uint()
		if integer > maxSafeInteger {
			invalidValue("integer outside the safe range", partial, path)
		}
		return integerValue(state.ids, int64(integer))
	case reflect.Float32, reflect.Float64:
		float := host.Float()
		if math.IsNaN(float) || math.IsInf(float, 0) {
			invalidValue("unrepresentable value "+fmt.Sprint(float), partial, path)
		}
		v := state.ids.node(kindFloat)
		v.float = positiveZero(float)
		return v
	case reflect.Struct:
		if host.Type() != timeType {
			break
		}
		// An instant is a point in time whatever its location, in whole seconds rounded down.
		seconds := host.Interface().(time.Time).Unix()
		if seconds < firstInstant || seconds >= endOfInstants {
			invalidValue("invalid instant: outside the years 0001 to 9999", partial, path)
		}
		return state.ids.instant(seconds, "")
	case reflect.Slice, reflect.Array, reflect.Map:
		return members(state, parentIsSequence, host, partial, path, level)
	}
	invalidValue("unrepresentable value of type "+host.Type().String(), partial, path)
	return nil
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
		identity = collection{kind: host.Kind(), pointer: host.Pointer(), length: host.Len()}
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
