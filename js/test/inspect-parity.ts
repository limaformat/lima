// What the Core inspection promises for any input, checked against non-strict parseCore and against a reading of
// positions that shares no code with the reader. The tests of js/ run it over the conformance corpus, and those of
// compat/ over the documents of the cross-reader differential.
import assert from 'node:assert/strict'
import { inspectCore, LimaError, parseCore, type CoreInspection, type Diagnostic, type SourcePosition } from '../src/index.ts'

// The language fields of a diagnostic (§10).
const LANGUAGE_FIELDS = ['code', 'message', 'line', 'column', 'token', 'key', 'partial', 'path'] as const

/**
 * The offset of each position of the input (§1): the entry at [line - 1][column - 1] is the UTF-16 offset of that
 * character, and the last entry of a line is the offset at which the line ends.
 */
function positionOffsets(input: string): number[][] {
	const lines: number[][] = [[]]
	let offset = 0
	while (offset < input.length) {
		lines[lines.length - 1].push(offset)
		const unit = input.charCodeAt(offset)
		if (unit === 0x0a || unit === 0x0d) {
			offset += unit === 0x0d && input.charCodeAt(offset + 1) === 0x0a ? 2 : 1
			lines.push([])
		} else offset += input.codePointAt(offset)! > 0xffff ? 2 : 1
	}
	lines[lines.length - 1].push(offset)
	return lines
}

// The scalars of a returned value by their paths.
function leaves(value: unknown, path: string[] = []): [string[], unknown][] {
	if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, [...path, String(index)]))
	if (value !== null && typeof value === 'object' && !(value instanceof Date))
		return Object.entries(value).flatMap(([key, member]) => leaves(member, [...path, key]))
	return [[path, value]]
}

// The members of the mappings of a returned value by their paths.
function members(value: unknown, path: string[] = []): string[][] {
	if (Array.isArray(value)) return value.flatMap((item, index) => members(item, [...path, String(index)]))
	if (value === null || typeof value !== 'object' || value instanceof Date) return []
	return Object.entries(value).flatMap(([key, member]) => [[...path, key], ...members(member, [...path, key])])
}

// §5.3. The index of the first line after the body of a block scalar, read from the lines alone: its header is the
// line of index header, and the header's key stands at the offset k. Undefined where YAML rejects a folded body.
function bodyEnd(lines: string[], header: number, k: number, folded: boolean): number | undefined {
	// An empty line of a literal body holds spaces and tabs, and one of a folded body spaces only.
	const empty = folded ? /^ *$/ : /^[ \t]*$/
	const leadingSpaces = (line: string) => /^ */.exec(line)![0].length
	let next = header + 1
	let longestEmpty = 0
	for (; next < lines.length && empty.test(lines[next]); next++) longestEmpty = Math.max(longestEmpty, lines[next].length)
	// The first line with text fixes the indentation of the body where it has more than k leading spaces.
	const indentation = next < lines.length ? leadingSpaces(lines[next]) : 0
	if (indentation <= k) return next
	if (folded && longestEmpty > indentation) return undefined
	while (next < lines.length && (empty.test(lines[next]) || leadingSpaces(lines[next]) >= indentation)) next++
	return next
}

// §5.5. What joins the text of a line of a quoted value to the text before it, read from the source between the two
// texts: each empty line is a line break, and without one a backslash before the line break joins with nothing.
function separatorOf(gap: string): string {
	const breaks = gap.match(/\r\n|\r|\n/g)?.length ?? 0
	return breaks > 1 ? '\n'.repeat(breaks - 1) : gap.startsWith('\\') ? '' : ' '
}

const kindOf = (value: unknown, spelling: string): string[] =>
	value === null ? ['null'] : value instanceof Date ? ['instant'] : typeof value === 'boolean' ? ['bool']
		: typeof value === 'string' ? ['string'] : /^(?:[+-]?[0-9]+|0x[0-9a-fA-F]+)$/.test(spelling) ? ['int'] : ['float']

/**
 * Inspect the input, check the inspection against non-strict parseCore and its own promises, and return it. A test of
 * this check passes an inspection of its own.
 */
export function checkedInspection(input: string, inspection: CoreInspection = inspectCore(input)): CoreInspection {
	const delivered: Diagnostic[] = []
	let value: unknown
	let thrown: LimaError | undefined
	try {
		value = parseCore(input, { strict: false, onWarning: warning => { delivered.push(warning) } })
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		thrown = error
	}
	const offsets = positionOffsets(input)
	const lines = input.split(/\r\n|\r|\n/)
	const located = (position: SourcePosition) => {
		assert.equal(position.offset, offsets[position.line - 1]?.[position.column - 1], JSON.stringify(position))
	}

	// The diagnostics without what the inspection adds are those of parseCore, in order.
	const expected: object[] = [...delivered]
	if (thrown) expected.push(Object.fromEntries(LANGUAGE_FIELDS.flatMap(field =>
		thrown[field] === undefined ? [] : [[field, thrown[field]]])))
	assert.deepStrictEqual(inspection.diagnostics.map(({ severity, position, detail, hint, ...language }) => language), expected)
	assert.deepStrictEqual(inspection.diagnostics.map(diagnostic => diagnostic.severity),
		[...delivered.map(() => 'warning'), ...(thrown ? ['error'] : [])])
	for (const diagnostic of inspection.diagnostics) {
		const { line, message, detail, hint, position } = diagnostic
		// The message is the detail with its prefix and its line, and with the hint where there is one.
		assert.equal(message, `Lima: ${detail} at line ${line}${hint === undefined ? '' : `. ${hint}`}`)
		assert.equal('hint' in diagnostic, hint !== undefined)
		if (position === 'document') assert.deepStrictEqual([diagnostic.code, line, diagnostic.severity], ['RESOURCE_LIMIT', 1, 'error'])
		else {
			assert.equal(position.line, line)
			located(position)
		}
	}

	// The value is parseCore's, and without one there are no keys and no scalars.
	assert.equal('value' in inspection, !thrown)
	assert.deepStrictEqual(inspection.value, value)

	// The keys are those of the members of the value's mappings, in the order of the input.
	assert.deepStrictEqual(inspection.keys.map(key => JSON.stringify(key.path)).sort(),
		(thrown ? [] : members(value)).map(path => JSON.stringify(path)).sort())
	const keyEnds = new Map<string, number>()
	let keyEnd = 0
	for (const { path, span } of inspection.keys) {
		located(span.start)
		located(span.end)
		assert.ok(span.start.offset >= keyEnd && span.end.offset > span.start.offset, JSON.stringify(span))
		assert.equal(span.end.line, span.start.line)
		keyEnd = span.end.offset
		keyEnds.set(JSON.stringify(path), keyEnd)
		// What spells a key reads as that key in a block entry. The entry stands under a parent, where three dashes or
		// points before a space are no document marker (§3 step 4.6).
		const spelling = input.slice(span.start.offset, span.end.offset)
		const alone = parseCore(`p:\n  ${spelling}: 1`, { strict: false }) as { p: object }
		assert.deepStrictEqual(Object.keys(alone.p), [path.at(-1)], spelling)
	}
	const expectedLeaves = thrown ? [] : leaves(value)
	assert.deepStrictEqual(inspection.scalars.map(scalar => JSON.stringify(scalar.path)).sort(),
		expectedLeaves.map(([path]) => JSON.stringify(path)).sort())
	const byPath = new Map(expectedLeaves.map(([path, leaf]) => [JSON.stringify(path), leaf]))
	let end = 0
	for (const { path, kind, spelling, span, lines: quoted } of inspection.scalars) {
		located(span.start)
		located(span.end)
		// In the order of the input, none inside another.
		assert.ok(span.start.offset >= end && span.end.offset >= span.start.offset, JSON.stringify(span))
		end = span.end.offset
		assert.equal(spelling, input.slice(span.start.offset, span.end.offset))
		// The value of a member stands after its key.
		const afterKey = keyEnds.get(JSON.stringify(path))
		assert.ok(span.start.offset >= (afterKey ?? 0), JSON.stringify(path))
		const leaf = byPath.get(JSON.stringify(path))
		assert.ok(kindOf(leaf, spelling).includes(kind), `${kind} at ${JSON.stringify(path)}`)
		// A block scalar is told from the source at the start of its span, whatever the span: the text of a mapping
		// member that is a marker at the end of its line. Its key stands after the line's indentation and dash.
		const line = lines[span.start.line - 1]
		const marker = /^(\|-?|>-?)[ \t]*$/.exec(line.slice(span.start.offset - offsets[span.start.line - 1][0]))?.[1]
		const next = marker !== undefined && kind === 'string' && afterKey !== undefined
			? bodyEnd(lines, span.start.line - 1, /^ *(?:-[ \t]+)?/.exec(line)![0].length, marker[0] === '>') : undefined
		// It runs to the start of the first line after its body, or to the end of the input. Where YAML rejects a folded
		// body, the marker is the scalar.
		if (next !== undefined)
			assert.equal(spelling, input.slice(span.start.offset, offsets[next]?.[0] ?? input.length), 'the span of a block scalar')
		// A quoted value over several lines is the one scalar besides a block scalar that ends on a later line. Its lines
		// are told from the source alone: their texts stand in order between the quotes, one on each of its lines, and
		// what stands between two texts says what joins them. Joined, they are the value.
		assert.equal(quoted !== undefined, marker === undefined && span.end.line > span.start.line, 'the lines of a quoted value')
		let textEnd = span.start.offset + 1
		for (const [i, line] of (quoted ?? []).entries()) {
			located(line.span.start)
			located(line.span.end)
			assert.ok(line.span.end.offset >= line.span.start.offset && line.span.end.line === line.span.start.line, 'the text of a line')
			const gap = input.slice(textEnd, line.span.start.offset)
			assert.equal(line.separator, i === 0 ? gap : separatorOf(gap), 'the separator of a line')
			const source = input.slice(line.span.start.offset, line.span.end.offset)
			if (spelling[0] === "'") assert.equal(line.text, source.replaceAll("''", "'"), 'the text of a line')
			textEnd = line.span.end.offset
		}
		if (quoted) {
			assert.equal(textEnd, span.end.offset - 1, 'the text of the last line')
			assert.deepStrictEqual([kind, quoted.map(line => line.separator + line.text).join('')], ['string', leaf], 'the lines of a quoted value')
		}
		// What spells a typed scalar, a block scalar or a quoted value over several lines reads as its value when it
		// stands alone.
		if (kind !== 'string' && spelling !== '' || next !== undefined || quoted)
			assert.deepStrictEqual(parseCore(`x: ${spelling}`, { strict: false }).x, leaf, spelling)
	}
	return inspection
}
