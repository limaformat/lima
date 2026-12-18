import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { CoreNumber, CoreWriteError, inspectCore, parseCore, stringifyCore } from '../src/index.ts'
import { isCallError } from '../src/api.ts'
import { DEPTH } from '../src/limits.ts'
import { loadWriterCase } from '../../corpus/runner/src/lima-2/writer-fixture.ts'
import { loadSuite } from '../../corpus/runner/src/lima-2/suite.ts'
import { runWriterCorpus } from '../../corpus/runner/src/lima-2/writer-run.ts'
import { checkWriterReading } from '../../corpus/runner/src/lima-2/writer-oracle.ts'

const corpus = join(import.meta.dirname, '..', '..', 'corpus')
const write = (value: unknown) => stringifyCore(value as Record<string, unknown>)
const number = (kind: unknown, value: unknown) => new CoreNumber(kind as 'int' | 'float', value as number)
const fail = (value: unknown, path: (string | number)[], code = 'INVALID_VALUE', message?: RegExp) =>
	assert.throws(() => write(value), (error: unknown) => {
		assert.ok(error instanceof CoreWriteError)
		assert.equal(error.code, code)
		assert.deepEqual(error.path, path)
		assert.ok(error.message)
		if (message) assert.match(error.message, message)
		return true
	})

test('canonical Core writer cases and generated values agree with strict Core', () => {
	const { writerCases, generatedWriters } = loadSuite(corpus)
	const cases = [...writerCases, ...generatedWriters]
	const result = runWriterCorpus(cases, { checkYaml: false })
	const skipped = result.inexpressible.flatMap(entry => entry.ids).sort()
	assert.deepEqual(skipped, [
		'write-datetime-subclass', 'write-dict-subclass', 'write-float-inexact-integer', 'write-float32',
		'write-list-subclass', 'write-native-map-order', 'write-repeated-pair',
	])
	assert.equal(result.calls + skipped.length, cases.length)
	assert.deepEqual(result.failures, [])
})

test('native number inference and explicit CoreNumber kinds survive writing and reading', () => {
	const f = (value: string) => ({ $type: 'float', value })
	const i = (value: string) => ({ $type: 'int', value })
	const root = { v: [1, 1.0, -0, 2 ** 53, -(2 ** 53), Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER,
		new CoreNumber('float', 1), new CoreNumber('float', -0), new CoreNumber('int', 1.0)] }
	const text = stringifyCore(root)
	assert.equal(text, 'v:\n  - 1\n  - 1\n  - 0\n  - 9007199254740992.0\n  - -9007199254740992.0\n'
		+ '  - 9007199254740991\n  - -9007199254740991\n  - 1.0\n  - 0.0\n  - 1\n')
	const portable = { v: [i('1'), i('1'), i('0'), f('9007199254740992.0'), f('-9007199254740992.0'),
		i('9007199254740991'), i('-9007199254740991'), f('1.0'), f('0.0'), i('1')] }
	const { request } = loadWriterCase({ id: 'native-numbers', specVersion: '2.3', rules: ['13/step-4.3/spell-a-float-using'],
		writer: { args: [portable], expect: { text } } })
	assert.ok('args' in request)
	checkWriterReading(request.args[0], text)
	assert.ok(Object.isFrozen(root.v[7]))
	for (const value of [2n ** 53n, Infinity, NaN, -Infinity, number('int', 2 ** 53), number('int', -(2 ** 53)),
		number('int', 1.5), number('int', true), number('float', '1'), number('float', NaN), number('other', 1)]) {
		fail({ v: value }, ['v'])
	}
})

// §13 step 5.8. A key that holds a slash is a name and is written plain; one that starts with a slash is quoted.
test('a key that holds a slash is written plain and read from either spelling', () => {
	const value = { 'Autor/in': 'x', path: '/a', '/b': 'z' }
	const text = stringifyCore(value)
	assert.equal(text, 'Autor/in: x\npath: "/a"\n"/b": z\n')
	assert.deepEqual({ ...parseCore(text) }, value)
	assert.deepEqual(parseCore('"Autor/in": x\npath: "/a"\n"/b": z'), parseCore(text))
})

test('inspection supplies ordered string keys and numeric kinds at equal-valued leaves', () => {
	const text = 'b: 1.0\n"10": 3\n"2": 1.0\n'
	const { value, keys, scalars, diagnostics } = inspectCore<Record<string, number>>(text)
	assert.deepEqual(diagnostics, [])
	const map = new Map(keys.map(({ path }, i) => [path[0], new CoreNumber(scalars[i].kind as 'int' | 'float', value![path[0]])]))
	assert.equal(stringifyCore(map), text)
	// The corpus wire builds Maps. Plain-object key order is exercised at the native entry point.
	assert.equal(stringifyCore(value!), '"2": 1\n"10": 3\nb: 1\n')
	assert.equal(stringifyCore(new Map<string, unknown>([['z', new Map([['a', true], ['z', true]])], ['a', true]])),
		'z:\n  a: true\n  z: true\na: true\n')
})

test('call arity and mapping representations stay visible at the public entry point', () => {
	const detachedArray = Object.setPrototypeOf([], null)
	const foreignMap = runInNewContext('new Map()')
	for (const args of [[], [null], [1], [[]], [new class {}()], [{}, {}], [new CoreNumber('int', 1)],
		[detachedArray], [new Date(0)], [foreignMap]])
		assert.throws(() => Reflect.apply(stringifyCore, undefined, args), isCallError)
	const objectNumber = Reflect.construct(CoreNumber, ['int', 1], Object)
	assert.throws(() => write(objectNumber), isCallError)
	fail({ v: objectNumber }, ['v'])
	const forgedNumber = Object.assign(Object.create(CoreNumber.prototype), { kind: 'int', value: 1 })
	assert.ok(forgedNumber instanceof CoreNumber)
	fail({ v: forgedNumber }, ['v'])
	assert.equal(stringifyCore(new Map()), '')
	const inherited = Object.assign(Object.create(null), { inherited: true })
	const root = Object.create(inherited)
	Object.defineProperty(root, 'hidden', { get() { throw new Error('hidden value read') } })
	assert.equal(stringifyCore(root), '')
	root.v = true
	assert.equal(stringifyCore(root), 'v: true\n')
	const trap = new Error('reflection trap')
	assert.throws(() => stringifyCore(new Proxy({}, { ownKeys() { throw trap } })), error => error === trap)
})

test('mapping and sequence members are read by descriptor', () => {
	let reads = 0
	const get = () => { reads++; return true }
	fail(Object.defineProperty({}, 'v', { get, enumerable: true }), ['v'])
	fail({ v: Object.defineProperty([0], 0, { get, enumerable: true }) }, ['v', 0])
	const array = Object.defineProperty([true], 0, { enumerable: false })
	Object.defineProperty(array, 'outside', { get, enumerable: true })
	assert.equal(stringifyCore({ v: array }), 'v:\n  - true\n')
	fail({ v: Array(1) }, ['v', 0])
	fail({ v: [undefined] }, ['v', 0])
	fail({ v: Object.assign(Array(1), { [Symbol()]: true }) }, ['v'])
	fail({ v: new Map<unknown, unknown>([['bad', undefined], [42, null]]) }, ['v'])
	fail({ v: { bad: undefined, [Symbol()]: true } }, ['v'])
	const tagged = Object.defineProperty({ v: true }, Symbol.toStringTag, { get, enumerable: true, configurable: true })
	fail(new Proxy(tagged, { has: () => false }), [])
	assert.equal(reads, 0)
})

test('an overlong member key fails before its value descriptor is read', () => {
	const key = 'k'.repeat(129)
	for (const descriptor of [{ get() { assert.fail('accessor invoked') } }, { value: [] }]) {
		const mapping = Object.defineProperty({}, key, { ...descriptor, enumerable: true })
		let reads = 0
		const input = new Proxy(mapping, {
			getOwnPropertyDescriptor(target, name) {
				assert.equal(++reads, 1, 'only enumeration may check the descriptor')
				return Reflect.getOwnPropertyDescriptor(target, name)
			},
		})
		fail({ v: input }, ['v'], 'RESOURCE_LIMIT')
		assert.equal(reads, 1)
	}
})

test('array depth is checked before enumerable symbol keys', () => {
	let v: unknown = Object.assign([], { [Symbol()]: true })
	const keys = Array<string>(DEPTH - 1).fill('k')
	for (const key of keys) v = { [key]: v }
	fail({ v }, ['v', ...keys])
	fail({ v: { k: v } }, ['v', 'k', ...keys], 'RESOURCE_LIMIT')
})

test('dates and maps with mapping prototypes write their own enumerable properties', () => {
	const detachedMap = Object.setPrototypeOf(new Map([['v', true]]), null)
	const detachedDate = Object.setPrototypeOf(new Date(0), null)
	assert.equal(stringifyCore(detachedMap), '')
	assert.equal(stringifyCore({ v: [detachedDate, Object.assign(detachedMap, { own: true })] }), 'v:\n  - {}\n  - own: true\n')
})

test('a root Date is refused even when its prototype has a null prototype', () => {
	const prototype = Object.getPrototypeOf(Date.prototype)
	Object.setPrototypeOf(Date.prototype, null)
	try {
		assert.throws(() => write(new Date(0)), isCallError)
	} finally {
		Object.setPrototypeOf(Date.prototype, prototype)
	}
})

test('dates and maps must supply the slots their intrinsics require', () => {
	const fakeDate = Object.assign(Object.create(Date.prototype), { getTime: () => 0 })
	for (const value of [fakeDate, Object.create(Map.prototype)]) {
		assert.throws(() => write(value), isCallError)
		fail({ v: [value] }, ['v', 0], 'INVALID_VALUE', /^unrepresentable value$/)
	}

	const date = Object.assign(new Date('2024-01-01T01:00:00+01:00'), { getTime: () => 0 })
	assert.equal(stringifyCore({ v: date }), 'v: 2024-01-01\n')
	for (const v of [undefined, Symbol(), () => 0, new String('boxed'), new Number(1), new class {}(),
		new Date(NaN), new Date(-1), new Date(1), new Date('0000-12-31T23:59:59Z'), new Date(Date.UTC(10000, 0, 1))]) {
		fail({ v }, ['v'])
	}
})

test('sharing expands at each occurrence and cycle or byte failures are selected in order', () => {
	const shared = { k: true }
	assert.equal(stringifyCore({ a: shared, b: shared }), 'a:\n  k: true\nb:\n  k: true\n')
	const cyclic: Record<string, unknown> = {}
	cyclic.self = cyclic
	fail(cyclic, ['self'], 'INVALID_VALUE', /cyclic/)
	delete cyclic.self
	cyclic.v = [{ back: cyclic }]
	fail(cyclic, ['v', 0, 'back'], 'INVALID_VALUE', /cyclic/)
	const direct: unknown[] = []
	direct.push(direct)
	fail({ v: direct }, ['v', 0])
	fail({ v: [{ ok: true }, { bad: undefined }] }, ['v', 1, 'bad'])
	const subtree = { v: '\0'.repeat(5459) + 'aaa' }
	const text = stringifyCore({ a: subtree, b: subtree })
	assert.equal(Buffer.byteLength(text), 65536)
	subtree.v += 'a'
	fail({ a: subtree, b: subtree, bad: undefined }, [], 'RESOURCE_LIMIT', /document bytes.*65536/)
})

test('the byte limit counts mixed UTF-8 widths on each line', () => {
	const member = 'a\u07ff\u0800\u{10000}'.repeat(3276)
	const root = { a: member, b: member + '12345678' }
	assert.equal(Buffer.byteLength(stringifyCore(root)), 65536)
	fail({ ...root, b: root.b + 'a' }, [], 'RESOURCE_LIMIT')
})

test('the byte limit charges a sequence header before its children', () => {
	const v = '𐐀'.repeat((65536 - 4) / 4)
	assert.equal(Buffer.byteLength(stringifyCore({ v })), 65536)
	fail({ v, later: [undefined] }, [], 'RESOURCE_LIMIT')
})

test('writer limit messages name every quantity and maximum', () => {
	let deep: Record<string, unknown> = {}
	for (let depth = 1; depth <= 16; depth++) deep = { k: deep }
	const root = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`k${i}`, null]))
	fail(root, [], 'RESOURCE_LIMIT', /top-level entries.*\b128\b/)
	fail({ v: deep }, ['v', ...Array(16).fill('k')], 'RESOURCE_LIMIT', /container depth.*\b16\b/)
	fail({ ['k'.repeat(129)]: null }, [], 'RESOURCE_LIMIT', /mapping key length.*\b128\b/)
	fail({ v: 'x'.repeat(16385) }, ['v'], 'RESOURCE_LIMIT', /string length.*\b16384\b/)
	fail({ v: '\0'.repeat(10922) }, [], 'RESOURCE_LIMIT', /document bytes.*\b65536\b/)
})
