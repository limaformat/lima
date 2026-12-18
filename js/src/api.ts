import { readDocument } from './block.ts'
import type { Context, Diagnostic } from './errors.ts'
import { evaluate } from './evaluate.ts'
import { reader, type Reader } from './reader.ts'
import { copyPartials, plainObject } from './partials.ts'
import { mapping, native, type Mapping } from './value.ts'

export type CoreOptions = { strict?: boolean; onWarning?: (diagnostic: Diagnostic) => void }
export type ParseMode = 'references' | 'core'
export type ParseOptions = CoreOptions & { mode?: ParseMode; partials?: Record<string, unknown> }
export type ReferencesOptions = ParseOptions
type Meta = Record<string, unknown>

// Keep ordinary host TypeErrors at the public boundary. The binding can
// recognise its own call errors independently of their diagnostic wording.
const argumentErrors = new WeakSet<TypeError>()
export function argumentError(detail: string): TypeError {
	const error = new TypeError('Lima: ' + detail)
	argumentErrors.add(error)
	return error
}

export function isCallError(error: unknown): boolean {
	return error instanceof TypeError && argumentErrors.has(error)
}

// §2 step 1. Inspect descriptors once, including unknown enumerable keys. The result is a snapshot without a prototype
// of the own enumerable data properties, which the gray-matter engine also reads its options with.
export function readOptions(input: string, options: ParseOptions | null | undefined, references: boolean): ParseOptions {
	if (typeof input !== 'string') throw argumentError('input must be a string')
	const result = Object.create(null)
	if (options == null) return result
	if (!plainObject(options)) throw argumentError('options must be a plain object')
	for (const key of Reflect.ownKeys(options)) {
		const descriptor = Object.getOwnPropertyDescriptor(options, key)
		if (!descriptor?.enumerable) continue
		if (!(key === 'strict' || key === 'onWarning' || references && (key === 'mode' || key === 'partials')))
			throw argumentError(`unknown option ${typeof key === 'string' ? JSON.stringify(key) : String(key)}`)
		if (!Object.hasOwn(descriptor, 'value')) throw argumentError(`option ${key} must be a data property`)
		result[key] = descriptor.value
	}
	return result
}

function shared({ strict, onWarning }: CoreOptions, references: boolean): Reader {
	if (strict !== undefined && typeof strict !== 'boolean') throw argumentError('strict must be boolean')
	if (onWarning !== undefined && typeof onWarning !== 'function') throw argumentError('onWarning must be a function')
	// §2. The callback is the caller's function, called with the diagnostic alone. Called as a member of the reader's
	// state it would receive that state as its receiver.
	const deliver: Context['onWarning'] = onWarning && (diagnostic => { onWarning(diagnostic) })
	return reader({ strict: strict ?? true, references, onWarning: deliver })
}

function read(input: string, options: ParseOptions | null | undefined, references: boolean) {
	const suppliedOptions = readOptions(input, options, references)
	const ctx = shared(suppliedOptions, references)
	const { mode, partials } = suppliedOptions
	if (!references || mode === 'core') {
		if (partials !== undefined) throw argumentError('Core mode has no partials')
		ctx.references = false
		return readDocument(input, ctx)
	}
	if (mode !== undefined && mode !== 'references') throw argumentError('unknown parse mode')
	if (partials !== undefined && !plainObject(partials)) throw argumentError('partials must be a plain mapping')
	const supplied = partials === undefined ? mapping(ctx) : copyPartials(ctx, partials)
	const document = readDocument(input, ctx)
	if (document.hasTokens) document.root = evaluate(document.root, supplied, ctx) as Mapping
	return document
}

// Keep the abstract kinds for the conformance probe.
export function parseValue(input: string, options: ParseOptions | null | undefined, references: boolean): Mapping {
	return read(input, options, references).root
}

export function parseCore<T extends Meta = Meta>(input: string, options?: CoreOptions | null): T {
	return native(parseValue(input, options, false), true) as T
}

export function parse<T extends Meta = Meta>(input: string, options?: ParseOptions | null): T {
	const { root, hasTokens } = read(input, options, true)
	return native(root, !hasTokens) as T
}

/** @deprecated Use parse. */
export const parseReferences = parse
