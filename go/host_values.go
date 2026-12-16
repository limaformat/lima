package lima

import (
	"math"
	"reflect"
	"time"
)

var timeType = reflect.TypeOf(time.Time{})

// hostKind classifies supplied values without calling host methods. The writer also recognizes ordered pairs
// as mappings after classifying the slice that holds them.
func hostKind(host reflect.Value) (kind, bool) {
	switch host.Kind() {
	case reflect.Invalid:
		return kindNull, true
	case reflect.String:
		return kindString, true
	case reflect.Bool:
		return kindBool, true
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr:
		return kindInt, true
	case reflect.Float32, reflect.Float64:
		return kindFloat, true
	case reflect.Struct:
		return kindInstant, host.Type() == timeType
	case reflect.Slice, reflect.Array:
		return kindArray, true
	case reflect.Map:
		return kindMapping, true
	}
	return kindNull, false
}

func hostInteger(host reflect.Value) (int64, bool) {
	if host.CanInt() {
		number := host.Int()
		return number, number >= -maxSafeInteger && number <= maxSafeInteger
	}
	number := host.Uint()
	return int64(number), number <= maxSafeInteger
}

func hostFloat(host reflect.Value) (float64, bool) {
	number := host.Float()
	return number, !math.IsNaN(number) && !math.IsInf(number, 0)
}

func hostInstant(host reflect.Value) (time.Time, int64, bool) {
	instant := host.Interface().(time.Time)
	seconds := instant.Unix()
	return instant, seconds, seconds >= firstInstant && seconds < endOfInstants
}

// A map is one object. A slice is a view of an array, and a view with the same first element and length is the
// same sequence. Arrays are values of their own and need no identity.
type collection struct {
	kind    reflect.Kind
	pointer uintptr
	length  int
}

func collectionIdentity(host reflect.Value) collection {
	return collection{kind: host.Kind(), pointer: host.Pointer(), length: host.Len()}
}
