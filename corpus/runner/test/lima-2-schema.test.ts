import assert from 'node:assert/strict'
import { test } from 'node:test'
import lima from '../../schema/lima-2.schema.json' with { type: 'json' }
import shared from '../../schema/case.schema.json' with { type: 'json' }
import { validate } from '../src/lima-2/schema.ts'

const schemas = { lima, shared }
type Resource = keyof typeof schemas
type Address = `${Resource}#${string}`
type Fields = Record<string, unknown>

const omit = Symbol('omit property')
const alternative = 'expected one alternative ('
const enumeration = 'expected one of '
const forbidden = 'forbidden value or combination'
const invalidKey = 'invalid key'
const rejectionRules = new Set<Address>()
const overlappingRules = new Set<Address>()

const base = { id: 'schema-case', specVersion: '2.0', rules: ['one'], input: '', expect: { both: { result: {} } } }
const supplement = { id: base.id, rules: base.rules, examples: ['3/example-1'] }
const withExpect = (expect: unknown) => ({ ...base, expect })
const withOutcome = (outcome: unknown) => withExpect({ both: outcome })
const withResult = (x: unknown) => withOutcome({ result: { x } })
const withError = (error: unknown) => withOutcome({ error })
const withWarning = (warning: unknown) => withOutcome({ result: {}, warnings: [warning] })

function fields(value: unknown): Fields {
	assert.ok(value !== null && typeof value === 'object')
	return value as Fields
}

function at(value: unknown, path: string[]): unknown {
	for (const part of path) {
		const object = fields(value)
		assert.ok(Object.hasOwn(object, part), `Missing ${part} in ${path.join('/')}`)
		value = object[part]
	}
	return value
}

function addressParts(address: Address): [Resource, string[]] {
	const separator = address.indexOf('#')
	const pointer = address.slice(separator + 1)
	assert.ok(pointer === '' || pointer.startsWith('/'), `Expected a JSON Pointer at ${address}`)
	const parts = pointer === '' ? [] : pointer.slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
	return [address.slice(0, separator) as Resource, parts]
}

function pointerPart(name: string): string {
	return name.replaceAll('~', '~0').replaceAll('/', '~1')
}

function withoutRule(address: Address) {
	const modified = structuredClone(schemas)
	const [resource, path] = addressParts(address)
	const key = path.pop()!
	const parent = fields(at(modified[resource], path))
	if (Array.isArray(parent)) {
		assert.equal(path.at(-1), 'required', address)
		const index = parent.indexOf(key)
		assert.ok(index !== -1, `Missing rule ${address}`)
		// Making the operand of "not" match less often admits the rejected case.
		if (path.at(-2) === 'not') parent[index] = 'absent'
		else parent.splice(index, 1)
	} else {
		assert.ok(Object.hasOwn(parent, key), `Missing rule ${address}`)
		if (path.at(-1) === 'not') {
			assert.equal(key, 'const', address)
			parent[key] = 'absent'
		} else {
			delete parent[key]
		}
	}
	return modified
}

function assertRejected(check: () => void, location: string, reason: string) {
	const message = location + ': ' + reason
	const end = reason === alternative || reason === enumeration ? '' : '(?:$| \\| |\\))'
	const expected = new RegExp(`(?:^|\\(| \\| )${RegExp.escape(message)}${end}`)
	assert.throws(check, (error: unknown) => {
		assert.ok(error instanceof Error)
		assert.match(error.message, expected)
		return true
	})
}

function location(scope: string, field: string): string {
	return [scope, field].filter(Boolean).join('.')
}

function caseLocation(path: string): string {
	return path ? 'case.' + path.replace(/\.([0-9]+)(?=\.|$)/g, '[$1]') : 'case'
}

type Rejection = [
	rule: string, field: string, replacement: unknown, reason: string, reportedAt?: string,
]

function rejects(prefix: Address, valid: unknown, examples: Rejection[], scope = '') {
	for (const [rule, field, replacement, reason, reportedAt = field] of examples) {
		const address: Address = `${prefix}/${rule}`
		const fieldPath = location(scope, field)
		const reportedPath = caseLocation(location(scope, reportedAt))
		rejectionRules.add(address)
		test(`${address} rejects an edit at ${caseLocation(fieldPath)}`, () => {
			assert.doesNotThrow(() => validate(valid), 'starting case must be valid')

			let invalid = replacement
			if (fieldPath) {
				invalid = structuredClone(valid)
				const path = fieldPath.split('.')
				const key = path.pop()!
				const parent = fields(at(invalid, path))
				if (replacement === omit) {
					assert.ok(Object.hasOwn(parent, key), `Missing property to omit at ${fieldPath}`)
					delete parent[key]
				} else {
					parent[key] = replacement
				}
			}

			assertRejected(() => validate(invalid), reportedPath, reason)
			const modified = withoutRule(address)
			assert.doesNotThrow(() => validate(invalid, modified.lima, modified.shared), 'editing just this rule must admit the case')
		})
	}
}

rejects('lima#', base, [
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/id/type', 'id', 3, 'expected string'],
	['properties/id/pattern', 'id', 'UPPER', 'invalid spelling'],
	['properties/rewritten/const', 'rewritten', false, 'expected true'],
	['properties/api/enum', 'api', 'unknown', enumeration],
	['properties/input/oneOf', 'input', false, alternative],
	['properties/input/oneOf/0/type', 'input', false, 'expected string'],
	['properties/input/oneOf/1/type', 'input', false, 'expected null'],
	['properties/jsOptions/type', 'jsOptions', false, 'expected string'],
	['properties/inheritedMode/const', 'inheritedMode', 'references', 'expected core'],
	['properties/specVersion/const', 'specVersion', '1.0', 'expected 2.0'],
	...['id', 'rules'].map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
	['oneOf', 'input', omit, alternative, ''],
])

rejects('lima#/oneOf/0', base, [
	...['specVersion', 'expect'].map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
	['not', 'examples', supplement.examples, forbidden, ''],
	['not/required/examples', 'examples', supplement.examples, forbidden, ''],
	['oneOf', 'inputFile', 'source.lima', alternative, ''],
	['oneOf', 'input', omit, alternative, ''],
	...['input', 'inputFile', 'generator'].map((key, index): Rejection =>
		[`oneOf/${index}/required/${key}`, 'input', omit, `missing ${key}`, '']),
])

rejects('lima#/oneOf/1', supplement, [
	['required/examples', 'examples', omit, 'missing examples', ''],
	...Object.entries({ input: '', inputFile: 'x.lima', generator: { name: 'nested-mappings', parameters: { depth: 1 } },
		api: 'parse', options: {}, jsOptions: 'null', inheritedMode: 'core', expect: base.expect, specVersion: '2.0',
	}).map(([key, value]): Rejection => ['additionalProperties', key, value, 'unknown field']),
])

rejects('lima#', supplement, [
	['properties/notes/type', 'notes', false, 'expected string'],
	['properties/examples/items/pattern', 'examples.0', '3/example-0', 'invalid spelling'],
])

for (const key of ['rules', 'examples', 'from']) {
	const valid = key === 'examples' ? supplement : { ...base, [key]: ['one'] }
	const item = key === 'examples' ? supplement.examples[0] : 'one'
	rejects(`lima#/properties/${key}`, valid, [
		['type', '', 'one', 'expected array'],
		['items/type', '0', false, 'expected string'],
		['minItems', '', [], 'too few items'],
		['uniqueItems', '', [item, item], 'duplicate item'],
	], key)
}

const { input, ...withoutInput } = base
rejects('lima#/properties/inputFile', { ...withoutInput, inputFile: 'source.lima' }, [
	['type', '', 3, 'expected string'],
	['pattern', '', 'dir/source.lima', 'invalid spelling'],
], 'inputFile')

rejects('lima#/properties/options', { ...base, options: {} }, [
	['type', '', false, 'expected object'],
	], 'options')

rejects('lima#', { ...base, options: {} }, [
	['not', 'jsOptions', '{}', forbidden, ''],
	['not/required/options', 'jsOptions', '{}', forbidden, ''],
	['not/required/jsOptions', 'jsOptions', '{}', forbidden, ''],
])

rejects('lima#/properties/rawBytes', { ...base, rawBytes: 'ff' }, [
	['type', '', 3, 'expected string'],
	['pattern', '', 'fff', 'invalid spelling'],
	['maxLength', '', 'ff'.repeat(65537), 'string too long'],
], 'rawBytes')

rejects('lima#/properties/repeatPartials', { ...base, repeatPartials: { p: 2 } }, [
	['type', '', false, 'expected object'],
	['additionalProperties/type', 'p', false, 'expected integer'],
	['additionalProperties/minimum', 'p', -1, 'below minimum'],
	['additionalProperties/maximum', 'p', 65537, 'above maximum'],
], 'repeatPartials')

rejects('lima#/properties/messageIncludes', { ...base, messageIncludes: ['65536'] }, [
	['type', '', '65536', 'expected array'],
	['minItems', '', [], 'too few items'],
	['items/type', '0', 65536, 'expected string'],
], 'messageIncludes')

const expectation = 'lima#/$defs/expect'
const result = { result: {} }
rejects(expectation, base, [['oneOf', '', {}, alternative]], 'expect')
for (const [index, expect] of [{ asCalled: result }, { both: result }, { strict: result, nonStrict: result }].entries()) {
	rejects(`${expectation}/oneOf/${index}`, withExpect(expect), [
		['type', '', false, 'expected object'],
		['additionalProperties', 'extra', true, 'unknown field'],
		...Object.keys(expect).map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
	], 'expect')
}

const outcome = 'lima#/$defs/outcome'
rejects(outcome, base, [
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/result/type', 'result', [], 'expected object'],
	['properties/warnings/type', 'warnings', {}, 'expected array'],
	['oneOf', 'callError', true, alternative, ''],
	['oneOf', 'result', omit, alternative, ''],
	...['result', 'error', 'callError'].map((key, index): Rejection =>
		[`oneOf/${index}/required/${key}`, 'result', omit, `missing ${key}`, '']),
], 'expect.both')
rejects(outcome, withOutcome({ callError: true }), [
	['properties/callError/const', 'callError', false, 'expected true'],
], 'expect.both')

const generator = { name: 'nested-mappings', parameters: { depth: 3, key: 'x' } }
const generatorCase = { ...withoutInput, generator }
rejects('shared#/$defs/generator', generatorCase, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['required/name', 'name', omit, 'missing name', ''],
	['required/parameters', 'parameters', omit, 'missing parameters', ''],
	['properties/name/enum', 'name', 'unknown', enumeration],
], 'generator')

const parameters = 'lima#/$defs/generator/properties/parameters'
rejects(parameters, generatorCase, [
	['properties/depth/type', 'depth', 1.5, 'expected integer'],
	['properties/depth/maximum', 'depth', 257, 'above maximum'],
	['additionalProperties/oneOf', 'key', false, alternative],
	['additionalProperties/oneOf/0/type', 'key', false, 'expected integer'],
	['additionalProperties/oneOf/0/minimum', 'key', -1, 'below minimum'],
	['additionalProperties/oneOf/0/maximum', 'key', 131073, 'above maximum'],
	['additionalProperties/oneOf/1/type', 'key', false, 'expected string'],
	['additionalProperties/oneOf/1/maxLength', 'key', 'x'.repeat(257), 'string too long'],
], 'generator.parameters')

const duplicateKey = { code: 'DUPLICATE_KEY', line: 1, key: 'x' }
const diagnostic = [
	{ code: 'INVALID_NUMBER', line: 1 },
	duplicateKey,
	{ code: 'UNRESOLVED_REFERENCE', line: 1, column: 1, token: 'x' },
	{ code: 'INVALID_PARTIAL' },
	{ code: 'INVALID_PARTIAL', partial: 'x' },
	{ code: 'INVALID_PARTIAL', partial: 'x', path: 'x.y' },
]
const warning = [duplicateKey, { code: 'INVALID_INDENTATION', line: 1 },
	{ code: 'INVALID_REFERENCE_SYNTAX', line: 1, column: 1, token: '${' }]

function assertOverlap(address: Address, valid: unknown, reportedPath: string) {
	overlappingRules.add(address)
	test(`${address} would make a valid case match two alternatives if removed`, () => {
		validate(valid)
		const modified = withoutRule(address)
		assertRejected(() => validate(valid, modified.lima, modified.shared), reportedPath, alternative)
	})
}

for (const [name, samples, wrap, scope] of [
	['diagnostic', diagnostic, withError, 'expect.both.error'],
	['warning', warning, withWarning, 'expect.both.warnings.0'],
] as const) {
	const prefix: Address = `lima#/$defs/${name}`
	rejects(prefix, wrap(samples[0]), [['oneOf', '', {}, alternative]], scope)
	for (const [index, sample] of samples.entries()) {
		const branch: Address = `${prefix}/oneOf/${index}`
		const examples: Rejection[] = [
			['type', '', false, 'expected object'],
			['additionalProperties', 'extra', true, 'unknown field'],
			['properties/code/enum', 'code', 'UNKNOWN', enumeration],
		]
		for (const [key, value] of Object.entries(sample)) {
			if (name === 'diagnostic' && (index === 4 && key === 'partial' || index === 5 && key === 'path')) {
				const shorter = { ...fields(sample) }
				delete shorter[key]
				assertOverlap(`${branch}/required/${key}`, wrap(shorter), caseLocation(scope))
			} else {
				examples.push([`required/${key}`, key, omit, `missing ${key}`, ''])
			}
			if (key === 'code') continue
			if (typeof value === 'number') {
				examples.push([`properties/${key}/type`, key, 1.5, 'expected integer'])
				examples.push([`properties/${key}/minimum`, key, 0, 'below minimum'])
			} else {
				examples.push([`properties/${key}/type`, key, 3, 'expected string'])
			}
		}
		rejects(branch, wrap(sample), examples, scope)
	}
}

const resultValue = 'lima#/$defs/value'
const optionValue = 'lima#/$defs/callValue'
const resultScope = 'expect.both.result.x'
const optionScope = 'options.partials'
const withOption = (partials: unknown) => ({ ...base, options: { partials } })
const unknownMarker = { $type: 'unknown', value: 'x' }
const instant = '2024-01-01T00:00:00Z'

for (const [prefix, wrap, scope, samples, invalid] of [
	[resultValue, withResult, resultScope, ['x', null, 1, true, []], 1.5],
	[optionValue, withOption, optionScope, [null, true, 1.5, 'x', []], unknownMarker],
] as const) {
	rejects(prefix, wrap('x'), [['oneOf', '', invalid, alternative]], scope)
	for (const [index, sample] of samples.entries()) {
		const type = sample === null ? 'null' : Array.isArray(sample) ? 'array' : typeof sample
		const reason = prefix === resultValue && index === 2 ? 'expected integer' : `expected ${type}`
		rejects(prefix, wrap(sample), [[`oneOf/${index}/type`, '', invalid, reason]], scope)
	}
}

rejects(resultValue, withResult(1), [
	['oneOf/2/minimum', '', Number.MIN_SAFE_INTEGER - 1, 'below minimum'],
	['oneOf/2/maximum', '', Number.MAX_SAFE_INTEGER + 1, 'above maximum'],
], resultScope)

type Marker = [tag: string, value: unknown, tests: Rejection[]]
const resultMarkers: Marker[] = [
	['instant', instant, [
		['properties/value/type', 'value', false, 'expected string'],
		['properties/value/pattern', 'value', '0000-01-01T00:00:00Z', 'invalid spelling'],
	]],
	['float', 1.5, [['properties/value/type', 'value', false, 'expected number']]],
	['int', 1, [
		['properties/value/type', 'value', 1.5, 'expected integer'],
		['properties/value/minimum', 'value', Number.MIN_SAFE_INTEGER - 1, 'below minimum'],
		['properties/value/maximum', 'value', Number.MAX_SAFE_INTEGER + 1, 'above maximum'],
	]],
	['mapping', { $type: 'literal' }, [['properties/value/type', 'value', false, 'expected object']]],
]
const optionMarkers: Marker[] = [
	['instant', instant, [
		['properties/value/type', 'value', false, 'expected string'],
		['properties/value/pattern', 'value', 'Monday', 'invalid spelling'],
	]],
	['int', 1, [
		['properties/value/type', 'value', 1.5, 'expected integer'],
		['properties/value/minimum', 'value', Number.MIN_SAFE_INTEGER - 1, 'below minimum'],
		['properties/value/maximum', 'value', Number.MAX_SAFE_INTEGER + 1, 'above maximum'],
	]],
	['float', 1.5, [['properties/value/type', 'value', false, 'expected number']]],
	['host-number', 'nan', [['properties/value/enum', 'value', 'unknown', enumeration]]],
	['host-date', 'invalid', [['properties/value/enum', 'value', 'unknown', enumeration]]],
	['mapping', { $type: 'literal' }, [['properties/value/type', 'value', false, 'expected object']]],
]

for (const [prefix, wrap, scope, markers, badObject] of [
	[resultValue, withResult, resultScope, resultMarkers, 1.5],
	[optionValue, withOption, optionScope, optionMarkers, [unknownMarker]],
] as const) {
	for (const [index, [tag, value, tests]] of markers.entries()) {
		const branch: Address = `${prefix}/oneOf/${index + 5}`
		const examples: Rejection[] = [
			['type', '', badObject, 'expected object'],
			['additionalProperties', 'extra', true, 'unknown field'],
			['properties/$type/const', '$type', 'unknown', `expected ${tag}`],
			['required/value', 'value', omit, 'missing value', ''],
			...tests,
		]
		if (tag === 'mapping' || prefix === resultValue && tag === 'float') {
			// A bare fraction or a nested reserved key also rules out the plain mapping.
			examples.push(['required/$type', '$type', omit, 'missing $type', ''])
		} else {
			assertOverlap(`${branch}/required/$type`, wrap({ value }), caseLocation(scope))
		}
		rejects(branch, wrap({ $type: tag, value }), examples, scope)
	}

	const mapping: Address = `${prefix}/oneOf/${markers.length + 5}`
	rejects(mapping, wrap({ name: 'x' }), [
		['type', '', badObject, 'expected object'],
		['propertyNames', '$type', 'unknown', invalidKey],
		['propertyNames/not', '$type', 'unknown', invalidKey],
		['propertyNames/not/const', '$type', 'unknown', invalidKey],
	], scope)

	// These invalid children reach the recursive definition through both containers.
	const badChild = prefix === resultValue ? 1.5 : unknownMarker
	rejects(prefix, wrap(['x']), [['oneOf', '0', badChild, alternative]], scope)
	rejects(prefix, wrap({ child: 'x' }), [['oneOf', 'child', badChild, alternative]], scope)
}

rejects(resultValue, withResult({ $type: 'mapping', value: { child: 'x' } }), [
	['oneOf', 'value.child', 1.5, alternative],
], resultScope)
rejects(optionValue, withOption({ $type: 'mapping', value: { child: 'x' } }), [
	['oneOf', 'value.child', unknownMarker, alternative],
], optionScope)

for (const option of ['mode', 'strict', 'onWarning']) {
	rejects(optionValue, { ...base, options: { [option]: 'x' } }, [
		['oneOf', '', unknownMarker, alternative],
	], `options.${option}`)
}

// The remaining object type checks share their rejection with a sibling rule.
for (const [address, invalid, path, after] of [
	['lima#/type', false, 'case', forbidden],
	['lima#/$defs/outcome/type', withOutcome(false), 'case.expect.both', alternative],
	['lima#/$defs/generator/properties/parameters/type', { ...generatorCase, generator: { ...generator, parameters: false } },
		'case.generator.parameters', 'expected object'],
	['shared#/$defs/generator/properties/parameters/type', { ...generatorCase, generator: { ...generator, parameters: false } },
		'case.generator.parameters', 'expected object'],
] as const) {
	overlappingRules.add(address)
	test(`${address} shares its rejection with another rule`, () => {
		assertRejected(() => validate(invalid), path, 'expected object')
		const modified = withoutRule(address)
		assertRejected(() => validate(invalid, modified.lima, modified.shared), path, after)
	})
}

function schemaRules(): Set<Address> {
	const rules = new Set<Address>()
	const visited = new Set<Address>()
	const nonValidating = new Set(['$schema', '$id', '$defs', 'title', 'description', 'default'])
	const constraints = new Set([
		'type', 'enum', 'const', 'pattern', 'minimum', 'maximum', 'maxLength', 'minItems', 'oneOf', 'not', 'propertyNames',
	])

	function visit(address: Address) {
		if (visited.has(address)) return
		visited.add(address)
		const [resource, path] = addressParts(address)
		const schema = fields(at(schemas[resource], path))
		for (const [keyword, value] of Object.entries(schema)) {
			const rule: Address = `${address}/${keyword}`
			if (nonValidating.has(keyword)) continue
			if (constraints.has(keyword)) rules.add(rule)

			if (keyword === 'required') {
				assert.ok(Array.isArray(value), rule)
				for (const key of value) rules.add(`${rule}/${pointerPart(key)}`)
			} else if (keyword === 'uniqueItems') {
				if (value === true) rules.add(rule)
			} else if (keyword === 'additionalProperties') {
				if (value === false) rules.add(rule)
				else if (value !== true) visit(rule)
			} else if (keyword === '$ref') {
				assert.equal(typeof value, 'string', rule)
				const target = new URL(value as string, schemas[resource].$id)
				const pointer = decodeURIComponent(target.hash.slice(1))
				target.hash = ''
				const targetResource = (Object.keys(schemas) as Resource[]).find(name => schemas[name].$id === target.href)
				assert.ok(targetResource, `Unknown schema resource at ${rule}`)
				visit(`${targetResource}#${pointer}`)
			} else if (keyword === 'properties') {
				for (const name of Object.keys(fields(value))) visit(`${rule}/${pointerPart(name)}`)
			} else if (keyword === 'oneOf') {
				assert.ok(Array.isArray(value), rule)
				for (const index of value.keys()) visit(`${rule}/${index}`)
			} else if (keyword === 'items' || keyword === 'not' || keyword === 'propertyNames') {
				visit(rule)
			} else if (!constraints.has(keyword)) {
				assert.fail(`Classify schema keyword at ${rule}`)
			}
		}
	}

	visit('lima#')
	return rules
}

test('every reachable Lima 2.0 schema rule has a rejecting case or a checked overlap', () => {
	const rules = schemaRules()
	const covered = new Set([...rejectionRules, ...overlappingRules])
	assert.deepEqual({
		uncovered: [...rules].filter(rule => !covered.has(rule)),
		stale: [...covered].filter(rule => !rules.has(rule)),
		both: [...rejectionRules].filter(rule => overlappingRules.has(rule)),
	}, { uncovered: [], stale: [], both: [] })
})

// Each nested level could match the wrapped and the plain mapping alternative. Checking member names first rules the
// plain one out before it descends, so validation reads the innermost partial once however deep the nesting.
test('nested alternatives read a value a bounded number of times', () => {
	for (const depth of [4, 10]) {
		let reads = 0
		const leaf = Object.defineProperty({}, 'z', { enumerable: true, get() { reads++; return 0 } })
		let p: object = leaf
		for (let i = 0; i < depth; i++) p = { value: { k: p, $type: 'literal' }, $type: 'mapping' }
		validate({ ...base, options: { partials: { p } } })
		assert.equal(reads, 1, `depth ${depth}`)
	}
})
