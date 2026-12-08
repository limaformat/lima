import { materializeMapping, type CorpusValue } from '../corpus-values.ts'
import { isDeepStrictEqual } from 'node:util'
import { hasOnlySafeOwnDataProperties } from '../normalize.ts'
import type { Diagnostic, Outcome } from './spec.ts'
import type { Case } from './suite.ts'
import { exampleOptions } from './options.ts'

type Entry = (input: string, options?: any) => unknown
export type Binding = Record<'parse' | 'parseCore' | 'parseReferences', Entry> & { isCallError(error: unknown): boolean
	checkKinds?(c: Case, options: unknown, expected: Record<string, CorpusValue>, result: unknown): void
}

/** The options each entry point declares (§2). */
export const declaredOptions: Record<'parse' | 'parseCore' | 'parseReferences', readonly string[]> = {
	parse: ['strict', 'onWarning', 'mode', 'partials'],
	parseReferences: ['strict', 'onWarning', 'mode', 'partials'],
	parseCore: ['strict', 'onWarning'],
}

export function unknownOptions(entry: keyof typeof declaredOptions, options: object | undefined): string[] {
	return Object.keys(options ?? {}).filter(name => !declaredOptions[entry].includes(name))
}

// A call error describes itself. One for an unknown option names it (§2 step 1), which a call with a string or byte
// input reaches before any other option check. It quotes the name, so that even the empty name shows: as a JSON
// string, or between apostrophes as Python's interpreter does.
export function callErrorProblem(message: unknown, unknown: string[]): string | undefined {
	if (typeof message !== 'string' || !message.trim()) return 'call error has no descriptive message'
	const quotes = (name: string) => message.includes(JSON.stringify(name)) || message.includes(`'${name}'`)
	if (unknown.length && !unknown.some(quotes))
		return `call error omits the unknown option ${unknown.map(name => JSON.stringify(name)).join(' or ')}`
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

// §10. These diagnostics name an offending spelling, which their message quotes from the reported line.
const SPELLED = new Set(['INVALID_DATE', 'INVALID_NUMBER', 'INVALID_ESCAPE'])

// A diagnostic message describes its subject: the line, token, decoded key, the offending spelling of a date, number
// or escape, and any quantities the case names. The document gives the reported line.
export function messageProblem(d: Partial<Diagnostic>, message: unknown, messageIncludes: string[] = [],
	document?: string | null): string | undefined {
	if (typeof message !== 'string' || !message.trim()) return 'diagnostic has no descriptive message'
	if (d.line && !new RegExp(`at line ${d.line}(?![0-9])`).test(message)) return `diagnostic message omits line ${d.line}`
	// A diagnostic may quote controls, separators or backslashes.
	const quoted = (message.match(/"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/g) ?? [])
		.map(subject => JSON.parse(subject) as string)
	for (const part of [d.token, d.key, ...messageIncludes]) {
		if (part && !message.includes(part) && !quoted.some(subject => subject.includes(part)))
			return `diagnostic message omits ${JSON.stringify(part)}`
	}
	if (d.code && SPELLED.has(d.code) && d.line && typeof document === 'string') {
		const line = document.split(/\r\n|\r|\n/)[d.line - 1] ?? ''
		if (!quoted.some(subject => subject !== '' && line.includes(subject))) return `diagnostic message quotes no spelling from line ${d.line}`
	}
}

function runCall(c: Case, binding: Binding, strict: boolean | undefined, expected: Outcome): string | undefined {
	let getterRead = false
	const options = c.jsOptions !== undefined
		? exampleOptions(c.jsOptions, () => { getterRead = true })
		: materializeMapping(c.options ?? {})
	const warnings: Partial<Diagnostic>[] = []
	let invalidMessage: string | undefined
	function checkedDiagnostic(value: unknown) {
		const d = diagnostic(value)
		const message = value && typeof value === 'object' && Reflect.get(value, 'message')
		invalidMessage = messageProblem(d, message, c.messageIncludes, c.input) ?? invalidMessage
		return d
	}
	const onWarning = (w: Diagnostic) => { warnings.push(checkedDiagnostic(w)) }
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
		const actual = expected.callError ? diagnostic(failure) : checkedDiagnostic(failure)
		const matches = expected.callError
			? binding.isCallError(failure) && Object.keys(actual).length === 0
			: isDeepStrictEqual(actual, expected.error)
		if (failure instanceof Error && matches) return invalidMessage
			?? (expected.callError ? callErrorProblem(failure.message, c.input === null ? [] : unknownOptions(c.api ?? 'parse', c.options)) : undefined)
		return `threw ${JSON.stringify(actual)}; expected ${expected.error ? JSON.stringify(expected.error) : expected.callError ? 'call error' : 'a mapping'}`
	}
	if (invalidMessage) return invalidMessage
	if (!expected.result) return `returned a value; expected ${JSON.stringify(expected.error ?? 'call error')}`
	if (!hasOnlySafeOwnDataProperties(result)) return 'result has unsafe mapping properties'
	if (!isDeepStrictEqual(result, materializeMapping(expected.result as Record<string, CorpusValue>), { skipPrototype: true })) return 'returned a different value'
	binding.checkKinds?.(c, args, expected.result as Record<string, CorpusValue>, result)
}

// Each case runs with explicit strictness and as called. Undefined strictness passes the options as supplied.
export function modes(c: Case): [boolean | undefined, Outcome][] {
	if ('both' in c.expect) return [[true, c.expect.both], [false, c.expect.both], [undefined, c.expect.both]]
	if ('strict' in c.expect) {
		const defaultMode = c.options?.strict === false ? c.expect.nonStrict : c.expect.strict
		return [[true, c.expect.strict], [false, c.expect.nonStrict], [undefined, c.expect.asCalled ?? defaultMode]]
	}
	return [[undefined, c.expect.asCalled]]
}

export const modeName = (strict: boolean | undefined): string => strict === undefined ? 'as called' : strict ? 'strict' : 'non-strict'

export function runModes(c: Case, binding: Binding): string[] {
	const failures: string[] = []
	for (const [strict, expected] of modes(c)) {
		const reason = runCall(c, binding, strict, expected)
		if (reason) failures.push(`${c.id} (${modeName(strict)}): ${reason}`)
	}
	return failures
}
