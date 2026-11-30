import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { corpusValuesEqual, diffCorpusValues, hasOnlySafeOwnDataProperties } from '../src/normalize.ts'

describe('corpusValuesEqual', () => {
	it('compares primitives strictly', () => {
		assert.strictEqual(corpusValuesEqual('a', 'a'), true)
		assert.strictEqual(corpusValuesEqual('a', 'b'), false)
		assert.strictEqual(corpusValuesEqual(true, true), true)
		assert.strictEqual(corpusValuesEqual(null, null), true)
		assert.strictEqual(corpusValuesEqual(null, undefined), false)
	})

	it('compares numbers with Object.is semantics (-0 and NaN)', () => {
		assert.strictEqual(corpusValuesEqual(-0, 0), false)
		assert.strictEqual(corpusValuesEqual(0, 0), true)
		assert.strictEqual(corpusValuesEqual(NaN, NaN), true)
		assert.strictEqual(corpusValuesEqual(NaN, 1), false)
	})

	it('requires an exact numeric kind for tagged expectations', () => {
		const int = { $numkind: 'int', value: 1000 }
		const float = { $numkind: 'float', value: 1000 }
		assert.strictEqual(corpusValuesEqual(float, float), true)
		assert.strictEqual(corpusValuesEqual(int, float), false)
		assert.strictEqual(corpusValuesEqual(float, 1000), true)
		assert.strictEqual(corpusValuesEqual(1000, float), false)
	})

	it('compares Dates as UTC instants, by timestamp not identity', () => {
		const a = new Date('2024-03-01T09:00:00Z')
		const b = new Date('2024-03-01T09:00:00Z')
		assert.notStrictEqual(a, b)
		assert.strictEqual(corpusValuesEqual(a, b), true)
		assert.strictEqual(corpusValuesEqual(a, new Date('2024-03-01T09:00:01Z')), false)
	})

	it('treats two invalid Dates as equal', () => {
		assert.strictEqual(corpusValuesEqual(new Date(NaN), new Date(NaN)), true)
	})

	it('is order-sensitive for arrays', () => {
		assert.strictEqual(corpusValuesEqual([1, 2], [2, 1]), false)
		assert.strictEqual(corpusValuesEqual([1, 2], [1, 2]), true)
	})

	it('is order-independent for mapping keys', () => {
		assert.strictEqual(corpusValuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true)
	})

	it('detects missing or extra mapping keys', () => {
		assert.strictEqual(corpusValuesEqual({ a: 1 }, { a: 1, b: 2 }), false)
		assert.strictEqual(corpusValuesEqual({ a: 1, b: 2 }, { a: 1 }), false)
	})

	it('recurses into nested structures', () => {
		assert.strictEqual(corpusValuesEqual({ tags: ['a', { x: 1 }] }, { tags: ['a', { x: 1 }] }), true)
		assert.strictEqual(corpusValuesEqual({ tags: ['a', { x: 1 }] }, { tags: ['a', { x: 2 }] }), false)
	})
})

describe('diffCorpusValues', () => {
	it('returns no diffs for equal values', () => {
		assert.deepStrictEqual(diffCorpusValues({ a: 1 }, { a: 1 }), [])
	})

	it('reports a missing key', () => {
		const diffs = diffCorpusValues({}, { a: 1 })
		assert.deepStrictEqual(diffs, ['$.a: missing in actual result'])
	})

	it('reports an unexpected key', () => {
		const diffs = diffCorpusValues({ a: 1 }, {})
		assert.deepStrictEqual(diffs, ['$.a: unexpected key in actual result'])
	})

	it('reports an array length mismatch', () => {
		const diffs = diffCorpusValues([1], [1, 2])
		assert.ok(diffs[0].includes('expected array of length 2, got length 1'))
	})

	it('points at the exact nested path of a mismatch', () => {
		const diffs = diffCorpusValues({ a: { b: 1 } }, { a: { b: 2 } })
		assert.deepStrictEqual(diffs, ['$.a.b: expected 2, got 1'])
	})

	it('describes numeric kind mismatches explicitly', () => {
		assert.deepStrictEqual(diffCorpusValues(
			{ x: { $numkind: 'int', value: 1000 } },
			{ x: { $numkind: 'float', value: 1000 } },
		), ['$.x: expected float 1000, got int 1000'])
	})
})

describe('hasOnlySafeOwnDataProperties', () => {
	it('accepts primitives, null, and Date', () => {
		assert.strictEqual(hasOnlySafeOwnDataProperties('x'), true)
		assert.strictEqual(hasOnlySafeOwnDataProperties(null), true)
		assert.strictEqual(hasOnlySafeOwnDataProperties(new Date()), true)
	})

	it('accepts a prototype-free object with own data properties', () => {
		const obj = Object.create(null)
		obj.a = 1
		assert.strictEqual(hasOnlySafeOwnDataProperties(obj), true)
	})

	it('rejects an ordinary object literal (Object.prototype in chain)', () => {
		assert.strictEqual(hasOnlySafeOwnDataProperties({ a: 1 }), false)
	})

	it('rejects an object with an accessor property', () => {
		const obj = Object.create(null)
		Object.defineProperty(obj, 'a', { get: () => 1, enumerable: true })
		assert.strictEqual(hasOnlySafeOwnDataProperties(obj), false)
	})

	it('recurses into arrays and nested mappings', () => {
		const inner = Object.create(null)
		inner.x = 1
		const outer = Object.create(null)
		outer.list = [inner]
		assert.strictEqual(hasOnlySafeOwnDataProperties(outer), true)

		const badInner = { x: 1 } // has Object.prototype
		const outerWithBad = Object.create(null)
		outerWithBad.list = [badInner]
		assert.strictEqual(hasOnlySafeOwnDataProperties(outerWithBad), false)
	})
})
