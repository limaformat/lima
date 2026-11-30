import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateCase } from '../src/schema.ts'

const baseCase = {
	id: 'core.numbers.safe-integer.maximum',
	spec: 'core' as const,
	section: '6.4.2',
	description: 'Accepts the maximum safe integer.',
	input: 'value: 9007199254740991',
	expect: { result: { value: 9007199254740991 } },
}

describe('validateCase — structural rules', () => {
	it('accepts a minimal valid case', () => {
		assert.deepStrictEqual(validateCase(baseCase), { valid: true, errors: [] })
	})

	it('rejects a non-object document', () => {
		assert.strictEqual(validateCase('not an object').valid, false)
	})

	it('rejects an unexpected top-level property', () => {
		const result = validateCase({ ...baseCase, bogus: true })
		assert.strictEqual(result.valid, false)
		assert.strictEqual(result.errors.some((e) => e.includes('bogus')), true)
	})

	it('rejects a missing required property', () => {
		const { description, ...rest } = baseCase
		assert.strictEqual(validateCase(rest).valid, false)
	})

	it('rejects an id that does not match the id pattern', () => {
		assert.strictEqual(validateCase({ ...baseCase, id: 'not-a-valid-id' }).valid, false)
	})

	it('rejects an unknown spec value', () => {
		assert.strictEqual(validateCase({ ...baseCase, spec: 'unknown' }).valid, false)
	})

	it('accepts References 2.0 only with a References-2 ID and spec', () => {
		const valid = {
			...baseCase,
			id: 'references-2.syntax.document.basic',
			spec: 'references',
			specVersion: '2.0',
		}
		assert.deepStrictEqual(validateCase(valid), { valid: true, errors: [] })
		assert.strictEqual(validateCase({ ...valid, spec: 'core' }).valid, false)
		assert.strictEqual(validateCase({ ...valid, specVersion: '3.0' }).valid, false)
	})

	it('validates References 2.0 parse API options', () => {
		const v2 = {
			...baseCase,
			id: 'references-2.api.parse.options',
			spec: 'references',
			specVersion: '2.0',
			api: 'parse',
		}
		assert.strictEqual(validateCase({ ...v2, options: { mode: 'core' } }).valid, true)
		assert.strictEqual(validateCase({ ...v2, options: { mode: 'core', partials: {} } }).valid, false)
		assert.strictEqual(validateCase({ ...v2, options: { mode: 'unknown' } }).valid, false)
	})

	it('requires exactly one of input, inputFile, generator', () => {
		const { input, ...withoutInput } = baseCase
		assert.strictEqual(validateCase(withoutInput).valid, false)

		const both = { ...baseCase, inputFile: 'case.lima' }
		assert.strictEqual(validateCase(both).valid, false)
	})

	it('accepts inputFile matching the filename pattern', () => {
		const { input, ...rest } = baseCase
		assert.strictEqual(validateCase({ ...rest, inputFile: 'case-name.lima' }).valid, true)
	})

	it('rejects an inputFile containing a path separator', () => {
		const { input, ...rest } = baseCase
		assert.strictEqual(validateCase({ ...rest, inputFile: 'dir/case.lima' }).valid, false)
	})

	it('accepts a generator case without input', () => {
		const { input, ...rest } = baseCase
		const result = validateCase({
			...rest,
			generator: { name: 'repeated-scalar', parameters: { key: 'value', codePoint: 'x', length: 5 } },
		})
		assert.deepStrictEqual(result, { valid: true, errors: [] })
	})

	it('rejects an unknown generator name', () => {
		const { input, ...rest } = baseCase
		const result = validateCase({
			...rest,
			generator: { name: 'not-a-generator', parameters: {} },
		})
		assert.strictEqual(result.valid, false)
	})

	it('requires exactly one of expect.result, expect.error', () => {
		assert.strictEqual(validateCase({ ...baseCase, expect: {} }).valid, false)
		assert.strictEqual(validateCase({ ...baseCase, expect: { result: {}, error: { code: 'DUPLICATE_KEY' } } }).valid, false)
	})

	it('accepts an error expectation with a valid diagnostic code', () => {
		const result = validateCase({ ...baseCase, expect: { error: { code: 'RESOURCE_LIMIT' } } })
		assert.deepStrictEqual(result, { valid: true, errors: [] })
	})

	it('rejects an invalid diagnostic code', () => {
		const result = validateCase({ ...baseCase, expect: { error: { code: 'NOT_A_CODE' } } })
		assert.strictEqual(result.valid, false)
	})

	it('accepts warnings alongside a result', () => {
		const result = validateCase({
			...baseCase,
			expect: { result: {}, warnings: [{ code: 'DUPLICATE_KEY', line: 2, key: 'title' }] },
		})
		assert.deepStrictEqual(result, { valid: true, errors: [] })
	})

	it('accepts typed corpus value markers in the result', () => {
		const result = validateCase({
			...baseCase,
			expect: {
				result: {
					published: { $type: 'instant', value: '2024-03-01T09:00:00Z' },
				},
			},
		})
		assert.deepStrictEqual(result, { valid: true, errors: [] })
	})

	it('accepts int and float result markers only for the Core API', () => {
		assert.deepStrictEqual(validateCase({
			...baseCase,
			expect: { result: { i: { $type: 'int', value: 42 }, f: { $type: 'float', value: 42 } } },
		}), { valid: true, errors: [] })
		assert.strictEqual(validateCase({
			...baseCase,
			spec: 'references',
			api: 'parse',
			expect: { result: { x: { $type: 'float', value: 1 } } },
		}).valid, false)
	})

	it('rejects non-integral int markers', () => {
		assert.strictEqual(validateCase({
			...baseCase,
			expect: { result: { x: { $type: 'int', value: 1.5 } } },
		}).valid, false)
	})

	it('rejects int and float markers in partial inputs', () => {
		assert.strictEqual(validateCase({
			...baseCase,
			spec: 'references',
			api: 'parse',
			options: { partials: { x: { $type: 'int', value: 1 } } },
		}).valid, false)
	})

	it('rejects extra properties on every marker object', () => {
		for (const marker of [
			{ $type: 'instant', value: '2024-03-01T09:00:00Z', extra: true },
			{ $type: 'host-number', value: 'nan', extra: true },
			{ $type: 'host-date', value: 'invalid', extra: true },
			{ $type: 'int', value: 1, extra: true },
			{ $type: 'float', value: 1, extra: true },
		]) {
			const result = validateCase({ ...baseCase, expect: { result: { x: marker } } })
			assert.strictEqual(result.valid, false)
			assert.ok(result.errors.includes('expect.result.x: marker object must have only $type and value'))
		}
	})

	it('rejects a malformed instant value', () => {
		const result = validateCase({
			...baseCase,
			expect: { result: { published: { $type: 'instant', value: 'not-a-date' } } },
		})
		assert.strictEqual(result.valid, false)
	})

	it('accepts each host-date sentinel', () => {
		for (const value of ['invalid', 'year-underflow', 'year-overflow']) {
			const result = validateCase({
				...baseCase,
				options: { partials: { bad: { $type: 'host-date', value } } },
			})
			assert.deepStrictEqual(result, { valid: true, errors: [] })
		}
	})

	it('rejects a host-date value outside the fixed sentinel set', () => {
		const result = validateCase({
			...baseCase,
			options: { partials: { bad: { $type: 'host-date', value: '2024-03-01T00:00:00Z' } } },
		})
		assert.strictEqual(result.valid, false)
	})

	it('rejects duplicate tags', () => {
		const result = validateCase({ ...baseCase, tags: ['limit', 'limit'] })
		assert.strictEqual(result.valid, false)
	})

	it('accepts a spec: "core" case with an explicit api: "core"', () => {
		assert.strictEqual(validateCase({ ...baseCase, api: 'core' }).valid, true)
	})

	it('rejects a spec: "core" case with api: "parse" or api: "references"', () => {
		assert.strictEqual(validateCase({ ...baseCase, api: 'parse' }).valid, false)
		assert.strictEqual(validateCase({ ...baseCase, api: 'references' }).valid, false)
	})
})

describe('validateCase — real corpus fixtures', () => {
	const corpusRoot = join(import.meta.dirname, '..', '..')
	for (const area of ['core', 'references']) {
		const dir = join(corpusRoot, area)
		for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
			it(`${area}/${file} validates against the schema`, () => {
				const doc = JSON.parse(readFileSync(join(dir, file), 'utf-8'))
				const result = validateCase(doc)
				assert.deepStrictEqual(result.errors, [])
				assert.strictEqual(result.valid, true)
			})
		}
	}
})
