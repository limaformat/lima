// §8.1. Host reflection ends at this boundary. Only descriptors supply values.
import { LimaError } from './errors.ts'
import { isValidUnquotedKey } from './key-grammar.ts'
import { DEPTH, KEY_LENGTH, tooLong, PARTIAL_COUNT, PARTIAL_NODES, STRING_LENGTH } from './limits.ts'
import { mapping, nil, sequence, type Mapping, type Value } from './value.ts'

export function plainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
	const proto = Object.getPrototypeOf(value)
	return proto === null || proto === Object.prototype
}

function compareNames(left: string, right: string): number {
	const other = right[Symbol.iterator]()
	for (const c of left) {
		const next = other.next()
		if (next.done) return 1
		const diff = c.codePointAt(0)! - next.value.codePointAt(0)!
		if (diff) return diff
	}
	return other.next().done ? 0 : -1
}

function invalid(message: string, partial?: string, path?: string): never {
	throw new LimaError({ code: 'INVALID_PARTIAL', message: `Lima: ${message}`,
		...(partial === undefined ? {} : { partial }), ...(path === undefined ? {} : { path }) })
}

function validText(text: string, max: number): boolean {
	return text.isWellFormed() && !tooLong(text, max)
}

function names(object: object, partial?: string, path?: string): string[] {
	const keys = Reflect.ownKeys(object).filter(k => Object.prototype.propertyIsEnumerable.call(object, k))
	if (partial === undefined && keys.length > PARTIAL_COUNT) invalid(`partial count exceeds ${PARTIAL_COUNT}`)
	const strings: string[] = []
	for (const key of keys) {
		if (typeof key !== 'string') invalid('non-string partial key', partial, path)
		strings.push(key)
	}
	return strings.sort(compareNames)
}

export function copyPartials(object: Record<string, unknown>): Mapping {
	const result = mapping()
	const ordered = names(object)
	for (const name of ordered) {
		if (!validText(name, KEY_LENGTH) || !isValidUnquotedKey(name, true))
			invalid(`invalid partial name "${name}" (maximum ${KEY_LENGTH} characters)`, name)
	}
	let nodes = 0
	const ancestors = new Set<object>()
	function member(parent: object, key: string, partial: string, path: string, level: number): Value {
		const d = Object.getOwnPropertyDescriptor(parent, key)
		if (!d || !Object.hasOwn(d, 'value')) invalid('expected an own data element', partial, path)
		const value: unknown = d.value
		if (++nodes > PARTIAL_NODES) invalid(`partial nodes exceed ${PARTIAL_NODES}`)
		if (value === null) return nil
		if (typeof value === 'string') {
			if (!validText(value, STRING_LENGTH)) invalid(`invalid string (maximum ${STRING_LENGTH} characters)`, partial, path)
			return { kind: 'string', value }
		}
		if (typeof value === 'boolean') return { kind: 'bool', value }
		if (typeof value === 'number' && Number.isFinite(value)) return { kind: 'float', value: value === 0 ? 0 : value }
		if (!Array.isArray(value) && !plainObject(value)) {
			// The intrinsic recognises an instant from another realm and never
			// calls a user-supplied method or a Symbol.toStringTag accessor.
			let milliseconds: number
			try { milliseconds = Date.prototype.getTime.call(value) }
			catch { invalid('unrepresentable value', partial, path) }
			const year = new Date(milliseconds).getUTCFullYear()
			if (!(year >= 1 && year <= 9999)) invalid('invalid instant', partial, path)
			return { kind: 'instant', value: Math.floor(milliseconds / 1000) }
		}
		if (Array.isArray(parent) && Array.isArray(value)) invalid('direct array element is an array', partial, path)
		if (ancestors.has(value)) invalid('cyclic partial', partial, path)
		if (level > DEPTH) invalid(`partial depth exceeds ${DEPTH}`, partial, path)
		ancestors.add(value)
		let collection: Value
		if (Array.isArray(value)) {
			for (const symbol of Object.getOwnPropertySymbols(value))
				if (Object.prototype.propertyIsEnumerable.call(value, symbol)) invalid('non-string partial key', partial, path)
			const array = sequence()
			for (let i = 0; i < value.length; i++) array.items.push(member(value, String(i), partial, `${path}[${i}]`, level + 1))
			collection = array
		} else {
			const record = mapping()
			for (const k of names(value, partial, path)) {
				if (!validText(k, KEY_LENGTH)) invalid(`invalid key (maximum ${KEY_LENGTH} characters)`, partial, path)
				record.entries.set(k, member(value, k, partial, path + '.' + k, level + 1))
			}
			collection = record
		}
		ancestors.delete(value)
		return collection
	}
	for (const name of ordered) result.entries.set(name, member(object, name, name, name, 1))
	return result
}
