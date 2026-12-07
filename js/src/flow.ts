import { skipSpace, trimEnd, white } from './chars.ts'
import type { Line } from './document.ts'
import { LimaError, recover } from './errors.ts'
import { decode, keyAt, keyHint, memberName, quote, quoteEnd, separator } from './keys.ts'
import { length, limit, STRING_LENGTH } from './limits.ts'
import { plain, type Reader } from './reader.ts'
import { convert } from './scalars.ts'
import { mapping, nil, sequence, type Value } from './value.ts'

type Item = { start: number; end: number; colon: number }
type Frame = {
	open: number
	close: number
	closer: string
	collection: boolean
	atStart: boolean
	itemStart: number
	colon: number
	items: Item[]
}

// §§4.1–4.2. One matching pass records each collection's item and separator
// boundaries. Interpretation visits only those frames reached from accepted
// members. Balancing pairs inside plain text never introduce item starts.
export function scanInline(line: Line, from: number, ctx: Reader) {
	const chars = line.chars
	let end = chars.length
	const start = skipSpace(chars, from, end)
	const frames = new Map<number, Frame>()
	const stack: Frame[] = []
	let malformed = false
	for (let i = start; i < end; i++) {
		const c = chars[i]
		if (white(c)) continue
		if (c === '#' && (i === start || white(chars[i - 1]))) {
			ctx.editor?.comment(line, i)
			end = i
			break
		}
		const top = stack.at(-1)
		const atStart = top ? top.atStart : i === start
		if (top) top.atStart = false
		if (atStart && quote(c)) {
			i = quoteEnd(chars, i, end)
		} else if ((c === '[' || c === '{') && (top || i === start)) {
			const collection = atStart && (!top || top.closer === ']' || top.colon >= 0)
			const frame = { open: i, close: -1, closer: c === '[' ? ']' : '}', collection,
				atStart: collection, itemStart: i + 1, colon: -1, items: [] }
			stack.push(frame)
			if (collection) frames.set(i, frame)
		} else if (top) {
			if (c === ']' || c === '}') {
				if (c !== top.closer) { malformed = true; stack.length = 0; continue }
				top.close = i
				if (top.collection) top.items.push({ start: top.itemStart, end: i, colon: top.colon })
				stack.pop()
			} else if (top.collection && c === ',') {
				top.items.push({ start: top.itemStart, end: i, colon: top.colon })
				top.itemStart = i + 1
				top.colon = -1
				top.atStart = true
			} else if (top.collection && top.closer === '}' && top.colon < 0 && separator(chars, i)) {
				top.colon = i
				top.atStart = true
			}
		}
	}
	return { start, end: trimEnd(chars, start, end), frames, malformed: malformed || stack.length > 0 }
}

export function readInline(ctx: Reader, line: Line, scan: ReturnType<typeof scanInline>): Value | undefined {
	const chars = line.chars
	function fallback(start: number, end: number, detail: string): Value {
		recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, detail)
		return plain(ctx, line, start, end)
	}

	function read(start: number, end: number, level: number, mappingAllowed: boolean): Value {
		if (start === end) return nil
		if (quote(chars[start])) {
			if (quoteEnd(chars, start, end) !== end - 1) {
				recover(ctx, 'INVALID_QUOTE', line.number, 'quoted value must close at its end. Use | for multiline text')
				return plain(ctx, line, start, end)
			}
			const value = decode(chars, start, end - 1, ctx, line.number)
			if (length(value) > STRING_LENGTH) limit('string length', STRING_LENGTH, line.number)
			return { kind: 'string', value }
		}
		const frame = scan.frames.get(start)
		if (!frame) {
			const text = chars.slice(start, end).join('')
			return convert(text, chars[start], ctx, line.number) ?? plain(ctx, line, start, end, text)
		}
		if (scan.malformed || frame.close !== end - 1) return fallback(start, end,
			'collection must close at the end of the value. Quote trailing text or use block form')
		const isMap = frame.closer === '}'
		if (level && !(mappingAllowed && isMap)) throw new LimaError({ code: 'INVALID_FLOW_SYNTAX',
			line: line.number, message: `Lima: forbidden nested collection at line ${line.number}` })
		const parent = isMap ? mapping() : sequence()
		const mark = ctx.editor?.mark()
		for (const item of frame.items) {
			let first = skipSpace(chars, item.start, item.end)
			const last = trimEnd(chars, first, item.end)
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
				const key = keyAt(chars, first, item.colon)
				if (!key.valid) {
					recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'invalid flow mapping key' + keyHint(chars, key.start, key.end), true)
					continue
				}
				const name = memberName(chars, key, parent, ctx, line.number)
				ctx.editor?.key(line, key, name)
				ctx.editor?.path.push(name)
				first = skipSpace(chars, item.colon + 1, item.end)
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
