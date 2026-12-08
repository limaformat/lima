package lima

import (
	"fmt"
	"strconv"
	"unicode/utf8"
)

// LimaDiagnosticCode is the stable, machine-readable code of an error or a warning (§10).
type LimaDiagnosticCode string

// The codes of §10.
const (
	InvalidDocument        LimaDiagnosticCode = "INVALID_DOCUMENT"
	InvalidEscape          LimaDiagnosticCode = "INVALID_ESCAPE"
	InvalidQuote           LimaDiagnosticCode = "INVALID_QUOTE"
	InvalidDate            LimaDiagnosticCode = "INVALID_DATE"
	InvalidNumber          LimaDiagnosticCode = "INVALID_NUMBER"
	InvalidReferenceSyntax LimaDiagnosticCode = "INVALID_REFERENCE_SYNTAX"
	InvalidReferenceShape  LimaDiagnosticCode = "INVALID_REFERENCE_SHAPE"
	InvalidIndentation     LimaDiagnosticCode = "INVALID_INDENTATION"
	UnrecognizedLine       LimaDiagnosticCode = "UNRECOGNIZED_LINE"
	InvalidFlowSyntax      LimaDiagnosticCode = "INVALID_FLOW_SYNTAX"
	UnsupportedYAML        LimaDiagnosticCode = "UNSUPPORTED_YAML"
	DuplicateKey           LimaDiagnosticCode = "DUPLICATE_KEY"
	ResourceLimit          LimaDiagnosticCode = "RESOURCE_LIMIT"
	UnresolvedReference    LimaDiagnosticCode = "UNRESOLVED_REFERENCE"
	InvalidInterpolation   LimaDiagnosticCode = "INVALID_INTERPOLATION"
	InvalidPartial         LimaDiagnosticCode = "INVALID_PARTIAL"
)

// Diagnostic is the structured form of an error or a warning (§10). Code and Message are always set. Each other
// field is set where the table of §10 lists it for the condition, and holds its zero value otherwise.
//
// A line and a column start at 1, and a token and a path are never empty, so their zero value says that the field
// is absent. A key and a partial name can be the empty string: HasKey and HasPartial tell an empty one from an
// absent one.
type Diagnostic struct {
	Code LimaDiagnosticCode
	// Message describes the condition. Its wording is not part of the contract.
	Message string
	// Line is the physical line of the occurrence.
	Line int
	// Column is one plus the number of code points before a reference on its line.
	Column int
	// Token is the spelling of a reference, or the two-character opener of a malformed one.
	Token string
	// Key is the decoded duplicate key.
	Key    string
	HasKey bool
	// Partial is the name of a partial exactly as supplied, including an invalid name.
	Partial    string
	HasPartial bool
	// Path is the path of the offending value within its partial (§8.1).
	Path string
}

// LimaError is the error of a refused document or partial. Retrieve it with errors.As:
//
//	var refused *lima.LimaError
//	if errors.As(err, &refused) && refused.Code == lima.DuplicateKey { … }
type LimaError struct {
	Diagnostic
}

func (e *LimaError) Error() string { return e.Message }

// CallError is the error of a call that breaks the contract of §2: an unknown mode, or partials in Core mode.
// It concerns the program and not the document, so it has no Lima code.
type CallError struct {
	Message string
}

func (e *CallError) Error() string { return e.Message }

// A refusal ends the call from any depth of the reader. The entry point recovers it and returns its error, so no
// panic of this package leaves it, and a panic of the caller's warning callback passes through untouched.
type refusal struct {
	err error
}

func refuse(diagnostic Diagnostic) {
	panic(refusal{&LimaError{diagnostic}})
}

// Go's quoted form escapes quotes, backslashes, controls, format characters such as the bidirectional controls,
// every whitespace character but the space, and bytes that are not UTF-8.
func quoteText(text string) string {
	return strconv.Quote(text)
}

const previewLength = 120

func quotePreview(text string) string {
	if len(text) <= previewLength {
		return quoteText(text)
	}
	end := 0
	for count := 0; count < previewLength && end < len(text); count++ {
		end = nextCodePoint(text, end)
	}
	if end < len(text) {
		return quoteText(text[:end] + "…")
	}
	return quoteText(text)
}

// The message of a diagnostic at a line. An empty hint adds nothing.
func lineMessage(line int, detail, hint string) string {
	if hint == "" {
		return fmt.Sprintf("Lima: %s at line %d", detail, line)
	}
	return fmt.Sprintf("Lima: %s at line %d. %s", detail, line, hint)
}

// §10. Strict mode refuses the condition. Non-strict mode warns and the caller applies the recovery.
func refuseOrWarn(ctx *reader, code LimaDiagnosticCode, line int, detail, hint string) {
	report(ctx, Diagnostic{Code: code, Line: line, Message: lineMessage(line, detail, hint)})
}

func report(ctx *reader, diagnostic Diagnostic) {
	if ctx.strict {
		refuse(diagnostic)
	}
	if ctx.onWarning != nil {
		ctx.onWarning(diagnostic)
	}
}

// The scanner has delimited a run of whitespace. Report its first non-padding character.
func checkPadding(run string, ctx *reader, line int) {
	first := skipPadding(run, 0, len(run))
	if first < len(run) {
		if skipSpace(run, first, len(run)) != len(run) {
			panic("lima: expected whitespace at a padding boundary")
		}
		c, _ := utf8.DecodeRuneInString(run[first:])
		refuseOrWarn(ctx, UnsupportedYAML, line, fmt.Sprintf("U+%04X in structural whitespace", c),
			"Use a space or tab for padding, or quote the text")
	}
}
