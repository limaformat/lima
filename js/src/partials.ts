// §8.1. Host reflection ends at this boundary. Only descriptors supply values.
import { LimaError, quotePreview } from './errors.ts'
import { isValidUnquotedKey } from './key-grammar.ts'
import { DEPTH, KEY_LENGTH, tooLong, PARTIAL_COUNT, PARTIAL_NODES, STRING_LENGTH } from './limits.ts'
import { mapping, nil, sequence, type Mapping, type Nodes, type Value } from './value.ts'

export function hasMappingPrototype(value: object): boolean {
	const proto = Object.getPrototypeOf(value)
	return proto === null || Object.getPrototypeOf(proto) === null
}

function partialInstantMilliseconds(value: object): number | undefined {
	// The built-in Date tag works across realms and prototype changes. A
	// custom tag can be an accessor, so use only the intrinsic in that case.
	if (!(Symbol.toStringTag in value) && Object.prototype.toString.call(value) !== '[object Date]') return
	return instantMilliseconds(value)
}

export function instantMilliseconds(value: object): number | undefined {
	try { return Date.prototype.getTime.call(value) }
	catch { return undefined }
}

export function plainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) &&
		hasMappingPrototype(value) && partialInstantMilliseconds(value) === undefined
}

function compareNames(left: string, right: string): number {
	const other = right[Symbol.iterator]()
	for (const c of left) {
		const next = other.next()
		if (next.done) return 1
		const diff = c.codePointAt(0)! - next.value.codePointAt(0)!
		if (diff !== 0) return diff
	}
	return other.next().done ? 0 : -1
}

function invalid(message: string, partial?: string, path?: string): never {
	const location = path !== undefined ? ` at ${quotePreview(path)}` : partial !== undefined ? `: ${quotePreview(partial)}` : ''
	throw new LimaError({ code: 'INVALID_PARTIAL', message: `Lima: ${message}${location}`,
		...(partial === undefined ? {} : { partial }), ...(path === undefined ? {} : { path }) })
}

function validText(text: string, max: number): boolean {
	return text.isWellFormed() && !tooLong(text, max)
}

export function enumerableKeys(object: object): (string | symbol)[] {
	return Reflect.ownKeys(object).filter(k => Object.prototype.propertyIsEnumerable.call(object, k))
}

function names(object: object, partial?: string, path?: string): string[] {
	const keys = enumerableKeys(object)
	if (partial === undefined && keys.length > PARTIAL_COUNT) invalid(`partial count exceeds ${PARTIAL_COUNT}`)
	const strings: string[] = []
	for (const key of keys) {
		if (typeof key !== 'string') invalid(`non-string partial key: ${quotePreview(String(key))}`, partial, path)
		strings.push(key)
	}
	return strings.sort(compareNames)
}

interface PartialReader {
	ids: Nodes
	count: number
	ancestors: Set<object>
}

function member(state: PartialReader, parent: object, key: string, partial: string, path: string, level: number): Value {
	const d = Object.getOwnPropertyDescriptor(parent, key)
	if (!d || !Object.hasOwn(d, 'value')) invalid('expected an own data element', partial, path)
	const value: unknown = d.value
	if (++state.count > PARTIAL_NODES) invalid(`partial nodes exceed ${PARTIAL_NODES}`)
	if (value === null) return nil(state.ids)
	if (typeof value === 'string') {
		if (!validText(value, STRING_LENGTH))
			invalid(`invalid string (maximum ${STRING_LENGTH} characters): ${quotePreview(value)}`, partial, path)
		return { id: state.ids.nextId++, kind: 'string', value }
	}
	if (typeof value === 'boolean') return { id: state.ids.nextId++, kind: 'bool', value }
	if (typeof value === 'number' && Number.isFinite(value)) return { id: state.ids.nextId++, kind: 'float', value: value === 0 ? 0 : value }
	if (typeof value !== 'object') invalid('unrepresentable value', partial, path)
	if (!Array.isArray(value)) {
		const milliseconds = partialInstantMilliseconds(value)
		if (milliseconds !== undefined) {
			const year = new Date(milliseconds).getUTCFullYear()
			if (!(year >= 1 && year <= 9999)) invalid('invalid instant', partial, path)
			return { id: state.ids.nextId++, kind: 'instant', epochSeconds: Math.floor(milliseconds / 1000) }
		}
		if (!hasMappingPrototype(value)) invalid('unrepresentable value', partial, path)
	}
	if (Array.isArray(parent) && Array.isArray(value)) invalid('direct array element is an array', partial, path)
	if (state.ancestors.has(value)) invalid('cyclic partial', partial, path)
	if (level > DEPTH) invalid(`partial depth exceeds ${DEPTH}`, partial, path)
	state.ancestors.add(value)
	let collection: Value
	if (Array.isArray(value)) {
		for (const symbol of Object.getOwnPropertySymbols(value))
			if (Object.prototype.propertyIsEnumerable.call(value, symbol))
				invalid(`non-string partial key: ${quotePreview(String(symbol))}`, partial, path)
		const array = sequence(state.ids)
		for (let i = 0; i < value.length; i++) array.items.push(member(state, value, String(i), partial, `${path}[${i}]`, level + 1))
		collection = array
	} else {
		const record = mapping(state.ids)
		for (const k of names(value, partial, path)) {
			if (!validText(k, KEY_LENGTH)) invalid(`invalid key (maximum ${KEY_LENGTH} characters): ${quotePreview(k)}`, partial, path)
			record.entries[k] = member(state, value, k, partial, path + '.' + k, level + 1)
		}
		collection = record
	}
	state.ancestors.delete(value)
	return collection
}

export function copyPartials(ids: Nodes, object: Record<string, unknown>): Mapping {
	const result = mapping(ids)
	const ordered = names(object)
	for (const name of ordered) {
		if (!validText(name, KEY_LENGTH) || !isValidUnquotedKey(name, true))
			invalid(`invalid partial name (maximum ${KEY_LENGTH} characters)`, name)
	}
	const state: PartialReader = { ids, count: 0, ancestors: new Set() }
	for (const name of ordered) result.entries[name] = member(state, object, name, name, name, 1)
	return result
}
