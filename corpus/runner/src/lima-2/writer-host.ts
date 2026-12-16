import { runInNewContext } from 'node:vm'
import { CoreNumber } from '../../../../js/src/index.ts'
import { exampleOptions, hostExpressions } from './options.ts'
import { hostValue, stringOf, type Tagged } from './wire.ts'

export function writerValue(value: Tagged): unknown {
	switch (value.type) {
		case 'mapping': return new Map(value.value.map(([key, member]) => [stringOf(key), writerValue(member)]))
		case 'sequence': return value.value.map(writerValue)
		case 'int': return new CoreNumber('int', Number(value.value))
		case 'float': return new CoreNumber('float', value.value)
		default: return hostValue(value)
	}
}

interface HostCall { args: unknown[]; exception?: Error }
const call = (value: unknown): HostCall => ({ args: [value] })
const number = (kind: unknown, value: unknown) => new CoreNumber(kind as 'int' | 'float', value as number)
function badKeyAtDepth(depth: number): HostCall {
	let value: unknown = new Map([[42, null]])
	for (let level = 1; level < depth; level++) value = { k: value }
	return call({ v: value })
}
const writerFixtures: Record<string, (() => HostCall) | string> = {
	'writer-native-map-order': 'JavaScript mappings specify host order',
	'writer-repeated-pair': 'JavaScript maps replace a repeated key',
	'writer-float32': 'JavaScript has no float32 value kind',
	'writer-depth-cycle': () => {
		const v: Record<string, unknown> = {}
		let leaf = v
		for (let depth = 1; depth < 16; depth++) leaf = leaf.k = {} as Record<string, unknown>
		leaf.k = v
		return call({ v })
	},
	'writer-root-count-before-keys': () => call(Object.assign(
		Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`k${i}`, null])), { [Symbol()]: null })),
	'writer-root-cycle': () => {
		const root: Record<string, unknown> = {}
		root.self = root
		return call(root)
	},
	'writer-cross-realm': () => {
		const items: unknown[] = runInNewContext('[]')
		items.push(new Date('0004-02-29T00:00:00Z'), new Map([['a', true]]))
		const map = new Map([['v', items]])
		map.get = map.keys = map.entries = () => { throw new Error('overridden method called') }
		return call(map)
	},
	'writer-cross-realm-date': () => call({ v: runInNewContext('new Date(0)') }),
	'writer-cross-realm-map': () => call({ v: runInNewContext('new Map([["a", true]])') }),
	'writer-detached-date-map': () => {
		const root = Object.setPrototypeOf(new Map([['entry', true]]), null)
		const date = Object.setPrototypeOf(new Date(0), Object.prototype)
		Object.defineProperty(date, 'hidden', { value: true })
		const prototype = Object.assign(Object.create(null), { inherited: true })
		const map = Object.setPrototypeOf(new Map([['entry', true]]), prototype)
		return call(Object.assign(root, {
			date: Object.assign(date, { own: true }),
			map: Object.assign(map, { own: false }),
		}))
	},
	'writer-non-string-map-key': () => call({ v: new Map<unknown, unknown>([['bad', undefined], [42, null]]) }),
	'writer-non-string-key-at-depth': () => badKeyAtDepth(16),
	'writer-depth-before-key': () => badKeyAtDepth(17),
	'writer-host-exception': () => {
		const exception = new TypeError('reflection trap')
		return { args: [new Proxy({}, { ownKeys() { throw exception } })], exception }
	},
	'writer-number-subclass': () => call({ v: new (class extends CoreNumber {})('float', 1) }),
	'writer-integer-fraction': () => call({ v: number('int', 1.5) }),
	'writer-integer-unsafe': () => call({ v: number('int', 2 ** 53) }),
	'writer-float-nonfinite': () => call({ v: number('float', Infinity) }),
	'writer-number-string': () => call({ v: number('float', '1') }),
	'writer-number-boolean': () => call({ v: number('int', true) }),
	'writer-number-kind': () => call({ v: number(new String('int'), 1) }),
	'writer-number-negative-zero': () => call({ v: number('float', -0) }),
	'writer-float-inexact-integer': 'JavaScript has already rounded the payload to binary64',
	'writer-dict-subclass': 'exact dict representation is specific to Python',
	'writer-list-subclass': 'exact list representation is specific to Python',
	'writer-datetime-subclass': 'exact datetime representation is specific to Python',
}

export const writerHostCapabilities = Object.fromEntries(Object.entries(writerFixtures).map(([name, fixture]) =>
	[`writer-host:${name}`, typeof fixture === 'string' ? fixture : true as const]))

export function writerHostFeature(name: string): string {
	if (hostExpressions.includes(name)) return `host:${name}`
	if (Object.hasOwn(writerFixtures, name)) return `writer-host:${name}`
	throw new Error(`unknown writer host fixture ${name}`)
}

export function writerHostCall(name: string): HostCall {
	if (writerHostFeature(name).startsWith('host:')) {
		const options = exampleOptions(name) as { partials?: unknown }
		if (!options || !Object.hasOwn(options, 'partials')) throw new Error(`${name} does not supply partials`)
		return call(options.partials)
	}
	const fixture = writerFixtures[name]
	if (typeof fixture === 'string') throw new Error(fixture)
	return fixture()
}
