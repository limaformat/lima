import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isCallError, parse, type ParseOptions } from '../src/api.ts'
import { LimaError, type LimaDiagnostic, type LimaDiagnosticCode } from '../src/errors.ts'

describe('LimaError', () => {
	it('is a real Error subclass — instanceof Error holds', () => {
		const err = new LimaError({ code: 'INVALID_DATE', message: 'Lima: invalid date "x" at line 1', line: 1 })
		assert.ok(err instanceof Error)
		assert.ok(err instanceof LimaError)
	})

	it('falls back to the prototype when a proxy refuses the brand read', () => {
		const handler = { getOwnPropertyDescriptor() { throw new Error('descriptor read refused') } }
		assert.ok(!(new Proxy({}, handler) instanceof LimaError))
		const error = new LimaError({ code: 'INVALID_DATE', message: 'invalid date', line: 1 })
		assert.ok(new Proxy(error, handler) instanceof LimaError)
	})

	it('carries the diagnostic message as .message, unchanged', () => {
		const message = 'Lima: invalid date "x" at line 1'
		const err = new LimaError({ code: 'INVALID_DATE', message, line: 1 })
		assert.strictEqual(err.message, message)
	})

	it('exposes structured fields alongside the message', () => {
		const diagnostic: LimaDiagnostic = {
			code: 'DUPLICATE_KEY', message: 'Lima: duplicate key "a" at line 3', line: 3, key: 'a',
		}
		const err = new LimaError(diagnostic)
		assert.strictEqual(err.code, 'DUPLICATE_KEY')
		assert.strictEqual(err.line, 3)
		assert.strictEqual(err.key, 'a')
		assert.strictEqual(err.token, undefined)
	})

	it('a partial error has no document position', () => {
		assert.throws(() => parse('', { partials: { p: NaN } }), error => {
			assert.ok(error instanceof LimaError)
			assert.equal(error.code, 'INVALID_PARTIAL')
			assert.equal(error.line, undefined)
			assert.equal(error.column, undefined)
			assert.equal(error.partial, 'p')
			return true
		})
	})
})

function includesMessage(diagnostic: LimaDiagnostic, code: string, ...parts: string[]) {
	assert.equal(diagnostic.code, code)
	for (const part of parts) assert.ok(diagnostic.message.includes(part), diagnostic.message)
	assert.doesNotMatch(diagnostic.message, /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u)
}

function throwsWithMessage(input: string, code: string, snippet: string, options?: ParseOptions) {
	assert.throws(() => parse(input, options), error => {
		assert.ok(error instanceof LimaError)
		includesMessage(error, code, snippet)
		return true
	})
}

describe('diagnostic messages', () => {
	const examples = {
		INVALID_DOCUMENT: ['a: ok\r\nb: \ud800', '"\\ud800" at line 2'],
		INVALID_ESCAPE: ['a: "\\0"', '"\\\\0" at line 1. Write \\u0000'],
		INVALID_QUOTE: ['a: "half', 'unclosed quoted value: "\\"half" at line 1. Close quoted values on the same line'],
		INVALID_DATE: ['a: 2024-02-30', '"2024-02-30"'],
		INVALID_NUMBER: ['a: 1e500', '"1e500"'],
		INVALID_REFERENCE_SYNTAX: ['a: ${ bad}', '${ at line 1'],
		INVALID_REFERENCE_SHAPE: ['a: [1]\nb: [${a}]', '"${a}"'],
		INVALID_INDENTATION: ['a: 1\n  half  ', '"half" at line 2. Use a mapping key with |'],
		UNRECOGNIZED_LINE: ['a: 1\nhalf  ', 'Lima: unrecognised line: "half" at line 2'],
		INVALID_FLOW_SYNTAX: ['a: [1, 2', '"[1, 2" at line 1. Close the collection on the same line'],
		UNSUPPORTED_YAML: ['a: &anchor\ttext', '"&anchor\\ttext" at line 1. Quote the value'],
		DUPLICATE_KEY: ['"a\\u0062\\n": 1\n"ab\\n": 2', '"ab\\n"'],
		RESOURCE_LIMIT: ['a: |\n  ' + 'x'.repeat(16385), 'block scalar length exceeds 16384: "a: |"'],
		UNRESOLVED_REFERENCE: ['a: ${' + 'x'.repeat(150) + '}', '"${' + 'x'.repeat(150) + '}"'],
		INVALID_INTERPOLATION: ['a: {}\nb: text ${a}', '"${a}"'],
		INVALID_PARTIAL: ['', '"settings.bad\\nkey"', { partials: { settings: { 'bad\nkey': NaN } } }],
	} satisfies Record<LimaDiagnosticCode, [input: string, snippet: string, options?: ParseOptions]>

	for (const [code, [input, snippet, options]] of Object.entries(examples)) {
		it(`quotes the subject of ${code}`, () => throwsWithMessage(input, code, snippet, options))
	}

	const variants: [code: LimaDiagnosticCode, input: string, snippet: string][] = [
		['INVALID_INDENTATION', 'list:\n  - - item', '"- - item"'],
		['UNRECOGNIZED_LINE', '"unclosed key: value', '"\\"unclosed key: value"'],
		['INVALID_INDENTATION', 'p:\n  a：one', 'Use U+003A'],
		['INVALID_INDENTATION', 'p:\n  ---', 'YAML document marker'],
		['INVALID_INDENTATION', 'p:\n  %YAML 1.2', 'Remove the YAML directive'],
		['UNRECOGNIZED_LINE', 'a：one', '"a：one" at line 1. Use U+003A'],
		['UNRECOGNIZED_LINE', '1_0.5: 1', '"1_0.5: 1" at line 1. Write "1_0:" with "5:"'],
		['UNSUPPORTED_YAML', 'a.b: 1', 'plain YAML key: "a.b" at line 1. Quote the key to keep its spelling, or write "a:" with "b:"'],
		['UNRECOGNIZED_LINE', '<<: *base', '"<<: *base" at line 1. YAML merge keys are unsupported'],
		['UNSUPPORTED_YAML', '\u00a0a: 1', 'U+00A0 in structural whitespace at line 1'],
		['UNRECOGNIZED_LINE', '%YAML 1.2', '"%YAML 1.2" at line 1. Remove the YAML directive'],
		['UNRECOGNIZED_LINE', '---\t', '"---" at line 1. YAML document marker'],
		['INVALID_QUOTE', 'a: "closed" trailing', 'text after closing quote: "\\"closed\\" trailing"'],
		['INVALID_FLOW_SYNTAX', 'a: [chapter: one]', 'Quote the item or write {key: value}'],
		['UNSUPPORTED_YAML', '01: first', 'Quote the key to keep its spelling'],
		['INVALID_REFERENCE_SYNTAX', 'a: ${', 'Use $$ for a literal dollar'],
		['INVALID_FLOW_SYNTAX', 'a: [[1] extra]', '"[1] extra" at line 1. Quote the entire value'],
		['INVALID_FLOW_SYNTAX', 'a: {k: [1]}', '"[1]"'],
		['INVALID_FLOW_SYNTAX', 'a: [1,,2]', 'empty flow item in "[1,,2]"'],
		['INVALID_FLOW_SYNTAX', 'a: [1,]', 'trailing comma in "[1,]"'],
		['INVALID_FLOW_SYNTAX', 'a: {no colon, k: 1}', '"no colon"'],
		['INVALID_FLOW_SYNTAX', 'a:\n  - [1, 2]', '"[1, 2]"'],
		['UNSUPPORTED_YAML', 'a: |- # comment', 'Use a mapping key with | or |- for multiline text and ^^'],
		['UNSUPPORTED_YAML', 'a: | # comment', 'Use a mapping key with | or |- for multiline text and ^^'],
		['UNSUPPORTED_YAML', 'a: False', "Quote the value or use Lima's spelling"],
		['INVALID_DATE', 'a: 2030-07-12T06:42Z', 'Add seconds (:00) if omitted, or quote the value'],
		['INVALID_NUMBER', 'a: -9007199254740992', 'Quote the value'],
		['UNSUPPORTED_YAML', 'a: >-', '">-" at line 1. Use a mapping key with | or |- for multiline text and ^^'],
		['RESOURCE_LIMIT', 'a: ' + 'x'.repeat(16385), `string length exceeds 16384: "${'x'.repeat(120)}…"`],
		['RESOURCE_LIMIT', 'k'.repeat(129) + ': 1', `key length exceeds 128: "${'k'.repeat(120)}…"`],
		// A limit names its quantity and its maximum, and a date, number or escape its spelling and line.
		['RESOURCE_LIMIT', Array.from({ length: 18 }, (_, level) => ' '.repeat(2 * level) + 'k:').join('\n') + ' 1', 'container depth exceeds 16 at line 1'],
		['RESOURCE_LIMIT', '#' + 'x'.repeat(65536), 'document bytes exceeds 65536 at line 1'],
		['RESOURCE_LIMIT', Array.from({ length: 129 }, (_, i) => `k${i}: 0`).join('\n'), 'top-level entries exceeds 128 at line 1'],
		['INVALID_DATE', 'a: 1\nd: 2024-00-01', 'invalid date: "2024-00-01" at line 2'],
		['INVALID_NUMBER', 'n: [1, -2e-324]', '"-2e-324" at line 1'],
		['INVALID_NUMBER', 'n: 18446744073709551616', '"18446744073709551616" at line 1'],
		['INVALID_NUMBER', 'n: ' + '9'.repeat(121), `"${'9'.repeat(120)}…" at line 1`],
		['INVALID_ESCAPE', 'a: "ok\\n \\a"', '"\\\\a" at line 1'],
	]
	for (const [code, input, snippet] of variants) {
		it(`quotes the subject of ${code} for ${JSON.stringify(input.slice(0, 30))}`,
			() => throwsWithMessage(input, code, snippet))
	}

	// §5.5: only non-strict mode reads the value, so its warning is not the error of strict mode, which reads the
	// opening line alone. Both have the code and the line, and each names its cure.
	it('words the warning of a quoted value over several lines for itself, and strict mode keeps its error', () => {
		const input = 'a: "half\n  more"'
		const warnings: LimaDiagnostic[] = []
		assert.equal(parse(input, { strict: false, onWarning: warning => warnings.push(warning) }).a, 'half more')
		assert.deepEqual(warnings, [{ code: 'INVALID_QUOTE', line: 1, message: 'Lima: quoted value over several lines: ' +
			'"\\"half" at line 1. Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes' }])
		throwsWithMessage(input, 'INVALID_QUOTE', 'unclosed quoted value: "\\"half" at line 1. Close quoted values on the same line')
	})

	it('names the quantity and the maximum of the partial node limit', () => {
		throwsWithMessage('', 'INVALID_PARTIAL', 'partial nodes exceed 4096', { partials: { p: Array(4096).fill(0) } })
	})

	it('gives the eight-digit escape hint only for surrogate values', () => {
		assert.throws(() => parse('v: "\\U000D800"'), { message: /^Lima: invalid escape: .* at line 1$/ })
		for (const escape of ['\\ud800', '\\udfff'])
			throwsWithMessage('v: "' + escape + '"', 'INVALID_ESCAPE', 'one eight-digit \\U escape')
		assert.throws(() => parse('v: "\\q"'), { message: /^Lima: invalid escape: .* at line 1$/ })
	})

	// A malformed key: none that §3 step 4 reads as a plain key candidate. It starts as a number does, with an
	// indicator of YAML or with a document marker, it holds a tab or a character that YAML does not print, or it is
	// the merge key.
	const keyHints = [
		['+1_000: x', 'Quote a key containing "+"'],
		['2 words: x', 'Quote a key containing whitespace'],
		['1,000: x', 'Quote a key containing ","'],
		['.v2: x', 'Quote a key containing "."'],
		['-.v2: x', 'Quote a key containing "."'],
		['-01:30: x', 'Quote a key starting with "-"'],
		['+-5: x', 'Quote a key containing "+"'],
		['---x: x', 'Quote a key starting with "-"'],
		['1.b: x', 'Write "1:" with "b:" indented below it'],
		['...: x', 'YAML document marker. Strip surrounding front matter delimiters'],
		['---: x', 'YAML document marker. Strip surrounding front matter delimiters'],
		['a🌱\u0001in: x', 'Quote a key containing "🌱"'],
		['*a+b: 1', 'Quote a key containing "+"'],
		['-1: 1', 'Quote a key starting with "-"'],
		['*a: 1', 'Quote a key starting with "*"'],
		['@bad /key: value', 'Quote a key containing whitespace'],
		['bad\tkey: value', 'Quote a key containing whitespace'],
		['--- a: x', 'Quote a key containing whitespace'],
		['1_0.5: x', 'Write "1_0:" with "5:" indented below it'],
		['a.b\t: x', 'Write "a:" with "b:" indented below it'],
		['a.01\t: x', 'Quote a key containing "."'],
		['a.bad\tkey: x', 'Quote a key containing whitespace'],
		['<<: x', 'YAML merge keys are unsupported'],
		['%a/b: x', 'Remove the YAML directive and strip surrounding front matter delimiters'],
		['a：b\tc: x', 'Use U+003A followed by a space, tab or line end'],
		['Autor/in', ''],
		['"a/b"junk: x', ''],
		['{a: 1}', ''],
		['{a/b: 1}', ''],
		['[a: 1]', ''],
		['{a b: 1}', 'Quote a key containing whitespace'],
	]
	for (const [input, hint] of keyHints) {
		it(`gives the applicable key hint for ${JSON.stringify(input)} in both modes`, () => {
			const message = `Lima: unrecognised line: ${JSON.stringify(input)} at line 1${hint ? `. ${hint}` : ''}`
			const diagnostic = { code: 'UNRECOGNIZED_LINE', message, line: 1, column: undefined, token: undefined }
			const fields = ({ code, message, line, column, token }: LimaDiagnostic) => ({ code, message, line, column, token })
			const warnings: LimaDiagnostic[] = []
			parse(input, { strict: false, onWarning: warning => warnings.push(warning) })
			assert.throws(() => parse(input), error => {
				assert.ok(error instanceof LimaError)
				assert.deepEqual(fields(error), diagnostic)
				return true
			})
			assert.deepEqual(warnings.map(fields), [diagnostic])
		})
	}

	it('offers the nested form of a dotted key only where each part fits the key length', () => {
		// A part of 129 characters is no key of the nested form: its line would be a RESOURCE_LIMIT (§7).
		const hintOf = (input: string) => {
			let message = ''
			assert.throws(() => parse(input), (error: LimaError) => (message = error.message, true))
			return message.slice(message.indexOf(' at line 1. ') + ' at line 1. '.length)
		}
		const fits = 'a'.repeat(128)
		assert.match(hintOf(`${fits}.b\t: x`), /^Write "a+…" with "b:" indented below it$/)
		assert.equal(hintOf(`${fits}a.b\t: x`), 'Quote a key containing "."')
		assert.equal(hintOf(`b.${fits}a\t: x`), 'Quote a key containing "."')
		assert.match(hintOf(`${fits}.b: x`), /^Quote the key to keep its spelling, or write "a+…" with "b:" indented below it$/)
		assert.equal(hintOf(`${fits}a.b: x`), 'Quote the key to keep its spelling')
	})

	// §3 step 4 and §10.1. A plain key candidate is the key of its spelling with a warning, and strict mode refuses it
	// with the same diagnostic. The hint is to quote the key, for a dotted key with the nested form beside it, and for
	// the first key of a sequence item with the other reading of the line.
	const quoteKey = 'Quote the key to keep its spelling'
	const plainKeys: [input: string, key: string, hint: string, value: unknown][] = [
		['Autor+in: x', 'Autor+in', quoteKey, { 'Autor+in': 'x' }],
		['Autor🌱/in: x', 'Autor🌱/in', quoteKey, { 'Autor🌱/in': 'x' }],
		['long name: x', 'long name', quoteKey, { 'long name': 'x' }],
		['/docs/a/: x', '/docs/a/', quoteKey, { '/docs/a/': 'x' }],
		['-a: 1', '-a', quoteKey, { '-a': 1 }],
		[':a: 1', ':a', quoteKey, { ':a': 1 }],
		['a?: /', 'a?', quoteKey, { 'a?': '/' }],
		['a：b: x', 'a：b', quoteKey, { 'a：b': 'x' }],
		['a.b: x', 'a.b', `${quoteKey}, or write "a:" with "b:" indented below it`, { 'a.b': 'x' }],
		['a.bad key: x', 'a.bad key', quoteKey, { 'a.bad key': 'x' }],
		// Strict mode refuses the nested form of a component that it reads as a typed scalar, so the hint leaves it out.
		['a.01: x', 'a.01', quoteKey, { 'a.01': 'x' }],
		['a.1e3: x', 'a.1e3', quoteKey, { 'a.1e3': 'x' }],
		['-a1: 1', '-a1', quoteKey, { '-a1': 1 }],
		['+version2: 1', '+version2', quoteKey, { '+version2': 1 }],
		['m: {a.b: 1}', 'a.b', `${quoteKey}, or write "a:" with "b:" indented below it`, { m: { 'a.b': 1 } }],
		['l:\n  - k: 1\n    bad key: x', 'bad key', quoteKey, { l: [{ k: 1, 'bad key': 'x' }] }],
	]
	for (const [input, key, hint, value] of plainKeys) {
		it(`reads the plain key of ${JSON.stringify(input)} with its hint, and strict mode refuses it`, () => {
			const line = input.split('\n').length
			const message = `Lima: plain YAML key: ${JSON.stringify(key)} at line ${line}. ${hint}`
			const diagnostic = { code: 'UNSUPPORTED_YAML', message, line }
			const warnings: LimaDiagnostic[] = []
			assert.equal(JSON.stringify(parse(input, { strict: false, onWarning: warning => warnings.push(warning) })), JSON.stringify(value))
			assert.deepEqual(warnings.map(({ code, message, line }) => ({ code, message, line })), [diagnostic])
			assert.throws(() => parse(input), diagnostic)
		})
	}

	it('names both readings of a sequence item whose first key is a plain key', () => {
		const input = 'steps:\n  - Step one: mix'
		const message = 'Lima: plain YAML key in sequence item: "Step one" at line 2. ' +
			'Quote the key for a mapping, or quote the whole item for a string'
		const warnings: LimaDiagnostic[] = []
		const value = parse(input, { strict: false, onWarning: warning => warnings.push(warning) })
		assert.equal(JSON.stringify(value), '{"steps":[{"Step one":"mix"}]}')
		assert.deepEqual(warnings.map(({ code, message }) => [code, message]), [['UNSUPPORTED_YAML', message]])
		assert.throws(() => parse(input), { code: 'UNSUPPORTED_YAML', message, line: 2 })
	})

	it('shortens a long line at a code-point boundary and escapes controls and quotes', () => {
		const start = 'a'.repeat(111)
		const line = start + '\t\x00\x85\u2028\u2029\u202e"\\🌱'
		const expected = start + '\\t\\u0000\\u0085\\u2028\\u2029\\u202e\\"\\\\🌱'
		assert.throws(() => parse(line + ' omitted suffix\t '), {
			code: 'UNRECOGNIZED_LINE', message: `Lima: unrecognised line: "${expected}…" at line 1`,
		})
		assert.throws(() => parse(line), {
			code: 'UNRECOGNIZED_LINE', message: `Lima: unrecognised line: "${expected}" at line 1`,
		})
	})

	it('warns with the offending source and its hint after the line number', () => {
		const warnings: LimaDiagnostic[] = []
		parse(' \tname: text\nlist:\n  - @bad key: x\n  - |\nmap: {@bad key: 1}\nday: 2024-02-29 12:00', {
			strict: false, onWarning: warning => warnings.push(warning),
		})
		assert.equal(warnings.length, 5)
		includesMessage(warnings[0], 'INVALID_INDENTATION', 'U+0009', '"name: text" at line 1. Indent with spaces')
		includesMessage(warnings[1], 'UNRECOGNIZED_LINE', '"- @bad key: x" at line 3. Quote a key containing whitespace')
		includesMessage(warnings[2], 'UNSUPPORTED_YAML', '"- |" at line 4. Put multiline text under a mapping key with |')
		includesMessage(warnings[3], 'INVALID_FLOW_SYNTAX', '"@bad key" at line 5. Quote a key containing whitespace')
		includesMessage(warnings[4], 'INVALID_DATE', '"2024-02-29 12:00" at line 6. Use T and a zone', 'Add seconds (:00) if omitted, or quote the value')
	})
})

// §6 step 5 and §10.1. A loose date-time names Lima's spelling of the same instant, in both modes, and says when its
// fraction is dropped. Another timestamp shape, or a loose one with an invalid component, has no such spelling.
it('a loose date-time is reported with its date spelling', () => {
	const messages = (value: string) => {
		const warnings: string[] = []
		const result = parse<{ d: unknown }>('d: ' + value, { strict: false, onWarning: w => warnings.push(w.message) })
		assert.throws(() => parse('d: ' + value), { code: 'INVALID_DATE', message: warnings[0] })
		assert.equal(warnings.length, 1)
		return [result.d instanceof Date, warnings[0]] as const
	}
	const spelling = "Lima's spelling is 2024-01-01T10:00:00+01:00"
	for (const value of ['2024-01-01 10:00:00 +0100', '2024-01-01T10:00:00 +01:00', '2024-01-01 10:00:00+01:00']) {
		const [instant, message] = messages(value)
		assert.ok(instant && message.endsWith(`: ${JSON.stringify(value)} at line 1. ${spelling}`), message)
	}
	for (const value of ['2024-01-01 10:00:00.75 +0100', '2024-01-01T10:00:00.+01:00']) {
		const [instant, message] = messages(value)
		assert.ok(instant && message.endsWith(`. ${spelling}, in whole seconds: the fraction is dropped`), message)
	}
	// A loose date-time with a component out of range lacks nothing that the general hint asks for.
	for (const value of ['2024-02-30 10:00:00 +0100', '2024-01-01 10:00:00 +1500', '2024-02-30 10:00:00.2 +0100', '0001-01-01 00:00:00 +00:01']) {
		const [instant, message] = messages(value)
		assert.ok(!instant && message.endsWith(`: ${JSON.stringify(value)} at line 1. A component of the date, time or offset is out of range. Correct it, or quote the value`), message)
	}
	for (const value of ['2024-01-01 10:00:00', '2024-01-01t10:00:00Z', '2024-01-01 10:00 +01:00']) {
		const [instant, message] = messages(value)
		assert.ok(!instant && message.endsWith('. Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value'), message)
	}
})

// §2. The callback is the caller's plain function: it gets the diagnostic and nothing of the reader, at a Core
// recovery, at a malformed reference opener and at a kept unresolved reference alike.
it('calls the warning callback with the diagnostic alone and no receiver', () => {
	const received: unknown[][] = []
	const result = parse('junk\nx: ${y}\ny: 1\nz: ${gone} ${', {
		strict: false,
		onWarning(this: unknown, ...delivered: unknown[]) {
			received.push([this, delivered.length, (delivered[0] as LimaDiagnostic).code])
		},
	})
	assert.deepEqual(received, [[undefined, 1, 'UNRECOGNIZED_LINE'], [undefined, 1, 'INVALID_REFERENCE_SYNTAX'], [undefined, 1, 'UNRESOLVED_REFERENCE']])
	assert.deepEqual({ ...result }, { x: 1, y: 1, z: '${gone} ${' })
})

// §9.4 step 6. Kept tokens are reported in physical order, so the code points of a line are counted once along it,
// however many tokens the line holds.
it('reports the unresolved tokens of one line in linear work', () => {
	const iterate = String.prototype[Symbol.iterator]
	const steps = (tokens: number) => {
		const source = 'x: [' + Array.from({ length: tokens }, () => '${gone}').join(', ') + ']'
		let count = 0
		let columns = 0
		const counting = function* (this: string) {
			for (const character of iterate.call(this)) {
				count++
				yield character
			}
		}
		String.prototype[Symbol.iterator] = counting as unknown as typeof iterate
		try {
			parse(source, { strict: false, onWarning: warning => { columns += warning.column! } })
		} finally {
			String.prototype[Symbol.iterator] = iterate
		}
		// Token i starts at column 5 + 9i.
		assert.equal(columns, tokens * 5 + 9 * tokens * (tokens - 1) / 2)
		return count
	}
	const few = steps(250)
	assert.ok(few > 0)
	assert.ok(steps(1000) < few * 6, 'four times the tokens take about four times the steps')
})

it('only a call-contract check produces a binding argument error', () => {
	const invalidInput = () => parse(0 as unknown as string)
	assert.throws(invalidInput, error => {
		assert.ok(error instanceof TypeError)
		assert.ok(isCallError(error))
		assert.equal(isCallError(new TypeError(error.message)), false)
		return true
	})
})

it('reports unknown enumerable options by name and ignores non-enumerable options', () => {
	// A name is quoted, so that even the empty name is visible.
	for (const [key, spelling] of [['Strict', '"Strict"'], ['', '""'], ['a"\ud800', '"a\\"\\ud800"'], [Symbol('other'), 'Symbol(other)']] as const) {
		assert.throws(() => parse('junk', { [key]: false }), { name: 'TypeError', message: 'Lima: unknown option ' + spelling })
	}
	const options = Object.defineProperty({}, 'strict', { get() { assert.fail() } })
	assert.throws(() => parse('junk', options), { code: 'UNRECOGNIZED_LINE' })
})

it('propagates proxy trap and callback exceptions unchanged', () => {
	const sentinel = new Error('caller exception')
	const fail = () => { throw sentinel }
	for (const traps of [{ getPrototypeOf: fail }, { ownKeys: fail }, { getOwnPropertyDescriptor: fail }]) {
		assert.throws(() => parse('', new Proxy({ strict: true }, traps)), e => e === sentinel)
	}
	assert.throws(() => parse('a: 1\na: 2', { strict: false, onWarning: fail }), e => e === sentinel)
})

it('retains a malformed opener when warnings are discarded', () => {
	assert.equal(parse('s: $(x y)', { strict: false }).s, '$(x y)')
})
