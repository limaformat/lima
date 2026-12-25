import { foldedScalar, literalScalar, type Cursor } from './block-scalar.ts'
import { lookAhead, padding, skipPadding, skipSpace, white } from './chars.ts'
import { documentLines, type Line } from './document.ts'
import { checkPadding, LimaError, lineMessage, quotePreview, recover } from './errors.ts'
import { readInline, scanInline } from './flow.ts'
import { blockKey, checkKey, explicitKey, keyHint, memberName, quote, type Key } from './keys.ts'
import { DEPTH, codePointCount, documentLimit } from './limits.ts'
import { quotedLines } from './quoted-lines.ts'
import { absent, plain, type Reader } from './reader.ts'
import { compareSites, withColumns } from './result.ts'
import { mapping, sequence, type Mapping, type Scalar, type Sequence, type Value } from './value.ts'

import { blockScalarHint } from './scalars.ts'
import type { Token } from './tokens.ts'

// §1. An item dash is followed by padding or the line end. Other whitespace after it is text.
const dash = (text: string, i: number): boolean =>
	lookAhead(text, i) === '-' && (i + 1 === text.length || padding(text, i + 1))

// §1. Where an item could begin, other whitespace after a dash is reported. It stays text, so no item begins.
function checkDashGap(text: string, i: number, ctx: Reader, line: number) {
	if (text[i] === '-' && white(text, i + 1) && !padding(text, i + 1)) checkPadding(text, i + 1, i + 2, ctx, line)
}

export function readDocument(input: string, ctx: Reader) {
	const lines = documentLines(input, ctx)
	ctx.inspection?.lines(lines)
	const root = mapping(ctx)
	const state: BlockReader = { ctx, lines, lineIndex: 0 }
	block(state, 0, root)
	// Each level requires a container, including the root at level zero. Counting even discarded containers
	// gives an upper bound. Above it, check the tree that survived. References also needs to check tokens.
	if (!ctx.references && ctx.containerCount <= DEPTH + 1) return { root, hasTokens: false }
	const invalid: Token[] = []
	const hasTokens = checkDepth(ctx, root, 0, invalid)
	// Only surviving strings participate. Numeric mapping keys need not iterate in source order.
	if (invalid.length && (ctx.strict || ctx.onWarning)) {
		for (const [{ line, token }, column] of withColumns(invalid.sort(compareSites))) {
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
			recover(ctx, 'INVALID_INDENTATION', line.number, line.indent, `U+0009 in indentation: ${quotePreview(line.text.trim())}`,
				{ hint: 'Indent with spaces' })
		}
		state.lineIndex++
	}
}

// A block scalar whose marker stands at start in line, once its body is read: the cursor is at the line that follows
// the body, which the inspection hears.
function withBody(state: BlockReader, line: Line, start: number, scalar: Scalar | undefined): Scalar | undefined {
	if (scalar) state.ctx.inspection?.blockScalar(scalar, line, start, state.lineIndex)
	return scalar
}

// §4.1. The value of an entry whose text starts at start in line and whose key stands at the offset column: its
// inline value, the block scalar under its header, or the block under a bare key, if there is one.
function entryValue(state: BlockReader, line: Line, start: number, column: number): Value | undefined {
	const { ctx } = state
	const text = line.text
	const scan = scanInline(line, start, ctx)
	const spelling = text.slice(start, scan.end)
	if (isLiteralHeader(spelling)) {
		if (!scan.hasComment) return withBody(state, line, start, literalScalar(state, column, line, ctx, spelling))
		recover(ctx, 'UNSUPPORTED_YAML', line.number, start, 'comment after block scalar header',
			{ hint: blockScalarHint })
		return plain(ctx, line, start, scan.end, spelling)
	}
	// §4.1 step 1. YAML defines the folded body. Where YAML rejects it, the header is the scalar of §6 step 1.
	if (isFoldedHeader(spelling) && !scan.hasComment)
		return withBody(state, line, start, foldedScalar(state, column, line, start, ctx, spelling))
			?? readInline(ctx, line, scan)
	if (scan.start < scan.end) return readInline(ctx, line, scan)
	const next = peek(state)
	if (next && next.indent > column) return block(state, next.indent)
	if (next && next.indent === column && dash(next.text, column)) return block(state, column, sequence(ctx), true)
}

function entry(state: BlockReader, parent: Mapping, key: Key, line: Line, column = line.indent, firstOfItem = false) {
	const { ctx } = state
	const text = line.text
	const name = memberName(text, key, parent, ctx, line.number, firstOfItem)
	const recordDefinition = ctx.editor?.key(line, key, name)
	ctx.editor?.path.push(name)
	const start = skipPadding(text, key.colon + 1, text.length)
	// An entry without a value of its own is null where its text would start.
	parent.entries[name] = quotedLines(state, column, line, start, ctx) ?? entryValue(state, line, start, column)
		?? absent(ctx, line, start)
	recordDefinition?.(parent.entries[name])
	ctx.inspection?.member(parent.entries[name], line, key)
	ctx.editor?.path.pop()
}

function skipped(state: BlockReader, line: Line, unrecognised = false, key?: Key) {
	const { ctx } = state
	const spelling = quotePreview(line.text.trim())
	if (unrecognised) recover(ctx, 'UNRECOGNIZED_LINE', line.number, line.indent, `unrecognised line: ${spelling}`,
		{ hint: keyHint(key?.spelling ?? line.text.slice(line.indent), key !== undefined) })
	else recover(ctx, 'INVALID_INDENTATION', line.number, line.indent, `unexpected indentation: ${spelling}`,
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
	if (key) checkPadding(line.text, line.indent, keyStart, ctx, line.number)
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
	entry(state, parent, firstKey, line, column, true)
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
	if (start === text.length) return absent(ctx, line, start)
	const opener = lookAhead(text, start)
	if (opener === '[' || opener === '{') {
		const scan = scanInline(line, start, ctx)
		if (opener !== '[' || scan.flow!.frames.get(start)!.close !== scan.end - 1) return readInline(ctx, line, scan)
		recover(ctx, 'INVALID_FLOW_SYNTAX', line.number, line.indent, `sequence inside block sequence: ${quotePreview(text.slice(scan.start, scan.end))}`)
		return absent(ctx, line, start)
	}
	checkDashGap(text, start, ctx, line.number)
	if (dash(text, start)) {
		recover(ctx, 'INVALID_INDENTATION', line.number, line.indent, `nested block sequence: ${quotePreview(text.trim())}`)
		for (let next; (next = peek(state)) && next.indent > line.indent;) state.lineIndex++
		return absent(ctx, line, start)
	}
	const keyStart = skipSpace(text, start, text.length)
	const key = blockKey(text, keyStart, start)
	if (key) {
		checkPadding(text, start, keyStart, ctx, line.number)
		if (!explicitKey(text, start, text.length, ctx, line.number)) {
			if (checkKey(text, key, ctx, line.number)) return objectItem(state, line, key)
			recover(ctx, 'UNRECOGNIZED_LINE', line.number, line.indent, `invalid key in sequence item: ${quotePreview(text.trim())}`,
				{ hint: keyHint(key.spelling) })
		}
		const scan = scanInline(line, start, ctx, keyStart)
		return plain(ctx, line, scan.start, scan.end)
	}
	// §4.1 step 1. The members of the item's sequence stand at the offset of its dash.
	const quoted = quotedLines(state, line.indent, line, start, ctx)
	if (quoted) return quoted
	const scan = scanInline(line, start, ctx)
	if (isLiteralHeader(text.slice(start, scan.end)))
		recover(ctx, 'UNSUPPORTED_YAML', line.number, line.indent, `bare block scalar in sequence item: ${quotePreview(text.slice(line.indent, scan.end))}`,
			{ hint: 'Put multiline text under a mapping key with | or |-, or quote a one-line string' })
	return readInline(ctx, line, scan)
}

// §5.1 steps 4–5. Retry by leaving state.lineIndex untouched at dedent. A block of skipped lines only has no value.
function block(state: BlockReader, base: number, parent?: Mapping | Sequence, compact = false): Mapping | Sequence | undefined {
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
	return parent
}

// §2 steps 5–6. Check depth and look for tokens on surviving members.
function checkDepth(ctx: Reader, value: Value, level: number, invalid: Token[]): boolean {
	if (value.kind !== 'mapping' && value.kind !== 'array') {
		if (value.kind !== 'string' || !value.tokens?.length) return false
		for (const token of value.tokens) if (token.kind === 'invalid') invalid.push(token)
		return true
	}
	if (level > DEPTH) documentLimit(ctx, 'container depth', DEPTH)
	let hasTokens = false
	if (value.kind === 'mapping') {
		for (const key in value.entries)
			if (checkDepth(ctx, value.entries[key], level + 1, invalid)) hasTokens = true
	} else {
		for (const child of value.items)
			if (checkDepth(ctx, child, level + 1, invalid)) hasTokens = true
	}
	return hasTokens
}
