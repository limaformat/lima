import assert from 'node:assert/strict'
import { intTag, stringOf, wireString, type Tagged } from './wire.ts'
import { inspectCore, parseCore, stringifyCore } from '../../../../js/src/index.ts'
import { writerValue } from './writer-host.ts'

// Reconstruct the ordered, typed value from public reader data. Neither object enumeration nor typeof can
// recover numeric-looking key order or the kind of a JavaScript number.
function orderedReading(text: string, value: unknown): Tagged {
	const inspected = inspectCore(text)
	assert.deepEqual(inspected.diagnostics, [])
	assert.deepEqual(inspected.value, value)
	const order = new Map<string, string[]>()
	for (const { path } of inspected.keys) {
		const parent = JSON.stringify(path.slice(0, -1))
		const key = path.at(-1)!
		const keys = order.get(parent)
		if (keys) keys.push(key)
		else order.set(parent, [key])
	}
	const kinds = new Map(inspected.scalars.map(scalar => [JSON.stringify(scalar.path), scalar.kind]))
	function read(value: unknown, path: string[]): Tagged {
		const at = JSON.stringify(path)
		if (value === null) return { type: 'null' }
		if (typeof value === 'string') return wireString(value)
		if (typeof value === 'boolean') return { type: 'bool', value }
		if (typeof value === 'number') {
			const kind = kinds.get(at)
			assert.ok(kind === 'int' || kind === 'float', `missing numeric kind at ${at}`)
			return kind === 'int' ? intTag(value) : { type: kind, value }
		}
		if (value instanceof Date) return { type: 'instant', value: value.toISOString().replace('.000Z', 'Z') }
		if (Array.isArray(value)) return { type: 'sequence', value: value.map((child, i) => read(child, [...path, String(i)])) }
		assert.ok(typeof value === 'object', `unrepresentable value at ${at}`)
		const mapping = value as Record<string, unknown>
		const keys = order.get(at) ?? []
		assert.equal(keys.length, Object.keys(mapping).length, `missing mapping keys at ${at}`)
		return { type: 'mapping', value: keys.map(key => [wireString(key), read(mapping[key], [...path, key])]) }
	}
	return read(value, [])
}

export function checkWriterReading(input: Tagged, text: string): void {
	assert.equal(input.type, 'mapping')
	const empty = input.value.length === 0
	assert.ok(empty ? text === '' : text.endsWith('\n'), 'each physical line must end with LF')
	assert.ok(!text.includes('\r') && !text.startsWith('\ufeff'))
	const warnings: unknown[] = []
	const value = parseCore(text, { strict: true, onWarning: warnings.push.bind(warnings) })
	assert.deepEqual(warnings, [])
	const read = orderedReading(text, value)
	assert.deepEqual(read, input)
	assert.equal(stringifyCore(writerValue(read) as ReadonlyMap<string, unknown>), text)
}
