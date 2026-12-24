// Package lima implements Lima 2.4, a format for the front matter of Markdown files.
//
// Parse reads a document and resolves its references. ParseCore reads it with the Core reader, which leaves
// reference spellings as text. Both return the document's root mapping:
//
//	meta, err := lima.Parse("title: Hello\ntags: [a, b]", lima.ParseOptions{})
//
// A value is a map[string]any, a []any, a string, an int64, a float64, a bool, nil or a time.Time in UTC. A refused
// document or partial is a *LimaError, and a call that breaks the call contract a *CallError.
//
// SplitFrontMatter finds the document in a Markdown file: the text between its front matter fences.
//
// The specification is https://github.com/limaformat/lima/blob/main/docs/lima-spec.md. Section numbers in this
// package's comments refer to it, except those of SplitFrontMatter, which refer to its companion
// https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md.
package lima

import "fmt"

// CoreOptions are the options of ParseCore. The zero value gives every default of §2.
type CoreOptions struct {
	// Lenient selects non-strict reading: each condition that §10 lets a reader recover from is recovered and
	// reported to OnWarning. The default, false, is strict: the first such condition is the error of the call.
	Lenient bool
	// OnWarning, when not nil, receives each warning of a lenient call as its recovery is applied. Warnings go
	// nowhere else. A panic of the callback passes through the call.
	OnWarning func(Diagnostic)
}

// ParseMode selects the reader of Parse.
type ParseMode int

const (
	// ModeReferences resolves references. It is the default.
	ModeReferences ParseMode = iota
	// ModeCore reads as ParseCore does. A call in this mode supplies no Partials.
	ModeCore
)

// ParseOptions are the options of Parse. The zero value gives every default of §2.
type ParseOptions struct {
	Mode ParseMode
	// Partials are the values that $(name) references select, by name. A nil map supplies none. A partial is built
	// from nil, strings, booleans, integers, floats, time.Time values, slices, arrays and maps with string keys (§8.1).
	Partials map[string]any
	// Lenient and OnWarning are those of CoreOptions.
	Lenient   bool
	OnWarning func(Diagnostic)
}

// ReferencesOptions are the options of ParseReferences.
//
// Deprecated: Use ParseOptions.
type ReferencesOptions = ParseOptions

// Parse reads a Lima document and resolves its references (§2). The input is the front matter between its
// delimiters, in UTF-8: a string or a byte slice, or a value of a type defined on either.
//
// The error is a *LimaError for a refused document or partial and a *CallError for an unknown mode or for partials
// in Core mode.
func Parse[Text ~string | ~[]byte](input Text, options ParseOptions) (map[string]any, error) {
	return parse(input, options, true)
}

// ParseCore reads a Lima document with the Core reader (§2). Reference spellings stay literal text.
func ParseCore[Text ~string | ~[]byte](input Text, options CoreOptions) (map[string]any, error) {
	return parse(input, ParseOptions{Lenient: options.Lenient, OnWarning: options.OnWarning}, false)
}

// ParseReferences is Parse under its earlier name.
//
// Deprecated: Use Parse.
func ParseReferences[Text ~string | ~[]byte](input Text, options ReferencesOptions) (map[string]any, error) {
	return Parse(input, options)
}

// The readers end a call from any depth with a refusal. Return its error. A panic of the caller's warning callback
// is not recovered at all, so it passes through with its own value and stack: recover would stop it, and would
// report a nil panic value (GODEBUG=panicnil=1) as no panic.
func parse[Text ~string | ~[]byte](input Text, options ParseOptions, references bool) (result map[string]any, err error) {
	ctx := &reader{strict: !options.Lenient, onWarning: options.OnWarning, references: references}
	defer func() {
		if ctx.inCallback {
			return
		}
		if cause := recover(); cause != nil {
			refused, isRefusal := cause.(refusal)
			if !isRefusal {
				panic(cause)
			}
			result, err = nil, refused.err
		}
	}()
	return native(parseValue(ctx, input, options)).(map[string]any), nil
}

func callError(detail string) {
	panic(refusal{&CallError{Message: "Lima: " + detail}})
}

// §2. Keep the abstract kinds until the binding materialises the returned tree. Go's types settle most of the call
// contract of step 1: an option has its type, and no unknown option can be supplied. The call contract and the
// partials are checked before the input is looked at, and the input is looked at before any of it is copied.
func parseValue[Text ~string | ~[]byte](ctx *reader, input Text, options ParseOptions) *value {
	if !ctx.references || options.Mode == ModeCore {
		if options.Partials != nil {
			callError("Core mode has no partials, and ParseOptions.Partials is not nil")
		}
		ctx.references = false
		root, _ := readDocument(documentText(input), ctx)
		return root
	}
	if options.Mode != ModeReferences {
		callError(fmt.Sprintf("unknown parse mode %d in ParseOptions.Mode", options.Mode))
	}
	supplied := ctx.mapping()
	if options.Partials != nil {
		supplied = copyPartials(&ctx.nodes, options.Partials)
	}
	root, hasTokens := readDocument(documentText(input), ctx)
	if hasTokens {
		return evaluate(root, supplied, ctx)
	}
	return root
}
