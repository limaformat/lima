import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assertLimaValue, forEachParser, dedent } from './test-helpers.ts'

forEachParser((parse) => {

describe('duplicate keys', () => {
	it('last value wins (silent overwrite in non-strict mode)', () => {
		const result = parse(dedent(`
			title: First
			title: Second
		`))
		assert.strictEqual(result.title, 'Second')
	})

	it('emits a duplicate-key warning via onWarning, with message and line', () => {
		const warnings: { message: string; line: number }[] = []
		parse(dedent(`
			title: First
			title: Second
		`), { onWarning: (d) => warnings.push(d) })
		assert.strictEqual(warnings.length, 1)
		assert.ok(warnings[0].message.includes('duplicate key "title"'))
		assert.strictEqual(warnings[0].line, 2)
	})

	it('never emits warnings to console.warn (Core §11.2: only via onWarning)', () => {
		const orig = console.warn
		let called = false
		console.warn = () => { called = true }
		parse(dedent(`
			title: First
			title: Second
		`))
		console.warn = orig
		assert.strictEqual(called, false)
	})

	it('throws on duplicate key in strict mode', () => {
		assert.throws(() => parse(dedent(`
			title: First
			title: Second
		`), { strict: true }), { message: /duplicate key "title"/ })
	})

	it('duplicate key error includes line number in strict mode', () => {
		assert.throws(() => parse(dedent(`
			a: 1
			b: 2
			a: 3
		`), { strict: true }), { message: /at line 3/ })
	})

	it('warns and last-value-wins for a duplicate key in a nested block mapping', () => {
		const warnings: { message: string; line: number }[] = []
		const result = parse('author:\n  name: Alice\n  name: Bob', { onWarning: (d) => warnings.push(d) })
		assertLimaValue(result.author, { name: 'Bob' })
		assert.strictEqual(warnings.length, 1)
		assert.ok(warnings[0].message.includes('duplicate key "name"'))
		assert.strictEqual(warnings[0].line, 3)
	})

	it('throws on a duplicate key in a nested block mapping in strict mode', () => {
		assert.throws(() => parse('author:\n  name: Alice\n  name: Bob', { strict: true }),
			{ message: /at line 3/ }
		)
	})

	it('warns and last-value-wins for a duplicate key in a flow mapping', () => {
		const warnings: { message: string; line: number }[] = []
		const result = parse('author: {name: Alice, name: Bob}', { onWarning: (d) => warnings.push(d) })
		assertLimaValue(result.author, { name: 'Bob' })
		assert.strictEqual(warnings.length, 1)
		assert.ok(warnings[0].message.includes('duplicate key "name"'))
	})

	it('throws on a duplicate key in a flow mapping in strict mode', () => {
		assert.throws(() => parse('author: {name: Alice, name: Bob}', { strict: true }),
			{ message: /duplicate key "name"/ }
		)
	})
})

describe('strict mode', () => {
	it('throws on unresolved pure ($key) reference', () => {
		assert.throws(() => parse('count: ($missing)', { strict: true }), { message: /Lima/ })
	})

	it('throws on unresolved (%key) partial reference', () => {
		assert.throws(() => parse('author: (%unknown)', { strict: true }), { message: /Lima/ })
	})

	it('throws on unresolved reference in interpolation', () => {
		assert.throws(() => parse('title: Hello ($ghost)!', { strict: true }), { message: /Lima/ })
	})

	it('throws on invalid flow mapping item', () => {
		assert.throws(() => parse('note: {just some text}', { strict: true }), { message: /Lima/ })
	})

	it('throws on non-whitespace content after a closing quote', () => {
		assert.throws(() => parse('title: "Hello" trailing', { strict: true }), { message: /Lima/ })
	})

	it('does not throw on non-whitespace content after a closing quote in non-strict mode', () => {
		assertLimaValue(parse('title: "Hello" trailing'), { title: '"Hello" trailing' })
	})

	it('error messages include line number', () => {
		assert.throws(() => parse('note: {just some text}', { strict: true }), { message: /at line 1/ })
		assert.throws(() => parse(dedent(`
			title: Hello
			note: {bad}
		`), { strict: true }), { message: /at line 2/ })
	})

	it('a strict-mode failure is at minimum a plain Error with a message (Core §11.3)', () => {
		let caught: unknown
		try {
			parse('note: {just some text}', { strict: true })
		} catch (e) {
			caught = e
		}
		assert.ok(caught instanceof Error)
		assert.strictEqual(typeof (caught as Error).message, 'string')
		assert.ok((caught as Error).message.length > 0)
	})

	it('does NOT throw on valid partials when passed via options', () => {
		assert.doesNotThrow(() =>
			parse('author: (%known)', { partials: { known: 'Alice' }, strict: true }))
	})

	it('does NOT throw for valid references in non-strict mode', () => {
		assertLimaValue(parse('count: ($missing)'), { count: '($missing)' })
	})

	it('supports forward references in strict mode — throws only for genuinely missing keys', () => {
		// Forward ref: key appears later → second pass resolves it, no throw
		const result = parse(dedent(`
			b: ($a)
			a: hello
		`), { strict: true })
		assert.strictEqual(result.b, 'hello')
	})

	it('throws in strict mode when a forward-ref key does not exist at all', () => {
		assert.throws(() => parse(dedent(`
			b: ($a)
			a: ($c)
		`), { strict: true }), { message: /Lima/ })
	})
})

describe('resource limits', () => {
	const nestedDoc = (depth: number): string => {
		const lines: string[] = []
		for (let level = 0; level < depth; level++) lines.push('  '.repeat(level) + 'k:')
		lines.push('  '.repeat(depth) + 'k: v')
		return lines.join('\n')
	}

	it('accepts a scalar exactly at the 16,384-code-point limit', () => {
		const result = parse(`value: ${'x'.repeat(16384)}`)
		assert.strictEqual((result.value as string).length, 16384)
	})

	it('rejects a scalar one code point over the limit', () => {
		assert.throws(() => parse(`value: ${'x'.repeat(16385)}`), { message: /Lima/ })
	})

	it('rejects an oversized scalar inside a flow sequence', () => {
		assert.throws(() => parse(`tags: [${'x'.repeat(16385)}]`), { message: /Lima/ })
	})

	it('rejects an oversized scalar inside a flow mapping', () => {
		assert.throws(() => parse(`author: {name: ${'x'.repeat(16385)}}`), { message: /Lima/ })
	})

	it('rejects an oversized scalar inside a block array item', () => {
		assert.throws(() => parse(`tags:\n  - ${'x'.repeat(16385)}`), { message: /Lima/ })
	})

	it('rejects an oversized | block scalar', () => {
		assert.throws(() => parse(`description: |\n  ${'x'.repeat(16385)}`), { message: /Lima/ })
	})

	it('accepts a key exactly at the 128-code-point limit', () => {
		const key = 'k'.repeat(128)
		assert.strictEqual(parse(`${key}: value`)[key], 'value')
	})

	it('rejects a key exceeding the 128-code-point limit', () => {
		assert.throws(() => parse(`${'k'.repeat(129)}: value`), { message: /Lima/ })
	})

	it('accepts exactly 128 top-level key entries', () => {
		const doc = Array.from({ length: 128 }, (_, i) => `k${i}: v`).join('\n')
		assert.strictEqual(Object.keys(parse(doc)).length, 128)
	})

	it('rejects more than 128 top-level key entries', () => {
		const doc = Array.from({ length: 129 }, (_, i) => `k${i}: v`).join('\n')
		assert.throws(() => parse(doc), { message: /Lima/ })
	})

	it('rejects a document exceeding the 64 KB size limit', () => {
		assert.throws(() => parse('k: ' + 'x'.repeat(70000)), { message: /Lima/ })
	})

	it('keeps the UTF-16 length shortcut below the 64 KB UTF-8 limit', () => {
		assert.doesNotThrow(() => parse('\u0800'.repeat(21845)))
	})

	it('still measures UTF-8 bytes immediately above the safe shortcut bound', () => {
		assert.throws(() => parse('\u0800'.repeat(21846)), { message: /Lima/ })
	})

	it('accepts nesting exactly at the 16-level limit', () => {
		assert.doesNotThrow(() => parse(nestedDoc(16)))
	})

	it('rejects nesting one level deeper than the limit', () => {
		assert.throws(() => parse(nestedDoc(17)), { message: /Lima/ })
	})
})

})
