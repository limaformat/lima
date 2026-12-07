import { readDocument } from './block.ts'
import type { Context, Diagnostic } from './errors.ts'
import { evaluate } from './evaluate.ts'
import { RESULT_NODES } from './limits.ts'
import { copyPartials, plainObject } from './partials.ts'
import { mapping, native } from './value.ts'

export type CoreOptions = { strict?: boolean; onWarning?: (diagnostic: Diagnostic) => void }
export type ParseMode = 'references' | 'core'
export type ParseOptions = CoreOptions & { mode?: ParseMode; partials?: Record<string, unknown> }
export type ReferencesOptions = ParseOptions
type Meta = Record<string, unknown>

// §2 step 1. Read only declared own data properties. Never consult a
// prototype for an omitted option, including when dispatching to Core.
function option(object: ParseOptions | null | undefined, key: string): unknown {
	if (object == null) return
	const d = Object.getOwnPropertyDescriptor(object, key)
	if (!d) return
	if (!Object.hasOwn(d, 'value')) throw new TypeError(`Lima: option ${key} must be a data property`)
	return d.value
}

function shared(input: string, options?: CoreOptions | null): Context {
	if (typeof input !== 'string') throw new TypeError('Lima: input must be a string')
	if (options != null && !plainObject(options)) throw new TypeError('Lima: options must be a plain object')
	const strict = option(options, 'strict')
	const onWarning = option(options, 'onWarning')
	if (strict !== undefined && typeof strict !== 'boolean') throw new TypeError('Lima: strict must be boolean')
	if (onWarning !== undefined && typeof onWarning !== 'function') throw new TypeError('Lima: onWarning must be a function')
	return { strict: strict ?? true, onWarning: onWarning as Context['onWarning'] }
}

function core<T extends Meta>(input: string, ctx: Context): T {
	return native(readDocument(input, { ...ctx, references: false }).root) as T
}

export function parseCore<T extends Meta = Meta>(input: string, options?: CoreOptions | null): T {
	return core(input, shared(input, options))
}

export function parse<T extends Meta = Meta>(input: string, options?: ParseOptions | null): T {
	const ctx = shared(input, options)
	const mode = option(options, 'mode')
	const partials = option(options, 'partials')
	if (mode === 'core') {
		if (partials !== undefined) throw new TypeError('Lima: Core mode has no partials')
		return core(input, ctx)
	}
	if (mode !== undefined && mode !== 'references') throw new TypeError('Lima: unknown parse mode')
	if (partials !== undefined && !plainObject(partials)) throw new TypeError('Lima: partials must be a plain mapping')
	const supplied = partials === undefined ? mapping() : copyPartials(partials)
	const { root, nodes, hasTokens } = readDocument(input, { ...ctx, references: true })
	if (!hasTokens && nodes <= RESULT_NODES) return native(root) as T
	return native(evaluate(root, supplied, ctx.strict)) as T
}

/** @deprecated Use parse. */
export const parseReferences = parse
