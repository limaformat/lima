package lima

import "unicode/utf8"

type tokenKind uint8

const (
	tokenDocument tokenKind = iota
	tokenPartial
	tokenEscape
	tokenInvalid
)

// §9.1. Keep slice boundaries in the produced string and the physical line, all as byte offsets. Only the selected
// diagnostic needs its physical offset converted to a column.
type token struct {
	line     *line
	physical int
	token    string
	start    int
	end      int
	kind     tokenKind
	path     []string
}

// The tokens of text, which starts at the offset physical of its line and at offset in the produced string.
func scanTokens(text string, line *line, physical, offset int) []*token {
	var tokens []*token
	for i := indexFrom(text, '$', 0); i >= 0; i = indexFrom(text, '$', i+1) {
		opener := lookAhead(text, i+1)
		partial := opener == '('
		if opener != '$' && !partial && opener != '{' {
			continue
		}
		j := i + 2
		var path []string
		kind := tokenInvalid
		if opener == '$' {
			kind = tokenEscape
		}
		end := j
		for kind != tokenEscape && j < len(text) {
			c, size := utf8.DecodeRuneInString(text[j:])
			if !isKeyInitialCodePoint(c) {
				break
			}
			start := j
			j += size
			for j < len(text) {
				c, size = utf8.DecodeRuneInString(text[j:])
				if !isKeyCharacterCodePoint(c) && !(partial && len(path) == 0 && c == '/') {
					break
				}
				j += size
			}
			path = append(path, text[start:j])
			delimiter := lookAhead(text, j)
			if delimiter != '.' {
				if partial && delimiter == ')' || !partial && delimiter == '}' {
					kind = tokenDocument
					if partial {
						kind = tokenPartial
					}
					end = j + 1
				}
				break
			}
			j++
		}
		tokens = append(tokens, &token{line: line, physical: physical + i, token: text[i:end],
			start: offset + i, end: offset + end, kind: kind, path: path})
		i = end - 1
	}
	return tokens
}
