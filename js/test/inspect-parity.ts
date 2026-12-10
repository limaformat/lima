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

const kindOf = (value: unknown, spelling: string): string[] =>
	value === null ? ['null'] : value instanceof Date ? ['instant'] : typeof value === 'boolean' ? ['bool']
		: typeof value === 'string' ? ['string'] : /^-?[0-9]+$/.test(spelling) ? ['int'] : ['float']

/** Inspect the input, check the inspection against non-strict parseCore and its own promises, and return it. */
export function checkedInspection(input: string): CoreInspection {
	const delivered: Diagnostic[] = []
	let value: unknown
	let thrown: LimaError | undefined
	try {
		value = parseCore(input, { strict: false, onWarning: warning => { delivered.push(warning) } })
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		thrown = error
	}
	const inspection = inspectCore(input)
	const offsets = positionOffsets(input)
	const located = (position: SourcePosition) => {
		assert.equal(position.offset, offsets[position.line - 1]?.[position.column - 1], JSON.stringify(position))
	}

	// The diagnostics without what the inspection adds are those of parseCore, in order.
	const expected: object[] = [...delivered]
	if (thrown) expected.push(Object.fromEntries(LANGUAGE_FIELDS.flatMap(field =>
		thrown[field] === undefined ? [] : [[field, thrown[field]]])))
	assert.deepStrictEqual(inspection.diagnostics.map(({ severity, position, hint, ...language }) => language), expected)
	assert.deepStrictEqual(inspection.diagnostics.map(diagnostic => diagnostic.severity),
		[...delivered.map(() => 'warning'), ...(thrown ? ['error'] : [])])
	for (const diagnostic of inspection.diagnostics) {
		const { line, message, hint, position } = diagnostic
		// The message ends with the hint, and a message without a hint ends at its line.
		assert.ok(message.endsWith(` at line ${line}${hint === undefined ? '' : `. ${hint}`}`), message)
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
		// What spells a key reads as that key when it stands alone.
		const spelling = input.slice(span.start.offset, span.end.offset)
		assert.deepStrictEqual(Object.keys(parseCore(`${spelling}: 1`, { strict: false })), [path.at(-1)], spelling)
	}
	const expectedLeaves = thrown ? [] : leaves(value)
	assert.deepStrictEqual(inspection.scalars.map(scalar => JSON.stringify(scalar.path)).sort(),
		expectedLeaves.map(([path]) => JSON.stringify(path)).sort())
	const byPath = new Map(expectedLeaves.map(([path, leaf]) => [JSON.stringify(path), leaf]))
	let end = 0
	for (const { path, kind, spelling, span } of inspection.scalars) {
		located(span.start)
		located(span.end)
		// In the order of the input, none inside another.
		assert.ok(span.start.offset >= end && span.end.offset >= span.start.offset, JSON.stringify(span))
		end = span.end.offset
		assert.equal(spelling, input.slice(span.start.offset, span.end.offset))
		// The value of a member stands after its key.
		assert.ok(span.start.offset >= (keyEnds.get(JSON.stringify(path)) ?? 0), JSON.stringify(path))
		const leaf = byPath.get(JSON.stringify(path))
		assert.ok(kindOf(leaf, spelling).includes(kind), `${kind} at ${JSON.stringify(path)}`)
		// What spells a typed scalar or a block scalar, the one scalar of more than a line, reads as its value when it
		// stands alone.
		if (kind !== 'string' && spelling !== '' || /[\r\n]/.test(spelling))
			assert.deepStrictEqual(parseCore(`x: ${spelling}`, { strict: false }).x, leaf, spelling)
	}
	return inspection
}
