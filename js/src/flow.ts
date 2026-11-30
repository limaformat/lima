/** Core §15.8 flow collections: `[...]` sequences and `{...}` mappings. */

import { checkKeyLength, checkDuplicateKey, type ParseContext } from './normalize.ts'
import {
	parseQuotedOrTyped, parseScalarValue, stripKeyQuotes, closingQuoteIndex, isValidKey, separatorIndex,
} from './scalars.ts'
import { LimaError } from './errors.ts'
import type { SourcePositions, ValueBuilder } from './builder.ts'
import type { ReferenceSource } from './reference-tokens2.ts'
import { isTrimWhitespace } from './chars.ts'

/**
 * Maps a UTF-16 offset in the decoded container `val` to the corresponding
 * offset in the physical container `raw`. The two differ only by `\#` → `#`
 * collapses outside quoted strings (FR-5 keeps `\#` inside quotes). A `#` in
 * `val` outside a quote is such a collapse where `raw` has `\#` at that place;
 * any other `#` — one after text, which Core 1.3 §4 keeps — is written as it is.
 * Brackets, commas, quotes and quoted content are identical in both.
 */
const rawOffsetOf = (raw: string, val: string, valOffset: number): number => {
	let ri = 0
	let vi = 0
	let quote = 0
	while (vi < valOffset) {
		const vc = val.charCodeAt(vi)
		if (quote) {
			if (vc === 92) { vi += 2; ri += 2; continue } // escaped pair, identical in both
			if (vc === quote) quote = 0
		} else if (vc === 34 || vc === 39) {
			quote = vc
		} else if (vc === 35 && raw.charCodeAt(ri) === 92) {
			vi += 1; ri += 2; continue // '#' in the decoded container ⇐ '\#' in raw
		}
		vi += 1; ri += 1
	}
	return ri
}

/**
 * The `ReferenceSource` for a flow element spanning UTF-16 `[start, end)` in
 * the decoded container `val`. The element's physical column is the
 * container's column plus the *codepoint* distance to the element's start in
 * the physical text, and its `raw` is the physical element slice — so a
 * token's reported position (References §2.4) and §5 left-to-right ordering
 * are correct even when an earlier `\#` widened the source. `source.raw` is
 * the physical container (equal to `val` when the value carried no `\#`).
 */
const elementSource = (
	source: ReferenceSource | undefined, val: string, start: number, end: number,
): ReferenceSource | undefined => {
	if (source === undefined) return undefined
	const raw = source.raw ?? val
	const rs = rawOffsetOf(raw, val, start)
	const re = rawOffsetOf(raw, val, end)
	return {
		line: source.line,
		col: source.col + [...raw.slice(0, rs)].length,
		raw: raw.slice(rs, re),
		tabAdjust: source.tabAdjust,
	}
}

const trimStart = (source: string, start: number, end: number): number => {
	while (start < end && isTrimWhitespace(source.charCodeAt(start))) start++
	return start
}
const trimEnd = (source: string, start: number, end: number): number => {
	while (end > start && isTrimWhitespace(source.charCodeAt(end - 1))) end--
	return end
}

/** Stateful comma-item cursor over a flow container's original string. */
export class FlowCursor {
	itemStart = 0
	itemEnd = 0
	/** The item's end before trimming: its comma, or the end of the container. */
	itemRawEnd = 0
	private readonly source: string
	private readonly end: number
	private nextStart: number
	private done = false

	constructor(source: string, start: number, end: number) {
		this.source = source
		this.end = end
		this.nextStart = start
	}

	next(): boolean {
		if (this.done) return false
		let quote = 0
		let depth = 0
		let pos = this.nextStart
		for (; pos < this.end; pos++) {
			const code = this.source.charCodeAt(pos)
			if (quote) {
				if (code === 92) pos++
				else if (code === quote) quote = 0
			} else if (code === 34 || code === 39) quote = code
			else if (code === 91 || code === 123) depth++
			else if (code === 93 || code === 125) depth--
			else if (code === 44 && depth === 0) break
		}
		this.itemStart = trimStart(this.source, this.nextStart, pos)
		this.itemEnd = trimEnd(this.source, this.itemStart, pos)
		this.itemRawEnd = pos
		if (pos < this.end) this.nextStart = pos + 1
		else this.done = true
		return true
	}

	get isLast(): boolean { return this.done }
}

const isNestedFlowConstruct = (item: string): boolean =>
	(item.charCodeAt(0) === 91 && item.charCodeAt(item.length - 1) === 93) ||
	(item.charCodeAt(0) === 123 && item.charCodeAt(item.length - 1) === 125)

export const parseFlowSequence = <V, M>(val: string, ctx: ParseContext, line: number, builder: ValueBuilder<V, M>, source?: ReferenceSource, offset = 0): V[] | null => {
	if (val.charCodeAt(0) !== 91 || val.charCodeAt(val.length - 1) !== 93) return null
	const innerStart = trimStart(val, 1, val.length - 1)
	const innerEnd = trimEnd(val, innerStart, val.length - 1)
	if (innerStart === innerEnd) return []
	const items: V[] = []
	const cursor = new FlowCursor(val, innerStart, innerEnd)
	let itemCount = 0
	while (cursor.next()) {
		const start = cursor.itemStart, end = cursor.itemEnd
		itemCount++
		if (start === end && !ctx.strict && cursor.isLast && itemCount > 1) break
		const item = val.slice(start, end)
		if (!item) {
			if (ctx.strict) throw new LimaError({ code: 'INVALID_FLOW_SYNTAX', line, message: `Lima: empty element in flow sequence at line ${line}` })
			items.push(builder.null(line)); continue
		}
		if (item.charCodeAt(0) === 91 && item.charCodeAt(item.length - 1) === 93) {
			throw new LimaError({
				code: 'INVALID_FLOW_SYNTAX', line,
				message: `Lima: nested flow sequence not permitted at line ${line}: "${item}"`,
			})
		}
		if (item.charCodeAt(0) === 123 && item.charCodeAt(item.length - 1) === 125) {
			const nested = parseFlowMapping(item, ctx, line, builder, elementSource(source, val, start, end), offset + start)
			if (nested !== null) { items.push(nested); continue }
		}
		items.push(parseQuotedOrTyped(item, ctx, line, builder, elementSource(source, val, start, end)))
	}
	return items
}

/**
 * Index of the key/value separator within a flow-mapping item — the first
 * colon followed by a space or a tab that is not inside a quoted key (§5.1,
 * §7.5). `end` is the item's end before trimming, so `{k: }` has a separator
 * (Core 1.3 §7.5). Returns -1 when the item has no separator.
 */
export const flowItemSeparator = (val: string, start: number, end: number): number => {
	let scan = start
	if (val.charCodeAt(start) === 34 || val.charCodeAt(start) === 39) {
		// §5.2: a single-quoted key is literal, so its first `'` closes.
		const close = closingQuoteIndex(val.slice(start, end), false)
		if (close === -1) return -1
		scan = start + close + 1
	}
	return separatorIndex(val, scan, end)
}

const sourceKeyReader = (positions: SourcePositions, offset: number) =>
	(raw: string, strict: boolean, line: number, start: number, colon: number): string => {
		const key = stripKeyQuotes(raw, strict, line)
		positions.key(key, offset + start, offset + start + raw.length, offset + colon, line)
		return key
	}

export const parseFlowMapping = <V, M>(val: string, ctx: ParseContext, line: number, builder: ValueBuilder<V, M>, source?: ReferenceSource, offset = 0): V | null => {
	if (val.charCodeAt(0) !== 123 || val.charCodeAt(val.length - 1) !== 125) return null
	const innerStart = trimStart(val, 1, val.length - 1)
	const innerEnd = trimEnd(val, innerStart, val.length - 1)
	const positions = builder.sourcePositions
	const readKey = positions ? sourceKeyReader(positions, offset) : stripKeyQuotes
	const entries = builder.createMapping()
	if (innerStart === innerEnd) return builder.mapping(entries, line)
	// the items end at the closing brace, so the last one keeps the whitespace its separator may need (§7.5)
	const cursor = new FlowCursor(val, innerStart, val.length - 1)
	while (cursor.next()) {
		const itemStart = cursor.itemStart, itemEnd = cursor.itemEnd
		const item = val.slice(itemStart, itemEnd)
		if (!item) {
			if (ctx.strict) throw new LimaError({ code: 'INVALID_FLOW_SYNTAX', line, message: `Lima: empty element in flow mapping at line ${line}` })
			continue
		}
		const colonPos = flowItemSeparator(val, itemStart, cursor.itemRawEnd)
		if (colonPos === -1) {
			if (ctx.strict) throw new LimaError({
				code: 'INVALID_FLOW_SYNTAX', line,
				message: `Lima: invalid flow mapping item (missing ": ") at line ${line}: "${item}"`,
			})
			return null
		}
		const keyStart = trimStart(val, itemStart, colonPos)
		const keyEnd = trimEnd(val, keyStart, colonPos)
		const keyRaw = val.slice(keyStart, keyEnd)
		if (!isValidKey(keyRaw)) {
			// §5.1: an unquoted key with a space/dot, or a malformed quoted
			// key, is not a key. Skip the item in both modes (§10's strict
			// list is closed and does not cover this — same as the top level).
			continue
		}
		const key = readKey(keyRaw, ctx.strict, line, keyStart, colonPos)
		checkKeyLength(key, line)
		if (ctx.strict || ctx.onWarning !== undefined) {
			checkDuplicateKey(builder.hasMappingKey(entries, key), key, line, ctx)
		}
		const valueStart = trimStart(val, Math.min(colonPos + 2, itemEnd), itemEnd)
		const valueEnd = trimEnd(val, valueStart, itemEnd)
		const rawVal = val.slice(valueStart, valueEnd)
		if (isNestedFlowConstruct(rawVal)) {
			throw new LimaError({ code: 'INVALID_FLOW_SYNTAX', line, message: `Lima: invalid flow nesting at line ${line}: "${rawVal}"` })
		}
		builder.setMapping(entries, key, parseQuotedOrTyped(rawVal, ctx, line, builder, elementSource(source, val, valueStart, valueEnd)))
	}
	return builder.mapping(entries, line)
}

/** Parses a value that may be a flow collection, without probing both flow parsers for ordinary scalars. */
export const parseFlowOrScalarValue = <V, M>(
	raw: string, ctx: ParseContext, line: number, builder: ValueBuilder<V, M>, source?: ReferenceSource, offset = 0,
): V => {
	const first = raw.charCodeAt(0)
	if (first === 91) {
		const sequence = parseFlowSequence(raw, ctx, line, builder, source, offset)
		if (sequence !== null) return builder.array(sequence, line)
		return parseScalarValue(raw, ctx, line, builder, source)
	} else if (first === 123) {
		const mapping = parseFlowMapping(raw, ctx, line, builder, source, offset)
		if (mapping !== null) return mapping
		return parseScalarValue(raw, ctx, line, builder, source)
	}
	return parseQuotedOrTyped(raw, ctx, line, builder, source)
}

/** Select recovery once, outside the block reader's key loop. */
export const flowValueReader = (positions?: SourcePositions): typeof parseFlowOrScalarValue =>
	positions ? sourceValueReader(positions) : parseFlowOrScalarValue

// Structural values are still physical text; reference anchors would rescan
// every flow prefix for codepoint columns that the outline never uses.
const sourceValueReader = (positions: SourcePositions): typeof parseFlowOrScalarValue =>
	(raw, ctx, line, builder, _source, offset) =>
		positions.recover(() => parseFlowOrScalarValue(raw, ctx, line, builder, undefined, offset), builder.null(line))
