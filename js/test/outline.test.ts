import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { outline, parseCore, LimaError } from '../src/index.ts'
import { decodeCase, loadSuite } from '../../corpus/runner/src/lima-2/suite.ts'

const paths = (source: string) => outline(source).keys.map((key) => key.path)
const buffer = (source: string) => source.startsWith('\uFEFF') ? source.slice(1) : source
// Only quoted spellings need decoding. A recovered unquoted name can itself begin with whitespace.
function keyFromSpan(spelling: string) {
	if (/^['"]/.test(spelling)) return Object.keys(parseCore(spelling + ':', { strict: false }))[0]
	return spelling
}
// The byte order mark lies outside the editor's buffer, so a first key that begins with it shows without it.
const shown = (source: string, key: { key: string; span: { start: { offset: number } } }) =>
	source.startsWith('\uFEFF') && key.span.start.offset === 0 ? key.key.replace(/^\uFEFF/, '') : key.key
const written = (source: string) => outline(source).keys.map((key) => buffer(source).slice(key.span.start.offset, key.span.end.offset))

describe('outline', () => {
	for (const source of ['Autor:in: x', 'a:b: c']) {
		test(`uses the parser's colon separator: ${source}`, () => {
			assert.strictEqual(outline(source).keys[0].key, source.slice(0, source.lastIndexOf(':')))
			assert.deepStrictEqual(written(source), [source.slice(0, source.lastIndexOf(':'))])
		})
	}
	test('a plain key is a key in every position, and a malformed candidate is none', () => {
		const source = 'long name: x\nm: {a b: 1}\nl:\n  - c d: 1\n    e.f: 2\np: [g h: 2]\n@bad: 1\n-1: 1\na\tb: 1\n2 cups: 1\n-a1: 1'
		assert.deepStrictEqual(written(source), ['long name', 'm', 'a b', 'l', 'c d', 'e.f', 'p', 'g h', '-a1'])
		assert.deepStrictEqual(paths(source).at(-2), ['p', '0', 'g h'])
	})
	test('quoted keys retain quotes in spans and decode their content', () => {
		const source = '"a: b#c\\\"d": x\n\'literal:#\': y\n'
		assert.deepStrictEqual(outline(source).keys.map((k) => k.key), ['a: b#c"d', 'literal:#'])
		assert.deepStrictEqual(written(source), ['"a: b#c\\\"d"', "'literal:#'"])
		assert.deepStrictEqual(outline(source).comments, [])
	})
	for (const source of ['key:', 'key:\n']) {
		test(`bare key at end of input: ${JSON.stringify(source)}`, () => {
			const key = outline(source).keys[0]
			assert.deepStrictEqual(key.path, ['key'])
			assert.deepStrictEqual(key.separator, { start: { line: 1, column: 4, offset: 3 }, end: { line: 1, column: 5, offset: 4 } })
		})
	}
	test('block scalar bodies contain neither keys nor comments', () => {
		const source = 'text: |\n  foo: bar\n  # no comment\nnext: yes # comment\n'
		assert.deepStrictEqual(paths(source), [['text'], ['next']])
		const result = outline(source)
		assert.deepStrictEqual(result.comments.map((s) => source.slice(s.start.offset, s.end.offset)), ['# comment'])
	})
	test('a quoted value over several lines has the comment after its closing quote, and none inside it', () => {
		const source = 'a: "one # text\n  two" # note\nb: \'three\n  # four\'\nc: 1 # last\n'
		const result = outline(source)
		assert.deepStrictEqual(paths(source), [['a'], ['b'], ['c']])
		assert.deepStrictEqual(result.comments.map((s) => source.slice(s.start.offset, s.end.offset)), ['# note', '# last'])
		assert.deepStrictEqual(result.diagnostics.map(d => [d.code, d.line]), [['INVALID_QUOTE', 1], ['INVALID_QUOTE', 3]])
	})
	test('comments use the value reader, including quoted and escaped hashes', () => {
		const source = 'a: value # comment  \nb: "# quoted"\nc: escaped\\#hash #tail\nd: text#hash\n# whole line\n'
		assert.deepStrictEqual(outline(source).comments.map((s) => source.slice(s.start.offset, s.end.offset)), ['# comment  ', '#tail', '# whole line'])
	})
	test('nested block mappings and sequence mappings have full paths', () => {
		const source = 'root:\n  child:\n    name: Ada\nitems:\n  - name: A\n    age: 1\n  - nested:\n      name: B\n'
		assert.deepStrictEqual(paths(source), [
			['root'], ['root', 'child'], ['root', 'child', 'name'], ['items'],
			['items', '0', 'name'], ['items', '0', 'age'], ['items', '1', 'nested'], ['items', '1', 'nested', 'name'],
		])
	})
	test('flow mappings and mapping items use source order', () => {
		const source = 'a: {x: 1, "y:#": 2}\nb: [{z: 3}, {z: 4}]\n'
		assert.deepStrictEqual(paths(source), [['a'], ['a', 'x'], ['a', 'y:#'], ['b'], ['b', '0', 'z'], ['b', '1', 'z']])
	})
	test('CRLF and BOM positions count UTF-16 units in physical input', () => {
		const source = '\uFEFFfirst: 😀\r\nnext: x\r\n'
		const [first, next] = outline(source).keys
		assert.deepStrictEqual([first.key, first.span.start], ['\uFEFFfirst', { line: 1, column: 1, offset: 0 }])
		assert.deepStrictEqual(next.span.start, { line: 2, column: 1, offset: 11 })
		assert.deepStrictEqual(written(source), ['first', 'next'])
	})
	test('an emoji before a flow key occupies two UTF-16 units', () => {
		const source = 'a: {"😀": 1, next: 2}'
		const key = outline(source).keys[2]
		assert.deepStrictEqual(key.span.start, { line: 1, column: 14, offset: 13 })
	})
	test('half-typed lines do not hide later keys', () => {
		const result = outline('before: x\nhalf typed\nafter: y')
		assert.deepStrictEqual(result.keys.map((k) => k.key), ['before', 'after'])
		assert.deepStrictEqual(result.diagnostics.map(({ code, line }) => ({ code, line })), [{ code: 'UNRECOGNIZED_LINE', line: 2 }])
	})
	for (const { source, paths: expected } of [
		{ source: 'p:\n  a: 1\n   b: 2\n  : ', paths: [['p'], ['p', 'a']] },
		{ source: 'items:\n  - k1:#\n   k2: v\n', paths: [['items']] },
		{ source: 's:\n  - name:# A\n    -', paths: [['s']] },
		{ source: 'l:\n  - a:# | # c\n    : # c\n', paths: [['l']] },
		{ source: 'p:\n :\r\n[ 1ü\n', paths: [['p']] },
		{ source: 'a:\n  k:\n    :\n      k:\n', paths: [['a'], ['a', 'k']] },
	]) {
		test(`skips entries without source sites: ${JSON.stringify(source)}`, () => {
			assert.deepStrictEqual(paths(source), [...expected])
			// Dropping an unreadable entry also drops its children, but neither
			// preceding keys nor later siblings lose their source positions.
			assert.deepStrictEqual(paths(source + '\nsibling: ok\n'), [...expected, ['sibling']])
		})
	}
	test('a missing nested source site does not hide the next nested sibling', () => {
		assert.deepStrictEqual(paths('a:\n  k:\n    :\n      k:\n  sibling: ok\n'), [
			['a'], ['a', 'k'], ['a', 'sibling'],
		])
	})
	test('duplicates retain each occurrence and report strict errors and later warnings', () => {
		const result = outline('a: 1\na: 2\nb: 3\nb: 4')
		assert.deepStrictEqual(result.keys.map((k) => k.key), ['a', 'a', 'b', 'b'])
		assert.deepStrictEqual(result.diagnostics.map((d) => [d.code, d.line]), [['DUPLICATE_KEY', 2], ['DUPLICATE_KEY', 4]])
	})
	for (const [index, source] of [
		'a: ' + 'x'.repeat(65536),
		'a'.repeat(129) + ': x',
		Array.from({ length: 18 }, (_, i) => '  '.repeat(i) + 'a:').join('\n'),
	].entries()) {
		test(`resource limits return diagnostics and no spans (${index + 1})`, () => {
			const result = outline(source)
			assert.strictEqual(result.diagnostics[0].code, 'RESOURCE_LIMIT')
			assert.deepStrictEqual(result.keys, [])
			assert.deepStrictEqual(result.comments, [])
			assert.deepStrictEqual(result.references, [])
		})
	}
	test('sequence keys and their flow children can have the same name', () => {
		const source = 'items:\n  - a: {a: 1}\n    a: {a: 2}\n    nested:\n      nested: 3\n'
		assert.deepStrictEqual(paths(source), [
			['items'], ['items', '0', 'a'], ['items', '0', 'a', 'a'],
			['items', '0', 'a'], ['items', '0', 'a', 'a'],
			['items', '0', 'nested'], ['items', '0', 'nested', 'nested'],
		])
		assert.deepStrictEqual(written(source), ['items', 'a', 'a', 'a', 'a', 'nested', 'nested'])
	})
	test('nested scalars hide apparent sequence keys and flow mappings', () => {
		const source = 'items:\n  - text: |\n      - a: {a: 1}\n      # literal\n    next: 2 # real\n'
		const result = outline(source)
		assert.deepStrictEqual(result.keys.map((k) => k.path), [['items'], ['items', '0', 'text'], ['items', '0', 'next']])
		assert.deepStrictEqual(result.comments.map((s) => source.slice(s.start.offset, s.end.offset)), ['# real'])
	})
	test('fatal non-strict flow syntax does not hide later nested keys', () => {
		const result = outline('root:\n  before: 1\n  broken: [[], 1]\n  after: 2\nnext: 3')
		assert.deepStrictEqual(result.keys.map((k) => k.path), [['root'], ['root', 'before'], ['root', 'broken'], ['root', 'after'], ['next']])
		assert.deepStrictEqual(result.diagnostics.map(({ code, line }) => ({ code, line })), [{ code: 'INVALID_FLOW_SYNTAX', line: 3 }])
	})
	test('duplicate warnings remain available beyond malformed flow values', () => {
		const result = outline('root:\n  a: 1\n  bad: [[], 1]\n  a: 2\nb: 1\nb: 2')
		assert.deepStrictEqual(result.diagnostics.map((d) => [d.code, d.line]), [
			['INVALID_FLOW_SYNTAX', 3], ['DUPLICATE_KEY', 4], ['DUPLICATE_KEY', 6],
		])
	})
	test('a tab-indented line is skipped and trailing spaces preserve physical spans', () => {
		const source = 'root:\r\n\tkey:   value # hi  \r\nlast:   '
		const result = outline(source)
		assert.deepStrictEqual(result.keys[1].span, { start: { line: 3, column: 1, offset: source.indexOf('last') }, end: { line: 3, column: 5, offset: source.indexOf('last') + 4 } })
		assert.deepStrictEqual(result.keys.map((k) => source.slice(k.separator.start.offset, k.separator.end.offset)), [':', ': '])
		assert.deepStrictEqual(result.comments.map((s) => source.slice(s.start.offset, s.end.offset)), [])
	})
	test('a limit beyond an earlier strict error still removes every span', () => {
		const result = outline('half typed\na: {a: []}\n' + 'k'.repeat(129) + ': x')
		assert.partialDeepStrictEqual(result.diagnostics[0], { code: 'UNRECOGNIZED_LINE', line: 1 })
		assert.strictEqual(result.diagnostics.at(-1)?.code, 'RESOURCE_LIMIT')
		assert.deepStrictEqual(result.keys, [])
		assert.deepStrictEqual(result.comments, [])
	})
	test('reader positions cross CRLF, tabs, sequence keys and escaped hashes in flows', () => {
		const source = 'r:\r\n  -\t a: [{x: v\\#hash, "😀": 2}, {last: 3}] # tail  \r\n     end: 4\r\n'
		const physical = source
		const result = outline(source)
		assert.deepStrictEqual(result.keys.map((key) => key.path), [
			['r'], ['r', '0', 'a'], ['r', '0', 'a', '0', 'x'],
			['r', '0', 'a', '0', '😀'], ['r', '0', 'a', '1', 'last'], ['r', '0', 'end'],
		])
		const tokens = ['r', 'a', 'x', '"😀"', 'last', 'end']
		for (const [index, token] of tokens.entries()) {
			const start = physical.indexOf(token + ':')
			const lineStart = physical.lastIndexOf('\n', start) + 1
			const line = index === 0 ? 1 : index === tokens.length - 1 ? 3 : 2
			assert.deepStrictEqual(result.keys[index].span, {
				start: { line, column: start - lineStart + 1, offset: start },
				end: { line, column: start - lineStart + token.length + 1, offset: start + token.length },
			})
			assert.strictEqual(physical.slice(result.keys[index].separator.start.offset, result.keys[index].separator.end.offset), index === 0 ? ':' : ': ')
		}
		assert.deepStrictEqual(result.comments.map((span) => physical.slice(span.start.offset, span.end.offset)), ['# tail  '])
	})
	test('the advancing reader reports comments on ignored lines and after scalar dedent', () => {
		const source = '# before\r\nr:\r\n  text: |\r\n    # literal\r\n  next: x # inline  \r\n   ignored # skipped\r\n# after\r\n'
		const result = outline(source)
		assert.deepStrictEqual(result.comments.map((span) => [span.start.line, source.slice(span.start.offset, span.end.offset)]), [[1, '# before'], [5, '# inline  '], [6, '# skipped'], [7, '# after']])
		assert.deepStrictEqual(result.keys.map((key) => key.path), [['r'], ['r', 'text'], ['r', 'next']])
	})
	test('recovery discards unfinished flow key events and retains every later duplicate', () => {
		const count = 2048
		const source = 'r:\n' + '  bad: {x: []}\n'.repeat(count) + '  after: 1\n'
		const result = outline(source)
		assert.strictEqual(result.keys.length, count + 2)
		assert.strictEqual(result.keys.slice(1, -1).every((key) => key.key === 'bad'), true)
		assert.deepStrictEqual(result.keys.at(-1)?.path, ['r', 'after'])
		assert.strictEqual(result.diagnostics.length, count)
		assert.partialDeepStrictEqual(result.diagnostics[0], { code: 'INVALID_FLOW_SYNTAX', line: 2 })
		assert.partialDeepStrictEqual(result.diagnostics.at(-1), { code: 'DUPLICATE_KEY', line: count + 1 })
	})
	test('discarded sequences occupy a null item and unreadable mappings are skipped', () => {
		const source = 'r:\n  - [[], 1]\n  - a: 1\n  - {bad: []}\n  - a: 2\n'
		assert.deepStrictEqual(paths(source), [['r'], ['r', '1', 'a'], ['r', '2', 'a']])
	})
	test('a wide mapping retains all reader positions in source order', () => {
		const source = 'r:\n' + Array.from({ length: 4000 }, (_, i) => `  k${i}: 1\n`).join('')
		const result = outline(source)
		assert.deepStrictEqual(result.diagnostics, [])
		assert.strictEqual(result.keys.length, 4001)
		for (let i = 1; i < result.keys.length; i++) {
			assert.deepStrictEqual(result.keys[i].path, ['r', `k${i - 1}`])
			assert.strictEqual(result.keys[i].span.start.line, i + 1)
			assert.ok(result.keys[i].span.start.offset > result.keys[i - 1].span.end.offset)
		}
	})
	test('a wide flow mapping reports physical offsets without reference anchors', () => {
		const source = 'r: {first: escaped\\#hash, ' + Array.from({ length: 4000 }, (_, i) => `k${i}: 1`).join(', ') + '}\n'
		const result = outline(source)
		assert.deepStrictEqual(result.diagnostics, [])
		assert.strictEqual(result.keys.length, 4002)
		const last = result.keys.at(-1)!
		assert.deepStrictEqual(last.path, ['r', 'k3999'])
		assert.strictEqual(last.span.start.offset, source.lastIndexOf('k3999'))
		assert.strictEqual(last.span.end.offset, last.span.start.offset + 5)
	})
	test('an empty quoted continuation leaves no unmatched key event for its parent', () => {
		const source = 'r:\n  outer:\n    - a: 1\n      "": 2\n      after: 3\n  sibling: 4\n'
		assert.deepStrictEqual(paths(source), [
			['r'], ['r', 'outer'], ['r', 'outer', '0', 'a'], ['r', 'outer', '0', ''],
			['r', 'outer', '0', 'after'], ['r', 'sibling'],
		])
	})
	test('malformed editor input never throws', () => {
		let seed = 42
		const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n }
		const lines = ['a: 1', 'a:', 'b: {a: 1, b: 2}', 'b: [[], 2]', 'b: |', '# comment',
			'- a: 1', '- a:', '- {a: 1}', '- b: |', '- a: {a: 2}', 'a: {a: []}', 'half', '', 'b:']
		for (let i = 0; i < 1000; i++) {
			const source = Array.from({ length: 1 + random(12) }, () => ' '.repeat(random(5)) + lines[random(lines.length)]).join('\n')
			assert.doesNotThrow(() => outline(source))
		}
	})
	test('active references retain their physical UTF-16 spans through flow and block scalar reading', () => {
		const lines = ['𐐀: value', 'a: [😀 ${𐐀}, "${quoted}"] # ${comment}',
			'body: |', '   ${𐐀}', '   ^^😀${𐐀}', "p: 'isn''t ${𐐀}'", 'q: "over', '   ${𐐀}"']
		const source = lines.join('\r\n')
		const result = outline(source)
		assert.deepStrictEqual(result.references.map(r => [r.kind, r.token, r.span.start.line]), [
			['document', '${𐐀}', 2], ['document', '${quoted}', 2], ['document', '${𐐀}', 4], ['document', '${𐐀}', 5],
			['document', '${𐐀}', 6], ['document', '${𐐀}', 8],
		])
		for (const { span, token, target } of result.references) {
			const line = lines[span.start.line - 1]
			assert.strictEqual(span.start.column, line.indexOf(token) + 1)
			assert.strictEqual(span.end.column, span.start.column + token.length)
			assert.strictEqual(source.slice(span.start.offset, span.end.offset), token)
			assert.deepStrictEqual(target, token === '${quoted}' ? undefined : { key: result.keys[0], kind: 'string' })
		}
	})
	test('document targets follow aliases within the edge budget and never index a sequence', () => {
		const result = outline('m: {x: 4}\na: ${m}\nb: ${a}\nc: ${b}\nseq: [x]\nr: ${b.x} ${c.x} ${seq.0}')
		assert.deepStrictEqual(result.references[1].target, { key: result.keys[0], kind: 'mapping' })
		assert.deepStrictEqual(result.references.slice(-3).map(r => r.target),
			[{ key: result.keys[1], kind: 'int' }, { key: result.keys[1], kind: 'int' }, undefined])
	})
	test('earlier duplicate values retain their references and target the surviving key', () => {
		const result = outline('v: before\na: ${v}\na: replaced\nv: after')
		assert.deepStrictEqual(result.references.map(r => r.target), [{ key: result.keys[3], kind: 'string' }])
	})
	test('a flow fallback records its recovered tokens once and discards abandoned mappings', () => {
		const source = 'x: yes\na: {v: ${x}, missing separator}\nb: {v: ${x}, bad: []}'
		assert.deepStrictEqual(outline(source).references.map(r => [r.span.start.line, r.target]), [[2, undefined]])
	})
	test('a discarded nested sequence contributes no reference sites', () => {
		const result = outline('x: value\nitems:\n  - [${x}]\n  - ${x}')
		assert.deepStrictEqual(result.references.map(r => r.span.start.line), [4])
	})
	test('a failed interpolation elsewhere leaves an independent definition available', () => {
		const result = outline('m: {x: 1}\nbad: text ${m}\nref: ${m.x}')
		assert.strictEqual(result.diagnostics[0].code, 'INVALID_INTERPOLATION')
		assert.deepStrictEqual(result.references[1].target, { key: result.keys[1], kind: 'int' })
	})
	test('partial tokens and missing paths have no target, selected paths need caller data', () => {
		const refs = outline('m: {a: 1}\nr: ${m.a} $(people/name) ${missing}').references
		assert.deepStrictEqual(refs.map(r => [r.kind, r.token, r.target]), [
			['document', '${m.a}', 'needs-partials'], ['partial', '$(people/name)', undefined],
			['document', '${missing}', undefined],
		])
	})
	test('an expansion limit retains physical references and clears their targets', () => {
		const input = '# comment\ns: ' + 'x'.repeat(16384) + '\nv: x${s}'
		const result = outline(input)
		assert.deepEqual(result.keys, [])
		assert.deepEqual(result.comments, [])
		assert.deepEqual(result.references.map(r => [r.token, r.target]), [['${s}', undefined]])
		assert.partialDeepStrictEqual(result.diagnostics, [{ code: 'RESOURCE_LIMIT', line: 3, token: '${s}' }])

		const recovered = outline('missing: ${absent}\n' + input)
		assert.deepEqual(recovered.diagnostics.map(d => [d.code, d.line, d.token]), [
			['UNRESOLVED_REFERENCE', 1, '${absent}'], ['RESOURCE_LIMIT', 4, '${s}'],
		])
	})
	test('references are values and diagnostics agree with strict parse', () => {
		const source = 'a: ${missing}\nb: $(absent)\n'
		assert.deepStrictEqual(paths(source), [['a'], ['b']])
		assert.partialDeepStrictEqual(outline(source).diagnostics[0], { code: 'UNRESOLVED_REFERENCE', line: 1 })
	})
})

const corpusRoot = join(import.meta.dirname, '..', '..', 'corpus')
const corpusInputs = loadSuite(corpusRoot).cases.filter((c): c is typeof c & {input: string} => typeof c.input === 'string')
for (const c of corpusInputs) {
	const { id, input } = c
	test(`outline corpus: ${id}`, () => {
		const result = outline(input)
		// outline always uses the default References call. Compare its first
		// diagnostic directly with the published outcome for that call.
		if (!c.options && !c.jsOptions && !c.inheritedMode && c.api !== 'parseCore') {
			// A case holds its outcomes as written; the decoder gives the line and column as numbers.
			const { expect } = decodeCase(c)
			const expected = 'both' in expect ? expect.both : 'strict' in expect ? expect.strict : expect.asCalled
			if (expected.error) assert.partialDeepStrictEqual(result.diagnostics[0], expected.error)
			else assert.deepEqual(result.diagnostics, [])
		}
		const physical = buffer(input)
		for (const { span, token, target } of result.references) {
			assert.strictEqual(physical.slice(span.start.offset, span.end.offset), token)
			if (target && target !== 'needs-partials') assert.ok(result.keys.includes(target.key))
		}
		for (const key of result.keys) {
			assert.strictEqual(keyFromSpan(physical.slice(key.span.start.offset, key.span.end.offset)), shown(input, key))
		}
		const visit = (node: unknown, path: string[]) => {
			if (Array.isArray(node)) { node.forEach((item, i) => visit(item, [...path, String(i)])); return }
			if (node === null || typeof node !== 'object' || node instanceof Date) return
			for (const [key, child] of Object.entries(node)) {
				const childPath = [...path, key]
				assert.strictEqual(result.keys.some((entry) => JSON.stringify(entry.path) === JSON.stringify(childPath)), true)
				visit(child, childPath)
			}
		}
		// Structural paths exclude keys synthesized by reference substitution.
		if (result.diagnostics.every(d => d.code !== 'RESOURCE_LIMIT' && d.code !== 'INVALID_DOCUMENT')) {
			// A recovered mapping can still carry keys after an erroneous line.
			let core
			try { core = parseCore(input, { strict: false }) }
			catch (error) {
				if (!(error instanceof LimaError)) throw error
			}
			if (core) visit(core, [])
		}
	})
}

test('seeded corpus edits never throw and retain valid physical spans', () => {
	let seed = 0x4c494d41
	const random = (limit: number): number => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
		return Math.floor(seed / 0x100000000 * limit)
	}
	const insertions = [':', ' ', '\n', '#', '"', "'", '{', '}', '[', ']', ',', '-', '|', '\t']
	// Sorting makes the seed independent of filesystem enumeration order.
	for (const { id, input } of [...corpusInputs].sort((a, b) => a.id.localeCompare(b.id))) {
		for (let sample = 0; sample < 4; sample++) {
			let edited = input
			const edits = 1 + random(3)
			for (let edit = 0; edit < edits; edit++) {
				const operation = random(3)
				const position = random(edited.length + 1)
				if (operation === 0) edited = edited.slice(0, position) + insertions[random(insertions.length)] + edited.slice(position)
				else if (operation === 1) edited = edited.slice(0, position) + edited.slice(position + 1 + random(4))
				else edited = edited.slice(0, position)
			}
			const context = `${id}, sample ${sample}, input ${JSON.stringify(edited)}`
			// Calling outline directly also fails the test if it throws.
			const result = outline(edited)
			const physical = buffer(edited)
			for (const key of result.keys) {
				assert.strictEqual(keyFromSpan(physical.slice(key.span.start.offset, key.span.end.offset)), shown(edited, key), context)
			}
			for (const span of [...result.keys.flatMap((key) => [key.span, key.separator]), ...result.comments]) {
				assert.strictEqual(Number.isInteger(span.start.offset) && Number.isInteger(span.end.offset), true, context)
				assert.ok(span.start.offset >= 0, context)
				assert.ok(span.end.offset >= span.start.offset, context)
				assert.ok(span.end.offset <= physical.length, context)
			}
		}
	}
})

test('an escaped dollar has no definition even when undefined names a document key', () => {
	const [ref] = outline('undefined: x\ns: $$').references
	assert.equal(ref.kind, 'escape')
	assert.equal(ref.target, undefined)
})
