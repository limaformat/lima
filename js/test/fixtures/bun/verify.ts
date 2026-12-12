import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { LimaError, parse } from '@limaformat/lima'
import value from './app.ts'
import asText from './attribute.lima' with { type: 'text' }

function verifyValue() {
	const expected = parse(readFileSync(new URL('./values.lima', import.meta.url), 'utf8'))
	assert.deepStrictEqual(value, expected)
	assert.deepStrictEqual(asText, parse(readFileSync(new URL('./attribute.lima', import.meta.url), 'utf8')))
	assert.equal(value.repeated, 'Read Field notes')
	assert.equal(Object.getPrototypeOf(value), null)
	assert.ok(Object.hasOwn(value, '__proto__'))
	const required = createRequire(import.meta.url)('./shared.lima')
	assert.deepStrictEqual(required.default, parse(readFileSync(new URL('./shared.lima', import.meta.url), 'utf8')))
}

async function verifyError() {
	await assert.rejects(import('./malformed.lima'), (error: unknown) => {
		assert.ok(error instanceof Error)
		const [path, message] = error.message.split(':2:9: ')
		assert.match(message, /unresolved reference/)
		assert.equal(realpathSync(path), realpathSync(new URL('./malformed.lima', import.meta.url)))
		assert.ok(error.cause instanceof LimaError)
		assert.equal(error.cause.code, 'UNRESOLVED_REFERENCE')
		assert.equal(error.cause.line, 2)
		assert.equal(error.cause.column, 9)
		return true
	})
}

if (process.argv.includes('--run')) {
	verifyValue()
	await verifyError()
} else {
	test('imports a Lima document as the value returned by parse', verifyValue)
	test('reports the path and position of a malformed Lima document', verifyError)
}
