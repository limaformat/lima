package lima

import (
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

func quote(c byte) bool {
	return c == '"' || c == '\''
}

// §3.1. Return the closing character, or end for an unclosed region.
func quoteEnd(text string, start, end int) int {
	return closingQuote(text, start, end, text[start])
}

// The closing character of the region whose text starts after start, where its opening delimiter stands. A later line
// of a quoted value (§5.5) has none and names the delimiter.
func closingQuote(text string, start, end int, delimiter byte) int {
	for i := indexFrom(text, delimiter, start+1); i >= 0 && i < end; i = indexFrom(text, delimiter, i+1) {
		if delimiter == '\'' {
			if i+1 == end || text[i+1] != '\'' {
				return i
			}
			i++ // paired apostrophes
		} else {
			backslashes := 0
			for i-backslashes > start && text[i-backslashes-1] == '\\' {
				backslashes++
			}
			if backslashes%2 == 0 {
				return i
			}
		}
	}
	return end
}

var escapes = map[string]string{
	`"`: `"`, `\`: `\`, "/": "/", "n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f",
}

// The value of a hexadecimal digit, or -1.
func hexDigit(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	}
	return -1
}

// The text of the quoted region from the quote at start to its closing quote.
func decode(text string, start, closing int, ctx *reader, line int) string {
	return decodeRegion(text, start, closing, text[start], ctx, line, nil)
}

// The text of a region in the quotes of delimiter: what stands after start and before closing.
func decodeRegion(text string, start, closing int, delimiter byte, ctx *reader, line int, source func(string, int, int)) string {
	body := text[start+1 : closing]
	marker := byte('\\')
	if delimiter == '\'' {
		marker = '\''
	}
	var out strings.Builder
	copied := 0
	for {
		escape := indexFrom(body, marker, copied)
		if escape < 0 {
			escape = len(body)
		}
		run := body[copied:escape]
		if source != nil {
			source(run, start+1+copied, out.Len())
		}
		out.WriteString(run)
		if escape == len(body) {
			break
		}
		if delimiter == '\'' {
			out.WriteByte(delimiter)
			copied = escape + 2
			continue
		}
		copied = nextCodePoint(body, escape+1)
		escaped := body[escape+1 : copied]
		if simple, found := escapes[escaped]; found {
			out.WriteString(simple)
			continue
		}
		count := 0
		switch escaped {
		case "x":
			count = 2
		case "u":
			count = 4
		case "U":
			count = 8
		}
		// Eight hexadecimal digits fill 32 bits.
		var n uint32
		digits := 0
		for digits < count && copied < len(body) && hexDigit(body[copied]) >= 0 {
			n = n*16 + uint32(hexDigit(body[copied]))
			copied++
			digits++
		}
		surrogate := n >= 0xd800 && n <= 0xdfff
		if count != 0 && digits == count && n <= 0x10ffff && !surrogate {
			out.WriteRune(rune(n))
		} else {
			spelling := body[escape:copied]
			hint := ""
			if escaped == "0" {
				hint = `Write \u0000 for U+0000`
			} else if digits == count && surrogate {
				hint = `Write the scalar literally or with one eight-digit \U escape`
			}
			refuseOrWarn(ctx, InvalidEscape, line, "invalid escape: "+quoteText(spelling), hint)
			out.WriteString(spelling)
		}
	}
	return out.String()
}

func separator(text string, i int) bool {
	return lookAhead(text, i) == ':' && padding(text, i+1)
}

// A leading question mark is the YAML explicit-key indicator only at a boundary.
func explicitKey(text string, start, end int, ctx *reader, line int) bool {
	if lookAhead(text, start) != '?' || start+1 != end && !padding(text, start+1) {
		return false
	}
	refuseOrWarn(ctx, UnsupportedYAML, line, "explicit YAML key", "Use an ordinary mapping entry, or quote the text")
	return true
}

// YAML 1.2.2 §5.3. No plain scalar starts with one of these, apart from the three that isPlainKey admits.
const yamlIndicators = "-?:,[]{}#&*!|>'\"%@`"

// §6 `yaml-typed-key`, for a candidate without its underscores: a superset of what a YAML reader types as a number
// or as a date and keyRequiresQuotes does not take. A number, also after a base prefix or in base sixty, and a date
// with a clock whose minutes or seconds have one digit.
var (
	yamlTypedNumber = regexp.MustCompile(`^[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|0[bB][+-]?[01]*` +
		`|0[oO][+-]?[0-7]*|0[xX][0-9a-fA-F]*|[1-9][0-9]*(?::[0-5]?[0-9])+|[0-9]+(?::[0-5]?[0-9])+\.[0-9]*)$`)
	yamlTypedDate = regexp.MustCompile(`^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt][0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]+)?` +
		`(?:Z|[+-][0-9]{2}:[0-9]{2})| +[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:[.,][0-9]+)?)$`)
)

// §3 step 4.3. Whether YAML prints every character of text and no YAML reader takes one for a line break: none is a
// C0 control, the tab among them, U+007F, a C1 control, U+2028, U+2029, U+FFFE or U+FFFF.
func isPrintable(text string) bool {
	for _, c := range text {
		if c < 0x20 || c >= 0x7f && c <= 0x9f || c == 0x2028 || c == 0x2029 || c == 0xfffe || c == 0xffff {
			return false
		}
	}
	return true
}

// YAML 1.2.2 §7.4.2. The colon of an implicit key stands at most this many characters beyond the start of the key.
const yamlImplicitKey = 1024

// §3 step 4.7. Whether a YAML reader takes a key of this extent: the key with the padding before its colon.
func fitsImplicitKey(extent string) bool {
	return !tooLong(extent, yamlImplicitKey)
}

// §3 step 4. Whether the candidate from start to end of the line text is a plain key candidate: no name, but a plain
// scalar on one line for YAML (YAML 1.2.2 §7.3.3) as a block key or, with flow, as a flow key, which the YAML
// readers read as the string of that spelling. A hash after a space and a colon before one end the separator search
// (§3 step 1), so neither stands in a candidate.
func isPlainKey(text string, start, end int, flow bool) bool {
	if start == end {
		return false
	}
	first := text[start]
	// A dash starts a plain scalar before a character that is no white space, as do the other two in a block.
	if first == '-' || !flow && (first == '?' || first == ':') {
		if padding(text, start+1) {
			return false
		}
	} else if strings.IndexByte(yamlIndicators, first) >= 0 {
		return false
	}
	// The YAML 1.1 readers end a plain scalar at a question mark in a flow collection.
	if flow && strings.ContainsAny(text[start+1:end], "?,[]{}") {
		return false
	}
	// A document marker stands at the start of a line, before white space.
	if start == 0 && (strings.HasPrefix(text, "---") || strings.HasPrefix(text, "...")) && padding(text, 3) {
		return false
	}
	candidate := text[start:end]
	digits := strings.ReplaceAll(candidate, "_", "")
	// The merge key is no string for a YAML 1.1 reader.
	return candidate != "<<" && !yamlTypedNumber.MatchString(digits) && !yamlTypedDate.MatchString(digits)
}

// Why an unquoted key requires quotes (§3 step 3).
type quotesNeeded int

const (
	quotesNotNeeded quotesNeeded = iota
	// The key is a typed scalar candidate.
	quotesForTyped
	// The key is a plain key candidate.
	quotesForPlain
)

type key struct {
	start        int
	end          int
	colon        int
	paddingStart int
	needsQuotes  quotesNeeded
	valid        bool
	spelling     string
	// In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed over.
	wideBeforeHash []int
}

// The key candidate before the colon, in a flow collection or in a block.
func keyAt(text string, start, colon, rawStart int, flow bool) *key {
	// Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
	end := trimEnd(text, start, colon)
	quoted := quote(lookAhead(text, start))
	last := trimPadding(text, rawStart, colon)
	candidate := text[start:end]
	typed := typedPrefix.MatchString(candidate) && keyRequiresQuotes(candidate)
	name := isValidUnquotedKey(candidate)
	// A YAML reader refuses a tab in the padding on either side of a plain key, a character that YAML does not print
	// also in the whitespace that the spelling keeps, and a key whose colon stands too far beyond its start.
	before := rawStart
	for before > 0 && padding(text, before-1) {
		before--
	}
	plain := !quoted && !typed && !name && isPlainKey(text, start, end, flow) && isPrintable(text[before:colon]) &&
		fitsImplicitKey(text[rawStart:colon])
	hasWideEdge := rawStart < start || end < last
	// A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
	var valid bool
	if quoted {
		valid = quoteEnd(text, start, end) == end-1 && (start > rawStart || end == last)
	} else {
		valid = typed || plain || name || (start == end && rawStart < start)
	}
	// A key with wide whitespace at an edge has the diagnostic of that edge, and is text with it.
	spelling, needsQuotes := candidate, quotesNotNeeded
	switch {
	case hasWideEdge:
		spelling = text[rawStart:last]
	case typed:
		needsQuotes = quotesForTyped
	case plain:
		needsQuotes = quotesForPlain
	}
	return &key{start: rawStart, end: last, colon: colon, valid: valid, paddingStart: end,
		spelling: spelling, needsQuotes: needsQuotes}
}

// §3 step 1. The separator search stops at the comment boundary of the line's slice (§4.1 step 3), which starts at
// rawStart, before any whitespace the key candidate sets aside. Counting top-level entries precedes every local
// diagnostic (§2 step 4), so the search records the wide whitespace it meets before a hash in a recognised key, and
// checkKey reports it. A skipped line needs no such check, and an item kept as text is scanned as a value.
func blockKey(text string, start, rawStart int) *key {
	var wideBeforeHash []int
	scan := &commentScan{start: rawStart, onWide: func(offset int) { wideBeforeHash = append(wideBeforeHash, offset) }}
	from := start
	if quote(lookAhead(text, rawStart)) {
		closing := quoteEnd(text, start, len(text))
		if closing == len(text) {
			return nil
		}
		from = closing + 1
	}
	end := commentStart(text, scan, from)
	for i := indexFrom(text, ':', from); i >= 0 && i < end; i = indexFrom(text, ':', i+1) {
		if i+1 == len(text) || separator(text, i) {
			key := keyAt(text, start, i, rawStart, false)
			// A hash after the separator belongs to the value, whose own scan reports it.
			if key.valid {
				for _, offset := range wideBeforeHash {
					if offset < i {
						key.wideBeforeHash = append(key.wideBeforeHash, offset)
					}
				}
			}
			return key
		}
	}
	return nil
}

// §3 step 2. Diagnose the key's comment scan and its edge before applying invalid-key recovery.
func checkKey(text string, key *key, ctx *reader, line int) bool {
	for _, offset := range key.wideBeforeHash {
		checkPadding(text[offset:offset+whiteAt(text, offset)], ctx, line)
	}
	checkPadding(text[key.paddingStart:key.colon], ctx, line)
	return key.valid
}

// §10.1. The nested form of a dotted candidate whose components strict mode reads as keys. An empty result is none.
func nestedForm(candidate string) string {
	parts := strings.Split(candidate, ".")
	if len(parts) < 2 {
		return ""
	}
	for _, part := range parts {
		if !isValidUnquotedKey(part) || keyRequiresQuotes(part) || tooLong(part, maxKeyLength) {
			return ""
		}
	}
	return quotePreview(parts[0]+":") + " with " + quotePreview(parts[1]+":") + " indented below it"
}

// §10.1. The first key of an object item says so: YAML reads a mapping there, where the author of a sentence with a
// colon meant a string.
func plainKeyHint(spelling string, firstOfItem bool) string {
	if firstOfItem {
		return "Quote the key for a mapping, or quote the whole item for a string"
	}
	if nested := nestedForm(spelling); nested != "" {
		return "Quote the key to keep its spelling, or write " + nested
	}
	return "Quote the key to keep its spelling"
}

// §3 step 3. Called only after ownership, kind and lexical validity are established.
func memberName(text string, key *key, parent *value, ctx *reader, line int, firstOfItem bool) string {
	switch key.needsQuotes {
	case quotesForTyped:
		refuseOrWarn(ctx, UnsupportedYAML, line, "typed YAML key: "+quotePreview(key.spelling),
			"Quote the key to keep its spelling")
	case quotesForPlain:
		detail := "plain YAML key: "
		if firstOfItem {
			detail = "plain YAML key in sequence item: "
		}
		refuseOrWarn(ctx, UnsupportedYAML, line, detail+quotePreview(key.spelling), plainKeyHint(key.spelling, firstOfItem))
	}
	name := key.spelling
	if quote(lookAhead(text, key.start)) {
		name = decode(text, key.start, key.end-1, ctx, line)
	}
	if tooLong(name, maxKeyLength) {
		limitOf("key length", maxKeyLength, line, key.spelling)
	}
	if _, duplicate := parent.entries[name]; duplicate {
		report(ctx, Diagnostic{Code: DuplicateKey, Line: line, Key: name, HasKey: true,
			Message: lineMessage(line, "duplicate key: "+quoteText(name), "")})
	}
	return name
}

// §10.1. Use only the already delimited candidate for diagnostic hints. An empty result is no hint.
func keyHint(candidate string, hasSeparator bool) string {
	if len(candidate) > 0 && white(candidate, 0) {
		c, _ := utf8.DecodeRuneInString(candidate)
		return fmt.Sprintf("U+%04X before key. Use spaces for indentation", c)
	}
	candidate = candidate[:trimEnd(candidate, 0, len(candidate))]
	if strings.HasPrefix(candidate, "%") {
		return "Remove the YAML directive and strip surrounding front matter delimiters"
	}
	if candidate == "---" || candidate == "..." {
		return "YAML document marker. Strip surrounding front matter delimiters"
	}
	if wide := strings.Index(candidate, "："); wide > 0 && isValidUnquotedKey(candidate[:wide]) {
		return "Use U+003A followed by a space, tab or line end"
	}
	if !hasSeparator {
		return ""
	}
	if candidate == "<<" {
		return "YAML merge keys are unsupported"
	}
	if nested := nestedForm(candidate); nested != "" {
		return "Write " + nested
	}
	for _, c := range candidate {
		if whitespace(c) {
			return "Quote a key containing whitespace"
		}
	}
	first := lookAhead(candidate, 0)
	if quote(first) || first == '[' || first == '{' {
		return ""
	}
	for _, c := range candidate {
		if !isKeyCharacterCodePoint(c) {
			return "Quote a key containing " + quoteText(string(c))
		}
	}
	if initial, _ := utf8.DecodeRuneInString(candidate); candidate != "" && !isKeyInitialCodePoint(initial) {
		return "Quote a key starting with " + quoteText(string(initial))
	}
	return ""
}
