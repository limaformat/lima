import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { decode, type FixtureValue } from '../src/lima-2/fixture.ts'
import { hostValue } from '../src/lima-2/wire.ts'

// A value of a fixture as a call receives it: decoded by fixture.ts, the one reading of such a value.
const host = (value: FixtureValue) => hostValue(decode(value, 'p', true))

describe('the host value of a fixture value', () => {
	it('passes null, a boolean and text through unchanged', () => {
		assert.strictEqual(host(null), null)
		assert.strictEqual(host(true), true)
		assert.strictEqual(host('hello'), 'hello')
	})

	it('recurses into arrays', () => {
		assert.deepStrictEqual(host([{ $type: 'float', value: '1.0' }, 'a', null, [true]]), [1, 'a', null, [true]])
	})

	it('recurses into plain mappings', () => {
		assert.deepStrictEqual(host({ a: { $type: 'int', value: '1' }, b: { c: 'x' } }), { a: 1, b: { c: 'x' } })
	})

	it('turns an instant marker into a UTC Date', () => {
		const result = host({ $type: 'instant', value: '2024-03-01T09:00:00Z' }) as Date
		assert.ok(result instanceof Date)
		assert.strictEqual(result.toISOString(), '2024-03-01T09:00:00.000Z')
	})

	it('turns int and float markers into JavaScript numbers', () => {
		assert.strictEqual(host({ $type: 'int', value: '42' }), 42)
		assert.strictEqual(host({ $type: 'float', value: '42.0' }), 42)
	})

	it('throws for a malformed instant value', () => {
		assert.throws(() => host({ $type: 'instant', value: 'not-a-date' }))
	})

	for (const [literal, expected] of [
		['nan', NaN],
		['infinity', Infinity],
		['-infinity', -Infinity],
	] as const) {
		it(`supplies host-number ${literal}`, () => {
			assert.strictEqual(host({ $type: 'host-number', value: literal }), expected)
		})
	}

	it('supplies host-number -0 as negative zero', () => {
		const result = host({ $type: 'host-number', value: '-0' }) as number
		assert.strictEqual(Object.is(result, -0), true)
	})

	it('supplies host-date "invalid" as an invalid Date', () => {
		const result = host({ $type: 'host-date', value: 'invalid' }) as Date
		assert.ok(result instanceof Date)
		assert.strictEqual(Number.isNaN(result.getTime()), true)
	})

	it('supplies host-date "year-underflow" as UTC year 0 (not the two-digit-year quirk)', () => {
		const result = host({ $type: 'host-date', value: 'year-underflow' }) as Date
		assert.strictEqual(result.getUTCFullYear(), 0)
	})

	it('supplies host-date "year-overflow" as a UTC year beyond 9999', () => {
		const result = host({ $type: 'host-date', value: 'year-overflow' }) as Date
		assert.strictEqual(result.getUTCFullYear(), 10000)
	})

	it('reads nested markers inside arrays and mappings', () => {
		const result = host({
			items: [{ $type: 'host-number', value: 'nan' }],
		}) as { items: number[] }
		assert.strictEqual(Number.isNaN(result.items[0]), true)
	})
})
