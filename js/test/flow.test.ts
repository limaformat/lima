import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assertLimaValue, forEachParser } from './test-helpers.ts'

forEachParser((parse) => {

describe('arrays — flow sequence (inline [...])', () => {
	/**
	 * Flow sequence is the YAML 1.2 term for inline arrays written in square
	 * brackets: [a, b, c]. Also commonly called "flow array".
	 * This syntax is YAML-compatible and understood by tools like Obsidian.
	 */
	it('parses a flow sequence of strings', () => {
		assertLimaValue(parse('tags: [javascript, webdev, open-source]'), { tags: ['javascript', 'webdev', 'open-source'] })
	})

	it('coerces types within flow sequences', () => {
		assertLimaValue(parse('values: [1, true, false, hello]'), { values: [1, true, false, 'hello'] })
	})

	it('parses an empty flow sequence', () => {
		assertLimaValue(parse('tags: []'), { tags: [] })
	})

	it('produces the same result as a block sequence', () => {
		const block = parse(`
			tags:
			  - javascript
			  - webdev
		`)
		const flow = parse('tags: [javascript, webdev]')
		assert.deepStrictEqual(flow.tags, block.tags)
	})

	it('resolves references within flow sequence items', () => {
		const result = parse(`
			base: javascript
			tags: [($base), webdev]
		`)
		assert.deepStrictEqual(result.tags, ['javascript', 'webdev'])
	})

	it('handles quoted items containing commas', () => {
		assertLimaValue(parse('tags: [one, "two, three", four]'), { tags: ['one', 'two, three', 'four'] })
	})

	it('handles single-quoted items containing commas', () => {
		assertLimaValue(parse("tags: [one, 'two, three', four]"), { tags: ['one', 'two, three', 'four'] })
	})

	it('quoted numbers stay as strings — no type coercion', () => {
		assertLimaValue(parse('values: ["42", "true", unquoted]'), { values: ['42', 'true', 'unquoted'] })
	})

	it('parses null and ~ as null inside flow sequences', () => {
		assertLimaValue(parse('values: [null, ~, hello]'), { values: [null, null, 'hello'] })
	})

	it('mix of quoted and unquoted with type coercion', () => {
		assertLimaValue(parse('values: [42, "hello", true, "false"]'), { values: [42, 'hello', true, 'false'] })
	})

	it('escaped double quote inside a double-quoted item', () => {
		assertLimaValue(parse('values: ["He said \\"Hello\\"", next]'), { values: ['He said "Hello"', 'next'] })
	})

	it('escaped single quote inside a single-quoted item', () => {
		assertLimaValue(parse("values: ['it\\'s fine', next]"), { values: ["it's fine", 'next'] })
	})

	it('unclosed [ falls back to string — not parsed as flow sequence', () => {
		assertLimaValue(parse('tags: [unclosed'), { tags: '[unclosed' })
	})

	it('throws on an unclosed [ in strict mode, at the line of the opening bracket', () => {
		assert.throws(() => parse('tags: [unclosed', { strict: true }), { message: /Lima/ })
	})

	it('drops a trailing comma entirely in non-strict mode — not a trailing null item', () => {
		assertLimaValue(parse('tags: [a, b,]'), { tags: ['a', 'b'] })
	})

	it('leading/consecutive commas become null items in non-strict mode', () => {
		assertLimaValue(parse('tags: [, a,, b]'), { tags: [null, 'a', null, 'b'] })
	})

	it('throws on an empty flow sequence element in strict mode', () => {
		assert.throws(() => parse('tags: [, a]', { strict: true }), { message: /Lima/ })
	})

	it('a flow sequence may contain flow mappings one level deep', () => {
		const result = parse('menu: [{name: Home, url: /}, {name: About, url: /about}]')
		assertLimaValue(result.menu, [
			{ name: 'Home', url: '/' },
			{ name: 'About', url: '/about' },
		])
	})

	it('throws in both modes on a directly nested flow sequence (Core §7.4)', () => {
		assert.throws(() => parse('matrix: [[1, 2], [3, 4]]'), { message: /Lima/ })
		assert.throws(() => parse('matrix: [[1, 2], [3, 4]]', { strict: true }), { message: /Lima/ })
	})

	it('throws in both modes on a flow sequence nested via an intermediate flow mapping (depth 2)', () => {
		assert.throws(() => parse('a: [{key: [1,2]}]'), { message: /Lima/ })
		assert.throws(() => parse('a: [{key: [1,2]}]', { strict: true }), { message: /Lima/ })
	})

	it('parses a flow sequence as a value inside a block map', () => {
		const result = parse(`
			nav:
			  main: [home, blog]
			  footer: [autor, impressum, datenschutz]
		`)
		assertLimaValue(result.nav, {
			main: ['home', 'blog'],
			footer: ['autor', 'impressum', 'datenschutz'],
		})
	})

	it('parses a flow sequence as an inline value in a multi-key block array item', () => {
		const result = parse(`
			items:
			  - name: Widget
			    tags: [a, b, c]
		`)
		assertLimaValue(result.items, [{ name: 'Widget', tags: ['a', 'b', 'c'] }])
	})

	it('parses a flow sequence as a continuation-line value in a multi-key array item', () => {
		const result = parse(`
			items:
			  - name: Widget
			    tags: [x, y]
			    count: 1
		`)
		assertLimaValue(result.items, [{ name: 'Widget', tags: ['x', 'y'], count: 1 }])
	})
})

describe('maps — flow mapping (inline {...})', () => {
	it('parses an inline flow mapping as top-level value', () => {
		assertLimaValue(parse('author: {name: Alice, role: editor}'), { author: { name: 'Alice', role: 'editor' } })
	})

	it('coerces types within flow mappings', () => {
		assertLimaValue(parse('stats: {count: 42, active: true, ratio: 3.14}'), { stats: { count: 42, active: true, ratio: 3.14 } })
	})

	it('parses an empty flow mapping', () => {
		assertLimaValue(parse('meta: {}'), { meta: {} })
	})

	it('quoted values in flow mappings skip type coercion', () => {
		assertLimaValue(parse('meta: {count: "42", flag: "true"}'), { meta: { count: '42', flag: 'true' } })
	})

	it('resolves references within flow mapping values', () => {
		const result = parse(`
			base: alice
			author: {name: ($base), role: editor}
		`)
		assertLimaValue(result.author, { name: 'alice', role: 'editor' })
	})

	it('parses flow mapping items in a block array: - {key: val}', () => {
		const result = parse(`
			menu:
			  - {name: Home, url: /, weight: 1}
			  - {name: About, url: /about, weight: 2}
		`)
		assertLimaValue(result.menu, [
			{ name: 'Home',  url: '/',      weight: 1 },
			{ name: 'About', url: '/about', weight: 2 },
		])
	})

	it('parses flow mapping as a value within a block map', () => {
		const result = parse(`
			params:
			  author: {name: Alice, role: editor}
			  count: 1
		`)
		assertLimaValue(result.params, { author: { name: 'Alice', role: 'editor' }, count: 1 })
	})

	it('parses flow mapping as a continuation-line value in a multi-key array item', () => {
		const result = parse(`
			authors:
			  - name: Alice
			    contact: {email: alice@example.com, phone: 123}
		`)
		assertLimaValue(result.authors, [{ name: 'Alice', contact: { email: 'alice@example.com', phone: 123 } }])
	})

	it('falls back to string when {} content is not key: val pairs', () => {
		assertLimaValue(parse('note: {just some text}'), { note: '{just some text}' })
	})

	it('parses null and ~ as null inside flow mappings', () => {
		assertLimaValue(parse('meta: {a: null, b: ~, c: hello}'), { meta: { a: null, b: null, c: 'hello' } })
	})

	it('escaped double quote inside a flow mapping value', () => {
		assertLimaValue(parse('meta: {title: "He said \\"Hello\\"", count: 1}'), { meta: { title: 'He said "Hello"', count: 1 } })
	})

	it('unclosed { falls back to string — not parsed as flow mapping', () => {
		assertLimaValue(parse('meta: {key: val'), { meta: '{key: val' })
	})

	it('throws on an unclosed { in strict mode, at the line of the opening brace', () => {
		assert.throws(() => parse('meta: {key: val', { strict: true }), { message: /Lima/ })
	})

	it('drops a trailing comma entirely in non-strict mode — keeps the preceding entries', () => {
		assertLimaValue(parse('meta: {a: 1, b: 2,}'), { meta: { a: 1, b: 2 } })
	})

	it('skips a leading comma in non-strict mode — keeps the following entries', () => {
		assertLimaValue(parse('meta: {, a: 1}'), { meta: { a: 1 } })
	})

	it('throws on an empty flow mapping element in strict mode', () => {
		assert.throws(() => parse('meta: {, a: 1}', { strict: true }), { message: /Lima/ })
	})

	it('throws in both modes when a flow mapping value is itself a nested flow mapping (Core §7.5)', () => {
		assert.throws(() => parse('meta: {a: {b: 1}}'), { message: /Lima/ })
		assert.throws(() => parse('meta: {a: {b: 1}}', { strict: true }), { message: /Lima/ })
	})

	it('throws in both modes when a flow mapping value is a flow sequence', () => {
		assert.throws(() => parse('meta: {a: [1, 2]}'), { message: /Lima/ })
		assert.throws(() => parse('meta: {a: [1, 2]}', { strict: true }), { message: /Lima/ })
	})
})

})
