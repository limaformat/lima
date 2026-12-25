import { commentStart, lookAhead, nextCodePoint, padding, skipPadding, skipSpace, startsComment, trimEnd, trimPadding, type CommentScan } from './chars.ts'
import type { Line } from './document.ts'
import { checkPadding, quotePreview, recover, refuse } from './errors.ts'
import { checkKey, explicitKey, keyAt, keyHint, memberName, quote, quoteEnd, separator, type Key } from './keys.ts'
import { tooLong, limit, STRING_LENGTH } from './limits.ts'
import { absent, placed, plain, quotedText, type Reader } from './reader.ts'
import { blockScalarHint, convert } from './scalars.ts'
import type { Token } from './tokens.ts'
import { mapping, sequence, type Mapping, type Value } from './value.ts'

type Item = { start: number; end: number; colon: number }
type Frame = {
	close: number
	closer: string
	collection: boolean
	atStart: boolean
	itemStart: number
	colon: number
	items: Item[]
}

// §4.1 step 4. Trimming removes padding only. Other whitespace at the edge is reported and stays text (§1).
function valueEnd(text: string, start: number, end: number, ctx: Reader, line: number): number {
	const last = trimPadding(text, start, end)
	checkPadding(text, trimEnd(text, start, last), last, ctx, line)
	return last
}

// §4.1. Only a leading quote or flow opener can protect a hash in a value. A caller that has already
// diagnosed leading whitespace passes the end of that run as checked.
export function scanInline(line: Line, start: number, ctx: Reader, checked = start) {
	const text = line.text
	const scan: CommentScan = { start, onWide: i => checkPadding(text, i, i + 1, ctx, line.number) }
	checkPadding(text, checked, skipSpace(text, checked, text.length), ctx, line.number)
	const opener = lookAhead(text, start)
	let flow
	let end
	if (opener === '[' || opener === '{') {
		flow = matchCollection(text, start, scan, !ctx.strict)
		end = flow.end
	} else {
		// An unclosed quote runs to the line end, so no hash follows it.
		end = commentStart(text, scan, quote(opener) ? quoteEnd(text, start, text.length) + 1 : start)
	}
	const hasComment = end < text.length
	if (hasComment) ctx.editor?.comment(line, end)
	return { start, end: valueEnd(text, start, end, ctx, line.number), flow, hasComment }
}

function open(text: string, stack: Frame[], frames: Map<number, Frame>, i: number, collection: boolean) {
	const frame: Frame = { close: -1, closer: text[i] === '[' ? ']' : '}', collection,
		atStart: collection, itemStart: i + 1, colon: -1, items: [] }
	stack.push(frame)
	if (collection) frames.set(i, frame)
}

// §4.2. Match once, recording each collection's item and separator boundaries, and find the comment boundary.
// Balancing pairs inside plain text never introduce item starts. After the outer close, a mismatched closer or the
// line end, the rest of the line is plain text. On recovery the value of a pair in a sequence can start with a quote.
function matchCollection(text: string, start: number, scan: CommentScan, pairValues: boolean) {
	const frames = new Map<number, Frame>()
	const stack: Frame[] = []
	open(text, stack, frames, start, true)
	let mismatch: number | undefined
	let i = start + 1
	for (; i < text.length; i = nextCodePoint(text, i)) {
		const c = text[i]
		if (padding(text, i)) continue
		if (c === '#' && startsComment(text, scan, i)) return { frames, end: i, mismatch }
		const top = stack[stack.length - 1]
		const atStart = top.atStart
		top.atStart = false
		if (atStart && quote(c)) {
			i = quoteEnd(text, i, text.length)
			if (i === text.length) break
		} else if (c === '[' || c === '{') {
			// A collection starts a sequence item or follows a mapping member's separator.
			open(text, stack, frames, i, atStart && (top.closer === ']') === (top.colon < 0))
		} else if (c === ']' || c === '}') {
			if (c !== top.closer) {
				mismatch = i
				break
			}
			top.close = i
			if (top.collection) top.items.push({ start: top.itemStart, end: i, colon: top.colon })
			stack.pop()
			if (stack.length === 0) break
		} else if (top.collection && c === ',') {
			top.items.push({ start: top.itemStart, end: i, colon: top.colon })
			top.itemStart = i + 1
			top.colon = -1
			top.atStart = true
		} else if (top.collection && c === ':' && top.colon < 0) {
			if (separator(text, i)) {
				top.colon = i
				top.atStart = top.closer === '}' || pairValues
			} else if (top.closer === ']' && /[,[\]{}]/.test(lookAhead(text, i + 1))) top.colon = i
		}
	}
	return { frames, end: commentStart(text, scan, i), mismatch }
}

interface FlowReader {
	ctx: Reader
	line: Line
	scan: ReturnType<typeof scanInline>
}

function read(state: FlowReader, start: number, end: number, level: number, mappingAllowed: boolean): Value | undefined {
	const { ctx, line, scan } = state
	const text = line.text
	if (start === end) return absent(ctx, line, start)
	if (quote(text[start])) {
		const close = quoteEnd(text, start, end)
		if (close !== end - 1) {
			const detail = close === end ? 'unclosed quoted value' : 'text after closing quote'
			// Strict mode reads no quote over several lines (§5.5): the quote that its line leaves open may be one.
			const form = ctx.strict && close === end ? 'quoted' : undefined
			recover(ctx, 'INVALID_QUOTE', line.number, start, `${detail}: ${quotePreview(text.slice(start, end))}`,
				{ hint: 'Close quoted values on the same line. Use a mapping key with | or |- for multiline text', form })
			return plain(ctx, line, start, end)
		}
		const tokens: Token[] = []
		const value = quotedText(ctx, line, start, end - 1, text[start], tokens, 0)
		if (tooLong(value, STRING_LENGTH))
			limit('string length', STRING_LENGTH, line.number, text.slice(start, end), { ctx, at: start })
		ctx.editor?.tokens.push(...tokens)
		return placed(ctx, line, start, end, { id: ctx.nextId++, kind: 'string', value, tokens, quoted: true })
	}
	const frame = scan.flow?.frames.get(start)
	if (!frame) {
		const spelling = text.slice(start, end)
		if (explicitKey(text, start, end, ctx, line.number)) return plain(ctx, line, start, end)
		if (level > 0 && (spelling === '|' || spelling === '|-'))
			recover(ctx, 'UNSUPPORTED_YAML', line.number, start, 'block scalar header in flow collection',
				{ hint: blockScalarHint })
		const converted = convert(spelling, ctx, line.number, start)
		return converted ? placed(ctx, line, start, end, converted) : plain(ctx, line, start, end, spelling)
	}
	if (frame.close !== end - 1) {
		const spelling = quotePreview(text.slice(start, end))
		// Strict mode stops at the closer where the scan ended: one that does not match, or the one that closes the
		// collection. A quote that only recovery reads may hold it.
		const unclosed = frame.close < 0
		const at = ctx.strict ? (unclosed ? scan.flow!.mismatch : frame.close) ?? start : start
		if (unclosed) recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, at, `unclosed or mismatched flow collection: ${spelling}`,
			{ hint: 'Close the collection on the same line. For multiple lines, use dash items or indented mapping entries' })
		else recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, at, `text after closing flow collection: ${spelling}`,
			{ hint: 'Quote the entire value to keep the trailing text' })
		return plain(ctx, line, start, end)
	}
	return readCollection(state, frame, start, end, level, mappingAllowed)
}

// §4.2 steps 5–6. Read the value after a valid key's separator and add the member. A caller that has already checked
// the item's trailing edge passes the trimmed end.
function readMember(state: FlowReader, parent: Mapping, key: Key, item: Item, level: number, checkedEnd?: number): boolean {
	const { ctx, line } = state
	const text = line.text
	const name = memberName(text, key, parent, ctx, line.number)
	const recordDefinition = ctx.editor?.key(line, key, name)
	ctx.editor?.path.push(name)
	const bound = checkedEnd ?? item.end
	const start = skipPadding(text, key.colon + 1, bound)
	checkPadding(text, start, skipSpace(text, start, trimPadding(text, start, bound)), ctx, line.number)
	const child = read(state, start, checkedEnd ?? valueEnd(text, start, bound, ctx, line.number), level + 1, false)
	if (!child) return false
	parent.entries[name] = child
	recordDefinition?.(child)
	ctx.inspection?.member(child, line, key)
	ctx.editor?.path.pop()
	return true
}

// §4.2 step 5. On recovery, a sequence item with a valid key, Lima's separator and no collection as its value is the
// mapping YAML reads: that one pair. Its key and value are read as any member's. Any other item stays text.
function readPair(state: FlowReader, item: Item, first: number, keyStart: number, end: number, level: number): Value | undefined {
	const { ctx, line } = state
	const text = line.text
	const key = keyAt(text, keyStart, item.colon, first, true)
	const opener = lookAhead(text, skipPadding(text, item.colon + 1, end))
	if (!separator(text, item.colon) || !key.valid || opener === '[' || opener === '{') return
	checkKey(text, key, ctx, line.number)
	const pair = mapping(ctx)
	readMember(state, pair, key, item, level, end)
	return pair
}

// §4.2 steps 4–6. Read members of the matched frame in source order.
function readCollection(state: FlowReader, frame: Frame, start: number, end: number, level: number, mappingAllowed: boolean): Value | undefined {
	const { ctx, line } = state
	const text = line.text
	const isMap = frame.closer === '}'
	if (level > 0 && !(mappingAllowed && isMap)) {
		if (ctx.editor) return undefined
		refuse(ctx, 'INVALID_FLOW_SYNTAX', line.number, start, `forbidden nested collection: ${quotePreview(text.slice(start, end))}`)
	}
	const parent = isMap ? mapping(ctx) : sequence(ctx)
	const mark = ctx.editor?.mark()
	let collectionSpelling: string | undefined
	for (const item of frame.items) {
		const first = skipPadding(text, item.start, item.end)
		const last = trimPadding(text, first, item.end)
		const keyStart = skipSpace(text, first, last)
		checkPadding(text, first, keyStart, ctx, line.number)
		if (first === last) {
			if (frame.items.length > 1) {
				const trailing = item.end === frame.close
				const detail = trailing ? 'trailing comma' : 'empty flow item'
				collectionSpelling ??= quotePreview(text.slice(start, end))
				// The comma that ends an empty item, or the last comma, which starts an empty one.
				recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, trailing ? item.start - 1 : item.end, `${detail} in ${collectionSpelling}`)
				if (parent.kind === 'array' && !trailing) parent.items.push(absent(ctx, line, first))
			}
			continue
		}
		if (parent.kind === 'mapping') {
			const explicit = explicitKey(text, first, last, ctx, line.number)
			if (item.colon < 0) {
				if (mark !== undefined) ctx.editor!.rewind(mark)
				// The item's trailing edge is checked before the whole mapping becomes text.
				valueEnd(text, first, item.end, ctx, line.number)
				if (!explicit) recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, first, `missing flow mapping separator: ${quotePreview(text.slice(first, last))}`)
				return plain(ctx, line, start, end)
			}
			if (explicit) continue
			const key = keyAt(text, keyStart, item.colon, first, true)
			if (!checkKey(text, key, ctx, line.number)) {
				recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, first, `invalid flow mapping key: ${quotePreview(key.spelling)}`,
					{ hint: keyHint(key.spelling) })
				continue
			}
			if (!readMember(state, parent, key, item, level)) return undefined
		} else {
			ctx.editor?.path.push(String(parent.items.length))
			const end = valueEnd(text, first, item.end, ctx, line.number)
			let child
			if (item.colon >= 0) {
				const explicit = explicitKey(text, first, last, ctx, line.number)
				if (!explicit) recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, first, 'implicit mapping in flow sequence',
					{ hint: 'Quote the item or write {key: value}', form: 'pair' })
				child = (explicit ? undefined : readPair(state, item, first, keyStart, end, level)) ?? plain(ctx, line, first, end)
			} else child = read(state, first, end, level + 1, true)
			if (!child) return undefined
			parent.items.push(child)
			ctx.editor?.path.pop()
		}
	}
	return parent
}

export function readInline(ctx: Reader, line: Line, scan: ReturnType<typeof scanInline>): Value | undefined {
	const state = { ctx, line, scan }
	// Editors resume after a syntactically unreadable value. Roll back only
	// events belonging to that value, keeping the key and following siblings.
	const editor = ctx.editor
	if (!editor) return read(state, scan.start, scan.end, 0, false)
	const mark = editor.mark()
	const pathDepth = editor.path.length
	const value = read(state, scan.start, scan.end, 0, false)
	if (value === undefined) {
		editor.incomplete = true
		editor.rewind(mark)
		editor.path.length = pathDepth
	}
	return value
}
