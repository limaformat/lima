import { commentStart, next, skipSpace, startsComment, trimEnd, white } from './chars.ts'
import type { Line } from './document.ts'
import { LimaError, recover } from './errors.ts'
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
export function scanInline(line: Line, from: number, ctx: Reader) {
	const text = line.text
	const start = skipSpace(text, from, text.length)
	let tail = start
	let flow
	if (text[start] === '[' || text[start] === '{') {
		flow = matchCollection(text, start)
		tail = flow.tail
	} else if (quote(text[start])) tail = quoteEnd(text, start, text.length)
	const end = commentStart(text, start, tail)
	if (end < text.length) ctx.editor?.comment(line, end)
	return { start, end: trimEnd(text, start, end), flow }
}

// §4.2. Match once, recording each collection's item and separator boundaries.
// Balancing pairs inside plain text never introduce item starts.
function matchCollection(text: string, start: number) {
	const frames = new Map<number, Frame>()
	const stack: Frame[] = []
	function open(i: number, collection: boolean) {
		const frame: Frame = { close: -1, closer: text[i] === '[' ? ']' : '}', collection,
			atStart: collection, itemStart: i + 1, colon: -1, items: [] }
		stack.push(frame)
		if (collection) frames.set(i, frame)
	}
	open(start, true)
	let i = start + 1
	for (; i < text.length; i = next(text, i)) {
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
			open(i, atStart && (top.closer === ']' || top.colon >= 0))
		} else if (c === ']' || c === '}') {
			if (c !== top.closer) break
			top.close = i
			if (top.collection) top.items.push({ start: top.itemStart, end: i, colon: top.colon })
			stack.pop()
			if (!stack.length) break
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
	return { tail: i, frames, malformed: stack.length > 0 }
}

export function readInline(ctx: Reader, line: Line, scan: ReturnType<typeof scanInline>): Value | undefined {
	const text = line.text
	function fallback(start: number, end: number, detail: string): Value {
		recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, detail)
		return plain(ctx, line, start, end)
	}

	function read(start: number, end: number, level: number, mappingAllowed: boolean): Value {
		if (start === end) return nil
		if (quote(text[start])) {
			if (quoteEnd(text, start, end) !== end - 1) {
				recover(ctx, 'INVALID_QUOTE', line.number, 'quoted value must close at its end. Use | for multiline text')
				return plain(ctx, line, start, end)
			}
			const value = decode(text, start, end - 1, ctx, line.number)
			if (tooLong(value, STRING_LENGTH)) limit('string length', STRING_LENGTH, line.number)
			return { kind: 'string', value }
		}
		const frame = scan.flow?.frames.get(start)
		if (!frame) {
			const spelling = text.slice(start, end)
			return convert(spelling, ctx, line.number) ?? plain(ctx, line, start, end, spelling)
		}
		if (scan.flow?.malformed || frame.close !== end - 1) return fallback(start, end,
			'collection must close at the end of the value. Quote trailing text or use block form')
		const isMap = frame.closer === '}'
		if (level && !(mappingAllowed && isMap)) throw new LimaError({ code: 'INVALID_FLOW_SYNTAX',
			line: line.number, message: `Lima: forbidden nested collection at line ${line.number}` })
		const parent = isMap ? mapping() : sequence()
		const mark = ctx.editor?.mark()
		for (const item of frame.items) {
			let first = skipSpace(text, item.start, item.end)
			const last = trimEnd(text, first, item.end)
			if (first === last) {
				if (frame.items.length > 1) {
					recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'empty flow item')
					if (parent.kind === 'array' && item.end !== frame.close) parent.items.push(nil)
				}
				continue
			}
			if (parent.kind === 'mapping') {
				if (item.colon < 0) {
					if (mark !== undefined) ctx.editor!.rewind(mark)
					return fallback(start, end, 'missing flow mapping separator')
				}
				const key = keyAt(text, first, item.colon)
				if (!key.valid) {
					recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'invalid flow mapping key' + keyHint(text, key.start, key.end), true)
					continue
				}
				const name = memberName(text, key, parent, ctx, line.number)
				ctx.editor?.key(line, key, name)
				ctx.editor?.path.push(name)
				first = skipSpace(text, item.colon + 1, item.end)
				parent.entries.set(name, read(first, Math.max(first, last), level + 1, false))
			} else {
				ctx.editor?.path.push(String(parent.items.length))
				parent.items.push(read(first, last, level + 1, level === 0))
			}
			ctx.editor?.path.pop()
		}
		return parent
	}

	// Editors resume after a syntactically unreadable value. Roll back only
	// events belonging to that value, keeping the key and following siblings.
	const editor = ctx.editor
	if (!editor) return read(scan.start, scan.end, 0, false)
	const mark = editor.mark()
	const pathDepth = editor.path.length
	try { return read(scan.start, scan.end, 0, false) }
	catch (error) {
		if (!(error instanceof LimaError) || error.code !== 'INVALID_FLOW_SYNTAX') throw error
		editor.rewind(mark)
		editor.path.length = pathDepth
		return undefined
	}
}
