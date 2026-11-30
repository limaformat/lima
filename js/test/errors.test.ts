import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { LimaError, type LimaDiagnostic } from '../src/errors.ts'

describe('LimaError', () => {
	it('is a real Error subclass — instanceof Error holds (Core §11.3)', () => {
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

	it('is catchable and narrowable via instanceof in a normal try/catch', () => {
		const throwIt = () => {
			throw new LimaError({ code: 'INVALID_PARTIAL', message: 'Lima: invalid partial "p" at path "x": reason' })
		}
		try {
			throwIt()
			assert.fail('Expected an exception')
		} catch (e) {
			assert.ok(e instanceof LimaError)
			if (e instanceof LimaError) assert.strictEqual(e.code, 'INVALID_PARTIAL')
		}
	})
})
