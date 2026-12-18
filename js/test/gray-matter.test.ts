import assert from 'node:assert/strict'
import { test } from 'node:test'
import matter from 'gray-matter'
import { isCallError } from '../src/api.ts'
import { limaEngine } from '../src/gray-matter/index.ts'
import { CoreWriteError, LimaError, parse, splitFrontMatter, stringifyCore, type Diagnostic, type ParseOptions } from '../src/index.ts'

// gray-matter 4.0.3 itself reads and writes each file here with the engine, and with its default YAML engine where a
// test compares the two.

function lima(options?: ParseOptions | null) {
	return { engines: { lima: limaEngine(options) }, language: 'lima' }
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

test('a file that names lima after its opening fence is read as Lima with only the engines given', () => {
	const options = { engines: { lima: limaEngine() } }
	const file = matter('---lima\ntitle: Field notes\nbyline: ${title}\n---\nBody\n', options)
	assert.deepEqual(file.data, { __proto__: null, title: 'Field notes', byline: '${title}' })
	assert.deepEqual([file.content, file.language], ['Body\n', 'lima'])
	// matter.stringify writes the opening fence without the name, and gray-matter reads such a file as YAML.
	const text = matter.stringify(file, { draft: false }, options)
	assert.equal(text, '---\ntitle: Field notes\nbyline: ${title}\ndraft: false\n---\nBody\n')
	assert.equal(matter(text, options).language, 'yaml')
})

test('a read and a stringify keep ${…}, $(…) and $$ in Core, byte for byte', () => {
	const options = lima()
	assert.equal(matter.stringify(fieldNotes, {}, options), fieldNotes)
	assert.equal(matter.stringify(matter(fieldNotes, options), { draft: false }, options),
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
		// The engine reads Core unless the mode is references.
		[{ partials: {} }, 'Core mode has no partials'],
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
	for (const lineBreak of ['\n', '\r\n']) for (const fence of ['---', '--- \t', '---lima']) {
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
	assert.deepEqual(recovered.data, { __proto__: null, draft: 'True', color: '0x1F' })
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
	cached.clearCache()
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
})
