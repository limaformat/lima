import { materialize, type CorpusValue } from '../corpus-values.ts'
import { isDeepStrictEqual } from 'node:util'
import { hasOnlySafeOwnDataProperties } from '../normalize.ts'
import type { Diagnostic, Outcome } from './spec.ts'
import type { Case } from './suite.ts'
import { exampleOptions } from './options.ts'

type Entry = (input: string, options?: any) => unknown
export type Binding = Record<'parse' | 'parseCore' | 'parseReferences', Entry> & { isCallError(error: unknown): boolean }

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

// JavaScript's public number representation erases the abstract numeric kind.
// Keep dates as Dates, even when the expected string would spell the same UTC time.
function bindingValue(value: CorpusValue): unknown {
	if (Array.isArray(value)) return value.map(bindingValue)
	if (value === null || typeof value !== 'object') return value
	if ('$type' in value) {
		if (value.$type === 'float' || value.$type === 'int') return value.value
		if (value.$type === 'mapping') return bindingMapping(value.value as Record<string, CorpusValue>)
		return materialize(value)
	}
	return bindingMapping(value)
}

function bindingMapping(value: Record<string, CorpusValue>): unknown {
	return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, bindingValue(v)]))
}

function runCall(c: Case, binding: Binding, strict: boolean | undefined, expected: Outcome): string | undefined {
	let getterRead = false
	const options = c.jsOptions !== undefined
		? exampleOptions(c.jsOptions, () => { getterRead = true })
		: bindingValue(c.options ?? {})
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
		const actual = diagnostic(failure)
		const matches = expected.callError
			? binding.isCallError(failure) && Object.keys(actual).length === 0
			: isDeepStrictEqual(actual, expected.error)
		if (failure instanceof Error && matches) return
		return `threw ${JSON.stringify(actual)}; expected ${expected.error ? JSON.stringify(expected.error) : expected.callError ? 'call error' : 'a mapping'}`
	}
	if (!expected.result) return `returned a value; expected ${JSON.stringify(expected.error ?? 'call error')}`
	if (!hasOnlySafeOwnDataProperties(result)) return 'result has unsafe mapping properties'
	if (!isDeepStrictEqual(result, bindingMapping(expected.result as Record<string, CorpusValue>), { skipPrototype: true })) return 'returned a different value'
}

export function runModes(c: Case, binding: Binding): string[] {
	const modes: [boolean | undefined, Outcome][] = []
	if ('both' in c.expect) modes.push([true, c.expect.both], [false, c.expect.both], [undefined, c.expect.both])
	else if ('strict' in c.expect) {
		const defaultMode = c.options?.strict === false ? c.expect.nonStrict : c.expect.strict
		modes.push([true, c.expect.strict], [false, c.expect.nonStrict], [undefined, c.expect.asCalled ?? defaultMode])
	} else modes.push([undefined, c.expect.asCalled])

	const failures: string[] = []
	for (const [strict, expected] of modes) {
		const reason = runCall(c, binding, strict, expected)
		if (reason) failures.push(`${c.id} (${strict === undefined ? 'as called' : strict ? 'strict' : 'non-strict'}): ${reason}`)
	}
	return failures
}
