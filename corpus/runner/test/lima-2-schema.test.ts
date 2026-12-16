import assert from 'node:assert/strict'
import { test } from 'node:test'
import lima from '../../schema/lima-2.schema.json' with { type: 'json' }
import shared from '../../schema/case.schema.json' with { type: 'json' }
import frontMatter from '../../schema/front-matter.schema.json' with { type: 'json' }
import { validate } from '../src/lima-2/schema.ts'

const schemas = { lima, shared, frontMatter }
type Resource = keyof typeof schemas
type Address = `${Resource}#${string}`
// The schema of a suite's cases. Lima's refers to the shared one, so a rule of the shared schema is checked from Lima's.
type Root = 'lima' | 'frontMatter'
const rootOf = (address: Address): Root => address.startsWith('frontMatter#') ? 'frontMatter' : 'lima'
const check = (value: unknown, root: Root, modified: typeof schemas = schemas) => validate(value, modified[root], modified.shared)
type Fields = Record<string, unknown>

const omit = Symbol('omit property')
const alternative = 'expected one alternative ('
const enumeration = 'expected one of '
const forbidden = 'forbidden value or combination'
const invalidKey = 'invalid key'
const rejectionRules = new Set<Address>()
const overlappingRules = new Set<Address>()

const base = { id: 'schema-case', specVersion: '2.1', rules: ['one'], input: '', expect: { both: { result: {} } } }
const withExpect = (expect: unknown) => ({ ...base, expect })
const withOutcome = (outcome: unknown) => withExpect({ both: outcome })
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
		const root = rootOf(address)
		test(`${address} rejects an edit at ${caseLocation(fieldPath)}`, () => {
			assert.doesNotThrow(() => check(valid, root), 'starting case must be valid')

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

			assertRejected(() => check(invalid, root), reportedPath, reason)
			const modified = withoutRule(address)
			assert.doesNotThrow(() => check(invalid, root, modified), 'editing just this rule must admit the case')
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
	['properties/specVersion/const', 'specVersion', '1.0', 'expected 2.1'],
	['properties/notes/type', 'notes', false, 'expected string'],
	...['id', 'specVersion', 'rules'].map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
	['oneOf', 'inputFile', 'source.lima', alternative, ''],
	['oneOf', 'input', omit, alternative, ''],
	...['input', 'inputFile', 'generator'].map((key, index): Rejection =>
		[`oneOf/${index}/required/${key}`, 'input', omit, `missing ${key}`, '']),
])

for (const key of ['rules', 'from']) {
	rejects(`lima#/properties/${key}`, { ...base, [key]: ['one'] }, [
		['type', '', 'one', 'expected array'],
		['items/type', '0', false, 'expected string'],
		['minItems', '', [], 'too few items'],
		['uniqueItems', '', ['one', 'one'], 'duplicate item'],
	], key)
}

// A position at which the specification shows the case, with what a table of changed readings shows beside it.
const shown = { ...base, examples: [{ at: '12/example-1', change: 'Keys (§3)', earlier: { both: '`{}`' } }] }
rejects('lima#/properties/examples', shown, [
	['type', '', 'one', 'expected array'],
	['minItems', '', [], 'too few items'],
], 'examples')
rejects('lima#/$defs/example', shown, [
	['type', '', '12/example-1', 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['required/at', 'at', omit, 'missing at', ''],
	['properties/at/type', 'at', 3, 'expected string'],
	['properties/at/pattern', 'at', '3/example-0', 'invalid spelling'],
	['properties/change/type', 'change', false, 'expected string'],
	['properties/earlier/type', 'earlier', false, 'expected object'],
	['properties/earlier/propertyNames', 'earlier.all', '`{}`', invalidKey],
	['properties/earlier/propertyNames/enum', 'earlier.all', '`{}`', invalidKey],
	['properties/earlier/additionalProperties/type', 'earlier.both', false, 'expected string'],
], 'examples.0')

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

rejects('lima#/properties/repeatPartials', { ...base, repeatPartials: { p: '2' } }, [
	['type', '', false, 'expected object'],
], 'repeatPartials')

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

const generator = { name: 'nested-mappings', parameters: { depth: '3', key: 'x' } }
const generatorCase = { ...withoutInput, generator }
const writerBase = { id: 'schema-case', specVersion: '2.1', rules: ['one'] }
const writeWith = (expect: unknown) => ({ ...writerBase, writer: { args: [{}], expect } })
const writer = writeWith({ text: '' })
for (const [index, valid] of [base, { ...withoutInput, inputFile: 'source.lima' }, generatorCase].entries()) {
	rejects(`lima#/oneOf/${index}`, valid, [
		['required/expect', 'expect', omit, 'missing expect', ''],
		['not', 'writer', writer.writer, forbidden, ''],
		['not/required/writer', 'writer', writer.writer, forbidden, ''],
	])
}
rejects('lima#/oneOf/3', writer, [
	['required/writer', 'writer', omit, 'missing writer', ''],
	['propertyNames', 'options', {}, invalidKey],
	['propertyNames/enum', 'options', {}, invalidKey],
])

const writerBound = { ...writerBase, writer: { generator: {
	name: 'writer-boundary', parameters: { bound: 'depth', offset: '0' },
}, expect: { generatedText: true } } }
const writerHost = { ...writerBase, writer: { host: 'writer-host-exception', expect: { hostException: true } } }
const writerSchema = 'lima#/$defs/writer'
rejects(writerSchema, writer, [
	['oneOf', 'args', omit, alternative, ''],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/args/type', 'args', {}, 'expected array'],
	['required/expect', 'expect', omit, 'missing expect', ''],
	...['args', 'host', 'generator'].map((key, index): Rejection =>
		[`oneOf/${index}/required/${key}`, 'args', omit, `missing ${key}`, '']),
], 'writer')
rejects(writerSchema, writerHost, [['properties/host/type', 'host', false, 'expected string']], 'writer')
rejects(`${writerSchema}/properties/generator`, writerBound, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/name/const', 'name', 'other', 'expected writer-boundary'],
	['required/name', 'name', omit, 'missing name', ''],
	['required/parameters', 'parameters', omit, 'missing parameters', ''],
], 'writer.generator')
rejects(`${writerSchema}/properties/generator/properties/parameters`, writerBound, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/bound/enum', 'bound', 'unknown', enumeration],
	['properties/malformed/const', 'malformed', 'false', 'expected true'],
	['properties/following/enum', 'following', 'unknown', enumeration],
	['required/bound', 'bound', omit, 'missing bound', ''],
	['required/offset', 'offset', omit, 'missing offset', ''],
], 'writer.generator.parameters')

const writerErrorCase = writeWith({ error: { code: 'INVALID_VALUE', path: [{ $type: 'int', value: '0' }] } })
const writerOutcome = 'lima#/$defs/writerOutcome'
rejects(writerOutcome, writer, [
	['oneOf', 'text', omit, alternative, ''],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/text/type', 'text', false, 'expected string'],
], 'writer.expect')
const writerCallError = writeWith({ callError: true })
rejects(writerOutcome, writerCallError, [['properties/callError/const', 'callError', false, 'expected true']], 'writer.expect')
rejects(writerOutcome, writerHost, [['properties/hostException/const', 'hostException', false, 'expected true']], 'writer.expect')
rejects(writerOutcome, writerBound, [['properties/generatedText/const', 'generatedText', false, 'expected true']], 'writer.expect')
for (const [index, [valid, key]] of [[writer, 'text'], [writerCallError, 'callError'], [writerErrorCase, 'error'],
	[writerHost, 'hostException'], [writerBound, 'generatedText']].entries()) {
	rejects(`${writerOutcome}/oneOf/${index}`, valid, [[`required/${key}`, key as string, omit, `missing ${key}`, '']], 'writer.expect')
}

const writerError = 'lima#/$defs/writerOutcome/properties/error'
rejects(writerError, writerErrorCase, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/code/enum', 'code', 'UNKNOWN', enumeration],
	['properties/path/type', 'path', false, 'expected array'],
	['required/code', 'code', omit, 'missing code', ''],
	['required/path', 'path', omit, 'missing path', ''],
], 'writer.expect.error')
const pathItem = 'lima#/$defs/writerOutcome/properties/error/properties/path/items'
rejects(pathItem, writerErrorCase, [
	['oneOf', '', false, alternative],
	['oneOf/0/type', '', false, 'expected string'],
	['oneOf/1/type', '', false, 'expected object'],
	['oneOf/1/additionalProperties', 'extra', true, 'unknown field'],
	['oneOf/1/properties/$type/const', '$type', 'float', 'expected int'],
	['oneOf/1/required/$type', '$type', omit, 'missing $type', ''],
	['oneOf/1/required/value', 'value', omit, 'missing value', ''],
], 'writer.expect.error.path.0')

rejects('shared#/$defs/generator', generatorCase, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['required/name', 'name', omit, 'missing name', ''],
	['required/parameters', 'parameters', omit, 'missing parameters', ''],
	['properties/name/enum', 'name', 'unknown', enumeration],
], 'generator')

rejects('lima#/$defs/parameter', generatorCase, [
	['maxLength', 'key', 'x'.repeat(257), 'string too long'],
], 'generator.parameters')

const duplicateKey = { code: 'DUPLICATE_KEY', line: '1', key: 'x' }
const diagnostic = [
	{ code: 'INVALID_NUMBER', line: '1' },
	duplicateKey,
	{ code: 'UNRESOLVED_REFERENCE', line: '1', column: '1', token: 'x' },
	{ code: 'INVALID_PARTIAL' },
	{ code: 'INVALID_PARTIAL', partial: 'x' },
	{ code: 'INVALID_PARTIAL', partial: 'x', path: 'x.y' },
]
const warning = [duplicateKey, { code: 'INVALID_INDENTATION', line: '1' },
	{ code: 'INVALID_REFERENCE_SYNTAX', line: '1', column: '1', token: '${' }]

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
			// A line and a column are integers, which the decoder reads.
			if (key !== 'code' && key !== 'line' && key !== 'column') examples.push([`properties/${key}/type`, key, 3, 'expected string'])
		}
		rejects(branch, wrap(sample), examples, scope)
	}
}

// The remaining object type checks share their rejection with a sibling rule.
for (const [address, invalid, path, after] of [
	['lima#/type', false, 'case', forbidden],
	['lima#/$defs/outcome/type', withOutcome(false), 'case.expect.both', alternative],
	['lima#/$defs/writer/type', { ...writerBase, writer: false }, 'case.writer', alternative],
	['lima#/$defs/writerOutcome/type', writeWith(false), 'case.writer.expect', alternative],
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

// The schema of the front matter fences suite.
// A clone keeps one object shared, so each position is an object of its own.
const position = () => ({ line: '1', column: '1' })
const fence = { id: 'schema-case', specVersion: '1.0', rules: ['one'], input: '', expect: { kind: 'none', body: '' } }
const fencePresent = { ...fence, expect: { kind: 'present', document: '', body: '', documentStart: position(),
	documentEnd: position(), bodyStart: position() } }
const fenceMalformed = { ...fence, expect: { kind: 'malformed', finding: { id: 'frontmatter/unclosed', ...position() } } }
rejects('frontMatter#', fence, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/id/type', 'id', 3, 'expected string'],
	['properties/id/pattern', 'id', 'UPPER', 'invalid spelling'],
	['properties/specVersion/const', 'specVersion', '2.1', 'expected 1.0'],
	['properties/notes/type', 'notes', false, 'expected string'],
	['properties/input/type', 'input', false, 'expected string'],
	['properties/expect/oneOf', 'expect', {}, alternative],
	...['id', 'specVersion', 'rules', 'input', 'expect'].map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
])
rejects('frontMatter#/properties/rules', fence, [
	['type', '', 'one', 'expected array'],
	['items/type', '0', false, 'expected string'],
	['minItems', '', [], 'too few items'],
	['uniqueItems', '', ['one', 'one'], 'duplicate item'],
], 'rules')
for (const [name, valid, members] of [
	['none', fence, { body: false }],
	['present', fencePresent, { document: false, body: false }],
	['malformed', fenceMalformed, {}],
] as const) {
	const keys = Object.keys(valid.expect)
	rejects(`frontMatter#/$defs/${name}`, valid, [
		['type', '', false, 'expected object'],
		['additionalProperties', 'extra', true, 'unknown field'],
		['properties/kind/const', 'kind', 'other', `expected ${name}`],
		...Object.entries(members).map(([key, value]): Rejection => [`properties/${key}/type`, key, value, 'expected string']),
		...keys.map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
	], 'expect')
}
for (const [prefix, valid, scope, keys] of [
	['frontMatter#/$defs/position', fencePresent, 'expect.bodyStart', ['line', 'column']],
	['frontMatter#/$defs/finding', fenceMalformed, 'expect.finding', ['id', 'line', 'column']],
] as const) {
	rejects(prefix, valid, [
		['type', '', false, 'expected object'],
		['additionalProperties', 'extra', true, 'unknown field'],
		...keys.map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
	], scope)
}
rejects('frontMatter#/$defs/finding', fenceMalformed, [
	['properties/id/const', 'id', 'frontmatter/other', 'expected frontmatter/unclosed'],
], 'expect.finding')
const reading = { ...fencePresent, parseCore: { rules: ['one'], expect: {} } }
rejects('frontMatter#/$defs/parseCore', reading, [
	['type', '', false, 'expected object'],
	['additionalProperties', 'extra', true, 'unknown field'],
	['properties/rules/type', 'rules', 'one', 'expected array'],
	['properties/rules/items/type', 'rules.0', false, 'expected string'],
	['properties/rules/minItems', 'rules', [], 'too few items'],
	['properties/rules/uniqueItems', 'rules', ['one', 'one'], 'duplicate item'],
	['properties/expect/type', 'expect', [], 'expected object'],
	...['rules', 'expect'].map((key): Rejection => [`required/${key}`, key, omit, `missing ${key}`, '']),
], 'parseCore')

function schemaRules(): Set<Address> {
	const rules = new Set<Address>()
	const visited = new Set<Address>()
	const nonValidating = new Set(['$schema', '$id', '$defs', 'title', 'description', 'default'])
	const constraints = new Set([
		'type', 'enum', 'const', 'pattern', 'maxLength', 'minItems', 'oneOf', 'not', 'propertyNames',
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
	visit('frontMatter#')
	return rules
}

test('every reachable rule of the Lima 2.1 and the front matter case schemas has a rejecting case or a checked overlap', () => {
	const rules = schemaRules()
	const covered = new Set([...rejectionRules, ...overlappingRules])
	assert.deepEqual({
		uncovered: [...rules].filter(rule => !covered.has(rule)),
		stale: [...covered].filter(rule => !rules.has(rule)),
		both: [...rejectionRules].filter(rule => overlappingRules.has(rule)),
	}, { uncovered: [], stale: [], both: [] })
})
