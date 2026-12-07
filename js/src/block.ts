import { blockScalar, type Cursor } from './block-scalar.ts'
import { skipSpace, trimEnd, white } from './chars.ts'
import { documentLines, type Line } from './document.ts'
import { recover } from './errors.ts'
import { readInline, scanInline } from './flow.ts'
import { blockKey, keyHint, memberName, quote, type Key } from './keys.ts'
import { DEPTH, TOP_ENTRIES, limit } from './limits.ts'
import { plain, type Reader } from './reader.ts'
import { depth, mapping, nil, sequence, type Mapping, type Sequence, type Value } from './value.ts'

const dash = (chars: string[], i: number): boolean =>
	chars[i] === '-' && (i + 1 === chars.length || white(chars[i + 1]))

export function readDocument(input: string, ctx: Reader): Mapping {
	const lines = documentLines(input, ctx.editor?.physicalLine)
	// §2 step 4. Cache lexical boundaries; decoding belongs to accepted entries only.
	const topKeys = new Map<number, Key>()
	let count = 0
	for (const line of lines) {
		if (line.indent !== 0 || line.first !== 0 || line.chars[0] === '#') continue
		const key = blockKey(line.chars, 0)
		if (key) topKeys.set(line.number, key)
		if (key?.valid && ++count > TOP_ENTRIES) limit('top-level entries', TOP_ENTRIES, 1)
	}
	const cursor: Cursor = { lines, next: 0 }

	// §5.1 step 1. Consume trivia without changing the owner of the next line.
	function peek(): Line | undefined {
		while (cursor.next < lines.length) {
			const line = lines[cursor.next]
			const first = line.first
			if (line.chars[first] === '#') ctx.editor?.comment(line, first)
			else if (first < line.chars.length) {
				if (line.chars[line.indent] !== '\t') return line
				recover(ctx, 'INVALID_INDENTATION', line.number, 'U+0009 in indentation. Indent with spaces', true)
			}
			cursor.next++
		}
	}

	function entry(parent: Mapping, key: Key, line: Line) {
		const chars = line.chars
		const name = memberName(chars, key, parent, ctx, line.number)
		ctx.editor?.key(line, key, name)
		ctx.editor?.path.push(name)
		const start = skipSpace(chars, key.colon + 1, chars.length)
		let value: Value = nil
		if (chars[start] === '|' && trimEnd(chars, start, chars.length) === start + 1)
			value = blockScalar(cursor, key.start, line.number, ctx)
		else {
			const scan = scanInline(line, start, ctx)
			if (scan.start < scan.end) value = readInline(ctx, line, scan) ?? nil
			else {
				const next = peek()
				if (next && next.indent > key.start) value = block(next.indent)
				else if (next && next.indent === key.start && dash(next.chars, key.start))
					value = block(key.start, sequence(), true)
			}
		}
		parent.entries.set(name, value)
		ctx.editor?.path.pop()
	}

	function skipped(line: Line, unrecognised = false, key?: Key) {
		if (ctx.strict) {
			const detail = unrecognised
				? 'unrecognised line or key' + keyHint(line.chars, line.indent, key?.end ?? line.chars.length)
				: 'line does not belong at this indentation. Use | for multiline text'
			recover(ctx, unrecognised ? 'UNRECOGNIZED_LINE' : 'INVALID_INDENTATION', line.number, detail)
		}
		if (ctx.editor) scanInline(line, line.indent, ctx)
	}

	// At an accepted mapping offset an invalid candidate and an ordinary
	// non-member have distinct diagnostics. Neither fixes an undecided kind.
	function mappingMember(line: Line, parent?: Mapping): Mapping | undefined {
		const key = line.indent === 0 ? topKeys.get(line.number) : blockKey(line.chars, line.indent)
		if (!key?.valid) {
			skipped(line, line.indent === 0 || key !== undefined || quote(line.chars[line.indent]), key)
			return parent
		}
		parent ??= mapping()
		entry(parent, key, line)
		return parent
	}

	// §5.1 step 3. The first key's physical offset owns object-item siblings,
	// including after that first key takes a child or compact sequence.
	function objectItem(line: Line, first: Key): Mapping {
		const parent = mapping()
		entry(parent, first, line)
		for (let next; (next = peek()) && next.indent > line.indent;) {
			cursor.next++
			if (next.indent === first.start && !dash(next.chars, next.indent)) mappingMember(next, parent)
			else {
				skipped(next)
				if (next.indent < first.start) break
			}
		}
		return parent
	}

	// §5.2. A second dash owns its skipped body. A single bare dash owns none.
	function item(line: Line): Value | undefined {
		const chars = line.chars
		const start = skipSpace(chars, line.indent + 1, chars.length)
		if (dash(chars, start)) {
			recover(ctx, 'INVALID_INDENTATION', line.number, 'nested block sequence')
			for (let next; (next = peek()) && next.indent > line.indent;) cursor.next++
			return nil
		}
		if (chars[start] !== '[' && chars[start] !== '{') {
			const key = blockKey(chars, start, true)
			if (key?.valid) return objectItem(line, key)
			if (key) {
				recover(ctx, 'UNRECOGNIZED_LINE', line.number, 'invalid object-item key' + keyHint(chars, key.start, key.end), true)
				const scan = scanInline(line, start, ctx)
				return plain(ctx, line, scan.start, scan.end)
			}
		}
		const scan = scanInline(line, start, ctx)
		if (chars[start] === '|' && scan.end === start + 1)
			recover(ctx, 'UNSUPPORTED_YAML', line.number, 'put multiline text under a mapping key with |', true)
		const value = readInline(ctx, line, scan)
		if (value?.kind !== 'array') return value
		recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, 'sequence inside block sequence')
		return nil
	}

	// §5.1 steps 4–5. Retry by leaving cursor.next untouched at dedent.
	function block(base: number, parent?: Mapping | Sequence, compact = false): Value {
		for (let line; (line = peek());) {
			const isItem = dash(line.chars, line.indent)
			if (line.indent < base || compact && line.indent === base && !isItem) break
			cursor.next++
			if (line.indent > base) skipped(line)
			else if (isItem) {
				if (parent?.kind === 'mapping') { skipped(line, base === 0); continue }
				parent ??= sequence()
				ctx.editor?.path.push(String(parent.items.length))
				const value = item(line)
				if (value) parent.items.push(value)
				ctx.editor?.path.pop()
			} else if (parent?.kind === 'array') skipped(line)
			else parent = mappingMember(line, parent)
		}
		return parent ?? nil
	}

	const root = mapping()
	block(0, root)
	if (depth(root) > DEPTH + 1) limit('container depth', DEPTH, 1)
	return root
}
