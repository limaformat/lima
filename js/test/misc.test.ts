import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assertLimaValue, forEachParser } from './test-helpers.ts'
import { parseCore } from '../src/core.ts'

forEachParser((parse, limaParser) => {

describe('edge cases', () => {
	it('returns empty object for empty string', () => {
		assertLimaValue(limaParser(''), {})
	})

	it('returns empty object when no keys are found', () => {
		assertLimaValue(parse('just some text without keys'), {})
	})

	it('handles a single key without trailing newline', () => {
		assert.partialDeepStrictEqual(parse('title: Hello'), { title: 'Hello' })
	})
})

describe('input normalization', () => {
	it('normalizes CRLF line endings', () => {
		assertLimaValue(limaParser('title: Hello\r\nauthor: Alice'), { title: 'Hello', author: 'Alice' })
	})

	it('normalizes tabs to 2 spaces (block array)', () => {
		assertLimaValue(limaParser('tags:\n\t- js\n\t- ts'), { tags: ['js', 'ts'] })
	})

	it('normalizes tabs to 2 spaces (block map)', () => {
		assertLimaValue(limaParser('author:\n\tname: Alice'), { author: { name: 'Alice' } })
	})

	it('normalizes a standalone CR (not part of CRLF) to LF', () => {
		assertLimaValue(limaParser('title: Hello\rauthor: Alice'), { title: 'Hello', author: 'Alice' })
	})

	it('preserves a tab inside scalar content — only leading indentation tabs are normalized', () => {
		assertLimaValue(limaParser('value: a\tb'), { value: 'a\tb' })
	})

	it('normalizes a tab mixed with leading spaces in indentation', () => {
		assertLimaValue(limaParser('author:\n  \tname: Alice'), { author: { name: 'Alice' } })
	})

	it('fully strips a blank line consisting only of tabs (tab-expansion + trailing-space-strip interaction)', () => {
		// Regression guard: the tab-expansion pass turns an all-tab line
		// into an all-space line, which the trailing-whitespace-strip pass
		// must still catch — a naive "skip this pass if no tabs/no trailing
		// spaces up front" fastpath could miss whitespace newly created by
		// an earlier pass.
		assertLimaValue(limaParser('a: 1\n\t\t\nb: 2'), { a: 1, b: 2 })
	})
})

describe('real-world document', () => {
	it('parses a typical blog post frontmatter', () => {
		const result = parse(`
			title: My First Post
			published: 2024-03-01
			draft: false
			tags:
			  - javascript
			  - webdev
			author:
			  name: Alice
			  email: alice@example.com
		`)

		assert.partialDeepStrictEqual(result, { title: 'My First Post', draft: false })
		assert.ok(result.published instanceof Date)
		assert.deepStrictEqual(result.tags, ['javascript', 'webdev'])
		assertLimaValue(result.author, { name: 'Alice', email: 'alice@example.com' })
	})
})

})

// Outside forEachParser — CoreOptions has no `partials` field (Appendix A:
// "partials option in Core API — References Extension only"), so this
// exercises parseCore directly with an options object that bypasses that
// type constraint, the same way an untyped JS caller could. Not
// expressible as a corpus case: the schema's own `api: "core"` cases must
// not set `options.partials` (parseCore has no such option), and the
// runner's core-api branch never forwards `partials` to parseCore at all
// — so a corpus case could only ever prove the runner doesn't forward it,
// not that parseCore itself tolerates an untyped caller passing it. Same
// reasoning as R-032/R-137 in coverage/references.md.
describe('parseCore ignores an unsupported partials option', () => {
	it('produces the identical result with or without it, reference tokens still unresolved', () => {
		const withPartials = parseCore('a: (%p)\n', { partials: { p: 'Alice' } } as never)
		const withoutPartials = parseCore('a: (%p)\n')
		assert.deepStrictEqual(withPartials, withoutPartials)
		assert.strictEqual(withPartials.a, '(%p)')
	})

	it('does not throw for it even in strict mode', () => {
		assert.doesNotThrow(() => parseCore('a: (%p)\n', { strict: true, partials: { p: 'Alice' } } as never))
	})
})

describe('unrecognised key hints', () => {
	const keyGrammarHint = 'an unquoted key starts with a Unicode letter or number'

	for (const [level, input] of [
		['top level', 'x y: 2\n'],
		['nested', 'outer:\n  x y: 2\n'],
	] as const) {
		it(`names the quoted key for a spaced ${level} key with a separator (Core 1.3 Appendix E)`, () => {
			assert.throws(() => parseCore(input, { strict: true }), { message: /\(quote a key that holds spaces: 'x y':\)/ })
			try {
				parseCore(input, { strict: true })
			} catch (error) {
				assert.ok(!(error as Error).message.includes('a key needs ": " after it'))
			}
		})
	}

	it('keeps the key-grammar hint for a key that quoting alone would not mend', () => {
		assert.throws(() => parseCore('x/y: 2\n', { strict: true }), { message: new RegExp(RegExp.escape(keyGrammarHint)) })
	})
})
