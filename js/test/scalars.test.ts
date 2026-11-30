import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assertLimaValue, forEachParser } from './test-helpers.ts'

forEachParser((parse, limaParser) => {

describe('strings', () => {
	it('parses a single-line string', () => {
		assertLimaValue(parse('title: Hello World'), { title: 'Hello World' })
	})

	it('parses multiple keys', () => {
		const result = parse(`
			title: Hello
			author: Alice
		`)
		assert.partialDeepStrictEqual(result, { title: 'Hello', author: 'Alice' })
	})

	it('strips inline comments from single-line values', () => {
		const result = parse('title: Hello World  # this is a comment')
		assert.strictEqual(result.title, 'Hello World')
	})

	it('strips # at the start of a value — result is null (empty value)', () => {
		const result = parse('note: # this whole value is a comment')
		assert.strictEqual(result.note, null)
	})

	it('keeps \\# as a literal # (escaped)', () => {
		const result = parse('tag: \\# not a comment')
		assert.strictEqual(result.tag, '# not a comment')
	})

	it('an inline value never implicitly continues onto the next line (Core §6.1.5)', () => {
		// Core §6.1.5: "Multi-line strings require an explicit `|` marker on
		// the first line." An indented line with no key of its own, following
		// an inline (`: `) value, is not part of that value — it is
		// unrelated top-level content, silently skipped per §4. The legacy
		// parser used to implicitly merge such lines into the value; that is
		// not frozen-spec behavior.
		const result = parse(`
			description: First line.
			  Second line.
		`)
		assert.strictEqual(result.description, 'First line.')
	})

	it('an inline value followed by an indented line throws in strict mode (Core 1.1 §7.1 rule 5)', () => {
		// Until Core 1.1 the line was skipped in strict mode too, as an unrecognised line (Core 1.0 §4).
		assert.throws(() => parse('description: First line.\n  Second line.', { strict: true }),
			{ message: /unexpected indentation at line 2/ },
		)
	})

	it('supports | as explicit block scalar — trims all lines equally', () => {
		const result = parse(`
			description: |
			  First line.
			  Second line.
		`)
		assert.strictEqual(result.description, 'First line.\nSecond line.')
	})

	it('> is a plain unquoted string, not a block scalar marker (Core 1.0 excludes >)', () => {
		assertLimaValue(parse('desc: >'), { desc: '>' })
	})

	it('a freetext line after `>` is silently dropped in non-strict mode', () => {
		const result = parse('desc: >\n  Hello\n  World')
		assert.strictEqual(result.desc, '>')
	})

	it('`>` throws at its own line in strict mode, naming `|` and `^^` (Core 1.3 §6.1.6)', () => {
		assert.throws(() => parse('desc: >\n  Hello\n  World', { strict: true }),
			{ message: /Lima: YAML block scalar header ">" at line 1 \(Lima writes "\|", and "\^\^" to join lines\)/ },
		)
	})

	it('attaches a line beginning with ^^ to the preceding line (Core §6.1.6)', () => {
		// The continuation marker leads the line it attaches, not trails the
		// line it attaches to — Core 1.0 changed this from the older
		// trailing-^^ convention.
		const result = parse(`
			description: |
			  This is a very long sentence that
			  ^^continues on the next line as one.
			  And this is a new line.
		`)
		assert.strictEqual(result.description, 'This is a very long sentence that continues on the next line as one.\nAnd this is a new line.')
	})

	it('^^ on the first line is ignored — content is kept, marker stripped', () => {
		const result = parse(`
			description: |
			  ^^First line.
			  Second line.
		`)
		// ^^ on line 0 has nothing to append to — marker stripped, content kept
		assert.strictEqual(result.description, 'First line.\nSecond line.')
	})

	it('^^ alone on a line is dropped without adding trailing space', () => {
		const result = parse(`
			description: |
			  First line.
			  ^^
			  Second line.
		`)
		// bare ^^ has no content to contribute — previous line must not gain a trailing space
		assert.strictEqual(result.description, 'First line.\nSecond line.')
	})

	it('^^ has no special meaning outside a | block', () => {
		const result = parse('description: This line ends with ^^')
		assert.strictEqual(result.description, 'This line ends with ^^')
	})

	it('preserves an internal blank line inside a | block scalar as an empty string (Core §6.1.5)', () => {
		const result = parse('description: |\n  Line one.\n\n  Line two.\n')
		assert.strictEqual(result.description, 'Line one.\n\nLine two.')
	})

	it('strips trailing blank lines at the end of a | block scalar but keeps internal ones', () => {
		const result = parse('description: |\n  Line one.\n\n\nnext: value\n')
		assert.strictEqual(result.description, 'Line one.')
		assert.strictEqual(result.next, 'value')
	})

	it('indented freetext with no | marker and no colon yields null in non-strict mode (Core §6.1.5/§10.1)', () => {
		assertLimaValue(parse('value:\n  freetext\n'), { value: null })
	})

	it('indented freetext with no | marker and no colon throws in strict mode', () => {
		assert.throws(() => parse('value:\n  freetext\n', { strict: true }), { message: /Lima/ })
	})

	it('# after text in an unquoted URL is text (Core 1.3 §4)', () => {
		assertLimaValue(parse('link: https://example.com/page#section'), { link: 'https://example.com/page#section' })
		assertLimaValue(parse('link: https://example.com/page #section'), { link: 'https://example.com/page' })
	})

	it('# inside a quoted string is preserved — not treated as a comment', () => {
		assertLimaValue(parse('link: "https://example.com/page#section"'), { link: 'https://example.com/page#section' })
		assertLimaValue(parse("link: 'https://example.com/page#section'"), { link: 'https://example.com/page#section' })
	})

	it('quoted string with # followed by an actual comment', () => {
		assertLimaValue(parse('link: "https://example.com/page#section" # comment'), { link: 'https://example.com/page#section' })
	})

	it('\\# in an unquoted value is preserved as a literal #', () => {
		assertLimaValue(parse('link: https://example.com/page\\#section'), { link: 'https://example.com/page#section' })
	})
})

describe('quoted strings', () => {
	it('strips double quotes from a top-level value', () => {
		assertLimaValue(parse('title: "Hello, World!"'), { title: 'Hello, World!' })
	})

	it('strips single quotes from a top-level value', () => {
		assertLimaValue(parse("title: 'Hello, World!'"), { title: 'Hello, World!' })
	})

	it('keeps quoted number as string — no type coercion', () => {
		assertLimaValue(parse('count: "42"'), { count: '42' })
		assert.strictEqual(typeof parse('count: "42"').count, 'string')
	})

	it('keeps quoted boolean as string — no type coercion', () => {
		assertLimaValue(parse('flag: "true"'), { flag: 'true' })
	})

	it('keeps quoted null as string — no type coercion', () => {
		assertLimaValue(parse('field: "null"'), { field: 'null' })
	})

	it('strips quotes in a block map value', () => {
		const result = parse(`
			author:
			  name: "Alice Doe"
			  role: 'editor'
		`)
		assertLimaValue(result.author, { name: 'Alice Doe', role: 'editor' })
	})

	it('strips quotes in a block array item value', () => {
		const result = parse(`
			authors:
			  - name: "Alice Doe"
			  - name: 'Bob'
		`)
		assertLimaValue(result.authors, [{ name: 'Alice Doe' }, { name: 'Bob' }])
	})

	it('strips quotes in a plain block array scalar', () => {
		const result = parse(`
			tags:
			  - "hello world"
			  - 'foo bar'
			  - plain
		`)
		assert.deepStrictEqual(result.tags, ['hello world', 'foo bar', 'plain'])
	})

	it('title with colon stays intact when quoted', () => {
		assertLimaValue(parse('title: "YAML: A Primer"'), { title: 'YAML: A Primer' })
	})

	it('unescapes \\" in a top-level double-quoted scalar', () => {
		assertLimaValue(parse('title: "He said \\"Hello\\""'), { title: 'He said "Hello"' })
	})

	it('unescapes \\\' in a top-level single-quoted scalar', () => {
		assertLimaValue(parse("title: 'it\\'s fine'"), { title: "it's fine" })
	})

	it('decodes \\n in double-quoted string to real newline', () => {
		assertLimaValue(parse('desc: "line 1\\nline 2"'), { desc: 'line 1\nline 2' })
	})

	it('decodes \\t in double-quoted string to real tab', () => {
		assertLimaValue(parse('code: "a\\tb"'), { code: 'a\tb' })
	})

	it('decodes \\uXXXX in double-quoted string to Unicode character', () => {
		assertLimaValue(parse('sym: "\\u00e9"'), { sym: 'é' })
		assertLimaValue(parse('sym: "caf\\u00e9"'), { sym: 'café' })
	})

	it('decodes \\xXX in double-quoted string', () => {
		assertLimaValue(parse('sym: "\\x41"'), { sym: 'A' })
	})

	it('decodes \\UXXXXXXXX (8-hex supplementary codepoint) in double-quoted string', () => {
		assertLimaValue(parse('emoji: "\\U0001F600"'), { emoji: '😀' })
	})

	it('treats \\0 as an unknown escape, not a null character (Core Appendix A)', () => {
		assertLimaValue(parse('v: "a\\0b"'), { v: 'a\\0b' })
		assert.throws(() => parse('v: "a\\0b"', { strict: true }), { message: /Lima/ })
	})

	it('leaves an out-of-range \\U codepoint intact instead of throwing a raw RangeError', () => {
		// String.fromCodePoint throws natively for values beyond U+10FFFF —
		// this must surface as the normal invalid-escape fallback/throw, not
		// an uncaught native error.
		assertLimaValue(parse('v: "a\\U00110000b"'), { v: 'a\\U00110000b' })
		assert.throws(() => parse('v: "a\\U00110000b"', { strict: true }), { message: /Lima/ })
	})

	it('leaves a \\uXXXX UTF-16 surrogate (U+D800–U+DFFF) intact instead of decoding it', () => {
		assertLimaValue(parse('v: "a\\ud800b"'), { v: 'a\\ud800b' })
		assert.throws(() => parse('v: "a\\ud800b"', { strict: true }), { message: /Lima/ })
	})

	it('does NOT decode \\n in single-quoted string — backslash is literal', () => {
		assertLimaValue(parse("desc: 'line 1\\nline 2'"), { desc: 'line 1\\nline 2' })
	})

	it('decodes escape sequences in double-quoted flow sequence items', () => {
		assertLimaValue(parse('lines: ["a\\nb", "c\\td"]'), { lines: ['a\nb', 'c\td'] })
	})

	it('decodes escape sequences in double-quoted flow mapping values', () => {
		assertLimaValue(parse('meta: {title: "a\\nb"}'), { meta: { title: 'a\nb' } })
	})

	it('decodes escape sequences in double-quoted block array items', () => {
		const result = parse(`
			lines:
			  - "a\\nb"
			  - "c\\td"
		`)
		assert.deepStrictEqual(result.lines, ['a\nb', 'c\td'])
	})
})

describe('type coercion', () => {
	it('parses true as boolean', () => {
		assertLimaValue(parse('draft: true'), { draft: true })
	})

	it('parses false as boolean', () => {
		assertLimaValue(parse('draft: false'), { draft: false })
	})

	it('boolean coercion is case-sensitive (Core §6.3) — only lowercase true/false qualify', () => {
		assertLimaValue(parse('a: True\nb: TRUE\nc: yes\nd: no\n'), {
			a: 'True', b: 'TRUE', c: 'yes', d: 'no',
		})
	})

	it('parses integers as number', () => {
		assertLimaValue(parse('count: 42'), { count: 42 })
	})

	it('parses floats as number', () => {
		assertLimaValue(parse('rating: 3.14'), { rating: 3.14 })
	})

	it('parses ISO date strings as Date (UTC midnight)', () => {
		const result = parse('published: 2024-03-01')
		assert.ok(result.published instanceof Date)
		assert.strictEqual((result.published as Date).toISOString(), '2024-03-01T00:00:00.000Z')
	})

	it('parses ISO datetime strings as UTC', () => {
		const result = parse('published: 2024-10-10T09:00:00')
		assert.ok(result.published instanceof Date)
		assert.strictEqual((result.published as Date).getUTCHours(), 9)
	})

	it('keeps email addresses as strings (contains @)', () => {
		const result = parse('email: alice@example.com')
		assert.strictEqual(result.email, 'alice@example.com')
		assert.strictEqual(typeof result.email, 'string')
	})

	it('keeps plain strings as strings', () => {
		assertLimaValue(parse('slug: my-article'), { slug: 'my-article' })
	})

	it('parses scientific notation as number', () => {
		assertLimaValue(parse('weight: 1e10'), { weight: 1e10 })
		assert.strictEqual(typeof parse('weight: 1e10').weight, 'number')
	})

	it('keeps "Infinity" as string — not a finite number', () => {
		assertLimaValue(parse('val: Infinity'), { val: 'Infinity' })
		assert.strictEqual(typeof parse('val: Infinity').val, 'string')
	})

	it('parses negative integers as number', () => {
		assertLimaValue(parse('weight: -1'), { weight: -1 })
	})

	it('parses negative floats as number', () => {
		assertLimaValue(parse('temp: -3.14'), { temp: -3.14 })
	})

	it('keeps version strings as strings (date-like but not a date)', () => {
		assertLimaValue(parse('version: 1.2.3'), { version: '1.2.3' })
	})

	it('keeps hex literals as strings — not converted to number (YAML 1.2 compatible)', () => {
		assertLimaValue(parse('color: 0xFF0000'), { color: '0xFF0000' })
		assert.strictEqual(typeof parse('color: 0xFF0000').color, 'string')
		assertLimaValue(parse('value: 0XFF'), { value: '0XFF' })
	})

	it('keeps octal literals as strings — not converted to number (YAML 1.2 compatible)', () => {
		assertLimaValue(parse('perm: 0o755'), { perm: '0o755' })
		assert.strictEqual(typeof parse('perm: 0o755').perm, 'string')
		assertLimaValue(parse('perm: 0O644'), { perm: '0O644' })
	})

	it('keeps binary literals as strings — not converted to number (YAML 1.2 compatible)', () => {
		assertLimaValue(parse('flags: 0b1010'), { flags: '0b1010' })
		assert.strictEqual(typeof parse('flags: 0b1010').flags, 'string')
		assertLimaValue(parse('flags: 0B1111'), { flags: '0B1111' })
	})

	it('parses leading decimal point as number (JSON5-compatible shorthand)', () => {
		assertLimaValue(parse('ratio: .5'), { ratio: 0.5 })
		assert.strictEqual(typeof parse('ratio: .5').ratio, 'number')
		assertLimaValue(parse('neg: -.5'), { neg: -0.5 })
	})

	it('rejects a non-zero leading zero (Core §6.4.1 grammar) — remains a string', () => {
		assertLimaValue(parse('v: 01'), { v: '01' })
		assertLimaValue(parse('v: 007'), { v: '007' })
	})

	it('rejects a trailing decimal point with no digits — remains a string', () => {
		assertLimaValue(parse('v: 1.'), { v: '1.' })
	})

	it('rejects an explicit plus sign — remains a string', () => {
		assertLimaValue(parse('v: +42'), { v: '+42' })
	})

	it('accepts the safe-integer boundary values (±(2^53-1)) as numbers', () => {
		assertLimaValue(parse('v: 9007199254740991'), { v: 9007199254740991 })
		assertLimaValue(parse('v: -9007199254740991'), { v: -9007199254740991 })
	})

	it('falls back to string for an integer outside the safe-integer range', () => {
		const result = parse('v: 9007199254740993')
		assert.strictEqual(result.v, '9007199254740993')
		assert.strictEqual(typeof result.v, 'string')
	})

	it('normalizes -0 and -0.0 to positive zero (Core §6.4.2)', () => {
		assert.strictEqual(Object.is(parse('v: -0').v, -0), false)
		assert.strictEqual(parse('v: -0').v, 0)
		assert.strictEqual(Object.is(parse('v: -0.0').v, -0), false)
		assert.strictEqual(parse('v: -0.0').v, 0)
	})

	it('falls back to string on float overflow to a non-finite value in non-strict mode', () => {
		const result = parse('v: 1e400')
		assert.strictEqual(result.v, '1e400')
		assert.strictEqual(typeof result.v, 'string')
	})

	it('throws on float overflow to a non-finite value in strict mode', () => {
		assert.throws(() => parse('v: 1e400', { strict: true }), { message: /Lima/ })
	})

	it('falls back to string when a non-zero float underflows to zero in non-strict mode', () => {
		const result = parse('v: 1e-400')
		assert.strictEqual(result.v, '1e-400')
		assert.strictEqual(typeof result.v, 'string')
	})

	it('throws when a non-zero float underflows to zero in strict mode', () => {
		assert.throws(() => parse('v: 1e-400', { strict: true }), { message: /Lima/ })
	})

	it('accepts a non-zero subnormal float as a number in both modes', () => {
		assertLimaValue(parse('v: 5e-320'), { v: 5e-320 })
		assertLimaValue(parse('v: 5e-320', { strict: true }), { v: 5e-320 })
	})
})

describe('multi-line edge cases', () => {
	/**
	 * Core §6.1.5: the content indentation is the smallest number of leading
	 * spaces among all non-empty content lines, and exactly that amount is
	 * removed from every line — there is no cap tied to the key's length.
	 * Content indented 8 spaces has all 8 removed.
	 */
	it('pipe block: removes the full common indentation regardless of key length', () => {
		const result = parse(`
			key: |
			        line1
			        line2
		`)
		assert.strictEqual(result.key, 'line1\nline2')
	})

	/**
	 * Core §6.1.5 requires an explicit `|` marker for a multi-line string.
	 * An inline value's indented follow-on lines are not part of it (see
	 * the "an inline value never implicitly continues" test above) — only
	 * the first line is ever the value.
	 */
	it('an inline value takes only its first line, even with further indented lines', () => {
		const result = parse(`
			description: first line
			  second line
			  third line
		`)
		assert.strictEqual(result.description, 'first line')
	})

	it('pipe block with uniform indentation: all lines trimmed equally', () => {
		const result = parse(`
			text: |
			  alpha
			  beta
			  gamma
		`)
		assert.strictEqual(result.text, 'alpha\nbeta\ngamma')
	})
})

describe('null type', () => {
	it('parses "null" as null', () => {
		assertLimaValue(parse('field: null'), { field: null })
	})

	it('parses "~" as null (YAML shorthand)', () => {
		assertLimaValue(parse('field: ~'), { field: null })
	})

	it('empty value (key with only whitespace) returns null', () => {
		const result = parse('field: \ntitle: Hello')
		assert.strictEqual(result.field, null)
		assert.strictEqual(result.title, 'Hello')
	})

	it('null is falsy', () => {
		const result = parse('field: null')
		assert.ok(!result.field)
	})

	it('null in a map value', () => {
		const result = parse(`
			meta:
			  draft: null
			  title: Hello
		`)
		assertLimaValue(result.meta, { draft: null, title: 'Hello' })
	})

	it('null in a block array', () => {
		const result = parse(`
			values:
			  - null
			  - hello
		`)
		assert.deepStrictEqual(result.values, [null, 'hello'])
	})

	it('top-level key with no value (bare colon) becomes null', () => {
		const result = limaParser('empty:\ntitle: Hello')
		assert.strictEqual(result.empty, null)
		assert.strictEqual(result.title, 'Hello')
	})
})

describe('comments', () => {
	it('skips a top-level comment line', () => {
		const result = parse('# this is a comment\ntitle: Hello')
		assertLimaValue(result, { title: 'Hello' })
	})

	it('does not add # comment line as a key', () => {
		const result = parse('# key: value\ntitle: Hello')
		assertLimaValue(result, { title: 'Hello' })
		assert.ok(!Object.keys(result).includes('# key'))
	})

	it('skips comment lines at any indentation level in a map', () => {
		const result = parse(`
			site:
			  # base: /test
			  language: de
		`)
		assertLimaValue(result.site, { language: 'de' })
		assert.ok(!Object.keys(result.site as Record<string, unknown>).includes('# base'))
	})

	it('skips comment lines inside a block array', () => {
		const result = parse(`
			tags:
			  # ignored
			  - javascript
			  - webdev
		`)
		assert.deepStrictEqual(result.tags, ['javascript', 'webdev'])
	})

	it('skips multiple consecutive comment lines', () => {
		const result = parse(`
			# comment 1
			# comment 2
			title: Hello
			# comment 3
			lang: de
		`)
		assertLimaValue(result, { title: 'Hello', lang: 'de' })
	})

	it('inline comment on a value is still stripped', () => {
		const result = parse('title: Hello # inline comment')
		assert.strictEqual(result.title, 'Hello')
	})

	it('strips an inline comment on a value inside a nested block mapping (Core §8)', () => {
		const result = parse('author:\n  name: Alice   # comment\n  role: editor\n')
		assertLimaValue(result.author, { name: 'Alice', role: 'editor' })
	})

	it('strips an inline comment on an array-item continuation key value', () => {
		const result = parse('authors:\n  - name: Alice\n    role: editor   # comment\n')
		assertLimaValue(result.authors, [{ name: 'Alice', role: 'editor' }])
	})
})

describe('dates — UTC parsing', () => {
	it('applies +HH:MM offset and converts to UTC', () => {
		const result = parse('published: 2026-04-09T16:00+02:00')
		assert.ok(result.published instanceof Date)
		// 16:00 CET (UTC+2) → 14:00 UTC
		assert.strictEqual((result.published as Date).toISOString(), '2026-04-09T14:00:00.000Z')
	})

	it('applies -HH:MM offset and converts to UTC', () => {
		const result = parse('published: 2026-04-09T16:00-08:00')
		assert.ok(result.published instanceof Date)
		// 16:00 PST (UTC-8) → next-day 00:00 UTC
		assert.strictEqual((result.published as Date).toISOString(), '2026-04-10T00:00:00.000Z')
	})

	it('keeps Z suffix unchanged — time already UTC', () => {
		const result = parse('published: 2026-04-09T14:33Z')
		assert.ok(result.published instanceof Date)
		assert.strictEqual((result.published as Date).toISOString(), '2026-04-09T14:33:00.000Z')
	})

	it('parses YYYY/MM/DD HH:MM:SS as UTC (month and day must be two digits)', () => {
		const result = parse('published: 2026/05/21 11:00:32')
		assert.ok(result.published instanceof Date)
		assert.strictEqual((result.published as Date).toISOString(), '2026-05-21T11:00:32.000Z')
	})

	it('rejects a single-digit month/day in slash format (Core §6.5.1) — remains a string', () => {
		// Unlike the German format, slash format requires exactly two digits.
		assert.strictEqual(parse('published: 2026/5/21').published, '2026/5/21')
	})

	it('parses DD.MM.YYYY HH:MM as UTC', () => {
		const result = parse('published: 10.3.2026 14:33')
		assert.ok(result.published instanceof Date)
		assert.strictEqual((result.published as Date).toISOString(), '2026-03-10T14:33:00.000Z')
	})

	it('rejects a space-separated ISO datetime (Core §6.5.1: T is required) — remains a string', () => {
		const result = parse('published: 2026-04-09 16:00')
		assert.ok(!(result.published instanceof Date))
		assert.strictEqual(result.published, '2026-04-09 16:00')
	})

	it('parses pre-epoch dates correctly (before 1970-01-01)', () => {
		const result = parse('landing: 1969-07-20')
		assert.ok(result.landing instanceof Date)
		assert.strictEqual((result.landing as Date).toISOString(), '1969-07-20T00:00:00.000Z')
	})

	it('invalid date that matches pre-check falls back to string, not Invalid Date', () => {
		const result = parse('date: 2024-99-99')
		assert.ok(!(result.date instanceof Date))
		assert.strictEqual(result.date, '2024-99-99')
	})

	it('rejects Feb 29 in a non-leap year — remains a string, not silently rolled to March 1 (Core §6.5.2)', () => {
		const result = parse('date: 2023-02-29')
		assert.ok(!(result.date instanceof Date))
		assert.strictEqual(result.date, '2023-02-29')
	})

	it('accepts Feb 29 in a leap year, including the divisible-by-400 rule', () => {
		assert.strictEqual((parse('date: 2024-02-29').date as Date).toISOString(), '2024-02-29T00:00:00.000Z')
		assert.strictEqual((parse('date: 2000-02-29').date as Date).toISOString(), '2000-02-29T00:00:00.000Z')
	})

	it('rejects a day beyond the month length — remains a string, not silently rolled forward', () => {
		assert.strictEqual(parse('date: 2024-02-30').date, '2024-02-30')
		assert.strictEqual(parse('date: 2024-04-31').date, '2024-04-31')
	})

	it('throws on an invalid calendar date in strict mode', () => {
		assert.throws(() => parse('date: 2024-02-30', { strict: true }), { message: /Lima/ })
	})

	it('rejects an offset minute other than 00 when the offset hour is the ±14:00 boundary', () => {
		const result = parse('date: 2024-03-01T09:00+14:01')
		assert.ok(!(result.date instanceof Date))
		assert.strictEqual(result.date, '2024-03-01T09:00+14:01')
	})

	it('accepts the ±14:00 offset boundary itself', () => {
		assert.strictEqual((parse('date: 2024-03-01T09:00+14:00').date as Date).toISOString(), '2024-02-29T19:00:00.000Z')
		assert.strictEqual((parse('date: 2024-03-01T09:00-14:00').date as Date).toISOString(), '2024-03-01T23:00:00.000Z')
	})

	it('rejects a UTC Instant that falls outside years 0001-9999 after applying the offset (Core §6.5.3)', () => {
		assert.strictEqual(parse('date: 0001-01-01T00:00+14:00').date, '0001-01-01T00:00+14:00')
		assert.strictEqual(parse('date: 9999-12-31T23:59-14:00').date, '9999-12-31T23:59-14:00')
	})

	it('throws when the UTC Instant falls outside years 0001-9999 in strict mode', () => {
		assert.throws(() => parse('date: 0001-01-01T00:00+14:00', { strict: true }), { message: /Lima/ })
	})
})

})
