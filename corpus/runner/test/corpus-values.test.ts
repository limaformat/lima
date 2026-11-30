import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { materialize } from '../src/corpus-values.ts'

describe('materialize', () => {
	it('passes through primitives unchanged', () => {
		assert.strictEqual(materialize(null), null)
		assert.strictEqual(materialize(true), true)
		assert.strictEqual(materialize(42), 42)
		assert.strictEqual(materialize('hello'), 'hello')
	})

	it('recurses into arrays', () => {
		assert.deepStrictEqual(materialize([1, 'a', null, [true]]), [1, 'a', null, [true]])
	})

	it('recurses into plain mappings', () => {
		assert.deepStrictEqual(materialize({ a: 1, b: { c: 'x' } }), { a: 1, b: { c: 'x' } })
	})

	it('materializes an instant marker to a UTC Date', () => {
		const result = materialize({ $type: 'instant', value: '2024-03-01T09:00:00Z' }) as Date
		assert.ok(result instanceof Date)
		assert.strictEqual(result.toISOString(), '2024-03-01T09:00:00.000Z')
	})

	it('materializes int and float markers without losing their asserted kind', () => {
		assert.deepStrictEqual(materialize({ $type: 'int', value: 42 }), { $numkind: 'int', value: 42 })
		assert.deepStrictEqual(materialize({ $type: 'float', value: 42 }), { $numkind: 'float', value: 42 })
	})

	it('throws for a malformed instant value', () => {
		assert.throws(() => materialize({ $type: 'instant', value: 'not-a-date' }))
	})

	for (const [literal, expected] of [
		['nan', NaN],
		['infinity', Infinity],
		['-infinity', -Infinity],
	] as const) {
		it(`materializes host-number ${literal}`, () => {
			assert.strictEqual(materialize({ $type: 'host-number', value: literal }), expected)
		})
	}

	it('materializes host-number -0 as negative zero', () => {
		const result = materialize({ $type: 'host-number', value: '-0' }) as number
		assert.strictEqual(Object.is(result, -0), true)
	})

	it('materializes host-date "invalid" to an invalid Date', () => {
		const result = materialize({ $type: 'host-date', value: 'invalid' }) as Date
		assert.ok(result instanceof Date)
		assert.strictEqual(Number.isNaN(result.getTime()), true)
	})

	it('materializes host-date "year-underflow" to UTC year 0 (not the two-digit-year quirk)', () => {
		const result = materialize({ $type: 'host-date', value: 'year-underflow' }) as Date
		assert.strictEqual(result.getUTCFullYear(), 0)
	})

	it('materializes host-date "year-overflow" to a UTC year beyond 9999', () => {
		const result = materialize({ $type: 'host-date', value: 'year-overflow' }) as Date
		assert.strictEqual(result.getUTCFullYear(), 10000)
	})

	it('materializes nested markers inside arrays and mappings', () => {
		const result = materialize({
			items: [{ $type: 'host-number', value: 'nan' }],
		}) as { items: number[] }
		assert.strictEqual(Number.isNaN(result.items[0]), true)
	})
})
