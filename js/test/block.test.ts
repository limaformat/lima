import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assertLimaValue, forEachParser } from './test-helpers.ts'

forEachParser((parse) => {

describe('arrays — block sequence (dash-prefixed)', () => {
	it('parses a dash-prefixed list', () => {
		const result = parse(`
			tags:
			  - javascript
			  - webdev
		`)
		assert.deepStrictEqual(result.tags, ['javascript', 'webdev'])
	})

	it('coerces types within block arrays', () => {
		const result = parse(`
			values:
			  - 42
			  - true
			  - hello
		`)
		assert.deepStrictEqual(result.values, [42, true, 'hello'])
	})

	it('consumes the complete whitespace run after a dash', () => {
		const result = parse("values:\n  -  value\n  -   'quoted'\n  -  [1, 2]\n  -  {a: 1}\n")
		// `[1, 2]` is found after the run: a flow sequence as an item is a nested sequence, `null` (Core 1.1 §7.2)
		assertLimaValue(result.values, ['value', 'quoted', null, { a: 1 }])
	})

	it('consumes non-ASCII whitespace after a dash like /^-\\s+/', () => {
		const result = parse('values:\n  -\u00a0\u00a0[1, 2]\n  -\u00a0\u00a0[x] done\n')
		assert.deepStrictEqual(result.values, [null, '[x] done'])
	})

	it('parses an array of single-key objects', () => {
		const result = parse(`
			authors:
			  - name: Alice
			  - name: Bob
		`)
		assertLimaValue(result.authors, [{ name: 'Alice' }, { name: 'Bob' }])
	})

	it('parses an array of multi-key objects (YAML-compatible)', () => {
		const result = parse(`
			authors:
			  - name: Alice
			    affiliation: MIT
			  - name: Bob
			    affiliation: Stanford
		`)
		assertLimaValue(result.authors, [
			{ name: 'Alice', affiliation: 'MIT' },
			{ name: 'Bob',   affiliation: 'Stanford' },
		])
	})

	it('multi-key array objects support type coercion on continuation lines', () => {
		const result = parse(`
			items:
			  - label: Widget
			    count: 42
			    active: true
		`)
		assertLimaValue(result.items, [{ label: 'Widget', count: 42, active: true }])
	})

	it('bare dash with no value becomes null in the array', () => {
		const result = parse(`
			values:
			  -
			  - hello
		`)
		assert.deepStrictEqual(result.values, [null, 'hello'])
	})

	it('array item with a nested map value', () => {
		const result = parse(`
			authors:
			  - name: Alice
			    social:
			      twitter: alice
			  - name: Bob
		`)
		assertLimaValue(result.authors, [
			{ name: 'Alice', social: { twitter: 'alice' } },
			{ name: 'Bob' },
		])
	})

	it('a nested block sequence (array-in-array) becomes a single null item, non-strict (Core §7.2)', () => {
		const result = parse('a:\n  - - 1\n    - 2\n  - 3\n')
		// The entire inner sequence is consumed and represented by one null;
		// its own lines are never reinterpreted as siblings of the outer list.
		assert.deepStrictEqual(result.a, [null, 3])
	})

	it('throws on a nested block sequence in strict mode', () => {
		assert.throws(() => parse('a:\n  - - 1\n    - 2\n  - 3\n', { strict: true }), { message: /Lima/ })
	})
})

describe('maps', () => {
	it('indents by spaces only: a line indented by other whitespace is unrecognised (Core 1.1 §7.1)', () => {
		const result = parse('a:\n  b: 1\n\u00a0\u00a0c: 2\n')
		assertLimaValue(result.a, { b: 1 })
		assert.throws(() => parse('a:\n  b: 1\n\u00a0\u00a0c: 2\n', { strict: true }), { message: /Lima/ })
	})

	it('counts no ECMAScript whitespace code point but the space as indentation', () => {
		const whitespace = [
			// TAB and CR are intentionally absent: Core normalization rewrites
			// them before block indentation is measured.
			0x000b, 0x000c, 0x0020, 0x00a0, 0x1680,
			0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
			0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f,
			0x205f, 0x3000, 0xfeff,
		]
		for (const codePoint of whitespace) {
			const ws = String.fromCodePoint(codePoint)
			const result = parse(`a:\n  b: 1\n${ws}${ws}c: 2\n`)
			assertLimaValue(result.a, codePoint === 0x20 ? { b: 1, c: 2 } : { b: 1 })
		}
	})

	it('does not silently drop a mapping after Unicode-indented blank lines', () => {
		const result = parse('a:\n  b: 1\n\u00a0\u00a0\n  c: 2\n')
		assertLimaValue(result.a, { b: 1, c: 2 })
	})

	it('parses a key-value map', () => {
		const result = parse(`
			author:
			  name: Alice
			  email: alice@example.com
		`)
		assertLimaValue(result.author, { name: 'Alice', email: 'alice@example.com' })
	})

	it('coerces types in map values', () => {
		const result = parse(`
			stats:
			  count: 42
			  active: true
		`)
		assertLimaValue(result.stats, { count: 42, active: true })
	})

	it('parses two-level nesting (map in map)', () => {
		const result = parse(`
			params:
			  social:
			    twitter: alice
			    github: alice-dev
		`)
		assertLimaValue(result.params, { social: { twitter: 'alice', github: 'alice-dev' } })
	})

	it('parses three-level nesting', () => {
		const result = parse(`
			a:
			  b:
			    c: deep value
		`)
		assertLimaValue(result.a, { b: { c: 'deep value' } })
	})

	it('mixes inline values and nested maps in the same block', () => {
		const result = parse(`
			params:
			  title: Hello
			  social:
			    twitter: alice
			  weight: 1
		`)
		assertLimaValue(result.params, { title: 'Hello', social: { twitter: 'alice' }, weight: 1 })
	})

	it('nested map key with no deeper content becomes null', () => {
		const result = parse(`
			params:
			  empty:
			  title: Hello
		`)
		assertLimaValue(result.params, { empty: null, title: 'Hello' })
	})

	it('trailing whitespace after parent key colon is ignored (YAML-compatible)', () => {
		const result = parse('params:  \n  co: c/o Block\n  city: Fellbach\n')
		assertLimaValue(result.params, { co: 'c/o Block', city: 'Fellbach' })
	})

	it('trailing whitespace works at arbitrary nesting depth', () => {
		const result = parse(`
			person:
			  address:
			    street: Musterstr. 1
			    city: Berlin
			  email: test@example.com
		`)
		assertLimaValue(result.person, {
			address: { street: 'Musterstr. 1', city: 'Berlin' },
			email: 'test@example.com',
		})
	})
})

describe('key syntax', () => {
	it('accepts camelCase keys', () => {
		assertLimaValue(parse('firstName: Alice'), { firstName: 'Alice' })
	})

	it('accepts snake_case keys', () => {
		assertLimaValue(parse('first_name: Alice'), { first_name: 'Alice' })
	})

	it('accepts kebab-case keys', () => {
		assertLimaValue(parse('first-name: Alice'), { 'first-name': 'Alice' })
	})

	it('accepts keys starting with underscore', () => {
		assertLimaValue(parse('_draft: true'), { _draft: true })
	})

	it('accepts keys with a digit after the first character', () => {
		assertLimaValue(parse('h1: Heading'), { h1: 'Heading' })
	})

	it('accepts keys starting with a digit', () => {
		assertLimaValue(parse('1st: First'), { '1st': 'First' })
		assertLimaValue(parse('42: value'), { '42': 'value' })
		assertLimaValue(parse('123abc: yes'), { '123abc': 'yes' })
	})

	it('accepts uppercase keys', () => {
		assertLimaValue(parse('Title: Hello'), { Title: 'Hello' })
	})

	it('accepts ALL_CAPS keys', () => {
		assertLimaValue(parse('BASE_URL: https://example.com'), { BASE_URL: 'https://example.com' })
	})

	it('accepts namespaced keys with colon (e.g. og:title)', () => {
		assertLimaValue(parse('og:title: Hello World'), { 'og:title': 'Hello World' })
	})

	it('accepts multiple colon-separated segments', () => {
		assertLimaValue(parse('og:image:width: 1200'), { 'og:image:width': 1200 })
	})

	it('does not confuse og:title with key og and value title: ...', () => {
		const result = parse(`
			og:title: My Article
			og: plain value
		`)
		assert.strictEqual(result['og:title'], 'My Article')
		assert.strictEqual(result['og'], 'plain value')
	})
})

describe('quoted keys', () => {
	it('single-quoted key with a space', () => {
		assertLimaValue(parse("'first name': Alice"), { 'first name': 'Alice' })
	})

	it('double-quoted key with a space', () => {
		assertLimaValue(parse('"first name": Alice'), { 'first name': 'Alice' })
	})

	it('quoted key alongside unquoted keys', () => {
		const result = parse(`
			title: Hello
			'display name': World
			draft: false
		`)
		assert.strictEqual(result.title, 'Hello')
		assert.strictEqual(result['display name'], 'World')
		assert.strictEqual(result.draft, false)
	})

	it('quoted key with a colon inside — colon is not mistaken for separator', () => {
		assertLimaValue(parse("'key: with colon': value"), { 'key: with colon': 'value' })
		assertLimaValue(parse('"key: with colon": value'), { 'key: with colon': 'value' })
	})

	it('single-quoted key containing a raw newline is not recognised', () => {
		// Core §15.6 excludes U+000A from single-quoted-key characters. Both
		// physical lines are therefore unrecognised and skipped in either mode.
		assertLimaValue(parse("'a\nb': value"), {})
	})

	it('double-quoted key with an escaped quote', () => {
		assertLimaValue(parse('"a\\"b": value'), { 'a"b': 'value' })
	})

	it('a backslash directly followed by a real newline inside a double-quoted key is not a valid escape — the key does not match at all', () => {
		// No `s` flag on the underlying grammar means `.` (as in `\.`) never
		// matches a line terminator — a literal `\` + newline inside a
		// double-quoted key breaks the match entirely rather than being
		// treated as an escaped newline.
		assertLimaValue(parse('"a\\\nb": value'), {})
	})
})

describe('key with embedded colon, backtracking-dependent cases', () => {
	it('picks the rightmost colon that still allows a valid separator to follow', () => {
		assertLimaValue(parse('a:b: value'), { 'a:b': 'value' })
		assertLimaValue(parse('a:b:c:d: value'), { 'a:b:c:d': 'value' })
	})

	it('a bare key at the end of the input is null, as it is at any nested level (Core 1.1)', () => {
		// Until Core 1.1 this asserted {}: the top-level scanner wanted a newline or a space after the colon, where the
		// nested parser took the end of the input for the end of the line.
		assertLimaValue(parse('key:'), { key: null })
		assertLimaValue(parse('a: 1\nkey:', { strict: true }), { a: 1, key: null })
	})

	it('two spaces after the colon: the separator consumes one, and the value is trimmed (§4 step 3, §5.1 example)', () => {
		// Until errata 1.0.10 this asserted ' value': the top-level path left the extra spaces in, against §4 and the
		// §5.1 example `title:  Hello` → 'Hello'.
		assertLimaValue(parse('key:  value'), { key: 'value' })
	})
})

describe('quoted keys, continued', () => {
	it('quoted key with block value (array)', () => {
		const result = parse(`
			'my tags':
			  - javascript
			  - webdev
		`)
		assert.deepStrictEqual(result['my tags'], ['javascript', 'webdev'])
	})

	it('quoted key with block value (map)', () => {
		const result = parse(`
			'my author':
			  name: Alice
			  email: alice@example.com
		`)
		assertLimaValue(result['my author'], { name: 'Alice', email: 'alice@example.com' })
	})

	it('quoted key as a nested map entry', () => {
		const result = parse(`
			params:
			  'display name': Alice
			  role: editor
		`)
		assertLimaValue(result.params, { 'display name': 'Alice', role: 'editor' })
	})

	it('quoted key as the first key of a block array object item', () => {
		const result = parse(`
			authors:
			  - 'full name': Alice Doe
			    role: editor
			  - 'full name': Bob Smith
		`)
		assertLimaValue(result.authors, [
			{ 'full name': 'Alice Doe', role: 'editor' },
			{ 'full name': 'Bob Smith' },
		])
	})

	it('quoted key with type-coerced value', () => {
		assertLimaValue(parse("'my count': 42"), { 'my count': 42 })
		assert.strictEqual(typeof parse("'my count': 42")['my count'], 'number')
	})

	it('quoted key with empty string value', () => {
		assertLimaValue(parse("'empty key': ''"), { 'empty key': '' })
	})

	it('quoted key — empty content becomes null (block value)', () => {
		const result = parse(`
			'no value':
			title: Hello
		`)
		assert.strictEqual(result['no value'], null)
		assert.strictEqual(result.title, 'Hello')
	})

	it('empty string key is preserved — not skipped', () => {
		assertLimaValue(parse("'': value"), { '': 'value' })
	})

	it('double-quoted key decodes backslash escape sequences', () => {
		assertLimaValue(parse('"back\\\\slash": value'), { 'back\\slash': 'value' })
		assertLimaValue(parse('"tab\\there": x'), { 'tab\there': 'x' })
	})

	it('double-quoted key containing an escaped quote is still recognized as a key', () => {
		// A naive [^"]* key regex stops at the first *escaped* quote too,
		// failing to recognize the key at all (empty result). The key
		// content decodes \" the same as a double-quoted string value.
		assertLimaValue(parse('"say \\"hi\\"": value'), { 'say "hi"': 'value' })
	})

	it('non-strict: a space between a quoted key\'s closing quote and the colon is skipped as an unrecognized line', () => {
		assertLimaValue(parse('"first name" : Alice'), {})
	})

	it('strict: a space between a quoted key\'s closing quote and the colon throws', () => {
		assert.throws(() => parse('"first name" : Alice', { strict: true }), { message: /Lima/ })
		assert.throws(() => parse("'first name' : Alice", { strict: true }), { message: /Lima/ })
	})
})

})
