package lima

import "strings"

type flowItem struct {
	start int
	end   int
	colon int
}

type frame struct {
	closing    int
	closer     byte
	collection bool
	atStart    bool
	itemStart  int
	colon      int
	items      []flowItem
}

// §4.1 step 4. Trimming removes padding only. Other whitespace at the edge is reported and stays text (§1).
func valueEnd(text string, start, end int, ctx *reader, line int) int {
	last := trimPadding(text, start, end)
	checkPadding(text[trimEnd(text, start, last):last], ctx, line)
	return last
}

// The extent of an inline value, with the collections matched in it when it opens one.
type inlineScan struct {
	start      int
	end        int
	flow       *flowMatch
	hasComment bool
}

// §4.1. Only a leading quote or flow opener can protect a hash in a value. A caller that has already diagnosed
// leading whitespace passes the end of that run as checked.
func scanInline(line *line, start int, ctx *reader, checked int) *inlineScan {
	text := line.text
	scan := &commentScan{start: start, onWide: func(offset int) {
		checkPadding(text[offset:offset+whiteAt(text, offset)], ctx, line.number)
	}}
	checkPadding(text[checked:skipSpace(text, checked, len(text))], ctx, line.number)
	opener := lookAhead(text, start)
	var flow *flowMatch
	var end int
	if opener == '[' || opener == '{' {
		flow = matchCollection(text, start, scan, !ctx.strict)
		end = flow.end
	} else {
		// An unclosed quote runs to the line end, so no hash follows it.
		from := start
		if quote(opener) {
			from = quoteEnd(text, start, len(text)) + 1
		}
		end = commentStart(text, scan, from)
	}
	return &inlineScan{start: start, end: valueEnd(text, start, end, ctx, line.number), flow: flow,
		hasComment: end < len(text)}
}

func open(text string, stack []*frame, frames map[int]*frame, i int, collection bool) []*frame {
	closer := byte('}')
	if text[i] == '[' {
		closer = ']'
	}
	frame := &frame{closing: -1, closer: closer, collection: collection, atStart: collection, itemStart: i + 1, colon: -1}
	if collection {
		frames[i] = frame
	}
	return append(stack, frame)
}

// The collections of one inline value by the offset of their opener, and the comment boundary after them.
type flowMatch struct {
	frames map[int]*frame
	end    int
}

// §4.2. Match once, recording each collection's item and separator boundaries, and find the comment boundary.
// Balancing pairs inside plain text never introduce item starts. After the outer close, a mismatched closer or the
// line end, the rest of the line is plain text. On recovery the value of a pair in a sequence can start with a quote.
func matchCollection(text string, start int, scan *commentScan, pairValues bool) *flowMatch {
	frames := map[int]*frame{}
	stack := open(text, nil, frames, start, true)
	i := start + 1
scanning:
	for ; i < len(text); i = nextCodePoint(text, i) {
		c := text[i]
		if padding(text, i) {
			continue
		}
		if c == '#' && startsComment(text, scan, i) {
			return &flowMatch{frames: frames, end: i}
		}
		top := stack[len(stack)-1]
		atStart := top.atStart
		top.atStart = false
		switch {
		case atStart && quote(c):
			i = quoteEnd(text, i, len(text))
			if i == len(text) {
				break scanning
			}
		case c == '[' || c == '{':
			// A collection starts a sequence item or follows a mapping member's separator.
			stack = open(text, stack, frames, i, atStart && (top.closer == ']') == (top.colon < 0))
		case c == ']' || c == '}':
			if c != top.closer {
				break scanning
			}
			top.closing = i
			if top.collection {
				top.items = append(top.items, flowItem{start: top.itemStart, end: i, colon: top.colon})
			}
			stack = stack[:len(stack)-1]
			if len(stack) == 0 {
				break scanning
			}
		case top.collection && c == ',':
			top.items = append(top.items, flowItem{start: top.itemStart, end: i, colon: top.colon})
			top.itemStart = i + 1
			top.colon = -1
			top.atStart = true
		case top.collection && c == ':' && top.colon < 0:
			if separator(text, i) {
				top.colon = i
				top.atStart = top.closer == '}' || pairValues
			} else if top.closer == ']' && strings.IndexByte(",[]{}", lookAhead(text, i+1)) >= 0 {
				top.colon = i
			}
		}
	}
	return &flowMatch{frames: frames, end: commentStart(text, scan, i)}
}

type flowReader struct {
	ctx  *reader
	line *line
	scan *inlineScan
}

func read(state *flowReader, start, end, level int, mappingAllowed bool) *value {
	ctx, line, scan := state.ctx, state.line, state.scan
	text := line.text
	if start == end {
		return ctx.null()
	}
	if quote(text[start]) {
		closing := quoteEnd(text, start, end)
		if closing != end-1 {
			detail := "text after closing quote"
			if closing == end {
				detail = "unclosed quoted value"
			}
			refuseOrWarn(ctx, InvalidQuote, line.number, detail+": "+quotePreview(text[start:end]),
				"Close quoted values on the same line. Use a mapping key with | or |- for multiline text")
			return plain(ctx, line, start, end)
		}
		var tokens []*token
		value := quotedText(ctx, line, start, end-1, text[start], &tokens, 0)
		if tooLong(value, maxStringLength) {
			limitOf("string length", maxStringLength, line.number, text[start:end])
		}
		v := ctx.string(value)
		v.tokens = tokens
		v.quoted = true
		return v
	}
	var frame *frame
	if scan.flow != nil {
		frame = scan.flow.frames[start]
	}
	if frame == nil {
		spelling := text[start:end]
		if explicitKey(text, start, end, ctx, line.number) {
			return plain(ctx, line, start, end)
		}
		if level > 0 && (spelling == "|" || spelling == "|-") {
			refuseOrWarn(ctx, UnsupportedYAML, line.number, "block scalar header in flow collection", blockScalarHint)
		}
		if converted := convert(spelling, ctx, line.number); converted != nil {
			return converted
		}
		return plain(ctx, line, start, end)
	}
	if frame.closing != end-1 {
		spelling := quotePreview(text[start:end])
		if frame.closing < 0 {
			refuseOrWarn(ctx, InvalidFlowSyntax, line.number, "unclosed or mismatched flow collection: "+spelling,
				"Close the collection on the same line. For multiple lines, use dash items or indented mapping entries")
		} else {
			refuseOrWarn(ctx, InvalidFlowSyntax, line.number, "text after closing flow collection: "+spelling,
				"Quote the entire value to keep the trailing text")
		}
		return plain(ctx, line, start, end)
	}
	return readCollection(state, frame, start, end, level, mappingAllowed)
}

// §4.2 steps 5–6. Read the value after a valid key's separator and add the member. The value ends at bound, the
// item's end, or at checkedEnd when the caller has already checked the item's trailing edge.
func readMember(state *flowReader, parent *value, key *key, bound, level int, checkedEnd bool) {
	ctx, line := state.ctx, state.line
	text := line.text
	name := memberName(text, key, parent, ctx, line.number, false)
	start := skipPadding(text, key.colon+1, bound)
	checkPadding(text[start:skipSpace(text, start, trimPadding(text, start, bound))], ctx, line.number)
	end := bound
	if !checkedEnd {
		end = valueEnd(text, start, bound, ctx, line.number)
	}
	parent.set(name, read(state, start, end, level+1, false))
}

// §4.2 step 5. On recovery, a sequence item with a valid key, Lima's separator and no collection as its value is the
// mapping YAML reads: that one pair. Its key and value are read as any member's. Any other item stays text, and
// readPair then returns nil.
func readPair(state *flowReader, item flowItem, first, keyStart, end, level int) *value {
	ctx, line := state.ctx, state.line
	text := line.text
	key := keyAt(text, keyStart, item.colon, first, true)
	opener := lookAhead(text, skipPadding(text, item.colon+1, end))
	if !separator(text, item.colon) || !key.valid || opener == '[' || opener == '{' {
		return nil
	}
	checkKey(text, key, ctx, line.number)
	pair := ctx.mapping()
	readMember(state, pair, key, end, level, true)
	return pair
}

// §4.2 steps 4–6. Read members of the matched frame in source order.
func readCollection(state *flowReader, frame *frame, start, end, level int, mappingAllowed bool) *value {
	ctx, line := state.ctx, state.line
	text := line.text
	isMap := frame.closer == '}'
	if level > 0 && !(mappingAllowed && isMap) {
		refuse(Diagnostic{Code: InvalidFlowSyntax, Line: line.number,
			Message: lineMessage(line.number, "forbidden nested collection: "+quotePreview(text[start:end]), "")})
	}
	var parent *value
	if isMap {
		parent = ctx.mapping()
	} else {
		parent = ctx.sequence()
	}
	for _, item := range frame.items {
		first := skipPadding(text, item.start, item.end)
		last := trimPadding(text, first, item.end)
		keyStart := skipSpace(text, first, last)
		checkPadding(text[first:keyStart], ctx, line.number)
		if first == last {
			if len(frame.items) > 1 {
				trailing := item.end == frame.closing
				detail := "empty flow item"
				if trailing {
					detail = "trailing comma"
				}
				refuseOrWarn(ctx, InvalidFlowSyntax, line.number, detail+" in "+quotePreview(text[start:end]), "")
				if !isMap && !trailing {
					parent.items = append(parent.items, ctx.null())
				}
			}
			continue
		}
		if isMap {
			explicit := explicitKey(text, first, last, ctx, line.number)
			if item.colon < 0 {
				// The item's trailing edge is checked before the whole mapping becomes text.
				valueEnd(text, first, item.end, ctx, line.number)
				if !explicit {
					refuseOrWarn(ctx, InvalidFlowSyntax, line.number,
						"missing flow mapping separator: "+quotePreview(text[first:last]), "")
				}
				return plain(ctx, line, start, end)
			}
			if explicit {
				continue
			}
			key := keyAt(text, keyStart, item.colon, first, true)
			if !checkKey(text, key, ctx, line.number) {
				refuseOrWarn(ctx, InvalidFlowSyntax, line.number, "invalid flow mapping key: "+quotePreview(key.spelling),
					keyHint(key.spelling, true))
				continue
			}
			readMember(state, parent, key, item.end, level, false)
		} else {
			end := valueEnd(text, first, item.end, ctx, line.number)
			var child *value
			if item.colon >= 0 {
				explicit := explicitKey(text, first, last, ctx, line.number)
				if !explicit {
					refuseOrWarn(ctx, InvalidFlowSyntax, line.number, "implicit mapping in flow sequence",
						"Quote the item or write {key: value}")
					child = readPair(state, item, first, keyStart, end, level)
				}
				if child == nil {
					child = plain(ctx, line, first, end)
				}
			} else {
				child = read(state, first, end, level+1, true)
			}
			parent.items = append(parent.items, child)
		}
	}
	return parent
}

func readInline(ctx *reader, line *line, scan *inlineScan) *value {
	return read(&flowReader{ctx: ctx, line: line, scan: scan}, scan.start, scan.end, 0, false)
}
