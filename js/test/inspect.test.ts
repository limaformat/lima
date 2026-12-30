import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isCallError } from '../src/api.ts'
import { inspectCore, LimaError, outline, parse, parseCore, type CoreInspection, type InspectedDiagnostic, type InspectedQuotedLine,
	type LimaDiagnosticCode, type SourcePosition } from '../src/index.ts'
import { inspectForms, strictCoreError } from '../src/inspect.ts'
import { loadSuite } from '../../corpus/runner/src/lima-2/suite.ts'
import { checkedInspection } from './inspect-parity.ts'

const { cases } = loadSuite(join(import.meta.dirname, '..', '..', 'corpus'))
const inputs = cases.flatMap(c => typeof c.input === 'string' ? [{ id: c.id, input: c.input }] : [])

const placed = (diagnostic: InspectedDiagnostic) => diagnostic.position === 'document' ? 'document'
	: [diagnostic.position.line, diagnostic.position.column, diagnostic.position.offset]

// One entry for each row of the README's table of columns, by its condition, with at least one document that pins the
// place: a code, its severity, and the line, column and offset, or 'document', of each diagnostic with that code.
type Place = [line: number, column: number, offset: number] | 'document'
type Pinned = [input: string, code: LimaDiagnosticCode, severity: 'warning' | 'error', ...places: Place[]]
const columns: Record<string, Pinned[]> = {
	'Ill-formed input text': [
		['a: ok\r\nb: 😀\ud800', 'INVALID_DOCUMENT', 'error', [2, 5, 12]],
		['a\rb\n\n😀😀\udc00\ud800', 'INVALID_DOCUMENT', 'error', [4, 3, 9]],
		['\ud800', 'INVALID_DOCUMENT', 'error', [1, 1, 0]],
	],
	'Document byte limit, top-level entry limit or depth limit': [
		['a: ' + 'x'.repeat(65536), 'RESOURCE_LIMIT', 'error', 'document'],
		[Array.from({ length: 129 }, (_, i) => `k${i}: 1`).join('\n'), 'RESOURCE_LIMIT', 'error', 'document'],
		[Array.from({ length: 18 }, (_, i) => '  '.repeat(i) + 'a:').join('\n'), 'RESOURCE_LIMIT', 'error', 'document'],
	],
	'Key length': [
		[`a:\n  ${'k'.repeat(129)}: 1`, 'RESOURCE_LIMIT', 'error', [2, 3, 5]],
		[`a: {b: 1, "${'k'.repeat(129)}": 1}`, 'RESOURCE_LIMIT', 'error', [1, 11, 10]],
	],
	'String length of an inline value': [
		[`a: [x, ${'y'.repeat(16385)}]`, 'RESOURCE_LIMIT', 'error', [1, 8, 7]],
		[`a: "${'y'.repeat(16385)}"`, 'RESOURCE_LIMIT', 'error', [1, 4, 3]],
		[`a:\n  b: "${'y'.repeat(8192)}\n   ${'y'.repeat(8192)}"`, 'RESOURCE_LIMIT', 'error', [2, 6, 8]],
	],
	'Block scalar length': [
		[`a:\n  - k: |\n      ${'x'.repeat(16385)}`, 'RESOURCE_LIMIT', 'error', [2, 5, 7]],
		[`k: >-\n  ${'x'.repeat(16385)}`, 'RESOURCE_LIMIT', 'error', [1, 1, 0]],
	],
	'Duplicate key': [
		['a: 1\n"a": 2', 'DUPLICATE_KEY', 'warning', [2, 1, 5]],
		['m: {a: 1, a: 2}', 'DUPLICATE_KEY', 'warning', [1, 11, 10]],
	],
	'Tab in indentation': [['a:\n  \tb: 1', 'INVALID_INDENTATION', 'warning', [2, 3, 5]]],
	'Skipped line': [
		['a: 1\n  b', 'INVALID_INDENTATION', 'warning', [2, 3, 7]],
		['a:\n  - x\n  k: v', 'INVALID_INDENTATION', 'warning', [3, 3, 11]],
		['a:\n  b: 1\n  junk', 'INVALID_INDENTATION', 'warning', [3, 3, 12]],
		['"a: 1', 'UNRECOGNIZED_LINE', 'warning', [1, 1, 0]],
		['a: 1\n- x', 'UNRECOGNIZED_LINE', 'warning', [2, 1, 5]],
		['a:\n  b: 1\n  @c: 2', 'UNRECOGNIZED_LINE', 'warning', [3, 3, 12]],
	],
	'Item with an invalid key, with a second dash, a flow sequence or a bare `\\|`': [
		['a:\n  - @b: 1', 'UNRECOGNIZED_LINE', 'warning', [2, 3, 5]],
		['a:\n  - - x', 'INVALID_INDENTATION', 'warning', [2, 3, 5]],
		['a:\n  - [x]', 'INVALID_FLOW_SYNTAX', 'warning', [2, 3, 5]],
		['a:\n  - |', 'UNSUPPORTED_YAML', 'warning', [2, 3, 5]],
	],
	'Unclosed quote, or text after a closing quote': [
		['a: "x', 'INVALID_QUOTE', 'warning', [1, 4, 3]],
		["a: [x, 'y' z]", 'INVALID_QUOTE', 'warning', [1, 8, 7]],
	],
	'Quoted value over several lines': [
		['a: "x\n  y"', 'INVALID_QUOTE', 'warning', [1, 4, 3]],
		["𐐀:\n  -  'x\n\n    y' # c\n  - k: \"x\\\n       y\"", 'INVALID_QUOTE', 'warning', [2, 6, 9], [5, 8, 31]],
	],
	'Invalid escape': [
		['a: "x\\q"', 'INVALID_ESCAPE', 'warning', [1, 6, 5]],
		['k: "\\q😀\\z"', 'INVALID_ESCAPE', 'warning', [1, 5, 4], [1, 8, 8]],
		['"\\q": 1', 'INVALID_ESCAPE', 'warning', [1, 2, 1]],
	],
	'Unclosed or mismatched flow collection, or text after its closer': [
		['a: [x', 'INVALID_FLOW_SYNTAX', 'warning', [1, 4, 3]],
		['a: [x] y', 'INVALID_FLOW_SYNTAX', 'warning', [1, 4, 3]],
		['a: [x, {b: 1} y]', 'INVALID_FLOW_SYNTAX', 'warning', [1, 8, 7]],
	],
	'Forbidden nested flow collection': [['a: [x, [y]]', 'INVALID_FLOW_SYNTAX', 'error', [1, 8, 7]]],
	'Empty flow item': [
		['a: [x, , y]', 'INVALID_FLOW_SYNTAX', 'warning', [1, 8, 7]],
		['a: {, b: 1}', 'INVALID_FLOW_SYNTAX', 'warning', [1, 5, 4]],
	],
	'Trailing comma': [['a: [x, y,]', 'INVALID_FLOW_SYNTAX', 'warning', [1, 9, 8]]],
	'Flow mapping item without a separator or with an invalid key, or a pair in a flow sequence': [
		['a: {b: 1, c}', 'INVALID_FLOW_SYNTAX', 'warning', [1, 11, 10]],
		['a: {b: 1,  @c: 1}', 'INVALID_FLOW_SYNTAX', 'warning', [1, 12, 11]],
		['a: [x,  b: 1]', 'INVALID_FLOW_SYNTAX', 'warning', [1, 9, 8]],
	],
	'Unsupported YAML spelling of a value, number out of range, or invalid date or date-time': [
		['a: &x 1', 'UNSUPPORTED_YAML', 'warning', [1, 4, 3]],
		['a: [x, True]', 'UNSUPPORTED_YAML', 'warning', [1, 8, 7]],
		['a: {b: 1e999}', 'INVALID_NUMBER', 'warning', [1, 8, 7]],
		['a: 9007199254740993', 'INVALID_NUMBER', 'warning', [1, 4, 3]],
		['a:\n  - 2024-02-30', 'INVALID_DATE', 'warning', [2, 5, 7]],
		['a: 2024-01-01 10:00', 'INVALID_DATE', 'warning', [1, 4, 3]],
	],
	'Folded header, comment after a `\\|` header, or `\\|` in a flow collection': [
		['a:\n  - b:  >\n      x', 'UNSUPPORTED_YAML', 'warning', [2, 9, 11]],
		['a: | # c', 'UNSUPPORTED_YAML', 'warning', [1, 4, 3]],
		['a: [x, |-]', 'UNSUPPORTED_YAML', 'warning', [1, 8, 7]],
	],
	'Explicit key indicator': [
		['a:\n  ? b', 'UNSUPPORTED_YAML', 'warning', [2, 3, 5]],
		['a: [x, ? b]', 'UNSUPPORTED_YAML', 'warning', [1, 8, 7]],
	],
	'Unquoted key that requires quotes: a typed scalar or a plain key': [
		['a:\n  1.5: x', 'UNSUPPORTED_YAML', 'warning', [2, 3, 5]],
		['a: {b: 1, 0x1F: 2}', 'UNSUPPORTED_YAML', 'warning', [1, 11, 10]],
		['a:\n  b: 1\n  c d: 2', 'UNSUPPORTED_YAML', 'warning', [3, 3, 12]],
		['a:\n  - b c: 1', 'UNSUPPORTED_YAML', 'warning', [2, 5, 7]],
		['a:\n  - b: 1\n    c d: 2', 'UNSUPPORTED_YAML', 'warning', [3, 5, 16]],
		['a: {b: 1,  c d: 1}', 'UNSUPPORTED_YAML', 'warning', [1, 12, 11]],
		['a: [x,  c d: 1]', 'UNSUPPORTED_YAML', 'warning', [1, 9, 8]],
	],
	'Whitespace other than a space or tab at a boundary': [
		['a: x \u00a0', 'UNSUPPORTED_YAML', 'warning', [1, 6, 5]],
		['a: b\u3000#c', 'UNSUPPORTED_YAML', 'warning', [1, 5, 4]],
		['a \u00a0: b', 'UNSUPPORTED_YAML', 'warning', [1, 3, 2]],
		['a: [x,\u00a0y]', 'UNSUPPORTED_YAML', 'warning', [1, 7, 6]],
		['a: {b:  \u00a0c}', 'UNSUPPORTED_YAML', 'warning', [1, 9, 8]],
		['a:\n  \u00a0b: 1', 'UNSUPPORTED_YAML', 'warning', [2, 3, 5]],
		['a:\n  - \u00a0b: 1', 'UNSUPPORTED_YAML', 'warning', [2, 5, 7]],
		['a:\n  - x\n  -\u00a0y', 'UNSUPPORTED_YAML', 'warning', [3, 4, 12]],
		['a:\n  - -\u00a0y', 'UNSUPPORTED_YAML', 'warning', [2, 6, 8]],
		['\u00a0"k\u2009#h": 1', 'UNSUPPORTED_YAML', 'warning', [1, 1, 0], [1, 4, 3]],
	],
	'Tab on an empty block scalar line': [['a: |\n  x\n  \t \t\n  y', 'INVALID_INDENTATION', 'warning', [3, 3, 11]]],
	'Excess indentation on a leading empty block scalar line': [['a: |\n     \n  x', 'INVALID_INDENTATION', 'warning', [2, 3, 7]]],
}
const pinned = Object.values(columns).flat()

describe('the Core inspection reads as non-strict parseCore', () => {
	for (const { id, input } of inputs) test(id, () => { checkedInspection(input) })

	test('the corpus delivers warnings, errors with and without a place, hints, keys and scalars through the inspection', () => {
		const seen = { warning: 0, error: 0, document: 0, hint: 0, value: 0, keys: 0, scalars: 0, blockScalars: 0 }
		const codes = new Set<string>()
		for (const { input } of inputs) {
			const inspection = inspectCore(input)
			if (inspection.value) seen.value++
			seen.keys += inspection.keys.length
			seen.scalars += inspection.scalars.length
			seen.blockScalars += inspection.scalars.filter(scalar => scalar.span.end.line > scalar.span.start.line).length
			for (const diagnostic of inspection.diagnostics) {
				codes.add(diagnostic.code)
				seen[diagnostic.severity]++
				if (diagnostic.position === 'document') seen.document++
				if (diagnostic.hint !== undefined) seen.hint++
			}
		}
		for (const [kind, count] of Object.entries(seen)) assert.ok(count >= 10, `${kind}: ${count}`)
		// Every code that the Core reader produces on the corpus has a column pinned below.
		assert.deepStrictEqual([...codes].sort(), [...new Set(pinned.map(([, code]) => code))].sort())
	})

	test('it stops at the first error as parseCore does, where the editor reads on', () => {
		const input = 'a: True\nb: [x, [y]]\nc: True\n'
		const warnings: unknown[] = []
		assert.throws(() => parseCore(input, { strict: false, onWarning: warning => { warnings.push(warning.line) } }),
			{ code: 'INVALID_FLOW_SYNTAX', line: 2 })
		assert.deepStrictEqual(warnings, [1])
		// The editor's recovery reads past the forbidden collection to the warning of line 3.
		assert.deepStrictEqual(outline(input).diagnostics.map(({ code, line }) => [code, line]),
			[['UNSUPPORTED_YAML', 1], ['UNSUPPORTED_YAML', 3]])
		const inspection = checkedInspection(input)
		assert.deepStrictEqual(inspection.diagnostics.map(d => [d.severity, d.code, placed(d)]),
			[['warning', 'UNSUPPORTED_YAML', [1, 4, 3]], ['error', 'INVALID_FLOW_SYNTAX', [2, 8, 15]]])
		assert.deepStrictEqual({ ...inspection, diagnostics: [] }, { diagnostics: [], keys: [], scalars: [] })
	})

	test('a diagnostic keeps its language fields beside what the inspection adds', () => {
		assert.deepStrictEqual(inspectCore('a: 1\n"a": True\nb: [[]]').diagnostics, [
			{ code: 'DUPLICATE_KEY', line: 2, key: 'a', message: 'Lima: duplicate key: "a" at line 2',
				severity: 'warning', position: { line: 2, column: 1, offset: 5 }, detail: 'duplicate key: "a"' },
			{ code: 'UNSUPPORTED_YAML', line: 2,
				message: 'Lima: unsupported YAML scalar: "True" at line 2. Quote the value or use Lima\'s spelling',
				severity: 'warning', position: { line: 2, column: 6, offset: 10 }, detail: 'unsupported YAML scalar: "True"',
				hint: "Quote the value or use Lima's spelling" },
			{ code: 'INVALID_FLOW_SYNTAX', line: 3, message: 'Lima: forbidden nested collection: "[]" at line 3',
				severity: 'error', position: { line: 3, column: 5, offset: 19 }, detail: 'forbidden nested collection: "[]"' },
		])
	})

	// One document for each place where the reader makes a diagnostic: a recovery, a refusal, a limit at a place, each
	// limit of the whole document, and ill-formed text. The detail is the message without `Lima: `, the line and the hint.
	test('the detail of a diagnostic is what its message says of the condition', () => {
		const deep = Array.from({ length: 18 }, (_, i) => '  '.repeat(i) + 'a:').join('\n')
		for (const [input, detail, rest] of [
			['a: True', 'unsupported YAML scalar: "True"', " at line 1. Quote the value or use Lima's spelling"],
			['a: 1\nb: at line 2. Quoted\nb: 2', 'duplicate key: "b"', ' at line 3'],
			['a: 1\nb: [[]]', 'forbidden nested collection: "[]"', ' at line 2'],
			[`a:\n  ${'k'.repeat(129)}: 1`, `key length exceeds 128: "${'k'.repeat(120)}…"`, ' at line 2'],
			['a: ' + 'x'.repeat(65536), 'document bytes exceeds 65536', ' at line 1'],
			[Array.from({ length: 129 }, (_, i) => `k${i}: 1`).join('\n'), 'top-level entries exceeds 128', ' at line 1'],
			[deep, 'container depth exceeds 16', ' at line 1'],
			['a: 1\nb: \ud800', 'invalid Unicode scalar value: "\\ud800"', ' at line 2'],
		]) {
			const diagnostic = checkedInspection(input).diagnostics.at(-1)
			assert.deepStrictEqual([diagnostic?.detail, diagnostic?.message], [detail, `Lima: ${detail}${rest}`])
		}
	})

	test('the example of the README', () => {
		const { value, diagnostics, keys, scalars } = inspectCore('version: 1.10\ndraft: True')
		assert.deepStrictEqual(value, { __proto__: null, version: 1.1, draft: true })
		const { code, severity, position, detail, hint } = diagnostics[0]
		assert.deepStrictEqual({ code, severity, position, detail, hint }, { code: 'UNSUPPORTED_YAML', severity: 'warning',
			position: { line: 2, column: 8, offset: 21 }, detail: 'unsupported YAML scalar: "True"',
			hint: "Quote the value or use Lima's spelling" })
		assert.deepStrictEqual(keys[1], { path: ['draft'],
			span: { start: { line: 2, column: 1, offset: 14 }, end: { line: 2, column: 6, offset: 19 } } })
		assert.deepStrictEqual([scalars[0].path, scalars[0].kind, scalars[0].spelling], [['version'], 'float', '1.10'])
	})

	test('the depth limit considers only containers left after duplicate recovery', () => {
		const deep = Array.from({ length: 18 }, (_, i) => '  '.repeat(i) + 'a:').join('\n')
		const { value, diagnostics } = checkedInspection(`${deep}\na: shallow`)
		assert.deepStrictEqual(value, { __proto__: null, a: 'shallow' })
		assert.deepStrictEqual(diagnostics.map(diagnostic => [diagnostic.code, placed(diagnostic)]), [
			['DUPLICATE_KEY', [19, 1, deep.length + 1]],
		])
	})

	test('the depth limit counts a mapping inside a sequence', () => {
		const nesting = Array.from({ length: 16 }, (_, i) => '  '.repeat(i) + 'a:').join('\n')
		const { diagnostics } = checkedInspection(`${nesting}\n${'  '.repeat(16)}- a: 1`)
		assert.deepStrictEqual(diagnostics.map(diagnostic => [diagnostic.code, placed(diagnostic)]), [
			['RESOURCE_LIMIT', 'document'],
		])
	})

	test('Core keeps a malformed reference opener literal in a document with many mappings', () => {
		const mappings = Array.from({ length: 17 }, (_, i) => `m${i}: {a: b}`)
		const input = [...mappings, 'value: ${unfinished'].join('\n')
		const { value, diagnostics } = checkedInspection(input)
		assert.equal(value?.value, '${unfinished')
		assert.deepStrictEqual(diagnostics, [])
	})

	test('an input that is not a string is a call error', () => {
		for (const input of [undefined, null, 1, {}, ['a: 1']])
			assert.throws(() => inspectCore(input as string), error => isCallError(error) && !(error instanceof LimaError))
	})

	test('a value has a null prototype and can be typed by the caller', () => {
		const { value } = inspectCore<{ a: { b: number } }>('a: {b: 1}')
		assert.equal(value?.a.b, 1)
		assert.deepStrictEqual([Object.getPrototypeOf(value), Object.getPrototypeOf(value?.a)], [null, null])
	})
})

describe('the error of strict parseCore with its place', () => {
	const thrown = (input: string) => {
		try {
			parseCore(input)
		} catch (error) {
			if (!(error instanceof LimaError)) throw error
			return { code: error.code, line: error.line, message: error.message }
		}
	}

	test('it is the error that strict parseCore throws, and there is one where the inspection has a diagnostic', () => {
		let errors = 0
		for (const { id, input } of inputs) {
			const stopped = strictCoreError(input)
			assert.deepStrictEqual(stopped && { code: stopped.code, line: stopped.line, message: stopped.message }, thrown(input), id)
			assert.equal(stopped !== undefined, inspectCore(input).diagnostics.length > 0, id)
			if (stopped) errors++
		}
		assert.ok(errors >= 500, `${errors} errors`)
	})

	test('a recovery that strict mode refuses stands where the inspection has it, with the fields of an error', () => {
		// The hint is in the message of an error, as it is for one that both modes have.
		const { hint, ...pair } = inspectCore('a: 1\nx: [b: 2]').diagnostics[0]
		assert.deepStrictEqual(strictCoreError('a: 1\nx: [b: 2]'), { ...pair, severity: 'error', form: 'pair' })
		assert.ok(pair.message.endsWith(`. ${hint}`))
		assert.deepStrictEqual(placed(pair), [2, 5, 9])
		for (const [input, code, place] of [
			['long name: 1', 'UNSUPPORTED_YAML', [1, 1, 0]], ['x: ["\ud83d\ude00", True]', 'UNSUPPORTED_YAML', [1, 10, 10]],
			['a: 1\na: 2', 'DUPLICATE_KEY', [2, 1, 5]],
			['a: ' + 'x'.repeat(65536), 'RESOURCE_LIMIT', 'document'], ['a: [[]]', 'INVALID_FLOW_SYNTAX', [1, 5, 4]],
			['a: \ud800', 'INVALID_DOCUMENT', [1, 4, 3]],
		] as const) {
			const stopped = strictCoreError(input)!
			assert.deepStrictEqual([stopped.code, placed(stopped), stopped.severity], [code, place, 'error'], input)
			assert.deepStrictEqual(placed(inspectCore(input).diagnostics[0]), place, input)
		}
		// The key that strict mode names on its error for a duplicate is no part of it.
		assert.deepStrictEqual(Object.keys(strictCoreError('a: 1\na: 2')!), ['code', 'line', 'message', 'severity', 'position', 'detail', 'form'])
		assert.equal(strictCoreError('a: 1\nb: [x, {c: "]"}]'), undefined)
	})

	test('an error that only strict mode has stands at its own place', () => {
		// Strict mode reads no quote over several lines, and none as the value of a pair: the bracket in it closes
		// the collection, or does not match it. Where the scan ends at such a closer for both modes, recovery has the
		// warning at the start of the collection, and so has strict mode its error where the scan ends at no closer:
		// at the end of the line, or at a comment.
		for (const [input, strict, place, recovery, recovered] of [
			['k: "a\n  b"', 'unclosed quoted value: "\\"a"', [1, 4, 3], 'quoted value over several lines: "\\"a"', [1, 4, 3]],
			['x: [a: "]"]', 'text after closing flow collection: "[a: \\"]\\"]"', [1, 9, 8], 'implicit mapping in flow sequence', [1, 5, 4]],
			['x: [a] b', 'text after closing flow collection: "[a] b"', [1, 6, 5], 'text after closing flow collection: "[a] b"', [1, 4, 3]],
			['x: [a: "["]', 'unclosed or mismatched flow collection: "[a: \\"[\\"]"', [1, 4, 3], 'implicit mapping in flow sequence', [1, 5, 4]],
			['x: [a: "}"]', 'unclosed or mismatched flow collection: "[a: \\"}\\"]"', [1, 9, 8], 'implicit mapping in flow sequence', [1, 5, 4]],
			['x: [a, [b}', 'unclosed or mismatched flow collection: "[a, [b}"', [1, 10, 9], 'unclosed or mismatched flow collection: "[a, [b}"', [1, 4, 3]],
			['x: {a: 1]', 'unclosed or mismatched flow collection: "{a: 1]"', [1, 9, 8], 'unclosed or mismatched flow collection: "{a: 1]"', [1, 4, 3]],
			['tags: [a, #x]', 'unclosed or mismatched flow collection: "[a,"', [1, 7, 6], 'unclosed or mismatched flow collection: "[a,"', [1, 7, 6]],
			['k: "a\u00a0\n  b"', 'U+00A0 in structural whitespace', [1, 6, 5], 'quoted value over several lines: "\\"a"', [1, 4, 3]],
		] as const) {
			const stopped = strictCoreError(input)!
			assert.deepStrictEqual([stopped.detail, placed(stopped)], [strict, place], input)
			const [first] = inspectCore(input).diagnostics
			assert.deepStrictEqual([first.detail, placed(first), first.severity], [recovery, recovered, 'warning'], input)
		}
	})

	test('an input that is not a string is a call error', () => {
		assert.throws(() => strictCoreError(1 as unknown as string), error => isCallError(error) && !(error instanceof LimaError))
		assert.throws(() => inspectForms(1 as unknown as string), error => isCallError(error) && !(error instanceof LimaError))
	})
})

describe('the form that the reader names with a diagnostic', () => {
	const formed = (diagnostic: ReturnType<typeof inspectForms>['diagnostics'][number] | undefined) =>
		diagnostic && [diagnostic.form, placed(diagnostic)]

	test('a form that a tool repairs has its name where the reader recovers it, in either mode at one start', () => {
		for (const [input, form, place] of [
			['x: [a: 1]', 'pair', [1, 5, 4]], ['f: >-\n  a\n  b', 'folded', [1, 4, 3]],
			['d: 2024-01-01 10:00:00 +0100', 'date', [1, 4, 3]], ['x: [a, True]', 'scalar', [1, 8, 7]],
			['x: {a b: 1}', 'key', [1, 5, 4]], ['long name: x', 'key', [1, 1, 0]], ['k:\n  - long name: x', 'item key', [2, 5, 7]],
			['k: "one\n  two"', 'quoted', [1, 4, 3]], ["k:\n  - 'one\n\n    two'", 'quoted', [2, 5, 7]],
		] as const) {
			assert.deepStrictEqual(inspectForms(input).diagnostics.map(formed), [[form, place]], input)
			assert.deepStrictEqual(formed(strictCoreError(input)), [form, place], input)
		}
		// Each occurrence has its own: the pair, its key and its value, and the second pair of the sequence.
		assert.deepStrictEqual(inspectForms('x: [a b: True, c: 1]').diagnostics.map(formed),
			[['pair', [1, 5, 4]], ['key', [1, 5, 4]], ['scalar', [1, 10, 9]], ['pair', [1, 16, 15]]])
	})

	test('strict mode names the quote that its line leaves open, at its opening delimiter', () => {
		// Recovery reads on: the quote is one over several lines where it closes below, and has that name only then.
		for (const [input, place] of [['k: "one', [1, 4, 3]], ["k:\n  - 'one", [2, 5, 7]]] as const) {
			assert.deepStrictEqual(formed(strictCoreError(input)), ['quoted', place], input)
			assert.deepStrictEqual(inspectForms(input).diagnostics.map(formed), [[undefined, place]], input)
		}
	})

	test('a diagnostic that tells where a reading stopped, and not what it stopped in, has no form', () => {
		// A closer that does not match, text after a closing bracket or after a closing quote, and whitespace that
		// strict mode refuses: at the end of the line of a quote, and in the quotes of a pair before a hash or a
		// comma, where it scans padding. Each stands in or after a form, and none is one.
		for (const [input, place] of [
			['x: [a: "}"]', [1, 9, 8]], ['x: [a: "\\}"]', [1, 10, 9]], ['x: [a: "]"]', [1, 9, 8]], ['x: [a] b', [1, 6, 5]],
			['k: "a" b', [1, 4, 3]], ['k: "one\u00a0\n  two"', [1, 8, 7]],
			['x: [a: "\u00a0#"]', [1, 9, 8]], ['x: [a: "\u00a0,1"]', [1, 9, 8]],
		] as const) assert.deepStrictEqual(formed(strictCoreError(input)), [undefined, place], input)
		// Recovery has the form of each of them at its start.
		assert.deepStrictEqual(inspectForms('x: [a: "\\}"]').diagnostics.map(formed), [['pair', [1, 5, 4]], [undefined, [1, 9, 8]]])
		assert.deepStrictEqual(inspectForms('k: "one\u00a0\n  two"').diagnostics.map(formed), [['quoted', [1, 4, 3]]])
		for (const input of ['x: [a: "\u00a0#"]', 'x: [a: "\u00a0,1"]'])
			assert.deepStrictEqual(inspectForms(input).diagnostics.map(formed), [['pair', [1, 5, 4]]], input)
		// What no tool repairs has no form in either mode. The last is a date that the calendar does not have, which
		// is no timestamp outside Lima's forms.
		for (const input of ['x: [a] b', 'k: "a" b', 'a: 1\na: 2', 'x: [[a: 1]]', 'k: >+\n  a', '\ta: 1', 'a: ' + 'x'.repeat(65536),
			'01: x', 'x: {True: 1}', 'k:\n  - ~: x', 'd: 2025-02-31']) {
			const { diagnostics } = inspectForms(input)
			assert.deepStrictEqual([diagnostics.length > 0, diagnostics.filter(diagnostic => diagnostic.form)], [true, []], input)
			assert.equal(strictCoreError(input)!.form, undefined, input)
		}
		// A form of strict mode can be none of recovery: it reads no pair in a collection that does not close.
		assert.deepStrictEqual(formed(strictCoreError('x: [a: "one]')), ['pair', [1, 5, 4]])
		assert.deepStrictEqual(inspectForms('x: [a: "one]').diagnostics.map(formed), [[undefined, [1, 4, 3]]])
	})

	test('the public inspection is the same reading without the forms', () => {
		let forms = 0
		for (const { id, input } of inputs) {
			const { diagnostics, ...reading } = inspectForms(input)
			assert.deepStrictEqual(inspectCore(input), { ...reading, diagnostics: diagnostics.map(({ form, ...diagnostic }) => diagnostic) }, id)
			for (const diagnostic of inspectCore(input).diagnostics) assert.ok(!Object.hasOwn(diagnostic, 'form'), id)
			for (const diagnostic of diagnostics) assert.ok(Object.hasOwn(diagnostic, 'form'), id)
			forms += diagnostics.filter(diagnostic => diagnostic.form).length
		}
		assert.ok(forms >= 100, `${forms} forms`)
	})
})

describe('a reading takes nothing from Object.prototype', () => {
	// A document that is read with warnings, one that ends in an error with a place, ill-formed text, a duplicate key,
	// whose warning has a key and no hint, a YAML spelling, whose warning has a hint and no key, and a document over
	// the byte limit, whose error has no place.
	const read = 'a: True # note\nb: |\n  text\nc: {d: 1, e: "\\q"}\n"a": [x, y]\n'
	const inputs = [read, read + 'f: [[]]', 'a: \ud800', 'a: 1\na: 2', 'a: True', 'x'.repeat(65537)]
	const collected = (reader: typeof parseCore) => (input: string) => {
		const warnings: unknown[] = []
		return [reader(input, { strict: false, onWarning: warning => { warnings.push(warning) } }), warnings]
	}
	const readings: Record<string, (input: string) => unknown> = {
		parseCore: collected(parseCore),
		'parseCore without a callback': input => parseCore(input, { strict: false }),
		'strict parseCore': input => parseCore(input),
		parse: collected(parse),
		outline,
		inspectCore,
		inspectForms,
		strictCoreError,
	}
	// What a reading returns, or the error of the language that it throws.
	function outcome(reading: (input: string) => unknown, input: string) {
		try { return reading(input) } catch (error) {
			if (!(error instanceof LimaError)) throw error
			return { ...error, message: error.message }
		}
	}
	// A listener that a context lacked, which throws when it is read, and so does a form: every record of a diagnostic
	// has its own, also one without a place. A hint and a key that the record of a warning lacked are values, as an
	// assignment to Object.prototype leaves them, which would show in the message and as a field: the outline looks
	// for the key of a diagnostic that has none. A key that cannot be written is one too: an error with a key of its
	// own still gets it.
	const refusing = (name: string): PropertyDescriptor => ({ get() { throw new Error(`${name} was read from Object.prototype`) } })
	const inherited: [string, string, PropertyDescriptor][] = [
		['onWarning', 'onWarning', refusing('onWarning')], ['editor', 'editor', refusing('editor')],
		['inspection', 'inspection', refusing('inspection')], ['hint', 'hint', { value: 'An inherited hint', writable: true }],
		['key', 'key', { value: 'inherited', writable: true }],
		['read-only key', 'key', { value: 'inherited', writable: false }], ['form', 'form', refusing('form')],
	]
	for (const [label, property, descriptor] of inherited) {
		for (const [name, reading] of Object.entries(readings)) {
			test(`${name} with an inherited ${label}`, () => {
				const expected = inputs.map(input => outcome(reading, input))
				let outcomes
				Object.defineProperty(Object.prototype, property, { ...descriptor, configurable: true })
				try { outcomes = inputs.map(input => outcome(reading, input)) }
				finally { Reflect.deleteProperty(Object.prototype, property) }
				assert.deepStrictEqual(outcomes, expected)
			})
		}
	}
})

describe('the column of a diagnostic', () => {
	for (const [condition, rows] of Object.entries(columns)) {
		for (const [input, code, severity, ...places] of rows) {
			test(`${condition}: ${JSON.stringify(input.length > 60 ? input.slice(0, 60) + '…' : input)}`, () => {
				const found = checkedInspection(input).diagnostics.filter(d => d.code === code)
				assert.deepStrictEqual(found.map(d => [d.severity, placed(d)]), places.map(place => [severity, place]))
			})
		}
	}

	test('every Core code has a pinned column', () => {
		const core: LimaDiagnosticCode[] = ['DUPLICATE_KEY', 'INVALID_DATE', 'INVALID_DOCUMENT', 'INVALID_ESCAPE', 'INVALID_FLOW_SYNTAX',
			'INVALID_INDENTATION', 'INVALID_NUMBER', 'INVALID_QUOTE', 'RESOURCE_LIMIT', 'UNRECOGNIZED_LINE', 'UNSUPPORTED_YAML']
		assert.deepStrictEqual([...new Set(pinned.map(([, code]) => code))].sort(), core)
	})

	test('the README has one row for each condition pinned here, with its codes', () => {
		const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8')
		const table = /^\| Condition \| Code \| The column points at \|\n\|(?: --- \|){3}\n((?:\|.*\n)+)/m.exec(readme)
		assert.ok(table, 'the table of columns')
		const rows = table[1].trimEnd().split('\n').map(row => row.split(/(?<!\\)\|/).map(cell => cell.trim()))
		assert.deepStrictEqual(rows.map(([, condition, codes]) => [condition, codes]),
			Object.entries(columns).map(([condition, examples]) =>
				[condition, [...new Set(examples.map(([, code]) => code))].sort().map(code => '`' + code + '`').join(', ')]))
	})

	test('counts code points: a supplementary character and a tab are one column each', () => {
		const input = 'k: [😀😀,\t1e999, "\\q"]\r\n𐐀:\t[😀, [y]]'
		const { diagnostics } = checkedInspection(input)
		assert.deepStrictEqual(diagnostics.map(d => [d.code, placed(d)]), [
			['INVALID_NUMBER', [1, 9, 10]],
			['INVALID_ESCAPE', [1, 17, 18]],
			['INVALID_FLOW_SYNTAX', [2, 8, 33]],
		])
		assert.equal(input.slice(33, 36), '[y]')
		assert.deepStrictEqual(checkedInspection('𐐀: [😀😀,\t1.50]').scalars.map(s => [s.spelling, s.span]), [
			['😀😀', { start: { line: 1, column: 5, offset: 5 }, end: { line: 1, column: 7, offset: 9 } }],
			['1.50', { start: { line: 1, column: 9, offset: 11 }, end: { line: 1, column: 13, offset: 15 } }],
		])
	})

	test('diagnostics that the reader delivers against the order of a line each have their own column', () => {
		// A key's escape is reported before the key is found to be a duplicate, and whitespace at the end of a value
		// before the value is read.
		const { diagnostics } = checkedInspection('𐐀: {a: 1, "a\\q": 2, "a\\q": 3}\n𐐁: "\\q"\u00a0')
		assert.deepStrictEqual(diagnostics.map(d => [d.code, placed(d)]), [
			['INVALID_ESCAPE', [1, 13, 13]], ['INVALID_ESCAPE', [1, 23, 23]], ['DUPLICATE_KEY', [1, 21, 21]],
			['UNSUPPORTED_YAML', [2, 8, 39]], ['INVALID_QUOTE', [2, 4, 35]],
		])
	})
})

describe('the hint of a diagnostic', () => {
	const blockScalar = 'Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line string'
	const multiline = 'Use a mapping key with | or |- for multiline text'
	const padding = 'Use a space or tab for padding, or quote the text'
	// One document for each place where the reader writes a hint, and for each hint of a key.
	const hints: [input: string, code: LimaDiagnosticCode, hint: string][] = [
		['a: x\u00a0', 'UNSUPPORTED_YAML', padding],
		['a: "\\0"', 'INVALID_ESCAPE', 'Write \\u0000 for U+0000'],
		['a: "\\ud83d"', 'INVALID_ESCAPE', 'Write the scalar literally or with one eight-digit \\U escape'],
		['? a', 'UNSUPPORTED_YAML', 'Use an ordinary mapping entry, or quote the text'],
		['1.5: x', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling'],
		['a: |+', 'UNSUPPORTED_YAML', blockScalar],
		['a: *x', 'UNSUPPORTED_YAML', 'Quote the value to keep its text'],
		['a: 9007199254740993', 'INVALID_NUMBER', 'Quote the value to keep its text'],
		['a: 2024-01-01 10:00', 'INVALID_DATE', 'Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value'],
		['a: 2024-02-30 10:00:00 +0100', 'INVALID_DATE', 'A component of the date, time or offset is out of range. Correct it, or quote the value'],
		['a: 2024-01-01 10:00:00 +0100', 'INVALID_DATE', "Lima's spelling is 2024-01-01T10:00:00+01:00"],
		['a: 2024-01-01T10:00:00.5Z', 'INVALID_DATE', "Lima's spelling is 2024-01-01T10:00:00Z, in whole seconds: the fraction is dropped"],
		['a: True', 'UNSUPPORTED_YAML', "Quote the value or use Lima's spelling"],
		['a: |\n  x\n\t\n  y', 'INVALID_INDENTATION', 'Use only spaces on empty lines'],
		['a: |\n     \n  x', 'INVALID_INDENTATION', 'Use an empty line or align it with the first text line'],
		['a: >\n  x', 'UNSUPPORTED_YAML', blockScalar],
		['a:\n  \tb: 1', 'INVALID_INDENTATION', 'Indent with spaces'],
		['a: | # c', 'UNSUPPORTED_YAML', blockScalar],
		['a:\n  - |', 'UNSUPPORTED_YAML', 'Put multiline text under a mapping key with | or |-, or quote a one-line string'],
		['a: "x', 'INVALID_QUOTE', `Close quoted values on the same line. ${multiline}`],
		['a: "x\n  y"', 'INVALID_QUOTE', 'Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes'],
		['a: [|]', 'UNSUPPORTED_YAML', blockScalar],
		['a: [x', 'INVALID_FLOW_SYNTAX', 'Close the collection on the same line. For multiple lines, use dash items or indented mapping entries'],
		['a: [x] y', 'INVALID_FLOW_SYNTAX', 'Quote the entire value to keep the trailing text'],
		['a: [b: 1]', 'INVALID_FLOW_SYNTAX', 'Quote the item or write {key: value}'],
		// The hints of a key, at each place that asks for one: a skipped line of either kind, an item and a flow member.
		['\u00a0junk', 'UNRECOGNIZED_LINE', 'U+00A0 before key. Use spaces for indentation'],
		['%YAML 1.2', 'UNRECOGNIZED_LINE', 'Remove the YAML directive and strip surrounding front matter delimiters'],
		['---', 'UNRECOGNIZED_LINE', 'YAML document marker. Strip surrounding front matter delimiters'],
		['key：value', 'UNRECOGNIZED_LINE', 'Use U+003A followed by a space, tab or line end'],
		['<<: x', 'UNRECOGNIZED_LINE', 'YAML merge keys are unsupported'],
		['1_0.5: 1', 'UNRECOGNIZED_LINE', 'Write "1_0:" with "5:" indented below it'],
		['@a b: 1', 'UNRECOGNIZED_LINE', 'Quote a key containing whitespace'],
		['2 cups: 1', 'UNRECOGNIZED_LINE', 'Quote a key containing whitespace'],
		['+1_000: x', 'UNRECOGNIZED_LINE', 'Quote a key containing "+"'],
		['a🌱\u0001in: x', 'UNRECOGNIZED_LINE', 'Quote a key containing "🌱"'],
		['a: 1\n  ...', 'INVALID_INDENTATION', 'YAML document marker. Strip surrounding front matter delimiters'],
		['a: 1\n  b', 'INVALID_INDENTATION', multiline],
		['a:\n  - @b c: 1', 'UNRECOGNIZED_LINE', 'Quote a key containing whitespace'],
		['a: {@b c: 1}', 'INVALID_FLOW_SYNTAX', 'Quote a key containing whitespace'],
		// The hints of a key that requires quotes: a typed scalar, and a plain key in a mapping and first in an item.
		['01: x', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling'],
		['a b: 1', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling'],
		['a: {b c: 1}', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling'],
		['a.b: 1', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling, or write "a:" with "b:" indented below it'],
		['a.01: 1', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling'],
		['-a1: 1', 'UNSUPPORTED_YAML', 'Quote the key to keep its spelling'],
		['a:\n  - b c: 1', 'UNSUPPORTED_YAML', 'Quote the key for a mapping, or quote the whole item for a string'],
	]
	for (const [input, code, hint] of hints) {
		test(`${code} ${JSON.stringify(input)}`, () => {
			const [diagnostic, ...others] = checkedInspection(input).diagnostics
			assert.deepStrictEqual([diagnostic.code, diagnostic.hint, others], [code, hint, []])
			assert.ok(diagnostic.message.endsWith(`. ${hint}`), diagnostic.message)
		})
	}

	test('a diagnostic without a hint has no such field', () => {
		for (const input of ['a: 1\na: 2', 'a: 1e999', 'a: 2024-02-30', 'junk', 'a: [x, , y]', 'a: [[]]', 'a: "\\q"', 'x: {: 1}']) {
			const [diagnostic] = checkedInspection(input).diagnostics
			assert.equal('hint' in diagnostic, false, input)
		}
	})
})

describe('the keys of an inspection', () => {
	const keys = (input: string) => checkedInspection(input).keys.map(({ path, span }) =>
		[path.join('.'), input.slice(span.start.offset, span.end.offset), span.start.line, span.start.column, span.end.column])

	test('each mapping member of the value has its key as written, in the order of the input', () => {
		const input = [
			'title: x',
			'"quoted key": 1',
			'list: []',
			'map: {}',
			'nested:',
			'  inner: {a: 1, "b c": x, \'d\': }',
			'  𐐀𐐁: 😀',
			'  rows: [{p: 1}, {}]',
			'  items:',
			'    - name: n',
			'      size: 2',
			'    - other:',
			'empty:',
		].join('\n')
		assert.deepStrictEqual(keys(input), [
			['title', 'title', 1, 1, 6],
			['quoted key', '"quoted key"', 2, 1, 13],
			['list', 'list', 3, 1, 5],
			['map', 'map', 4, 1, 4],
			['nested', 'nested', 5, 1, 7],
			['nested.inner', 'inner', 6, 3, 8],
			['nested.inner.a', 'a', 6, 11, 12],
			['nested.inner.b c', '"b c"', 6, 17, 22],
			['nested.inner.d', "'d'", 6, 27, 30],
			['nested.𐐀𐐁', '𐐀𐐁', 7, 3, 5],
			['nested.rows', 'rows', 8, 3, 7],
			['nested.rows.0.p', 'p', 8, 11, 12],
			['nested.items', 'items', 9, 3, 8],
			['nested.items.0.name', 'name', 10, 7, 11],
			['nested.items.0.size', 'size', 11, 7, 11],
			['nested.items.1.other', 'other', 12, 7, 12],
			['empty', 'empty', 13, 1, 6],
		])
		assert.deepStrictEqual(inspectCore(input).keys[1], { path: ['quoted key'],
			span: { start: { line: 2, column: 1, offset: 9 }, end: { line: 2, column: 13, offset: 21 } } })
	})

	test('the later of two duplicates is the key of the member, and what its value replaced has no keys', () => {
		assert.deepStrictEqual(keys('a:\n  b: 1\nk: 2\n"a": {c: 1, c: 2}'),
			[['k', 'k', 3, 1, 2], ['a', '"a"', 4, 1, 4], ['a.c', 'c', 4, 13, 14]])
	})

	test('only what the value holds has a key', () => {
		// A skipped line, a member with an invalid key, a flow mapping kept as text and an item kept as text have none.
		// A pair in a flow sequence is a mapping of one member.
		assert.deepStrictEqual(keys('a:\n  @x: 1\n  b: {c: 1, @d: 2}\nf: {g: 1, h}\ni: [j: 1, k: [l]]\n2: two\n1: one'), [
			['a', 'a', 1, 1, 2], ['a.b', 'b', 3, 3, 4], ['a.b.c', 'c', 3, 7, 8], ['f', 'f', 4, 1, 2], ['i', 'i', 5, 1, 2],
			['i.0.j', 'j', 5, 5, 6], ['2', '2', 6, 1, 2], ['1', '1', 7, 1, 2],
		])
		// A plain key is the key of its spelling, with the span of that spelling: in a block entry, first and later in
		// an object item, in a flow mapping and in a pair.
		assert.deepStrictEqual(keys('x y: 1\nl:\n  - long name: 1\n    a.b: 2\nm: {d e: 2, /f: 3}\np: [g h: 1]'), [
			['x y', 'x y', 1, 1, 4], ['l', 'l', 2, 1, 2], ['l.0.long name', 'long name', 3, 5, 14], ['l.0.a.b', 'a.b', 4, 5, 8],
			['m', 'm', 5, 1, 2], ['m.d e', 'd e', 5, 5, 8], ['m./f', '/f', 5, 13, 15], ['p', 'p', 6, 1, 2], ['p.0.g h', 'g h', 6, 5, 8],
		])
	})
})

describe('the parity check', () => {
	test('refuses a block scalar whose span is not its marker with its whole body', () => {
		// The inspection of the input with the span of its first scalar ending elsewhere.
		function respanned(input: string, end: SourcePosition): CoreInspection {
			const inspection = inspectCore(input)
			const [{ span: { start }, ...scalar }, ...others] = inspection.scalars
			return { ...inspection, scalars: [{ ...scalar, spelling: input.slice(start.offset, end.offset), span: { start, end } }, ...others] }
		}
		// A span cut back to its marker, and two spans without a body line that gives the value no text.
		const spans: [input: string, end: SourcePosition][] = [
			['a: >\n  x', { line: 1, column: 5, offset: 4 }],
			['a: |\r\n  ^^\r\nb: 1', { line: 1, column: 5, offset: 4 }],
			['a: |\n  x\n  ^^\nb: 1', { line: 3, column: 1, offset: 9 }],
		]
		for (const [input, end] of spans) {
			checkedInspection(input)
			assert.throws(() => checkedInspection(input, respanned(input, end)), { message: /^the span of a block scalar/ }, input)
		}
	})
})

describe('the parity check of a quoted value over several lines', () => {
	const input = 'a: "one \\\n  two\n\n  \\u00e9" # c\nb: \'it\'\'s\n   here\''
	// The inspection of the input with the lines of its first scalar changed.
	function relined(change: (lines: InspectedQuotedLine[]) => InspectedQuotedLine[] | undefined): CoreInspection {
		const inspection = inspectCore(input)
		const [{ lines, ...scalar }, ...others] = inspection.scalars
		const changed = change([...lines!])
		return { ...inspection, scalars: [changed ? { ...scalar, lines: changed } : scalar, ...others] }
	}

	test('accepts the lines that the reader gives', () => {
		assert.deepStrictEqual(checkedInspection(input).value, { __proto__: null, a: 'one two\né', b: "it's here" })
	})

	const refusals: [name: string, message: RegExp, change: Parameters<typeof relined>[0]][] = [
		['a value without its lines', /^the lines of a quoted value/, () => undefined],
		['a missing line', /^the separator of a line/, lines => [lines[0], lines[2]]],
		['a separator that the source does not give', /^the separator of a line/, lines => [lines[0], { ...lines[1], separator: ' ' }, lines[2]]],
		['a text that ends before the padding that an escaped line break keeps', /^the separator of a line/, ([first, ...rest]) =>
			[{ ...first, span: { start: first.span.start, end: { line: 1, column: 8, offset: 7 } } }, ...rest]],
		['a text that does not end at the closing quote', /^the text of the last line/, lines =>
			[lines[0], lines[1], { ...lines[2], span: { start: lines[2].span.start, end: lines[2].span.start } }]],
		['a text that is not the value of its line', /^the lines of a quoted value/, lines => [lines[0], lines[1], { ...lines[2], text: '\\u00e9' }]],
	]
	for (const [name, message, change] of refusals)
		test(`refuses ${name}`, () => { assert.throws(() => checkedInspection(input, relined(change)), { message }) })

	test('refuses lines for a scalar that stands on one line, and a text in single quotes that is not its source', () => {
		const inspection = inspectCore(input)
		const [first, second] = inspection.scalars
		assert.throws(() => checkedInspection('k: "x"', { ...inspectCore('k: "x"'), scalars: [{ ...inspectCore('k: "x"').scalars[0], lines: [] }] }),
			{ message: /^the lines of a quoted value/ })
		const [opening, last] = second.lines!
		assert.throws(() => checkedInspection(input, { ...inspection, scalars: [first, { ...second, lines: [{ ...opening, text: "it''s" }, last] }] }),
			{ message: /^the text of a line/ })
	})
})

describe('the scalars of an inspection', () => {
	const span = (line: number, column: number, offset: number, length: number) =>
		({ start: { line, column, offset }, end: { line, column: column + length, offset: offset + length } })

	test('each scalar has its path, kind, spelling and span', () => {
		const input = [
			'version: 1.10',
			'sizes: [2.50, "two", ~]',
			'ratio: {wide: 1.0e1, "tall": \'it\'\'s\'}',
			'steps:',
			'  - 0.5',
			'  - name: first # the first',
			'    note: |',
			'      one',
			'      ^^two',
			'',
			'count: 3',
			'due: 2026-12-07',
			'none: null',
			'empty:',
			'draft: true',
			'',
		].join('\n')
		const { value, scalars } = checkedInspection(input)
		assert.deepStrictEqual(value, { __proto__: null,
			version: 1.1, sizes: [2.5, 'two', null], ratio: { __proto__: null, wide: 10, tall: "it's" },
			steps: [0.5, { __proto__: null, name: 'first', note: 'one two\n' }],
			count: 3, due: new Date('2026-12-07T00:00:00Z'), none: null, empty: null, draft: true })
		assert.deepStrictEqual(scalars, [
			{ path: ['version'], kind: 'float', spelling: '1.10', span: span(1, 10, 9, 4) },
			{ path: ['sizes', '0'], kind: 'float', spelling: '2.50', span: span(2, 9, 22, 4) },
			{ path: ['sizes', '1'], kind: 'string', spelling: '"two"', span: span(2, 15, 28, 5) },
			{ path: ['sizes', '2'], kind: 'null', spelling: '~', span: span(2, 22, 35, 1) },
			{ path: ['ratio', 'wide'], kind: 'float', spelling: '1.0e1', span: span(3, 15, 52, 5) },
			{ path: ['ratio', 'tall'], kind: 'string', spelling: "'it''s'", span: span(3, 30, 67, 7) },
			{ path: ['steps', '0'], kind: 'float', spelling: '0.5', span: span(5, 5, 87, 3) },
			{ path: ['steps', '1', 'name'], kind: 'string', spelling: 'first', span: span(6, 11, 101, 5) },
			{ path: ['steps', '1', 'note'], kind: 'string', spelling: '|\n      one\n      ^^two\n\n',
				span: { start: { line: 7, column: 11, offset: 129 }, end: { line: 11, column: 1, offset: 154 } } },
			{ path: ['count'], kind: 'int', spelling: '3', span: span(11, 8, 161, 1) },
			{ path: ['due'], kind: 'instant', spelling: '2026-12-07', span: span(12, 6, 168, 10) },
			{ path: ['none'], kind: 'null', spelling: 'null', span: span(13, 7, 185, 4) },
			{ path: ['empty'], kind: 'null', spelling: '', span: span(14, 7, 196, 0) },
			{ path: ['draft'], kind: 'bool', spelling: 'true', span: span(15, 8, 204, 4) },
		])
	})

	test('a float keeps the spelling that the reader converted', () => {
		const { value, scalars } = checkedInspection('version: 1.10')
		assert.equal(value?.version, 1.1)
		assert.deepStrictEqual(scalars.map(s => [s.kind, s.spelling]), [['float', '1.10']])
	})

	test('a block scalar runs from its marker to the end of the body that the reader took', () => {
		const spans = (input: string) => checkedInspection(input).scalars
			.map(s => [s.path.join('.'), s.spelling, s.span.end.line, s.span.end.column])
		// The body ends before the first line that the reader did not take for it, with its last line break. A body
		// line that gives the value no text is in the span, as a bare join marker and an empty line are.
		assert.deepStrictEqual(spans('a: |\r\n  ^^\r\nb: 1'), [['a', '|\r\n  ^^\r\n', 3, 1], ['b', '1', 3, 5]])
		assert.deepStrictEqual(spans('a: |-\r\n  one\r\n\r\n  two\r\n  ^^\r\n\r\nb: 1'),
			[['a', '|-\r\n  one\r\n\r\n  two\r\n  ^^\r\n\r\n', 7, 1], ['b', '1', 7, 5]])
		assert.deepStrictEqual(spans('s:\n  - k: |\n      x\n  # c\n  - y'), [['s.0.k', '|\n      x\n', 4, 1], ['s.1', 'y', 5, 6]])
		// Two folded scalars that differ in their value differ in their spelling: the line break that the value keeps.
		const folded = (input: string) => { const { value, scalars } = checkedInspection(input); return [value?.a, scalars[0].spelling] }
		assert.deepStrictEqual(folded('a: >\n  x\nb: 1'), ['x\n', '>\n  x\n'])
		assert.deepStrictEqual(folded('a: >\n  x'), ['x', '>\n  x'])
		// A body that reaches the end of the input ends there, with or without a last line break.
		assert.deepStrictEqual(spans('a: >\n  one\n  two\n\nb: >-\n\n  three'),
			[['a', '>\n  one\n  two\n\n', 5, 1], ['b', '>-\n\n  three', 7, 8]])
		assert.deepStrictEqual(spans('a: |\n  x\n'), [['a', '|\n  x\n', 3, 1]])
		assert.deepStrictEqual(spans('a: |\n  x\n\n  \n'), [['a', '|\n  x\n\n  \n', 5, 1]])
		// A header without a body ends at the start of the next line, and at the end of the input after its padding.
		assert.deepStrictEqual(spans('a: |\n\nb: |-\nc: >\n  \nd: 1'),
			[['a', '|\n\n', 3, 1], ['b', '|-\n', 4, 1], ['c', '>\n  \n', 6, 1], ['d', '1', 6, 5]])
		assert.deepStrictEqual(spans('a: |'), [['a', '|', 1, 5]])
		assert.deepStrictEqual(spans('a: |-  '), [['a', '|-  ', 1, 8]])
		// A folded header that YAML rejects stays text, with its own span.
		assert.deepStrictEqual(spans('a: >\n   \n  x'), [['a', '>', 1, 5]])
	})

	test('a quoted value over several lines runs from its opening quote to its closing one, and has its lines', () => {
		const input = 'a:\r\n  - k: "one \\\r\n      𐐀 two\t\r\n\r\n      \\"three\\""\t# c\r\n  - \'x\r\n\r\n\r\n    \'\r\nb: 1'
		const { value, scalars } = checkedInspection(input)
		assert.deepStrictEqual(value, { __proto__: null, a: [{ __proto__: null, k: 'one 𐐀 two\n"three"' }, 'x\n\n'], b: 1 })
		const [first, second, third] = scalars
		assert.equal(first.spelling, '"one \\\r\n      𐐀 two\t\r\n\r\n      \\"three\\""')
		assert.deepStrictEqual(first.span, { start: { line: 2, column: 8, offset: 11 }, end: { line: 5, column: 17, offset: 52 } })
		assert.deepStrictEqual(first.lines, [
			{ span: span(2, 9, 12, 4), separator: '', text: 'one ' },
			{ span: { start: { line: 3, column: 7, offset: 25 }, end: { line: 3, column: 12, offset: 31 } }, separator: '', text: '𐐀 two' },
			{ span: span(5, 7, 42, 9), separator: '\n', text: '"three"' },
		])
		assert.deepStrictEqual([second.spelling, second.lines], ["'x\r\n\r\n\r\n    '", [
			{ span: span(6, 6, 63, 1), separator: '', text: 'x' },
			{ span: span(9, 5, 74, 0), separator: '\n\n', text: '' },
		]])
		assert.deepStrictEqual([third.spelling, 'lines' in third], ['1', false])
		// A scalar on one line, a block scalar and an open quote that YAML rejects have no lines.
		for (const other of ['a: "x"', 'a: |\n  x\n  y', 'a: "x\ny"', 'a: ["x\n  y"]'])
			assert.deepStrictEqual(checkedInspection(other).scalars.map(s => 'lines' in s), [false], other)
	})

	test('a null that no text spells has an empty span where its text would start', () => {
		const empty = (input: string) => checkedInspection(input).scalars
			.map(s => [s.path.join('.'), s.kind, s.spelling, s.span.start.line, s.span.start.column, s.span.end.column])
		assert.deepStrictEqual(empty('a:\nb:  # none\nc:\n  junk\nd: [x, , {e: }]\n'), [
			['a', 'null', '', 1, 3, 3], ['b', 'null', '', 2, 5, 5], ['c', 'null', '', 3, 3, 3],
			['d.0', 'string', 'x', 5, 5, 6], ['d.1', 'null', '', 5, 8, 8], ['d.2.e', 'null', '', 5, 14, 14],
		])
		// The items of a block sequence: a bare dash, a comment, and the two forms that become one null.
		assert.deepStrictEqual(empty('s:\n  -\n  -  # none\n  -  - x\n  - [y]\n  - z'), [
			['s.0', 'null', '', 2, 4, 4], ['s.1', 'null', '', 3, 6, 6], ['s.2', 'null', '', 4, 6, 6],
			['s.3', 'null', '', 5, 5, 5], ['s.4', 'string', 'z', 6, 5, 6],
		])
	})

	test('a value kept as text has the span of that text, and only what the value holds is listed', () => {
		const kept = (input: string) => checkedInspection(input).scalars.map(s => [s.path.join('.'), s.kind, s.spelling])
		assert.deepStrictEqual(kept('a: [x, y\nb: {c: 1, d}\nc: | # no\nd:\n  - @e: 1\ne: [p: 1, q: [r]]'), [
			['a', 'string', '[x, y'], ['b', 'string', '{c: 1, d}'], ['c', 'string', '|'], ['d.0', 'string', '@e: 1'],
			['e.0.p', 'int', '1'], ['e.1', 'string', 'q: [r]'],
		])
		// The last of two duplicates wins, a skipped member is not read, and mapping keys that are numbers keep the
		// order of the input.
		assert.deepStrictEqual(kept('k: 1\n2: two\n1: one\nk: [a, b]\nm: {@x: 1, z: 2}'),
			[['2', 'string', 'two'], ['1', 'string', 'one'], ['k.0', 'string', 'a'], ['k.1', 'string', 'b'], ['m.z', 'int', '2']])
		// A spelling of YAML that the reader converts has the kind of its value, and one it keeps is a string.
		assert.deepStrictEqual(kept('a: True\nb: [NULL, +3, 1., 0x10, 007]\nx y: +1.5'), [
			['a', 'bool', 'True'], ['b.0', 'null', 'NULL'], ['b.1', 'int', '+3'], ['b.2', 'float', '1.'], ['b.3', 'int', '0x10'],
			['b.4', 'string', '007'], ['x y', 'float', '+1.5'],
		])
	})
})
