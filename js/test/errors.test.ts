import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isCallError, parse } from '../src/api.ts'
import { LimaError, type LimaDiagnostic } from '../src/errors.ts'

describe('LimaError', () => {
	it('is a real Error subclass — instanceof Error holds', () => {
		const err = new LimaError({ code: 'INVALID_DATE', message: 'Lima: invalid date "x" at line 1', line: 1 })
		assert.ok(err instanceof Error)
		assert.ok(err instanceof LimaError)
	})

	it('carries the diagnostic message as .message, unchanged', () => {
		const message = 'Lima: invalid date "x" at line 1'
		const err = new LimaError({ code: 'INVALID_DATE', message, line: 1 })
		assert.strictEqual(err.message, message)
	})

	it('exposes structured fields alongside the message', () => {
		const diagnostic: LimaDiagnostic = {
			code: 'DUPLICATE_KEY', message: 'Lima: duplicate key "a" at line 3', line: 3, key: 'a',
		}
		const err = new LimaError(diagnostic)
		assert.strictEqual(err.code, 'DUPLICATE_KEY')
		assert.strictEqual(err.line, 3)
		assert.strictEqual(err.key, 'a')
		assert.strictEqual(err.token, undefined)
	})

	it('a partial error has no document position', () => {
		assert.throws(() => parse('', { partials: { p: NaN } }), error => {
			assert.ok(error instanceof LimaError)
			assert.equal(error.code, 'INVALID_PARTIAL')
			assert.equal(error.line, undefined)
			assert.equal(error.column, undefined)
			assert.equal(error.partial, 'p')
			return true
		})
	})
})

it('only a call-contract check produces a binding argument error', () => {
	const invalidInput = () => parse(0 as unknown as string)
	assert.throws(invalidInput, error => {
		assert.ok(error instanceof TypeError)
		assert.ok(isCallError(error))
		assert.equal(isCallError(new TypeError(error.message)), false)
		return true
	})
})
