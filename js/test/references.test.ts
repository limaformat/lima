import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { assertLimaValue, forEachParser } from './test-helpers.ts'

forEachParser((parse) => {

describe('references', () => {
	it('resolves ($key) to a preceding property', () => {
		const result = parse(`
			firstName: Alice
			fullName: ($firstName)
		`)
		assert.strictEqual(result.fullName, 'Alice')
	})

	it('resolves (%key) to a provided partial', () => {
		const result = parse('author: (%defaultAuthor)', {
			partials: { defaultAuthor: 'Alice' },
		})
		assert.strictEqual(result.author, 'Alice')
	})

	it('resolves a document reference with a dotted path through nested mappings', () => {
		const result = parse(`
			site:
			  default:
			    claim: Great blog
			result: ($site.default.claim)
		`)
		assert.strictEqual(result.result, 'Great blog')
	})

	it('resolves a partial reference with a literal slash in the key (namespacing, not traversal)', () => {
		const result = parse('a: (%persons/alice)', {
			partials: { 'persons/alice': 'Alice' },
		})
		assert.strictEqual(result.a, 'Alice')
	})

	it('does not treat a dotted partial path as valid — partials are flat, not traversable (References Appendix)', () => {
		const result = parse('a: (%foo.bar)', {
			partials: { 'foo.bar': 'nope', foo: { bar: 'nested' } },
		})
		assert.strictEqual(result.a, '(%foo.bar)')
	})

	it('does not resolve a bare %key without parentheses — the shorthand was removed (References Appendix)', () => {
		const person = { name: 'Alice', url: 'https://alice.example' }
		const result = parse('author: %persons/alice', {
			partials: { 'persons/alice': person },
		})
		assert.strictEqual(result.author, '%persons/alice')
	})

	it('does not treat %key with spaces as a partial reference', () => {
		const result = parse('note: 100% done', { partials: { done: 'nope' } })
		assert.strictEqual(result.note, '100% done')
	})

	it('a bare %key with no matching partial is unaffected either way, since bare %key is never a reference', () => {
		const result = parse('author: %unknown', { partials: {} })
		assert.strictEqual(result.author, '%unknown')
	})

	it('resolves a partial reference even when the partial value itself contains reference-like text (References §3.8)', () => {
		// A partial's string content is always literal — the resolution
		// phases must not scan into it looking for active tokens. Before this
		// was fixed, isReferenceFree() recursively inspected the partial's
		// nested string for a "($...)" substring and wrongly treated the
		// whole partial as "not yet resolvable", so `person` never resolved
		// at all.
		const result = parse('person: (%author)', {
			partials: { author: { name: '($defaultName)' } },
		})
		assertLimaValue(result.person, { name: '($defaultName)' })
	})

	it('does not resolve or throw on reference-like text embedded in an interpolated partial string', () => {
		const result = parse('label: Hi (%name)!', { partials: { name: '($weird)' } })
		assert.strictEqual(result.label, 'Hi ($weird)!')
	})

	it('joins a partial array containing reference-like string elements literally in interpolation', () => {
		const result = parse('label: Items: (%arr)', { partials: { arr: ['($a)', 'b', '($c)'] } })
		assert.strictEqual(result.label, 'Items: ($a), b, ($c)')
	})

	it('throws in both modes when an array-valued reference is inserted as a sequence item — array spreading was removed (References Appendix)', () => {
		const doc = `
			keywords:
			  - (%baseTags)
			  - extra
		`
		const opts = { partials: { baseTags: ['javascript', 'webdev'] } }
		assert.throws(() => parse(doc, opts), { message: /Lima/ })
		assert.throws(() => parse(doc, { ...opts, strict: true }), { message: /Lima/ })
	})

	it('interpolates references embedded in a string', () => {
		const result = parse(`
			name: Alice
			greeting: Hello ($name)!
		`)
		assert.strictEqual(result.greeting, 'Hello Alice!')
	})

	it('interpolates a UTC Instant as an RFC 3339 string with seconds and Z, not the local Date.toString() form (References §3.5)', () => {
		const result = parse('d: 2024-03-01T09:00:00+02:00\nlabel: Value: ($d)\n')
		assert.strictEqual(result.label, 'Value: 2024-03-01T07:00:00Z')
	})

	it('interpolates a reference to null as an empty string, not "null" or unresolved fallback (Core §3.5)', () => {
		const result = parse('n: null\nlabel: before ($n) after\n')
		assert.strictEqual(result.label, 'before  after')
	})

	it('joins array elements in interpolation, rendering a null element as an empty string', () => {
		const result = parse('a: [1, null, 3]\nlabel: Items: ($a)\n')
		assert.strictEqual(result.label, 'Items: 1, , 3')
	})

	it('interpolates multiple references in one string', () => {
		const result = parse(`
			first: John
			last: Doe
			full: ($first) ($last)
		`)
		assert.strictEqual(result.full, 'John Doe')
	})

	it('interpolates a ($key) and a (%key) in the same string', () => {
		const result = parse(
			`
			tag: JS
			label: ($tag) by (%author)
		`,
			{ partials: { author: 'Alice' } },
		)
		assert.strictEqual(result.label, 'JS by Alice')
	})

	it('leaves unresolvable references unchanged in interpolated strings', () => {
		const result = parse(`
			greeting: Hello ($unknown)!
		`)
		assert.strictEqual(result.greeting, 'Hello ($unknown)!')
	})

	it('self-reference stays unchanged — key not yet defined when value is resolved', () => {
		assertLimaValue(parse('a: ($a)'), { a: '($a)' })
	})

	it('forward reference is resolved — referenced key appears later in the document', () => {
		const result = parse(`
			b: ($a)
			a: hello
		`)
		assert.strictEqual(result.b, 'hello')
		assert.strictEqual(result.a, 'hello')
	})

	it('forward reference preserves original type (number)', () => {
		const result = parse(`
			doubled: ($count)
			count: 42
		`)
		assert.strictEqual(result.doubled, 42)
		assert.strictEqual(typeof result.doubled, 'number')
	})

	it('forward reference inside an array is resolved', () => {
		const result = parse(`
			tags:
			  - ($base)
			  - extra
			base: javascript
		`)
		assert.deepStrictEqual(result.tags, ['javascript', 'extra'])
	})

	it('resolves chained references ($a)($b) via string interpolation', () => {
		const result = parse(`
			a: foo
			b: bar
			combined: ($a)($b)
		`)
		assert.strictEqual(result.combined, 'foobar')
	})

	it('resolves many references to the same target independently and correctly (reference-freedom cache)', () => {
		// Every ref* key points at the SAME `shared` subtree — a regression
		// guard for isReferenceFreeP's WeakMap cache: each copy must reflect
		// the shared target's actual content, not a stale or cross-
		// contaminated cached answer from a different reference site.
		const result = parse(`
			shared:
			  name: Alice
			  tags:
			    - a
			    - b
			ref1: ($shared)
			ref2: ($shared)
			ref3: ($shared)
			ref4: ($shared)
			label: Hi, ($shared.name)!
		`)
		assertLimaValue(result.ref1, { name: 'Alice', tags: ['a', 'b'] })
		assertLimaValue(result.ref2, { name: 'Alice', tags: ['a', 'b'] })
		assertLimaValue(result.ref3, { name: 'Alice', tags: ['a', 'b'] })
		assertLimaValue(result.ref4, { name: 'Alice', tags: ['a', 'b'] })
		assert.strictEqual(result.label, 'Hi, Alice!')
		// Copies must be independent objects, not the same reference reused.
		assert.notStrictEqual(result.ref1, result.ref2)
	})
})

describe('dotted-path references', () => {
	it('resolves ($a.b) as a pure reference preserving original type', () => {
		const result = parse(`
			site:
			  default:
			    count: 42
			total: ($site.default.count)
		`)
		assert.strictEqual(result.total, 42)
		assert.strictEqual(typeof result.total, 'number')
	})

	it('interpolates ($a.b.c) embedded in a string', () => {
		const result = parse(`
			site:
			  default:
			    claim: Software, Tools, AI
			tagline: Ein Blog über ($site.default.claim).
		`)
		assert.strictEqual(result.tagline, 'Ein Blog über Software, Tools, AI.')
	})

	it('resolves forward dotted-path reference — key appears later in document', () => {
		const result = parse(`
			tagline: Ein Blog über ($site.default.claim).
			site:
			  default:
			    claim: Software, Tools, AI
		`)
		assert.strictEqual(result.tagline, 'Ein Blog über Software, Tools, AI.')
	})

	it('leaves unresolvable dotted path unchanged in interpolated string', () => {
		const result = parse(`
			tagline: Ein Blog über ($site.missing.claim).
		`)
		assert.strictEqual(result.tagline, 'Ein Blog über ($site.missing.claim).')
	})

	it('resolves two-level dotted path', () => {
		const result = parse(`
			a:
			  b: hello
			ref: ($a.b)
		`)
		assert.strictEqual(result.ref, 'hello')
	})

	it('leaves a dotted path unresolved when an intermediate segment is null', () => {
		const result = parse('site:\n  default: null\na: ($site.default.claim)\n')
		assert.strictEqual(result.a, '($site.default.claim)')
	})

	it('leaves a dotted path unresolved when an intermediate segment is not a mapping', () => {
		const result = parse('site:\n  default: hello\na: ($site.default.claim)\n')
		assert.strictEqual(result.a, '($site.default.claim)')
	})

	it('throws in strict mode when a dotted-path intermediate segment is not a mapping', () => {
		assert.throws(() => parse('site:\n  default: hello\na: ($site.default.claim)\n', { strict: true }), { message: /Lima/ })
	})

	it('a pure array/mapping reference is a structural deep copy, never aliasing the original (References §3.1)', () => {
		const result = parse('tags: [a, b]\ncopy: ($tags)\n')
		assert.deepStrictEqual(result.copy, result.tags)
		assert.notStrictEqual(result.copy, result.tags)
		;(result.copy as unknown[]).push('mutated')
		assert.deepStrictEqual(result.tags, ['a', 'b'])
	})

	it('two pure references to the same partial never share a nested Date instance (References §3.1)', () => {
		const result = parse('a: (%p)\nb: (%p)\n', {
			partials: { p: { d: new Date('2024-01-01T00:00:00Z') } },
		})
		const a = result.a as { d: Date }
		const b = result.b as { d: Date }
		assert.notStrictEqual(a, b)
		assert.notStrictEqual(a.d, b.d)
		assert.strictEqual(a.d.toISOString(), b.d.toISOString())
		a.d.setUTCFullYear(2030)
		assert.strictEqual(b.d.toISOString(), '2024-01-01T00:00:00.000Z')
	})

	it('preserves numeric kind through a multi-hop deep-copy chain until final serialization', () => {
		// A float that looks like an integer (1000.0) must still serialize as
		// "1000" (canonical float rule), even after being deep-copied twice.
		const result = parse('a:\n  x: 1000.0\ncopy1: ($a)\ncopy2: ($copy1)\nlabel: Value is ($copy2.x).\n')
		assert.strictEqual(result.label, 'Value is 1000.')
	})
})

describe('partial value model — host-type validation', () => {
	it('rejects a cyclic partial value', () => {
		const cyclic: Record<string, unknown> = {}
		cyclic.self = cyclic
		assert.throws(() => parse('a: (%c)', { partials: { c: cyclic } }), { message: /cyclic reference/ })
	})

	it('rejects a class instance as a partial value, even though it has only own data properties', () => {
		class Foo {
			x = 1
		}
		assert.throws(() => parse('a: (%c)', { partials: { c: new Foo() } }), { message: /unsupported value type/ })
	})

	it('rejects a function as a partial value', () => {
		assert.throws(() => parse('a: (%f)', { partials: { f: () => {} } }), { message: /unsupported value type/ })
	})

	it('rejects a symbol as a partial value', () => {
		assert.throws(() => parse('a: (%s)', { partials: { s: Symbol('x') } }), { message: /unsupported value type/ })
	})

	it('rejects an accessor (getter) property inside a partial mapping', () => {
		const withAccessor: Record<string, unknown> = {}
		Object.defineProperty(withAccessor, 'x', { get: () => 1, enumerable: true })
		assert.throws(() => parse('a: (%o)', { partials: { o: withAccessor } }), { message: /accessor properties are not supported/ })
	})

	it('truncates a partial UTC Instant\'s milliseconds to zero, without rounding', () => {
		const result = parse('a: (%d)', { partials: { d: new Date('2024-03-01T09:00:00.999Z') } })
		assert.strictEqual((result.a as Date).getUTCMilliseconds(), 0)
		assert.strictEqual((result.a as Date).toISOString(), '2024-03-01T09:00:00.000Z')
	})
})

describe('one-hop limit order independence', () => {
	const expected = { a: '($b)', b: 42, c: 42 }

	it('resolves correctly with the normative a, b, c ordering', () => {
		const result = parse('a: ($b)\nb: ($c)\nc: 42\n')
		assertLimaValue(result, expected)
	})

	it('resolves identically when c is written first (b\'s hop now falls in phase 1)', () => {
		const result = parse('c: 42\na: ($b)\nb: ($c)\n')
		assertLimaValue(result, expected)
	})

	it('resolves identically with b, c, a ordering', () => {
		const result = parse('b: ($c)\nc: 42\na: ($b)\n')
		assertLimaValue(result, expected)
	})

	it('stays order-independent with unrelated keys interspersed', () => {
		const result = parse('x: u1\na: ($b)\ny: u2\nb: ($c)\nz: u3\nc: 42\n')
		assert.partialDeepStrictEqual(result, expected)
		const reordered = parse('z: u3\ny: u2\nx: u1\na: ($b)\nb: ($c)\nc: 42\n')
		assert.partialDeepStrictEqual(reordered, expected)
	})

	it('throws for a in strict mode regardless of ordering', () => {
		assert.throws(() => parse('a: ($b)\nb: ($c)\nc: 42\n', { strict: true }), { message: /\(\$b\)/ })
		assert.throws(() => parse('c: 42\na: ($b)\nb: ($c)\n', { strict: true }), { message: /\(\$b\)/ })
	})
})

describe('error ordering by source position', () => {
	it('reports the earlier unresolved reference over a later mapping-interpolation error', () => {
		assert.throws(() => parse('a: ($missing)\nb:\n  x: 1\nc: Value ($b)\n', { strict: true }), { message: /\(\$missing\)/ })
	})

	it('reports the earlier mapping-interpolation error over a later unresolved reference', () => {
		assert.throws(() => parse('c: Value ($b)\nb:\n  x: 1\na: ($missing)\n', { strict: true }), { message: /mapping cannot be interpolated/ })
	})

	it('reports a correct, non-zero line for a mapping-interpolation error resolved in phase 2 in non-strict mode', () => {
		// Both modes always throw for this error type — regression guard for a
		// bug where phase 2's line number was only computed in strict mode,
		// so this specific error (which can first surface in phase 2) reported
		// "at line 0" in non-strict mode.
		assert.throws(() => parse('c: ($b) text\nb:\n  x: 1\n'), { message: /at line 1/ })
	})
})

describe('quoted reference tokens', () => {
	it('stays literal at the top level', () => {
		const result = parse(`
			source: 42
			value: "($source)"
		`)
		assert.strictEqual(result.value, '($source)')
	})

	it('stays literal nested inside a block mapping', () => {
		const result = parse(`
			source: 42
			wrapper:
			  value: "($source)"
		`)
		assert.strictEqual((result.wrapper as any).value, '($source)')
	})

	it('stays literal nested inside a block array item', () => {
		const result = parse(`
			source: 42
			list:
			  - "($source)"
		`)
		assert.deepStrictEqual(result.list, ['($source)'])
	})

	it('stays literal nested inside a flow mapping', () => {
		const result = parse(`
			source: 42
			wrapper: {value: "($source)"}
		`)
		assert.strictEqual((result.wrapper as any).value, '($source)')
	})

	it('stays literal nested inside a flow sequence', () => {
		const result = parse(`
			source: 42
			list: ["($source)", other]
		`)
		assert.deepStrictEqual(result.list, ['($source)', 'other'])
	})

	it('stays literal for a forward reference (phase 2), not just backward', () => {
		const result = parse(`
			wrapper:
			  value: "($source)"
			source: 42
		`)
		assert.strictEqual((result.wrapper as any).value, '($source)')
	})

	it('does not trigger a strict-mode unresolved-reference error when nested', () => {
		assert.doesNotThrow(() => parse(`
			wrapper:
			  value: "($source)"
		`, { strict: true }))
	})

	it('never leaks the internal inactive-value marker to the public result', () => {
		const result = parse(`wrapper:\n  value: "($source)"`)
		const nested = (result.wrapper as any).value
		assert.strictEqual(typeof nested, 'string')
		assert.strictEqual(Object.getOwnPropertySymbols(result.wrapper as any).length, 0)
	})
})

})
