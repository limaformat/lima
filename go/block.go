package lima

import "sort"

// §1. An item dash is followed by padding or the line end. Other whitespace after it is text.
func dash(text string, i int) bool {
	return lookAhead(text, i) == '-' && (i+1 == len(text) || padding(text, i+1))
}

// §1. Where an item could begin, other whitespace after a dash is reported. It stays text, so no item begins.
func checkDashGap(text string, i int, ctx *reader, line int) {
	if lookAhead(text, i) != '-' || padding(text, i+1) {
		return
	}
	if width := whiteAt(text, i+1); width > 0 {
		checkPadding(text[i+1:i+1+width], ctx, line)
	}
}

// The Core tree of a document, and whether a surviving string of it holds a token.
func readDocument(input string, ctx *reader) (root *value, hasTokens bool) {
	lines := documentLines(input)
	root = ctx.mapping()
	state := &blockReader{cursor: cursor{lines: lines}, ctx: ctx}
	block(state, 0, root, false)
	var invalid []*token
	hasTokens = checkDepth(root, 0, &invalid)
	// Only surviving strings participate. They are reported in the order of their positions.
	if len(invalid) > 0 && (ctx.strict || ctx.onWarning != nil) {
		sort.SliceStable(invalid, func(i, j int) bool { return compareSites(invalid[i], invalid[j]) < 0 })
		for i, column := range withColumns(invalid) {
			line, token := invalid[i].line.number, invalid[i].token
			report(ctx, Diagnostic{Code: InvalidReferenceSyntax, Line: line, Column: column, Token: token,
				Message: lineMessage(line, "invalid reference opener: "+token, "Use $$ for a literal dollar")})
		}
	}
	return root, hasTokens
}

type blockReader struct {
	cursor
	ctx *reader
}

func isLiteralHeader(text string) bool {
	return text == "|" || text == "|-"
}

func isFoldedHeader(text string) bool {
	return text == ">" || text == ">-"
}

// §5.1 step 1. Consume trivia without changing the owner of the next line. Returns nil at the end of the input.
func peek(state *blockReader) *line {
	ctx := state.ctx
	for state.lineIndex < len(state.lines) {
		line := state.lines[state.lineIndex]
		first := line.contentStart
		if first != len(line.text) && line.text[first] != '#' {
			if line.text[line.indent] != '\t' {
				return line
			}
			refuseOrWarn(ctx, InvalidIndentation, line.number, "U+0009 in indentation: "+quotePreview(trim(line.text)),
				"Indent with spaces")
		}
		state.lineIndex++
	}
	return nil
}

// Read the value of an accepted key and add the member. The key stands at the offset column, and firstOfItem says
// that it is the first key of an object item.
func entry(state *blockReader, parent *value, key *key, line *line, column int, firstOfItem bool) {
	ctx := state.ctx
	text := line.text
	name := memberName(text, key, parent, ctx, line.number, firstOfItem)
	start := skipPadding(text, key.colon+1, len(text))
	if quoted := quotedLines(&state.cursor, column, line, start, ctx); quoted != nil {
		parent.set(name, quoted)
		return
	}
	scan := scanInline(line, start, ctx, start)
	spelling := text[start:scan.end]
	var value *value
	if isLiteralHeader(spelling) {
		if scan.hasComment {
			refuseOrWarn(ctx, UnsupportedYAML, line.number, "comment after block scalar header", blockScalarHint)
			value = plain(ctx, line, start, scan.end)
		} else {
			value = literalScalar(&state.cursor, column, line, ctx, spelling)
		}
	} else if isFoldedHeader(spelling) && !scan.hasComment {
		// §4.1 step 1. YAML defines the folded body. Where YAML rejects it, the header is the scalar of §6 step 1.
		value = foldedScalar(&state.cursor, column, line, ctx, spelling)
		if value == nil {
			value = readInline(ctx, line, scan)
		}
	} else if scan.start < scan.end {
		value = readInline(ctx, line, scan)
	} else {
		next := peek(state)
		if next != nil && next.indent > column {
			value = block(state, next.indent, nil, false)
		} else if next != nil && next.indent == column && dash(next.text, column) {
			value = block(state, column, ctx.sequence(), true)
		}
	}
	if value == nil {
		value = ctx.null()
	}
	parent.set(name, value)
}

// Report a line that no structure takes: at a mapping's offset as unrecognised, with its key candidate when a
// separator delimits one, and anywhere else as misaligned.
func skipped(state *blockReader, line *line, unrecognised bool, key *key) {
	ctx := state.ctx
	spelling := quotePreview(trim(line.text))
	if unrecognised {
		candidate := line.text[line.indent:]
		if key != nil {
			candidate = key.spelling
		}
		refuseOrWarn(ctx, UnrecognizedLine, line.number, "unrecognised line: "+spelling, keyHint(candidate, key != nil))
		return
	}
	hint := keyHint(line.text[line.indent:], false)
	if hint == "" {
		hint = "Use a mapping key with | or |- for multiline text"
	}
	refuseOrWarn(ctx, InvalidIndentation, line.number, "unexpected indentation: "+spelling, hint)
}

// At an accepted mapping offset an invalid candidate and an ordinary non-member have distinct diagnostics. Neither
// fixes an undecided kind: the mapping returned is the parent given, which stays nil until a member is accepted.
func mappingMember(state *blockReader, line *line, parent *value) *value {
	ctx := state.ctx
	if explicitKey(line.text, line.indent, len(line.text), ctx, line.number) {
		return parent
	}
	keyStart := skipSpace(line.text, line.indent, len(line.text))
	key := line.topKey
	if line.indent != 0 {
		key = blockKey(line.text, keyStart, line.indent)
	}
	if key != nil {
		checkPadding(line.text[line.indent:keyStart], ctx, line.number)
	}
	if key == nil || !checkKey(line.text, key, ctx, line.number) {
		skipped(state, line, line.indent == 0 || key != nil || quote(line.text[line.indent]), key)
		return parent
	}
	if parent == nil {
		parent = ctx.mapping()
	}
	entry(state, parent, key, line, line.indent, false)
	return parent
}

// §5.1 step 3. The first key's physical offset owns object-item siblings, including after that first key takes a
// child or compact sequence.
func objectItem(state *blockReader, line *line, firstKey *key) *value {
	ctx := state.ctx
	parent := ctx.mapping()
	column := codePointCount(line.text[:firstKey.start])
	entry(state, parent, firstKey, line, column, true)
	for next := peek(state); next != nil && next.indent > line.indent; next = peek(state) {
		state.lineIndex++
		if next.indent == column && !dash(next.text, next.indent) {
			mappingMember(state, next, parent)
		} else {
			skipped(state, next, false, nil)
			if next.indent < column {
				break
			}
		}
	}
	return parent
}

// §5.2. A second dash owns its skipped body. A single bare dash owns none.
func item(state *blockReader, line *line) *value {
	ctx := state.ctx
	text := line.text
	start := skipPadding(text, line.indent+1, len(text))
	if start == len(text) {
		return ctx.null()
	}
	opener := text[start]
	if opener == '[' || opener == '{' {
		scan := scanInline(line, start, ctx, start)
		if opener != '[' || scan.flow.frames[start].closing != scan.end-1 {
			return readInline(ctx, line, scan)
		}
		refuseOrWarn(ctx, InvalidFlowSyntax, line.number,
			"sequence inside block sequence: "+quotePreview(text[scan.start:scan.end]), "")
		return ctx.null()
	}
	checkDashGap(text, start, ctx, line.number)
	if dash(text, start) {
		refuseOrWarn(ctx, InvalidIndentation, line.number, "nested block sequence: "+quotePreview(trim(text)), "")
		for next := peek(state); next != nil && next.indent > line.indent; next = peek(state) {
			state.lineIndex++
		}
		return ctx.null()
	}
	keyStart := skipSpace(text, start, len(text))
	if key := blockKey(text, keyStart, start); key != nil {
		checkPadding(text[start:keyStart], ctx, line.number)
		if !explicitKey(text, start, len(text), ctx, line.number) {
			if checkKey(text, key, ctx, line.number) {
				return objectItem(state, line, key)
			}
			refuseOrWarn(ctx, UnrecognizedLine, line.number, "invalid key in sequence item: "+quotePreview(trim(text)),
				keyHint(key.spelling, true))
		}
		scan := scanInline(line, start, ctx, keyStart)
		return plain(ctx, line, scan.start, scan.end)
	}
	// §4.1 step 1. The members of the item's sequence stand at the offset of its dash.
	if quoted := quotedLines(&state.cursor, line.indent, line, start, ctx); quoted != nil {
		return quoted
	}
	scan := scanInline(line, start, ctx, start)
	if isLiteralHeader(text[start:scan.end]) {
		refuseOrWarn(ctx, UnsupportedYAML, line.number,
			"bare block scalar in sequence item: "+quotePreview(text[line.indent:scan.end]),
			"Put multiline text under a mapping key with | or |-, or quote a one-line string")
	}
	return readInline(ctx, line, scan)
}

// §5.1 steps 4–5. Read the block whose members stand at the offset base into parent, or into the collection its
// first member decides when parent is nil. A compact sequence ends at an entry of its own offset. Retry by leaving
// state.lineIndex untouched at dedent.
func block(state *blockReader, base int, parent *value, compact bool) *value {
	ctx := state.ctx
	for line := peek(state); line != nil; line = peek(state) {
		isItem := dash(line.text, line.indent)
		if line.indent < base || compact && line.indent == base && !isItem {
			break
		}
		state.lineIndex++
		if line.indent > base {
			skipped(state, line, false, nil)
		} else if isItem {
			if parent != nil && parent.kind == kindMapping {
				skipped(state, line, base == 0, nil)
				continue
			}
			if parent == nil {
				parent = ctx.sequence()
			}
			parent.items = append(parent.items, item(state, line))
		} else {
			checkDashGap(line.text, line.indent, ctx, line.number)
			if parent != nil && parent.kind == kindArray {
				skipped(state, line, false, nil)
			} else {
				parent = mappingMember(state, line, parent)
			}
		}
	}
	if parent == nil {
		return ctx.null()
	}
	return parent
}

// §2 steps 5–6. Check depth and look for tokens on surviving members.
func checkDepth(value *value, level int, invalid *[]*token) bool {
	if value.kind != kindMapping && value.kind != kindArray {
		for _, token := range value.tokens {
			if token.kind == tokenInvalid {
				*invalid = append(*invalid, token)
			}
		}
		return len(value.tokens) > 0
	}
	if level > maxDepth {
		limit("container depth", maxDepth, 1)
	}
	hasTokens := false
	for _, child := range value.children() {
		if checkDepth(child, level+1, invalid) {
			hasTokens = true
		}
	}
	return hasTokens
}
