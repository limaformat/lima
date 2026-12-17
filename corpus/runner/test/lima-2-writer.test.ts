import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validResponse } from '../src/lima-2/protocol.ts'
import { loadWriterCase } from '../src/lima-2/writer-fixture.ts'

test('writer wire distinguishes an empty document from an omitted response', () => {
	const request = { id: 'empty', entry: 'stringifyCore' as const, args: [] }
	assert.deepEqual(validResponse({ id: 'empty', text: { type: 'string', value: '' } }, request), { id: 'empty', text: '' })
	for (const response of [{ id: 'empty' }, { id: 'empty', text: '' }, { id: 'empty', text: { type: 'code-units', value: 'd800' } },
		{ id: 'empty', result: { type: 'mapping', value: [] }, warnings: [] }])
		assert.throws(() => validResponse(response, request), /malformed|expected a tagged value/)
})

test('writer fixtures refuse duplicate ordered keys and untyped numbers', () => {
	const written = { id: 'input', specVersion: '2.2', rules: ['13/step-1.1/require-one-mapping-argument'] }
	const fixture = (args: unknown[]) => ({ ...written, writer: { args, expect: { text: '' } } })
	assert.throws(() => loadWriterCase(fixture([{ $type: 'mapping', value: [['v', true], ['v', false]] }])), /duplicate ordered key/)
	assert.throws(() => loadWriterCase(fixture([{ v: 1 }])), /number is an int or a float marker/)
	assert.throws(() => loadWriterCase({ ...written, writer: {
		generator: { name: 'writer-boundary', parameters: { bound: 'depth', offset: 0 } }, expect: { generatedText: true },
	} }), /input: offset: an integer is the string/)
	assert.throws(() => loadWriterCase({ ...written, writer: { args: [{}],
		expect: { error: { code: 'INVALID_VALUE', path: [{ $type: 'int', value: '-1' }] } },
	} }), /input: error\.path\[0\]:.*integer from 0/)
})
