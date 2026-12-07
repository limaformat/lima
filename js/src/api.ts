import { readDocument } from './block.ts'
import type { Context, Diagnostic } from './errors.ts'
import { evaluate } from './evaluate.ts'
import type { Reader } from './reader.ts'
import { copyPartials, plainObject } from './partials.ts'
import { mapping, native } from './value.ts'

export type CoreOptions = { strict?: boolean; onWarning?: (diagnostic: Diagnostic) => void }
export type ParseMode = 'references' | 'core'
export type ParseOptions = CoreOptions & { mode?: ParseMode; partials?: Record<string, unknown> }
export type ReferencesOptions = ParseOptions
type Meta = Record<string, unknown>

// Keep ordinary host TypeErrors at the public boundary. The binding can
// recognise its own call errors independently of their diagnostic wording.
const argumentErrors = new WeakSet<TypeError>()
function argumentError(detail: string): TypeError {
	const error = new TypeError('Lima: ' + detail)
	argumentErrors.add(error)
	return error
}

export function isCallError(error: unknown): boolean {
	return error instanceof TypeError && argumentErrors.has(error)
}

// §2 step 1. Read only declared own data properties. Never consult a
// prototype for an omitted option, including when dispatching to Core.
function option(object: ParseOptions | null | undefined, key: string): unknown {
	if (object == null) return
	const d = Object.getOwnPropertyDescriptor(object, key)
	if (!d) return
	if (!Object.hasOwn(d, 'value')) throw argumentError(`option ${key} must be a data property`)
	return d.value
}

function shared(input: string, options: CoreOptions | null | undefined, references: boolean): Reader {
	if (typeof input !== 'string') throw argumentError('input must be a string')
	if (options != null && !plainObject(options)) throw argumentError('options must be a plain object')
	const strict = option(options, 'strict')
	const onWarning = option(options, 'onWarning')
	if (strict !== undefined && typeof strict !== 'boolean') throw argumentError('strict must be boolean')
	if (onWarning !== undefined && typeof onWarning !== 'function') throw argumentError('onWarning must be a function')
	return { nextId: 0, references, strict: strict ?? true, onWarning: onWarning as Context['onWarning'] }
}

function core<T extends Meta>(input: string, ctx: Reader): T {
	return native(readDocument(input, ctx).root) as T
}

export function parseCore<T extends Meta = Meta>(input: string, options?: CoreOptions | null): T {
	return core(input, shared(input, options, false))
}

export function parse<T extends Meta = Meta>(input: string, options?: ParseOptions | null): T {
	const ctx = shared(input, options, true)
	const mode = option(options, 'mode')
	const partials = option(options, 'partials')
	if (mode === 'core') {
		if (partials !== undefined) throw argumentError('Core mode has no partials')
		ctx.references = false
		return core(input, ctx)
	}
	if (mode !== undefined && mode !== 'references') throw argumentError('unknown parse mode')
	if (partials !== undefined && !plainObject(partials)) throw argumentError('partials must be a plain mapping')
	const supplied = partials === undefined ? mapping(ctx) : copyPartials(ctx, partials)
	const { root, hasTokens } = readDocument(input, ctx)
	if (!hasTokens) return native(root) as T
	return native(evaluate(root, supplied, ctx)) as T
}

/** @deprecated Use parse. */
export const parseReferences = parse
