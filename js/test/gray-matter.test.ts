import assert from 'node:assert/strict'
import { test } from 'node:test'
import matter from 'gray-matter'
import { isCallError } from '../src/api.ts'
import { limaEngine } from '../src/gray-matter/index.ts'
import { CoreWriteError, LimaError, parse, parseCore, splitFrontMatter, stringifyCore, type Diagnostic, type FrontMatterSplit,
	type ParseOptions } from '../src/index.ts'
import { DOCUMENT_BYTES } from '../src/limits.ts'

// gray-matter 4.0.3 itself reads and writes each file here with the engine, and with its default YAML engine where a
// test compares the two.

function lima(options?: ParseOptions | null) {
	return { engines: { lima: limaEngine(options) }, language: 'lima' }
}

// gray-matter's options for Lima, with an engine that records each text gray-matter passes to it.
function recorded(options?: ParseOptions) {
	const engine = limaEngine(options)
	const blocks: string[] = []
	const parse = (block: string) => {
		blocks.push(block)
		return engine.parse(block)
	}
	return { blocks, options: { engines: { lima: { parse, stringify: engine.stringify } }, language: 'lima' } }
}

// A file whose front matter holds a reference, a partial and an escaped dollar sign.
const fieldNotes = '---\ntitle: Field notes\nbyline: ${title} by $(author)\nprice: $$$$10\n---\n# Field notes\n'

test('matter reads the front matter as Core with the language in the options', () => {
	for (const options of [undefined, null, {}, { mode: undefined }, { mode: 'core' } as const]) {
		const file = matter(fieldNotes, lima(options))
		assert.deepEqual(file.data, { __proto__: null, title: 'Field notes', byline: '${title} by $(author)', price: '$$$$10' })
		assert.deepEqual([file.content, file.language], ['# Field notes\n', 'lima'])
	}
})

test('the engine reads its options once, as parse does, and passes over what parse passes over', () => {
	let run = false
	const hidden = Object.defineProperty({}, 'mode', { value: 'references' })
	const getter = Object.defineProperty({}, 'mode', { get() { run = true; return 'references' } })
	// A get that answers otherwise than the descriptor that parse reads.
	const proxy = new Proxy({ mode: 'core' }, { get: (target, key) => key === 'mode' ? 'references' : Reflect.get(target, key) })
	for (const options of [hidden, getter, proxy])
		assert.equal(matter(fieldNotes, lima(options)).data.byline, '${title} by $(author)')
	assert.equal(run, false)
	// A mode on Object.prototype is no option.
	Object.defineProperty(Object.prototype, 'mode', { value: 'references', configurable: true })
	try {
		assert.equal(matter(fieldNotes, lima()).data.byline, '${title} by $(author)')
	} finally {
		delete (Object.prototype as { mode?: unknown }).mode
	}
})

test('a read and a stringify keep ${…}, $(…) and $$ in Core, byte for byte', () => {
	const options = lima()
	const file = matter(fieldNotes, options)
	assert.equal(matter.stringify(file, {}, options), fieldNotes)
	assert.equal(matter.stringify(fieldNotes, {}, options), fieldNotes)
	assert.equal(matter.stringify(file, { draft: false }, options),
		'---\ntitle: Field notes\nbyline: ${title} by $(author)\nprice: $$$$10\ndraft: false\n---\n# Field notes\n')
})

test('with references, a read resolves and a stringify writes the resolved values', () => {
	const options = lima({ mode: 'references', partials: { author: 'Ada' } })
	assert.deepEqual(matter(fieldNotes, options).data,
		{ __proto__: null, title: 'Field notes', byline: 'Field notes by Ada', price: '$$10' })
	const text = matter.stringify(fieldNotes, {}, options)
	assert.equal(text, '---\ntitle: Field notes\nbyline: Field notes by Ada\nprice: $$10\n---\n# Field notes\n')
	// The escaped dollar sign is read once more on the next read.
	assert.equal(matter(text, options).data.price, '$10')
})

test('a wrong option throws when the engine is made, as parse throws it', () => {
	const wrong: [unknown, string][] = [
		['core', 'options must be a plain object'],
		[[], 'options must be a plain object'],
		[{ mode: 'yaml' }, 'unknown parse mode'],
		[{ strict: 'no' }, 'strict must be boolean'],
		[{ onWarning: [] }, 'onWarning must be a function'],
		[{ Strict: false }, 'unknown option "Strict"'],
		[{ get strict() { return true } }, 'option strict must be a data property'],
		[{ mode: null }, 'unknown parse mode'],
		// The engine reads Core unless the mode is references, and refuses partials before it reads them.
		[{ partials: {} }, 'Core mode has no partials'],
		[{ partials: { ratio: NaN } }, 'Core mode has no partials'],
		[{ mode: 'core', partials: {} }, 'Core mode has no partials'],
		[{ mode: 'references', partials: null }, 'partials must be a plain mapping'],
	]
	for (const [options, message] of wrong)
		assert.throws(() => limaEngine(options as ParseOptions), error => isCallError(error) &&
			(error as TypeError).message === `Lima: ${message}`, message)
	assert.throws(() => limaEngine({ mode: 'references', partials: { ratio: NaN } }),
		{ name: 'LimaError', code: 'INVALID_PARTIAL' })
})

test('a refused document throws LimaError with its code, at its line after the opening fence', () => {
	for (const lineBreak of ['\n', '\r\n']) for (const fence of ['---', '--- \t']) {
		const text = [fence, 'title: Field notes', 'title: Notes', '---', 'Body', ''].join(lineBreak)
		assert.throws(() => matter(text, lima()), error => error instanceof LimaError &&
			error.code === 'DUPLICATE_KEY' && error.line === 2 && error.key === 'title', JSON.stringify(text))
	}
})

test('the engine reads the lines after the opening fence with their line breaks, as splitFrontMatter gives them', () => {
	// A folded value at the end of the front matter ends with a line break only where the document does.
	const options = { mode: 'core', strict: false } as const
	for (const lineBreak of ['\n', '\r\n']) {
		const text = ['---', 'note: >', '  folded', '---', 'Body', ''].join(lineBreak)
		const split = splitFrontMatter(text)
		assert.ok(split.kind === 'present')
		assert.deepEqual(parse(split.document, options), { __proto__: null, note: 'folded\n' })
		assert.deepEqual(matter(text, lima(options)).data, parse(split.document, options))
	}
})

test("Lima reads some values as gray-matter's YAML engine does and refuses others, and writes a date as a date", () => {
	const same = '---\ncountry: no\nscale: 1.0\npublished: 2026-12-07\n---\n'
	const yaml = matter(same, {}).data
	assert.deepEqual(yaml, { country: 'no', scale: 1, published: new Date('2026-12-07T00:00:00Z') })
	assert.deepEqual({ ...matter(same, lima()).data }, yaml)

	const differs = '---\ndraft: True\ncolor: 0x1F\n---\n'
	assert.deepEqual(matter(differs, {}).data, { draft: true, color: 31 })
	assert.throws(() => matter(differs, lima()), { name: 'LimaError', code: 'UNSUPPORTED_YAML', line: 1 })
	const warnings: Diagnostic[] = []
	const recovered = matter(differs, lima({ strict: false, onWarning: warning => warnings.push(warning) }))
	// Non-strict mode reads both as the YAML engine does, with a warning each (§6 step 6).
	assert.deepEqual(recovered.data, { __proto__: null, draft: true, color: 31 })
	assert.deepEqual(warnings.map(({ code, line }) => [code, line]), [['UNSUPPORTED_YAML', 1], ['UNSUPPORTED_YAML', 2]])

	const date = { published: new Date('2026-12-07T00:00:00Z') }
	assert.equal(matter.stringify('Body', date, {}), '---\npublished: 2026-12-07T00:00:00.000Z\n---\nBody\n')
	assert.equal(matter.stringify('Body', date, lima()), '---\npublished: 2026-12-07\n---\nBody\n')
})

test("gray-matter's options, which it passes to the engine, do not reach Lima", () => {
	const engine = limaEngine()
	const passed: Record<string, unknown>[] = []
	const spy = {
		parse(block: string, options: Record<string, unknown> = {}) {
			passed.push(options)
			return Reflect.apply(engine.parse, engine, [block, options])
		},
		stringify(data: object, options: Record<string, unknown> = {}) {
			passed.push(options)
			return Reflect.apply(engine.stringify, engine, [data, options])
		},
	}
	const options = { engines: { lima: spy }, language: 'lima', mode: 'references', strict: false }
	// Read with these options, the duplicate would be no error, and options passed on whole would be a call error.
	assert.throws(() => matter('---\ntitle: Field notes\ntitle: Notes\n---\nBody\n', options),
		{ name: 'LimaError', code: 'DUPLICATE_KEY', line: 2 })
	// stringifyCore takes one argument.
	assert.equal(matter.stringify('Body', { title: 'Field notes' }, options), '---\ntitle: Field notes\n---\nBody\n')
	// gray-matter passed them to parse and to stringify.
	assert.deepEqual(passed.map(({ mode, strict }) => [mode, strict]), [['references', false], ['references', false]])
})

test('matter.stringify writes canonical Core between the fences, which matter reads back', () => {
	const data = {
		title: 'Field notes', summary: 'Two lines\nof text\n', weight: 3, scale: 1.5, draft: true, parent: null,
		published: new Date('2026-12-07T09:30:00Z'), authors: [{ name: 'Ada', country: 'NO' }], empty: {},
	}
	const text = matter.stringify('Body', data, lima())
	assert.equal(text, '---\ntitle: Field notes\nsummary: |\n  Two lines\n  of text\nweight: 3\nscale: 1.5\ndraft: true\n' +
		'parent: null\npublished: 2026-12-07T09:30:00Z\nauthors:\n  - name: Ada\n    country: "NO"\nempty: {}\n---\nBody\n')
	assert.deepEqual(matter(text, lima()).data, {
		...data, __proto__: null, authors: [{ __proto__: null, name: 'Ada', country: 'NO' }], empty: { __proto__: null },
	})
})

test('empty data writes what gray-matter writes for empty YAML data: no front matter', () => {
	for (const file of ['Body', '---\n---\nBody', '---\n# A comment\n---\nBody']) {
		assert.equal(matter.stringify(file, {}, {}), 'Body\n')
		assert.equal(matter.stringify(file, {}, lima()), 'Body\n')
	}
})

test('a value that Core cannot hold throws CoreWriteError', () => {
	const data = { title: 'Field notes', published: new Date('2026-12-07T09:30:00.500Z') }
	assert.throws(() => matter.stringify('Body', data, lima()), error => error instanceof CoreWriteError &&
		error.code === 'INVALID_VALUE' && error.path.join() === 'published')
})

test('a stringify throws for wide whitespace at the end of the front matter, which gray-matter would trim', () => {
	const summary = 'Two lines\nof text\u3000'
	assert.equal(stringifyCore({ summary }), 'summary: |-\n  Two lines\n  of text\u3000\n')
	assert.throws(() => matter.stringify('Body', { summary }, lima()),
		{ name: 'Error', message: 'Lima: gray-matter would trim U+3000 at the end of the front matter' })
	// Before another key, the value keeps its whitespace.
	const text = matter.stringify('Body', { summary, title: 'Field notes' }, lima())
	assert.equal(matter(text, lima()).data.summary, summary)
	// Trimming a last line of wide whitespace alone takes the line break before it too.
	assert.throws(() => matter.stringify('Body', { summary: 'Two lines\n\u3000' }, lima()),
		{ name: 'Error', message: 'Lima: gray-matter would trim U+3000 at the end of the front matter' })
})

test('gray-matter caches a reading only for a call without options, and reads with the engine each time', () => {
	const cached = matter as typeof matter & { cache: Record<string, unknown>; clearCache(): void }
	const text = '---\ntitle: Field notes\nbyline: ${title}\n---\nBody\n'
	const options = lima({ mode: 'references' })
	cached.clearCache()
	assert.equal(matter(text, options).data.byline, 'Field notes')
	assert.deepEqual(Object.keys(cached.cache), [])
	// A call without options reads YAML, and gray-matter caches it.
	assert.equal(matter(text).data.byline, '${title}')
	assert.deepEqual(Object.keys(cached.cache), [text])
	assert.equal(matter(text, options).data.byline, 'Field notes')
	// Without options, a tag after the opening fence selects another engine of gray-matter's own: JSON refuses YAML.
	assert.throws(() => matter('---json\ntitle: Field notes\n---\nBody\n'), SyntaxError)
	cached.clearCache()
})

test('gray-matter, not Lima, finds the fences', () => {
	const bodyOf = (split: FrontMatterSplit) => split.kind === 'present' ? split.body : split.kind
	// gray-matter closes at a line that starts with ---, and keeps the rest of it as content.
	for (const [closer, content, limaBody] of [['---oops', 'oops\nBody\n', 'malformed'], ['----', '-\nBody\n', 'malformed'],
		['--- \t', ' \t\nBody\n', 'Body\n']]) {
		const text = `---\ntitle: Field notes\n${closer}\nBody\n`
		const file = matter(text, lima())
		assert.deepEqual([file.data, file.content], [{ __proto__: null, title: 'Field notes' }, content])
		assert.equal(bodyOf(splitFrontMatter(text)), limaBody)
	}
	// With other delimiters, a line of the front matter can close it.
	const delimiters: [string, string] = ['---', 'end']
	const file = matter('---\ntitle: Field notes\nend: 1\nend\nBody\n', { ...lima(), delimiters })
	assert.deepEqual([file.data, file.content], [{ __proto__: null, title: 'Field notes' }, ': 1\nend\nBody\n'])
	// A block without a line break, such as that of a file of one line, reaches Lima whole.
	assert.throws(() => matter('---a', lima()), { name: 'LimaError', code: 'UNRECOGNIZED_LINE', line: 1 })
})

test('a block of whitespace and comments gives gray-matter\'s own {} without the engine, and no check of Lima', () => {
	const refused = ['# \ud800', '\u3000', `# ${'x'.repeat(DOCUMENT_BYTES)}`]
	for (const document of refused) assert.throws(() => parseCore(document), LimaError)
	const { blocks, options } = recorded()
	assert.deepEqual(matter('---\n---\nBody\n', options).data, {})
	for (const lineBreak of ['\n', '\r\n']) for (const document of [' \t', '# A comment', ...refused])
		assert.deepEqual(matter(['---', document, '', '---', 'Body', ''].join(lineBreak), options).data, {})
	// A line of # alone reaches the engine where lines end with LF, and not with CRLF.
	assert.deepEqual(matter('---\r\n#\r\n---\r\nBody\r\n', options).data, {})
	assert.deepEqual(blocks, [])
	assert.deepEqual(matter('---\n#\n---\nBody\n', options).data, { __proto__: null })
	assert.deepEqual(blocks, ['\n#'])
})

test('matter.stringify merges the data into a plain object before the engine writes it', () => {
	const options = lima()
	const file = matter('---\n__proto__: x\nauthor:\n  name: Ada\n  country: "NO"\n---\nBody\n', options)
	assert.deepEqual(Object.keys(file.data), ['__proto__', 'author'])
	// The merge drops the __proto__ key, which stringifyCore keeps, or sets the prototype to its value.
	assert.equal(matter.stringify(file, {}, options), '---\nauthor:\n  name: Ada\n  country: "NO"\n---\nBody\n')
	assert.equal(stringifyCore(file.data), '__proto__: x\nauthor:\n  name: Ada\n  country: "NO"\n')
	const prototype = matter('---\n__proto__: []\ntitle: Field notes\n---\nBody\n', options)
	assert.throws(() => matter.stringify(prototype, {}, options),
		{ name: 'TypeError', message: 'Lima: stringifyCore requires one mapping argument' })
	// Data replaces a key of file.data whole.
	assert.equal(matter.stringify(file, { author: { name: 'Lee' } }, options), '---\nauthor:\n  name: Lee\n---\nBody\n')
	// A Map gives no entries, and a getter runs, which stringifyCore refuses.
	assert.equal(matter.stringify('Body', new Map([['title', 'Field notes']]), options), 'Body\n')
	const getter = { get title() { return 'Field notes' } }
	assert.equal(matter.stringify('Body', getter, options), '---\ntitle: Field notes\n---\nBody\n')
	assert.throws(() => stringifyCore(getter), { name: 'CoreWriteError', code: 'INVALID_VALUE' })
	// Without options gray-matter has no lima engine. file.stringify writes as matter.stringify does.
	assert.throws(() => matter.stringify(file, {}), { message: 'gray-matter engine "lima" is not registered' })
	// @ts-expect-error gray-matter's types declare file.stringify with a language name alone.
	assert.equal(file.stringify({}, options), matter.stringify(file, {}, options))
})

test('gray-matter reads to the end of a file whose front matter is not closed, which splitFrontMatter reports', () => {
	const heading = '---\ntitle: Field notes\n\n# Field notes\n'
	// The heading reads as a Lima comment, and the content is empty.
	const file = matter(heading, lima())
	assert.deepEqual([file.data, file.content], [{ __proto__: null, title: 'Field notes' }, ''])
	assert.throws(() => matter('---\ntitle: Field notes\n\nThe body.\n', lima()),
		{ name: 'LimaError', code: 'UNRECOGNIZED_LINE', line: 3 })
	// lima check reports the finding of splitFrontMatter.
	const split = splitFrontMatter(heading)
	assert.ok(split.kind === 'malformed')
	assert.deepEqual([split.finding.id, split.finding.line, split.finding.column], ['frontmatter/unclosed', 1, 1])
	// gray-matter passes the same text as for a closed block, and the engine reads it with a final LF too.
	const { blocks, options } = recorded({ strict: false })
	for (const text of ['---\nnote: >\n  folded\n---\n', '---\nnote: >\n  folded'])
		assert.deepEqual(matter(text, options).data, { __proto__: null, note: 'folded\n' })
	assert.deepEqual(blocks, ['\nnote: >\n  folded', '\nnote: >\n  folded'])
	// So the rest of a file at the byte limit, without a final LF, is one byte over it. ASCII: a byte per character.
	const document = ['a', 'b', 'c', 'd'].map(key => `${key}: ${'x'.repeat(16380)}`).join('\n') + 'x'
	assert.equal(document.length, DOCUMENT_BYTES)
	assert.equal(Object.keys(parseCore(document)).length, 4)
	assert.throws(() => matter(`---\n${document}`, lima()), { name: 'LimaError', code: 'RESOURCE_LIMIT' })
})
