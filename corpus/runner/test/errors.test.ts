import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { LimaError, compareDiagnostic, type LimaDiagnostic } from '../src/errors.ts'

describe('LimaError', () => {
	it('carries diagnostic fields as readonly properties', () => {
		const diagnostic: LimaDiagnostic = {
			code: 'UNRESOLVED_REFERENCE',
			message: 'unresolved reference',
			line: 3,
			token: '($missing)',
		}
		const error = new LimaError(diagnostic)
		assert.ok(error instanceof Error)
		assert.strictEqual(error.name, 'LimaError')
		assert.strictEqual(error.message, 'unresolved reference')
		assert.strictEqual(error.code, 'UNRESOLVED_REFERENCE')
		assert.strictEqual(error.line, 3)
		assert.strictEqual(error.token, '($missing)')
	})
})

describe('compareDiagnostic', () => {
	it('returns no mismatches when all asserted fields match', () => {
		const actual: LimaDiagnostic = {
			code: 'DUPLICATE_KEY',
			message: 'duplicate key "title" at line 2',
			line: 2,
			key: 'title',
		}
		const mismatches = compareDiagnostic(actual, { code: 'DUPLICATE_KEY', line: 2, key: 'title' })
		assert.deepStrictEqual(mismatches, [])
	})

	it('ignores message text even when expected includes it', () => {
		const actual: LimaDiagnostic = { code: 'DUPLICATE_KEY', message: 'anything at all' }
		const mismatches = compareDiagnostic(actual, {
			code: 'DUPLICATE_KEY',
			message: 'a completely different message',
		})
		assert.deepStrictEqual(mismatches, [])
	})

	it('reports a mismatch for each differing field', () => {
		const actual: LimaDiagnostic = { code: 'DUPLICATE_KEY', message: '', line: 5, key: 'a' }
		const mismatches = compareDiagnostic(actual, { code: 'RESOURCE_LIMIT', line: 2, key: 'a' })
		assert.deepStrictEqual(mismatches, [
			{ field: 'code', expected: 'RESOURCE_LIMIT', actual: 'DUPLICATE_KEY' },
			{ field: 'line', expected: 2, actual: 5 },
		])
	})

	it('does not assert fields the expectation omits', () => {
		const actual: LimaDiagnostic = { code: 'DUPLICATE_KEY', message: '', line: 999, key: 'x' }
		const mismatches = compareDiagnostic(actual, { code: 'DUPLICATE_KEY' })
		assert.deepStrictEqual(mismatches, [])
	})

	it('treats "contains" as a substring check against the message, not an exact field match', () => {
		const actual: LimaDiagnostic = {
			code: 'INVALID_ESCAPE',
			message: 'Lima: unknown escape sequence "\\q" at line 1',
		}
		assert.deepStrictEqual(compareDiagnostic(actual, { code: 'INVALID_ESCAPE', contains: '\\q' }), [])
	})

	it('reports a mismatch when "contains" is not found in the message', () => {
		const actual: LimaDiagnostic = { code: 'INVALID_ESCAPE', message: 'no matching substring here' }
		const mismatches = compareDiagnostic(actual, { code: 'INVALID_ESCAPE', contains: '\\q' })
		assert.deepStrictEqual(mismatches, [
			{ field: 'contains', expected: '\\q', actual: 'no matching substring here' },
		])
	})
})
