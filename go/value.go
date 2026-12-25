package lima

import "time"

// §§1–2. The abstract tree the readers build. Instants store whole epoch seconds. The public binding
// materialises each occurrence independently, after References has checked the logical size.
type nodes struct {
	nextID int
}

type kind uint8

const (
	kindNull kind = iota
	kindBool
	kindInt
	kindFloat
	kindInstant
	kindString
	kindArray
	kindMapping
)

// One node of the tree. A kind uses only its own fields. A mapping keeps the order in which its keys were first
// added: Lima gives that order no meaning, and the readers visit members in it so each call is reproducible.
type value struct {
	id   int
	kind kind

	keys    []string
	entries map[string]*value

	items []*value

	boolean      bool
	integer      int64
	float        float64
	epochSeconds int64
	text         string
	// The source spelling of a number or an instant, and of a boolean spelled otherwise than true or false, which
	// interpolation copies (§9.3). A supplied value has none.
	spelling string
	tokens   []*token
	quoted   bool
}

func (ids *nodes) node(kind kind) *value {
	id := ids.nextID
	ids.nextID++
	return &value{id: id, kind: kind}
}

func (ids *nodes) mapping() *value {
	v := ids.node(kindMapping)
	v.entries = map[string]*value{}
	return v
}

func (ids *nodes) sequence() *value {
	return ids.node(kindArray)
}

func (ids *nodes) null() *value {
	return ids.node(kindNull)
}

func (ids *nodes) string(text string) *value {
	v := ids.node(kindString)
	v.text = text
	return v
}

// An instant, with its source spelling when the document supplies it.
func (ids *nodes) instant(epochSeconds int64, spelling string) *value {
	v := ids.node(kindInstant)
	v.epochSeconds = epochSeconds
	v.spelling = spelling
	return v
}

// Add a member, or replace the value of a key the mapping has.
func (v *value) set(key string, member *value) {
	if _, has := v.entries[key]; !has {
		v.keys = append(v.keys, key)
	}
	v.entries[key] = member
}

// The children of a collection, a mapping's in the order of its keys.
func (v *value) children() []*value {
	if v.kind != kindMapping {
		return v.items
	}
	children := make([]*value, len(v.keys))
	for i, key := range v.keys {
		children[i] = v.entries[key]
	}
	return children
}

// The public value: map[string]any, []any, string, int64, float64, bool, nil and time.Time in UTC.
func native(v *value) any {
	switch v.kind {
	case kindMapping:
		object := make(map[string]any, len(v.entries))
		for key, member := range v.entries {
			object[key] = native(member)
		}
		return object
	case kindArray:
		array := make([]any, len(v.items))
		for i, item := range v.items {
			array[i] = native(item)
		}
		return array
	case kindInstant:
		return time.Unix(v.epochSeconds, 0).UTC()
	case kindString:
		return v.text
	case kindInt:
		return v.integer
	case kindFloat:
		return v.float
	case kindBool:
		return v.boolean
	default:
		return nil
	}
}
