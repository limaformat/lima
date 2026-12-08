// Validate against the checked-in schemas. Only the keywords used in these
// two schemas are supported; a new keyword needs an explicit implementation.
import schema from '../../../schema/lima-2.schema.json' with { type: 'json' }
import shared from '../../../schema/case.schema.json' with { type: 'json' }

interface Schema {
	[key: string]: unknown
	$ref?: string
	type?: string
	required?: string[]
	enum?: unknown[]
	pattern?: string
	minimum?: number
	maximum?: number
	maxLength?: number
	minItems?: number
	uniqueItems?: boolean
	oneOf?: Schema[]
	not?: Schema
	items?: Schema
	properties?: Record<string, Schema>
	propertyNames?: Schema
	additionalProperties?: boolean | Schema
}

const keywords = new Set(('$schema $id title description default $defs $ref type required enum const pattern minimum maximum maxLength ' +
	'minItems uniqueItems oneOf not items properties propertyNames additionalProperties').split(' '))

// Resolve only local schema resources. In particular, never fetch a $ref.
function resolve(reference: string, root: Schema, sharedRoot: Schema): [Schema, Schema] {
	const [resource, fragment] = reference.split('#')
	if (resource === 'conformance-case.schema.json') root = sharedRoot
	else if (resource !== '') throw new Error(`unknown schema resource ${resource}`)
	let target: unknown = root
	for (const part of fragment.slice(1).split('/')) {
		if (typeof target !== 'object' || target === null || !Object.hasOwn(target, part)) throw new Error(`unknown schema reference ${reference}`)
		target = (target as Record<string, unknown>)[part]
	}
	return [target as Schema, root]
}

const memberSchema = (s: Schema, key: string) =>
	s.properties && Object.hasOwn(s.properties, key) ? s.properties[key] : s.additionalProperties

function mismatch(s: Schema, value: unknown, path: string, root: Schema, sharedRoot: Schema): string | undefined {
	for (const key of Object.keys(s)) if (!keywords.has(key)) throw new Error(`unsupported schema keyword ${key}`)
	if (s.$ref) {
		const [target, scope] = resolve(s.$ref, root, sharedRoot)
		const error = mismatch(target, value, path, scope, sharedRoot)
		if (error) return error
	}
	const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
	if (s.type && (s.type === 'integer' ? !Number.isInteger(value) : s.type !== type)) return `${path}: expected ${s.type}`
	if (s.enum && !s.enum.includes(value)) return `${path}: expected one of ${s.enum.join(', ')}`
	if ('const' in s && value !== s.const) return `${path}: expected ${s.const}`
	if (s.pattern && typeof value === 'string' && !new RegExp(s.pattern).test(value)) return `${path}: invalid spelling`
	if (s.minimum !== undefined && typeof value === 'number' && value < s.minimum) return `${path}: below minimum`
	if (s.maximum !== undefined && typeof value === 'number' && value > s.maximum) return `${path}: above maximum`
	if (s.maxLength !== undefined && typeof value === 'string' && [...value].length > s.maxLength) return `${path}: string too long`
	if (s.type === 'number' && !Number.isFinite(value)) return `${path}: expected a finite number`
	if (s.not && !mismatch(s.not, value, path, root, sharedRoot)) return `${path}: forbidden value or combination`
	if (s.oneOf) {
		const reasons = s.oneOf.map(branch => mismatch(branch, value, path, root, sharedRoot))
		if (reasons.filter(reason => reason === undefined).length !== 1) return `${path}: expected one alternative (${reasons.join(' | ')})`
	}
	if (Array.isArray(value)) {
		if (s.minItems && value.length < s.minItems) return `${path}: too few items`
		if (s.uniqueItems && new Set(value).size !== value.length) return `${path}: duplicate item`
		if (s.items) for (const [index, item] of value.entries()) {
			const error = mismatch(s.items, item, `${path}[${index}]`, root, sharedRoot)
			if (error) return error
		}
	}
	if (type === 'object') {
		for (const key of s.required ?? []) if (!Object.hasOwn(value as object, key)) return `${path}: missing ${key}`
		// Check every member name before any value. An alternative that a name rules out then costs no descent, so
		// nested alternatives cannot multiply the work.
		const keys = Object.keys(value as object)
		for (const key of keys) {
			const location = path + '.' + key
			if (s.propertyNames && mismatch(s.propertyNames, key, location, root, sharedRoot)) return `${location}: invalid key`
			if (memberSchema(s, key) === false) return `${location}: unknown field`
		}
		for (const key of keys) {
			const field = memberSchema(s, key)
			if (typeof field !== 'object') continue
			const error = mismatch(field, (value as Record<string, unknown>)[key], path + '.' + key, root, sharedRoot)
			if (error) return error
		}
	}
	return undefined
}

// The optional roots let tests change one rule in memory.
export function validate(value: unknown, root: Schema = schema, sharedRoot: Schema = shared): void {
	const error = mismatch(root, value, 'case', root, sharedRoot)
	if (error) throw new Error(error)
}
