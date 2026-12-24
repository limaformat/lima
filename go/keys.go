package lima

import (
	"fmt"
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

type key struct {
	start        int
	end          int
	colon        int
	paddingStart int
	typed        bool
	valid        bool
	spelling     string
	// In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed over.
	wideBeforeHash []int
}

func keyAt(text string, start, colon, rawStart int) *key {
	// Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
	end := trimEnd(text, start, colon)
	quoted := quote(lookAhead(text, start))
	last := trimPadding(text, rawStart, colon)
	candidate := text[start:end]
	typed := typedPrefix.MatchString(candidate) && keyRequiresQuotes(candidate)
	hasWideEdge := rawStart < start || end < last
	// A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
	var valid bool
	if quoted {
		valid = quoteEnd(text, start, end) == end-1 && (start > rawStart || end == last)
	} else {
		valid = typed || isValidUnquotedKey(candidate) || (start == end && rawStart < start)
	}
	spelling := candidate
	if hasWideEdge {
		spelling = text[rawStart:last]
	}
	return &key{start: rawStart, end: last, colon: colon, valid: valid, paddingStart: end,
		spelling: spelling, typed: typed && !hasWideEdge}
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
			key := keyAt(text, start, i, rawStart)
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

// §3 step 3. Called only after ownership, kind and lexical validity are established.
func memberName(text string, key *key, parent *value, ctx *reader, line int) string {
	if key.typed {
		refuseOrWarn(ctx, UnsupportedYAML, line, "typed YAML key: "+quotePreview(key.spelling),
			"Quote the key to keep its spelling")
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
	parts := strings.Split(candidate, ".")
	dotted := len(parts) > 1
	for _, part := range parts {
		dotted = dotted && isValidUnquotedKey(part)
	}
	if dotted {
		return fmt.Sprintf("Write %s with %s indented below it", quotePreview(parts[0]+":"), quotePreview(parts[1]+":"))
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
