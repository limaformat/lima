import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CORE_SCHEMA, load, realMapTag } from 'js-yaml'
import { inspectCore } from '../src/index.ts'
import { typedKeyFindings } from '../tooling/typed-key.ts'

const warnings = (source: string) => Array.from(typedKeyFindings(inspectCore(source), source))

test('finds the core schema keys that Lima reads silently as text', () => {
	const schema = CORE_SCHEMA.withTags(realMapTag)
	const integers = ['0', '1', '9', '10', '2024', '9007199254740991']
	const others = ['yes', 'on', 'off', 'no', 'True', 'TRUE', 'False', 'FALSE', 'Null', 'NULL', '~', '2024-01-01',
		'9007199254740992', '.nan', '.NaN', '.NAN', '0x10', '0o17', '0b10', '007', '1.5', '.5', '1.', '1e3', '1.e3', '3.50E-2']
	for (const infinity of ['.inf', '.Inf', '.INF']) others.push(infinity, `+${infinity}`, `-${infinity}`)
	for (const number of ['0', '1', '007', '1.5', '.5', '1.', '1e3']) others.push(`+${number}`, `-${number}`)
	for (const spelling of [...integers, 'true', 'false', 'null', ...others]) {
		for (const key of [spelling, `"${spelling}"`, `'${spelling}'`]) {
			const source = `${key}: value`
			const mapping: unknown = load(source, { schema })
			assert.ok(mapping instanceof Map, source)
			assert.equal(mapping.size, 1, source)
			const yamlKey = mapping.keys().next().value
			const expected = key === spelling && !others.includes(spelling)
			const inspection = inspectCore(source)
			assert.equal(inspection.diagnostics.length === 0 && typeof yamlKey !== 'string', expected, source)
			assert.equal(warnings(source).length, Number(expected), source)
		}
	}
})

test('uses each key position, including a pair, a duplicate and a key whose value has a diagnostic', () => {
	const source = ['items:', '  - true: a', '    0: a', 'nested: {false: a, 2024: a}', 'null: True', 'true: a', 'true: b',
		'years: [2024: launch]'].join('\n')
	assert.deepEqual(warnings(source).map(({ position, message }) => [position.line, position.column, message]), [
		[2, 5, 'YAML reads the key "true" as a boolean'],
		[3, 5, 'YAML reads the key "0" as an integer'],
		[4, 10, 'YAML reads the key "false" as a boolean'],
		[4, 20, 'YAML reads the key "2024" as an integer'],
		[5, 1, 'YAML reads the key "null" as null'],
		[7, 1, 'YAML reads the key "true" as a boolean'],
		[8, 9, 'YAML reads the key "2024" as an integer'],
	])
})

test('explains why a key can differ in typed mappings even when JavaScript objects agree', () => {
	for (const source of ['404:', 'x: {true: on}', '2024:']) {
		assert.equal(JSON.stringify(load(source)), JSON.stringify(inspectCore(source).value))
		assert.deepEqual(warnings(source).map(({ hint }) => hint), [
			'Quote the key to keep it as text in typed mappings under the YAML 1.2 core schema. JavaScript objects use string keys',
		])
	}
})
