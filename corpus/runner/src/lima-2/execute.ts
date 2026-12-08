import { isDeepStrictEqual } from 'node:util'
import { hasOnlySafeOwnDataProperties } from '../normalize.ts'
import { exampleOptions } from './options.ts'
import { decodeCase, type Case, type Decoded, type Diagnostic, type Outcome } from './suite.ts'
import { hostValue, type Tagged } from './wire.ts'

type Entry = (input: string, options?: any) => unknown
export type Binding = Record<'parse' | 'parseCore' | 'parseReferences', Entry> & { isCallError(error: unknown): boolean
	checkKinds?(c: Decoded, options: unknown, expected: Tagged, result: unknown): void
}

/** The options each entry point declares (§2). */
export const declaredOptions: Record<'parse' | 'parseCore' | 'parseReferences', readonly string[]> = {
	parse: ['strict', 'onWarning', 'mode', 'partials'],
	parseReferences: ['strict', 'onWarning', 'mode', 'partials'],
	parseCore: ['strict', 'onWarning'],
}

function diagnostic(value: unknown): Partial<Diagnostic> {
	const fields = ['code', 'line', 'column', 'token', 'key', 'partial', 'path'] as const
	if (!value || typeof value !== 'object') return {}
	const d = value as Partial<Diagnostic>
	// JavaScriptCore attaches non-enumerable source locations to ordinary
	// exceptions. Those describe the throw site in the program.
	const present = fields.filter(key => d[key] !== undefined && !(d.code === undefined && 'sourceURL' in value
		&& (key === 'line' || key === 'column') && !Object.prototype.propertyIsEnumerable.call(value, key)))
	return Object.fromEntries(present.map(key => [key, d[key]]))
}

function runCall(c: Decoded, binding: Binding, strict: boolean | undefined, expected: Outcome): string | undefined {
	let getterRead = false
	const options = c.jsOptions !== undefined
		? exampleOptions(c.jsOptions, () => { getterRead = true })
		: hostValue(c.supplied ?? { type: 'mapping', value: [] })
	const warnings: Partial<Diagnostic>[] = []
	const onWarning = (w: Diagnostic) => { warnings.push(diagnostic(w)) }
	// Each call owns fresh options. Adding these fields in place preserves accessors.
	const args = strict === undefined ? options : Object.assign(options ?? {}, { strict, onWarning })
	const entry = binding[c.api ?? 'parse']
	const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'mode')
	let result: unknown
	let failure: unknown
	let threw = false
	if (c.inheritedMode) Object.defineProperty(Object.prototype, 'mode', {
		value: c.inheritedMode, configurable: true, writable: true, enumerable: true,
	})
	try {
		const omitOptions = strict === undefined && c.options === undefined && c.jsOptions === undefined
		result = Reflect.apply(entry, undefined, omitOptions ? [c.input] : [c.input, args])
	} catch (error) {
		threw = true
		failure = error
	} finally {
		if (c.inheritedMode) {
			if (previous) Object.defineProperty(Object.prototype, 'mode', previous)
			else Reflect.deleteProperty(Object.prototype, 'mode')
		}
	}
	if (getterRead) return 'option getter invoked'
	const expectedWarnings = strict === undefined ? [] : expected.warnings ?? []
	if (!isDeepStrictEqual(warnings, expectedWarnings)) return `warnings ${JSON.stringify(warnings)}, expected ${JSON.stringify(expectedWarnings)}`
	if (threw) {
		// A thrown outcome is compared by its structured fields, and a call error by being one. The message is the
		// binding's own text: it is shown with a failure and never compared.
		const actual = diagnostic(failure)
		const matches = expected.callError
			? binding.isCallError(failure) && Object.keys(actual).length === 0
			: isDeepStrictEqual(actual, expected.error)
		if (failure instanceof Error && matches) return
		const wanted = expected.error ? JSON.stringify(expected.error) : expected.callError ? 'call error' : 'a mapping'
		return `threw ${JSON.stringify(actual)} (${failure instanceof Error ? failure.message : String(failure)}); expected ${wanted}`
	}
	if (!expected.result) return `returned a value; expected ${JSON.stringify(expected.error ?? 'call error')}`
	if (!hasOnlySafeOwnDataProperties(result)) return 'result has unsafe mapping properties'
	if (!isDeepStrictEqual(result, hostValue(expected.result), { skipPrototype: true })) return 'returned a different value'
	binding.checkKinds?.(c, args, expected.result, result)
}

// Each case runs with explicit strictness and as called. Undefined strictness passes the options as supplied.
export function modes(c: Decoded): [boolean | undefined, Outcome][] {
	if ('both' in c.expect) return [[true, c.expect.both], [false, c.expect.both], [undefined, c.expect.both]]
	if ('strict' in c.expect) {
		const defaultMode = c.options?.strict === false ? c.expect.nonStrict : c.expect.strict
		return [[true, c.expect.strict], [false, c.expect.nonStrict], [undefined, c.expect.asCalled ?? defaultMode]]
	}
	return [[undefined, c.expect.asCalled]]
}

export const modeName = (strict: boolean | undefined): string => strict === undefined ? 'as called' : strict ? 'strict' : 'non-strict'

/** Run a case in each of its modes. The case is decoded first, before the binding is invoked. */
export function runModes(written: Case, binding: Binding): string[] {
	const c = decodeCase(written)
	const failures: string[] = []
	for (const [strict, expected] of modes(c)) {
		const reason = runCall(c, binding, strict, expected)
		if (reason) failures.push(`${c.id} (${modeName(strict)}): ${reason}`)
	}
	return failures
}
