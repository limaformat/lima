import { commentStart, lookAhead, nextCodePoint, skipSpace, startsComment, trimEnd, white } from './chars.ts'
import type { Line } from './document.ts'
import { LimaError, lineMessage, quotePreview, recover } from './errors.ts'
import { decode, keyAt, keyHint, memberName, quote, quoteEnd, separator } from './keys.ts'
import { tooLong, limit, STRING_LENGTH } from './limits.ts'
import { plain, type Reader } from './reader.ts'
import { convert } from './scalars.ts'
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

// §4.1. Only a leading quote or flow opener can protect a hash in a value.
export function scanInline(line: Line, start: number, ctx: Reader) {
	const text = line.text
	let tail = start
	let flow
	const opener = lookAhead(text, start)
	if (opener === '[' || opener === '{') {
		flow = matchCollection(text, start)
		tail = flow.tail
	} else if (quote(opener)) tail = quoteEnd(text, start, text.length)
	const end = commentStart(text, start, tail)
	const hasComment = end < text.length
	if (hasComment) ctx.editor?.comment(line, end)
	return { start, end: trimEnd(text, start, end), flow, hasComment }
}

function open(text: string, stack: Frame[], frames: Map<number, Frame>, i: number, collection: boolean) {
	const frame: Frame = { close: -1, closer: text[i] === '[' ? ']' : '}', collection,
		atStart: collection, itemStart: i + 1, colon: -1, items: [] }
	stack.push(frame)
	if (collection) frames.set(i, frame)
}

// §4.2. Match once, recording each collection's item and separator boundaries.
// Balancing pairs inside plain text never introduce item starts.
function matchCollection(text: string, start: number) {
	const frames = new Map<number, Frame>()
	const stack: Frame[] = []
	open(text, stack, frames, start, true)
	let i = start + 1
	for (; i < text.length; i = nextCodePoint(text, i)) {
		const c = text[i]
		if (white(text, i)) continue
		if (startsComment(text, start, i)) break
		const top = stack[stack.length - 1]
		const atStart = top.atStart
		top.atStart = false
		if (atStart && quote(c)) {
			i = quoteEnd(text, i, text.length)
			if (i === text.length) break
		} else if (c === '[' || c === '{') {
			open(text, stack, frames, i, atStart && (top.closer === ']' || top.colon >= 0))
		} else if (c === ']' || c === '}') {
			if (c !== top.closer) break
			top.close = i
			if (top.collection) top.items.push({ start: top.itemStart, end: i, colon: top.colon })
			stack.pop()
			if (stack.length === 0) break
		} else if (top.collection && c === ',') {
			top.items.push({ start: top.itemStart, end: i, colon: top.colon })
			top.itemStart = i + 1
			top.colon = -1
			top.atStart = true
		} else if (top.collection && top.closer === '}' && top.colon < 0 && separator(text, i)) {
			top.colon = i
			top.atStart = true
		}
	}
	return { tail: i, frames }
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
		let first = skipSpace(text, item.start, item.end)
		const last = trimEnd(text, first, item.end)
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
			if (item.colon < 0) {
				if (mark !== undefined) ctx.editor!.rewind(mark)
				recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `missing flow mapping separator: ${quotePreview(text.slice(first, last))}`)
				return plain(ctx, line, start, end)
			}
			const key = keyAt(text, first, item.colon)
			if (!key.valid) {
				recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `invalid flow mapping key: ${quotePreview(key.spelling)}`,
					{ warn: true, hint: keyHint(key.spelling) })
				continue
			}
			const name = memberName(text, key, parent, ctx, line.number)
			const recordDefinition = ctx.editor?.key(line, key, name)
			ctx.editor?.path.push(name)
			first = skipSpace(text, item.colon + 1, item.end)
			const child = read(state, first, Math.max(first, last), level + 1, false)
			if (!child) return undefined
			parent.entries[name] = child
			recordDefinition?.(child)
		} else {
			ctx.editor?.path.push(String(parent.items.length))
			const child = read(state, first, last, level + 1, true)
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
