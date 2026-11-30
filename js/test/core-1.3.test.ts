/**
 * Lima Core 1.3: what it reads otherwise than Core 1.2, its errata, and the defects it touches. Each test fails on the
 * Core 1.2 implementation.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { outline, parse, parseCore, LimaError } from '../src/index.ts'
import { assertLimaValue } from './test-helpers.ts'

const strict = { strict: true }

/** The diagnostic `parseCore` throws: code, line and message. */
const failure = (input: string, options = strict): { code: string; line?: number; message: string } => {
	try {
		parseCore(input, options)
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		return { code: error.code, line: error.line, message: error.message }
	}
	throw new Error(`no error for ${JSON.stringify(input)}`)
}

describe('Core 1.3 §4: a # begins a comment only at the start of a value or after whitespace', () => {
	it('keeps a # after text, in both modes', () => {
		for (const options of [{}, strict]) {
			assertLimaValue(parseCore('link: https://example.org/x#top', options), { link: 'https://example.org/x#top' })
			assertLimaValue(parseCore('lang: C#', options), { lang: 'C#' })
		}
	})

	it('counts the whitespace of §1 before a #, but not U+0085', () => {
		assertLimaValue(parseCore('k: x\u00a0#c\nj: x\ufeff#c'), { k: 'x', j: 'x' })
		assertLimaValue(parseCore('k: x\u0085#c'), { k: 'x\u0085#c' })
	})

	it('decides once over a whole flow value, by the character physically before the #', () => {
		assertLimaValue(parseCore('k: [a,#x]\nj: [#x]'), { k: ['a', '#x'], j: ['#x'] })
		assertLimaValue(parseCore('k: [a, #x]'), { k: '[a,' })
		assert.partialDeepStrictEqual(failure('k: [a, #x]'), { code: 'INVALID_FLOW_SYNTAX', line: 1 })
		assertLimaValue(parseCore('k: {a: x#y}'), { k: { a: 'x#y' } })
	})

	it('still reads \\# as # and a quoted # as text', () => {
		assertLimaValue(parseCore("k: \\#x\nj: \\\\#x\nq: '#x'\n'#': x"), { k: '#x', j: '\\#x', q: '#x', '#': 'x' })
	})

	it('maps every # of a flow value to its source for References token positions', () => {
		// Core 1.2 assumed every # in a decoded flow value came from \#: an internal error here
		assertLimaValue(parse('a: 42\nb: [a#b,${a}]'), { a: 42, b: ['a#b', 42] })
		assertLimaValue(parse('a: 42\nb: [\\#x,${a}]'), { a: 42, b: ['#x', 42] })
		assert.throws(() => parse('b: [a#b, ${missing}]', strict), { column: 10, line: 1 })
	})

	it('makes a token after a # active, and one before it an interpolation (References 2.1 under Core 1.3)', () => {
		assertLimaValue(parse('a: 42\nb: ${a}#x'), { a: 42, b: '42#x' })
		assertLimaValue(parse('a: 42\nb: v#${a}'), { a: 42, b: 'v#42' })
		assertLimaValue(parse('a: 42\nb: ${a} #x'), { a: 42, b: 42 })
		assertLimaValue(parse('a: 42\nb: #${a}'), { a: 42, b: null })
	})
})

describe('Core 1.3 §4, §7.1: an entry whose value is only a comment is a bare key', () => {
	it('takes the block that follows, at every level', () => {
		assertLimaValue(parseCore('k: # c\n  a: 1', strict), { k: { a: 1 } })
		assertLimaValue(parseCore('k: #c\n- x', strict), { k: ['x'] })
		assertLimaValue(parseCore('m:\n  k: # c\n    a: 1\n  j: #c\n  - x', strict), { m: { k: { a: 1 }, j: ['x'] } })
		assertLimaValue(parseCore('k:\n  - a: x\n    b: #c\n      c: 1', strict), { k: [{ a: 'x', b: { c: 1 } }] })
		assertLimaValue(parseCore('k:\n- a: 1\n  b: # c\n    c: 2\n  d: 3', strict), { k: [{ a: 1, b: { c: 2 }, d: 3 }] })
		assertLimaValue(parseCore('k:\n  - b: # c\n      c: 1', strict), { k: [{ b: { c: 1 } }] })
	})

	it('is null without a block', () => {
		assertLimaValue(parseCore('k: # c\nj: 1', strict), { k: null, j: 1 })
	})

	it('leaves `- # note` a null item that opens no block', () => {
		assertLimaValue(parseCore('k:\n  - #c\n    a: 1'), { k: [null] })
		assert.partialDeepStrictEqual(failure('k:\n  - #c\n    a: 1'), { code: 'INVALID_INDENTATION', line: 3 })
	})

	it('does not make `k: null` or `k: \'\'` bare', () => {
		assertLimaValue(parseCore("k: null\n  a: 1\nj: ''\n  a: 1"), { k: null, j: '' })
		assert.partialDeepStrictEqual(failure('k: null\n  a: 1'), { code: 'INVALID_INDENTATION', line: 2 })
		assert.partialDeepStrictEqual(failure("m:\n  k: ''\n    a: 1"), { code: 'INVALID_INDENTATION', line: 3 })
	})

	it('reports the key and the comment in the outline as parse reads them', () => {
		const source = 'k: # c\n  a: x#y # d\nj:\t1\n'
		const result = outline(source)
		assert.deepStrictEqual(result.diagnostics, [])
		assert.deepStrictEqual(result.keys.map((key) => key.path), [['k'], ['k', 'a'], ['j']])
		assert.deepStrictEqual(result.comments.map((span) => source.slice(span.start.offset, span.end.offset)), ['# c', '# d'])
		assert.deepStrictEqual(result.keys[2]!.separator, {
			start: { line: 3, column: 2, offset: 21 }, end: { line: 3, column: 4, offset: 23 },
		})
	})
})

describe('Core 1.3 §5.1: a tab after the colon separates as a space does', () => {
	it('in every key context', () => {
		assertLimaValue(parseCore("k:\t1\n'q':\t2\na:b:\t3\nf: {a:\t1}\nm:\n  n:\t4\ns:\n  - o:\t5\n    p:\t6", strict), {
			k: 1, q: 2, 'a:b': 3, f: { a: 1 }, m: { n: 4 }, s: [{ o: 5, p: 6 }],
		})
	})

	it('makes a key whose value is a tab alone bare', () => {
		assertLimaValue(parseCore('k:\t', strict), { k: null })
		assertLimaValue(parseCore('k:\t\n  a: 1', strict), { k: { a: 1 } })
	})

	it('but other whitespace after the colon makes no separator', () => {
		assertLimaValue(parseCore('k:\u00a0x'), {})
		assert.partialDeepStrictEqual(failure('k:\u00a0x'), { code: 'UNRECOGNIZED_LINE', line: 1 })
	})
})

describe('Core 1.3 §6.1.1: a value starting with &, * or ! is an error in strict mode', () => {
	it('in every value position', () => {
		assert.partialDeepStrictEqual(failure('k: &x'), { code: 'UNSUPPORTED_YAML', line: 1 })
		assert.partialDeepStrictEqual(failure('k:\n- *x'), { code: 'UNSUPPORTED_YAML', line: 2 })
		assert.partialDeepStrictEqual(failure('k: [!x]'), { code: 'UNSUPPORTED_YAML', line: 1 })
		assert.partialDeepStrictEqual(failure('k: {a: &x}'), { code: 'UNSUPPORTED_YAML', line: 1 })
		assert.partialDeepStrictEqual(failure('m:\n  k: !!str 1'), { code: 'UNSUPPORTED_YAML', line: 2 })
	})

	it('is a string in non-strict mode, and quoted or in a | scalar in both', () => {
		assertLimaValue(parseCore('k: &x\nl: [!x]\nm: {a: &x}'), { k: '&x', l: ['!x'], m: { a: '&x' } })
		assertLimaValue(parseCore("k: '&x'\nl: |\n  &x", strict), { k: '&x', l: '&x' })
	})

	it('names the cure: quote the value', () => {
		assert.strictEqual(failure('k: *new*').message, 'Lima: unquoted value starting with "*" at line 1 (YAML reads it as an alias; Lima has no anchors, aliases or tags: quote the value)')
	})
})

describe('Core 1.3 §6.1.6: a YAML block scalar header is an error in strict mode, at its own line', () => {
	it('with or without lines after it', () => {
		for (const header of ['>', '|-', '|+', '|2', '>2-', '>-9', '>+']) {
			assert.partialDeepStrictEqual(failure(`k: ${header}`), { code: 'UNSUPPORTED_YAML', line: 1 })
			assert.partialDeepStrictEqual(failure(`k: ${header}\n  text`), { code: 'UNSUPPORTED_YAML', line: 1 })
		}
		assert.partialDeepStrictEqual(failure('k: [>]'), { code: 'UNSUPPORTED_YAML', line: 1 })
	})

	it('tests the value after comment removal, the | marker before it', () => {
		assert.partialDeepStrictEqual(failure('k: > #c'), { code: 'UNSUPPORTED_YAML', line: 1 })
		assertLimaValue(parseCore('k: > #c'), { k: '>' })
		assertLimaValue(parseCore('a: >#c\nb: > text\nc: >0\nd: >10\ne: |--\nf: >word', strict), {
			a: '>#c', b: '> text', c: '>0', d: '>10', e: '|--', f: '>word',
		})
		assertLimaValue(parseCore('m:\n  a: | # c\n    text'), { m: { a: '|' } })
		assert.partialDeepStrictEqual(failure('m:\n  a: | # c\n    text'), { code: 'INVALID_INDENTATION', line: 3 })
		assertLimaValue(parseCore('k: |\n  #x\n  ^^y', strict), { k: '#x y' })
	})

	it('is a string in non-strict mode, the lines after it skipped', () => {
		assertLimaValue(parseCore('k: >\n  text\nj: 1'), { k: '>', j: 1 })
	})
})

describe('Core 1.3 §7.5: a flow mapping finds its separator before trimming', () => {
	it('reads {k: } as {k: null}, in both modes', () => {
		for (const options of [{}, strict]) {
			assertLimaValue(parseCore('a: {k: }\nb: {k:\t}\nc: {x: 1, k: }', options), { a: { k: null }, b: { k: null }, c: { x: 1, k: null } })
		}
	})

	it('finds no separator in {k:}', () => {
		assertLimaValue(parseCore('a: {k:}'), { a: '{k:}' })
		assert.partialDeepStrictEqual(failure('a: {k:}'), { code: 'INVALID_FLOW_SYNTAX', line: 1 })
	})
})

describe('Errata to Core 1.2', () => {
	it('§4: trims the whitespace of §1 from an inline value', () => {
		assertLimaValue(parseCore('draft: false\u00a0\nn: 1\u3000 # c', strict), { draft: false, n: 1 })
	})

	it('§3: expands tabs only in the run of spaces and tabs at the start of a U+000A line', () => {
		// Core 1.2's TypeScript read U+2028 as a line start and expanded the tab after it
		assertLimaValue(parseCore('k: a\u2028\tb'), { k: 'a\u2028\tb' })
		assertLimaValue(parseCore('k: |\n  \u00a0\tx'), { k: '\u00a0\tx' })
		assertLimaValue(parseCore('x: 1 \nk: a \u2028b'), { x: 1, k: 'a \u2028b' })
		// a document that starts with an empty line still expands the tabs of the next
		assert.partialDeepStrictEqual(failure('\n\tk: v'), { code: 'INVALID_INDENTATION', line: 2 })
	})

	it('§3: keeps References token columns after U+2028', () => {
		// a tab after U+2028 added a line to Core 1.2's TypeScript tab count, and moved every later token
		assert.throws(() => parse('x: a\u2028\tb\ny:\n\t\tc: ${nope}', strict), { line: 3, column: 6 })
	})

	it('Appendix D: a single-quoted key admits no escape', () => {
		assertLimaValue(parseCore("'a\\'b': x"), {})
		assert.partialDeepStrictEqual(failure("'a\\'b': x"), { code: 'UNRECOGNIZED_LINE', line: 1 })
	})
})

describe('Core 1.3 §10.2 and Appendix E: a message names what Lima writes instead of a YAML form', () => {
	for (const [input, code, line, hint] of [
		["k: 'It''s'", 'INVALID_QUOTE', 1, `(YAML doubles the quote; Lima writes 'It\\'s' or "It's")`],
		['k: >\n  a\n  b', 'UNSUPPORTED_YAML', 1, '(Lima writes "|", and "^^" to join lines)'],
		['<<: *base', 'UNRECOGNIZED_LINE', 1, '(a YAML merge key; Lima has no merge keys)'],
		['m:\n  <<: *base', 'UNRECOGNIZED_LINE', 2, '(a YAML merge key; Lima has no merge keys)'],
		['%YAML 1.2', 'UNRECOGNIZED_LINE', 1, '(a YAML directive; Lima has no directives)'],
		['---', 'UNRECOGNIZED_LINE', 1, `(a YAML document marker; Lima has none, and the caller strips the front matter's own "---")`],
		['my key:\n  a: 1', 'UNRECOGNIZED_LINE', 1, "(quote a key that holds spaces: 'my key':)"],
		['seo.title: Hello', 'UNRECOGNIZED_LINE', 1, '(Lima nests by indentation: "seo:", and "title:" below it)'],
		['k: a\n  b', 'INVALID_INDENTATION', 2, '(a value spans lines only after "|")'],
		['m:\n  k: a\n    b', 'INVALID_INDENTATION', 3, '(a value spans lines only after "|")'],
		['k: "a\n  b"', 'INVALID_QUOTE', 1, '(a quoted value ends on its line; write "|" for a value of several lines)'],
		['k: [a,\n  b]', 'INVALID_FLOW_SYNTAX', 1, '(a flow sequence ends on its line; write a block sequence with "- ")'],
	] as const) {
		it(JSON.stringify(input), () => {
			const error = failure(input)
			assert.partialDeepStrictEqual(error, { code, line })
			assert.strictEqual(error.message.endsWith(` ${hint}`), true)
		})
	}
})
