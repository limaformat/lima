import { commentAfterClose, commentStart, lookAhead, nextCodePoint, padding, skipPadding, skipSpace, startsComment, trimEnd, trimPadding } from './chars.ts'
import type { Line } from './document.ts'
import { checkPadding, LimaError, lineMessage, quotePreview, recover } from './errors.ts'
import { checkKey, decode, explicitKey, keyAt, keyHint, memberName, quote, quoteEnd, separator } from './keys.ts'
import { tooLong, limit, STRING_LENGTH } from './limits.ts'
import { plain, type Reader } from './reader.ts'
import { blockScalarHint, convert } from './scalars.ts'
import { mapping, nil, sequence, type Value } from './value.ts'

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

// Plain text retains wide whitespace on recovery. A delimited value keeps
// its closing boundary, so padding there cannot change its value.
function valueEnd(text: string, start: number, end: number, ctx: Reader, line: number): number {
	const last = trimPadding(text, start, end)
	const unpadded = trimEnd(text, start, last)
	checkPadding(text.slice(unpadded, last), ctx, line)
	const c = text[start]
	return quote(c) || c === '[' || c === '{' ? unpadded : last
}

// §4.1. Only a leading quote or flow opener can protect a hash in a value. A caller that has already
// diagnosed leading whitespace passes the end of that run as checked.
export function scanInline(line: Line, start: number, ctx: Reader, checked = start) {
	const text = line.text
	const onWide = (i: number) => checkPadding(text[i], ctx, line.number)
	checkPadding(text.slice(checked, skipSpace(text, checked, text.length)), ctx, line.number)
	const opener = lookAhead(text, start)
	let tail = start
	let flow
	if (opener === '[' || opener === '{') {
		flow = matchCollection(text, start, onWide)
		tail = flow.tail
	} else if (quote(opener)) tail = quoteEnd(text, start, text.length)
	// A collection scan reports the comment it stopped at. After a closing quote or the outer close, a comment can
	// follow solely whitespace. A scan that stopped at a mismatched closer or the line end closed nothing.
	const closed = flow ? flow.closed : tail > start
	const after = skipSpace(text, tail + 1, text.length)
	const end = flow?.comment ?? (closed && commentAfterClose(text, tail, after)
		? after : commentStart(text, start, tail, onWide))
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

// §4.2. Match once, recording each collection's item and separator boundaries.
// Balancing pairs inside plain text never introduce item starts.
function matchCollection(text: string, start: number, onWide: (i: number) => void) {
	const frames = new Map<number, Frame>()
	const stack: Frame[] = []
	open(text, stack, frames, start, true)
	// The last closing quote or matched closer, after which a comment can follow other whitespace.
	let close = -1
	let comment: number | undefined
	let i = start + 1
	for (; i < text.length; i = nextCodePoint(text, i)) {
		const c = text[i]
		if (padding(text, i)) continue
		if (commentAfterClose(text, close, i) || startsComment(text, start, i, onWide)) {
			comment = i
			break
		}
		const top = stack[stack.length - 1]
		const atStart = top.atStart
		top.atStart = false
		if (atStart && quote(c)) {
			i = quoteEnd(text, i, text.length)
			if (i === text.length) break
			close = i
		} else if (c === '[' || c === '{') {
			open(text, stack, frames, i, atStart && (top.closer === ']' || top.colon >= 0))
		} else if (c === ']' || c === '}') {
			if (c !== top.closer) break
			close = i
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
				top.atStart = top.closer === '}'
			} else if (top.closer === ']' && /[,[\]{}]/.test(lookAhead(text, i + 1))) top.colon = i
		}
	}
	return { tail: i, frames, closed: stack.length === 0, comment }
}

interface FlowReader {
	ctx: Reader
	line: Line
	scan: ReturnType<typeof scanInline>
}

function read(state: FlowReader, start: number, end: number, level: number, mappingAllowed: boolean): Value | undefined {
	const { ctx, line, scan } = state
	const text = line.text
	if (start === end) return nil(ctx)
	if (quote(text[start])) {
		const close = quoteEnd(text, start, end)
		if (close !== end - 1) {
			const detail = close === end ? 'unclosed quoted value' : 'text after closing quote'
			recover(ctx, 'INVALID_QUOTE', line.number, `${detail}: ${quotePreview(text.slice(start, end))}`,
				{ hint: 'Close quoted values on the same line. Use a mapping key with | or |- for multiline text' })
			return plain(ctx, line, start, end)
		}
		const value = decode(text, start, end - 1, ctx, line.number)
		if (tooLong(value, STRING_LENGTH)) limit('string length', STRING_LENGTH, line.number, text.slice(start, end))
		return { id: ctx.nextId++, kind: 'string', value }
	}
	const frame = scan.flow?.frames.get(start)
	if (!frame) {
		const spelling = text.slice(start, end)
		if (explicitKey(text, start, end, ctx, line.number)) return plain(ctx, line, start, end)
		if (level > 0 && (spelling === '|' || spelling === '|-'))
			recover(ctx, 'UNSUPPORTED_YAML', line.number, 'block scalar header in flow collection',
				{ warn: true, hint: blockScalarHint })
		return convert(spelling, ctx, line.number) ?? plain(ctx, line, start, end, spelling)
	}
	if (frame.close !== end - 1) {
		const spelling = quotePreview(text.slice(start, end))
		if (frame.close < 0) recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `unclosed or mismatched flow collection: ${spelling}`,
			{ hint: 'Close the collection on the same line. For multiple lines, use dash items or indented mapping entries' })
		else recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `text after closing flow collection: ${spelling}`,
			{ hint: 'Quote the entire value to keep the trailing text' })
		return plain(ctx, line, start, end)
	}
	return readCollection(state, frame, start, end, level, mappingAllowed)
}

// §4.2 steps 4–6. Read members of the matched frame in source order.
function readCollection(state: FlowReader, frame: Frame, start: number, end: number, level: number, mappingAllowed: boolean): Value | undefined {
	const { ctx, line } = state
	const text = line.text
	const isMap = frame.closer === '}'
	if (level > 0 && !(mappingAllowed && isMap)) {
		if (ctx.editor) return undefined
		throw new LimaError({ code: 'INVALID_FLOW_SYNTAX', line: line.number,
			message: lineMessage(line.number, `forbidden nested collection: ${quotePreview(text.slice(start, end))}`) })
	}
	const parent = isMap ? mapping(ctx) : sequence(ctx)
	const mark = ctx.editor?.mark()
	let collectionSpelling: string | undefined
	for (const item of frame.items) {
		let first = skipPadding(text, item.start, item.end)
		const last = trimPadding(text, first, item.end)
		const keyStart = skipSpace(text, first, last)
		checkPadding(text.slice(first, keyStart), ctx, line.number)
		if (first === last) {
			if (frame.items.length > 1) {
				const trailing = item.end === frame.close
				const detail = trailing ? 'trailing comma' : 'empty flow item'
				collectionSpelling ??= quotePreview(text.slice(start, end))
				recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `${detail} in ${collectionSpelling}`)
				if (parent.kind === 'array' && !trailing) parent.items.push(nil(ctx))
			}
			continue
		}
		if (parent.kind === 'mapping') {
			const explicit = explicitKey(text, first, last, ctx, line.number)
			if (item.colon < 0) {
				if (mark !== undefined) ctx.editor!.rewind(mark)
				if (!explicit) recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `missing flow mapping separator: ${quotePreview(text.slice(first, last))}`)
				return plain(ctx, line, start, end)
			}
			if (explicit) continue
			const key = keyAt(text, keyStart, item.colon, first)
			if (!checkKey(text, key, ctx, line.number)) {
				recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `invalid flow mapping key: ${quotePreview(key.spelling)}`,
					{ warn: true, hint: keyHint(key.spelling) })
				continue
			}
			const name = memberName(text, key, parent, ctx, line.number)
			const recordDefinition = ctx.editor?.key(line, key, name)
			ctx.editor?.path.push(name)
			first = skipPadding(text, item.colon + 1, item.end)
			checkPadding(text.slice(first, skipSpace(text, first, last)), ctx, line.number)
			const child = read(state, first, valueEnd(text, first, item.end, ctx, line.number), level + 1, false)
			if (!child) return undefined
			parent.entries[name] = child
			recordDefinition?.(child)
		} else {
			ctx.editor?.path.push(String(parent.items.length))
			const end = valueEnd(text, first, item.end, ctx, line.number)
			let child
			if (item.colon >= 0) {
				if (!explicitKey(text, first, last, ctx, line.number))
					recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'implicit mapping in flow sequence',
						{ warn: true, hint: 'Quote the item or write {key: value}' })
				child = plain(ctx, line, first, end)
			} else child = read(state, first, end, level + 1, true)
			if (!child) return undefined
			parent.items.push(child)
		}
		ctx.editor?.path.pop()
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
