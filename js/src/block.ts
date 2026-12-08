import { blockScalar, type Cursor } from './block-scalar.ts'
import { lookAhead, padding, skipPadding, skipSpace, white } from './chars.ts'
import { documentLines, type Line } from './document.ts'
import { checkPadding, LimaError, lineMessage, quotePreview, recover } from './errors.ts'
import { readInline, scanInline } from './flow.ts'
import { blockKey, checkKey, explicitKey, keyHint, memberName, quote, type Key } from './keys.ts'
import { DEPTH, codePointCount, limit } from './limits.ts'
import { plain, type Reader } from './reader.ts'
import { mapping, nil, sequence, type Mapping, type Sequence, type Value } from './value.ts'

import { blockScalarHint } from './scalars.ts'
import type { Token } from './tokens.ts'

// §1. An item dash is followed by padding or the line end. Other whitespace after it is text.
const dash = (text: string, i: number): boolean =>
	lookAhead(text, i) === '-' && (i + 1 === text.length || padding(text, i + 1))

// §1. Where an item could begin, other whitespace after a dash is reported. It stays text, so no item begins.
function checkDashGap(text: string, i: number, ctx: Reader, line: number) {
	if (text[i] === '-' && white(text, i + 1) && !padding(text, i + 1)) checkPadding(text[i + 1], ctx, line)
}

export function readDocument(input: string, ctx: Reader) {
	const lines = documentLines(input)
	const root = mapping(ctx)
	const state: BlockReader = { ctx, lines, lineIndex: 0 }
	block(state, 0, root)
	const invalid: Token[] = []
	const hasTokens = checkDepth(root, 0, invalid)
	// Only surviving strings participate. Numeric mapping keys need not iterate in source order.
	if (invalid.length && (ctx.strict || ctx.onWarning)) {
		invalid.sort((a, b) => a.line.number - b.line.number || a.physical - b.physical)
		let previousLine = 0, offset = 0, column = 1
		for (const { line, physical, token } of invalid) {
			if (line.number !== previousLine) { offset = 0; column = 1; previousLine = line.number }
			column += codePointCount(line.text.slice(offset, physical))
			offset = physical
			const message = lineMessage(line.number, `invalid reference opener: ${token}`, 'Use $$ for a literal dollar')
			const diagnostic = { code: 'INVALID_REFERENCE_SYNTAX' as const, line: line.number, column, token, message }
			if (ctx.strict) throw new LimaError(diagnostic)
			ctx.onWarning!(diagnostic)
		}
	}
	return { root, hasTokens }
}

interface BlockReader extends Cursor {
	ctx: Reader
}

function isLiteralHeader(text: string): text is '|' | '|-' {
	return text === '|' || text === '|-'
}

function isFoldedHeader(text: string): text is '>' | '>-' {
	return text === '>' || text === '>-'
}

// §5.1 step 1. Consume trivia without changing the owner of the next line.
function peek(state: BlockReader): Line | undefined {
	const { ctx } = state
	while (state.lineIndex < state.lines.length) {
		const line = state.lines[state.lineIndex]
		const first = line.contentStart
		if (first === line.text.length || line.text[first] === '#') {
			if (line.text[first] === '#') ctx.editor?.comment(line, first)
		} else {
			if (line.text[line.indent] !== '\t') return line
			recover(ctx, 'INVALID_INDENTATION', line.number, `U+0009 in indentation: ${quotePreview(line.text.trim())}`,
				{ hint: 'Indent with spaces' })
		}
		state.lineIndex++
	}
}

function entry(state: BlockReader, parent: Mapping, key: Key, line: Line, column = line.indent) {
	const { ctx } = state
	const text = line.text
	const name = memberName(text, key, parent, ctx, line.number)
	const recordDefinition = ctx.editor?.key(line, key, name)
	ctx.editor?.path.push(name)
	const start = skipPadding(text, key.colon + 1, text.length)
	const scan = scanInline(line, start, ctx)
	const spelling = text.slice(start, scan.end)
	let value: Value | undefined
	if (isLiteralHeader(spelling)) {
		if (scan.hasComment) {
			recover(ctx, 'UNSUPPORTED_YAML', line.number, 'comment after block scalar header',
				{ hint: blockScalarHint })
			value = plain(ctx, line, start, scan.end, spelling)
		} else value = blockScalar(state, column, line, ctx, spelling)
	} else if (isFoldedHeader(spelling) && !scan.hasComment) {
		// §4.1 step 1. Strict mode refuses the header. On recovery its body is read as YAML folds it.
		recover(ctx, 'UNSUPPORTED_YAML', line.number, `folded block scalar: ${quotePreview(spelling)}`, { hint: blockScalarHint })
		value = blockScalar(state, column, line, ctx, spelling)
	} else if (scan.start < scan.end) value = readInline(ctx, line, scan)
	else {
		const next = peek(state)
		if (next && next.indent > column) value = block(state, next.indent)
		else if (next && next.indent === column && dash(next.text, column))
			value = block(state, column, sequence(ctx), true)
	}
	parent.entries[name] = value ?? nil(ctx)
	recordDefinition?.(parent.entries[name])
	ctx.editor?.path.pop()
}

function skipped(state: BlockReader, line: Line, unrecognised = false, key?: Key) {
	const { ctx } = state
	const spelling = quotePreview(line.text.trim())
	if (unrecognised) recover(ctx, 'UNRECOGNIZED_LINE', line.number, `unrecognised line: ${spelling}`,
		{ hint: keyHint(key?.spelling ?? line.text.slice(line.indent), key !== undefined) })
	else recover(ctx, 'INVALID_INDENTATION', line.number, `unexpected indentation: ${spelling}`,
		{ hint: keyHint(line.text.slice(line.indent), false) ?? 'Use a mapping key with | or |- for multiline text' })
	if (ctx.editor) scanInline(line, line.contentStart, ctx)
}

// At an accepted mapping offset an invalid candidate and an ordinary
// non-member have distinct diagnostics. Neither fixes an undecided kind.
function mappingMember(state: BlockReader, line: Line, parent?: Mapping): Mapping | undefined {
	const { ctx } = state
	if (explicitKey(line.text, line.indent, line.text.length, ctx, line.number)) return parent
	const keyStart = skipSpace(line.text, line.indent, line.text.length)
	const key = line.indent === 0 ? line.topKey : blockKey(line.text, keyStart, line.indent)
	if (key) checkPadding(line.text.slice(line.indent, keyStart), ctx, line.number)
	if (!key || !checkKey(line.text, key, ctx, line.number)) {
		skipped(state, line, line.indent === 0 || key !== undefined || quote(line.text[line.indent]), key)
		return parent
	}
	parent ??= mapping(ctx)
	entry(state, parent, key, line)
	return parent
}

// §5.1 step 3. The first key's physical offset owns object-item siblings,
// including after that first key takes a child or compact sequence.
function objectItem(state: BlockReader, line: Line, firstKey: Key): Mapping {
	const { ctx } = state
	const parent = mapping(ctx)
	const column = codePointCount(line.text.slice(0, firstKey.start))
	entry(state, parent, firstKey, line, column)
	for (let next; (next = peek(state)) && next.indent > line.indent;) {
		state.lineIndex++
		if (next.indent === column && !dash(next.text, next.indent)) mappingMember(state, next, parent)
		else {
			skipped(state, next)
			if (next.indent < column) break
		}
	}
	return parent
}

// §5.2. A second dash owns its skipped body. A single bare dash owns none.
function item(state: BlockReader, line: Line): Value | undefined {
	const { ctx } = state
	const text = line.text
	const start = skipPadding(text, line.indent + 1, text.length)
	if (start === text.length) return nil(ctx)
	const opener = lookAhead(text, start)
	if (opener === '[' || opener === '{') {
		const scan = scanInline(line, start, ctx)
		if (opener !== '[' || scan.flow!.frames.get(start)!.close !== scan.end - 1) return readInline(ctx, line, scan)
		recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, `sequence inside block sequence: ${quotePreview(text.slice(scan.start, scan.end))}`)
		return nil(ctx)
	}
	checkDashGap(text, start, ctx, line.number)
	if (dash(text, start)) {
		recover(ctx, 'INVALID_INDENTATION', line.number, `nested block sequence: ${quotePreview(text.trim())}`)
		for (let next; (next = peek(state)) && next.indent > line.indent;) state.lineIndex++
		return nil(ctx)
	}
	const keyStart = skipSpace(text, start, text.length)
	const key = blockKey(text, keyStart, start)
	if (key) {
		checkPadding(text.slice(start, keyStart), ctx, line.number)
		if (!explicitKey(text, start, text.length, ctx, line.number)) {
			if (checkKey(text, key, ctx, line.number)) return objectItem(state, line, key)
			recover(ctx, 'UNRECOGNIZED_LINE', line.number, `invalid key in sequence item: ${quotePreview(text.trim())}`,
				{ hint: keyHint(key.spelling) })
		}
		const scan = scanInline(line, start, ctx, keyStart)
		return plain(ctx, line, scan.start, scan.end)
	}
	const scan = scanInline(line, start, ctx)
	if (isLiteralHeader(text.slice(start, scan.end)))
		recover(ctx, 'UNSUPPORTED_YAML', line.number, `bare block scalar in sequence item: ${quotePreview(text.slice(line.indent, scan.end))}`,
			{ hint: 'Put multiline text under a mapping key with | or |-, or quote a one-line string' })
	return readInline(ctx, line, scan)
}

// §5.1 steps 4–5. Retry by leaving state.lineIndex untouched at dedent.
function block(state: BlockReader, base: number, parent?: Mapping | Sequence, compact = false): Value {
	const { ctx } = state
	for (let line; (line = peek(state));) {
		const isItem = dash(line.text, line.indent)
		if (line.indent < base || compact && line.indent === base && !isItem) break
		state.lineIndex++
		if (line.indent > base) skipped(state, line)
		else if (isItem) {
			if (parent?.kind === 'mapping') { skipped(state, line, base === 0); continue }
			parent ??= sequence(ctx)
			ctx.editor?.path.push(String(parent.items.length))
			const value = item(state, line)
			if (value) parent.items.push(value)
			ctx.editor?.path.pop()
		} else {
			checkDashGap(line.text, line.indent, ctx, line.number)
			if (parent?.kind === 'array') skipped(state, line)
			else parent = mappingMember(state, line, parent)
		}
	}
	return parent ?? nil(ctx)
}

// §2 steps 5–6. Check depth and look for tokens on surviving members.
function checkDepth(value: Value, level: number, invalid: Token[]): boolean {
	if (value.kind !== 'mapping' && value.kind !== 'array') {
		if (value.kind !== 'string' || !value.tokens?.length) return false
		for (const token of value.tokens) if (token.kind === 'invalid') invalid.push(token)
		return true
	}
	if (level > DEPTH) limit('container depth', DEPTH, 1)
	let hasTokens = false
	for (const child of value.kind === 'mapping' ? Object.values(value.entries) : value.items)
		if (checkDepth(child, level + 1, invalid)) hasTokens = true
	return hasTokens
}
