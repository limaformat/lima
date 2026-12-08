/**
 * The probe protocol: the runner executes each case through a small program of any implementation, speaking JSON
 * lines over standard input and output. [Protocol](../../../lima-2/protocol.md)
 */
import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import type { CorpusValue } from '../corpus-values.ts'
import { callErrorProblem, declaredOptions, messageProblem, modeName, modes, unknownOptions } from './execute.ts'
import type { Diagnostic, Outcome } from './spec.ts'
import type { Case } from './suite.ts'
import { canonical, readTagged, stringOf, tagMapping, wireString, type Tagged } from './wire.ts'

export type Entry = 'parse' | 'parseCore' | 'parseReferences'

/** A call in the corpus's terms. Strings are host strings and may be ill-formed. */
export interface Request {
	/** Unique within a run. The response repeats it. */
	id: string
	entry: Entry
	/** The document as a host string. Null exercises a host call error. */
	text?: string | null
	/** Instead of text: the document as hexadecimal bytes, possibly ill-formed UTF-8. */
	bytes?: string
	/** The options in the corpus's typed JSON. Absent: call without an options argument. */
	options?: Record<string, CorpusValue>
	/** Instead of options: a named host fixture or printed JavaScript expression from the corpus README. */
	hostOptions?: string
	/** A property the options object inherits during the call. */
	inheritedMode?: string
	/** Set strictness explicitly and collect warnings with a callback. Absent: call as supplied, without a callback. */
	strict?: boolean
}

/** A request as written: its values tagged, and its options those the call keeps. */
export interface WireRequest extends Omit<Request, 'text' | 'options' | 'inheritedMode'> {
	text?: Tagged
	options?: Tagged
	inheritedMode?: Tagged
}

export type WireDiagnostic = Partial<Diagnostic> & { message: string }

export type Response = { id: string } & (
	| { result: Tagged; warnings: WireDiagnostic[] }
	| { error: WireDiagnostic; warnings: WireDiagnostic[] }
	| { callError: string; warnings: WireDiagnostic[] }
	| { exception: string }
)

/** Each feature a call can need maps to true, or to the reason the binding cannot express it. */
export type Capabilities = Record<string, true | string>

export interface Call { request: Request; expected: Outcome }

const utf8 = new TextEncoder()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

// Every mode is a call. A byte-capable binding also reads each well-formed document as UTF-8 bytes, and each
// malformed byte fixture as given.
export function caseCalls(c: Case): Call[] {
	const documents: Pick<Request, 'text' | 'bytes'>[] = [{ text: c.input }]
	if (c.rawBytes !== undefined) documents.push({ bytes: c.rawBytes })
	else if (typeof c.input === 'string' && c.input.isWellFormed()) documents.push({ bytes: hex(utf8.encode(c.input)) })
	return modes(c).flatMap(([strict, expected]) => documents.map(document => ({
		expected,
		request: {
			id: `${c.id} (${modeName(strict)}${'bytes' in document ? ', bytes' : ''})`, entry: c.api ?? 'parse', ...document,
			options: c.options, hostOptions: c.jsOptions, inheritedMode: c.inheritedMode, strict,
		},
	})))
}

// The options of the effective call: an explicit strictness and its warning callback replace the supplied ones.
function effectiveOptions(request: Request): Record<string, CorpusValue> | undefined {
	if (request.options === undefined || request.strict === undefined) return request.options
	const { strict: _, onWarning: __, ...kept } = request.options
	return kept
}

export function wireRequest(request: Request): WireRequest {
	const { text, options: _, inheritedMode, ...rest } = request
	const options = effectiveOptions(request)
	return {
		...rest,
		...(text === undefined ? {} : { text: text === null ? { type: 'null' } : wireString(text) }),
		...(options === undefined ? {} : { options: tagMapping(options, 'float') }),
		...(inheritedMode === undefined ? {} : { inheritedMode: wireString(inheritedMode) }),
	}
}

/** The features a call needs beyond well-formed strings, Lima values and well-typed declared options. */
export function requirements(request: Request): string[] {
	const wire = wireRequest(request)
	const needs = new Set<string>()
	if (wire.bytes !== undefined) needs.add('bytes')
	if (wire.text?.type === 'null') needs.add('null-text')
	if (wire.entry === 'parseReferences') needs.add('parseReferences')
	if (wire.hostOptions !== undefined) needs.add(`host:${wire.hostOptions}`)
	if (wire.inheritedMode !== undefined) needs.add('inherited-option')
	if (wire.options?.type === 'mapping') for (const [key, value] of wire.options.value) {
		const name = stringOf(key)
		const text = value.type === 'string' || value.type === 'code-units'
		if (!declaredOptions[wire.entry].includes(name)) needs.add('unknown-option')
		else if (value.type === 'null') needs.add(`null:${name}`)
		else if (name === 'onWarning' || name === 'strict' && value.type !== 'bool' || name === 'mode' && !text
			|| name === 'partials' && value.type !== 'mapping') needs.add(`mistyped:${name}`)
		else if (name === 'mode' && !(value.type === 'string' && (value.value === 'core' || value.value === 'references')))
			needs.add('invalid-mode')
	}
	function visit(value: Tagged) {
		if (value.type === 'code-units') needs.add('lone-surrogate')
		else if (value.type === 'host-number' || value.type === 'host-date') needs.add(`${value.type}:${value.value}`)
		else if (value.type === 'sequence') value.value.forEach(visit)
		else if (value.type === 'mapping') for (const [key, member] of value.value) {
			visit(key)
			visit(member)
		}
	}
	for (const value of [wire.text, wire.options, wire.inheritedMode]) if (value) visit(value)
	return [...needs]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === 'object' && !Array.isArray(value)

const FIELDS = ['code', 'line', 'column', 'token', 'key', 'partial', 'path'] as const

export function fields(d: WireDiagnostic): Partial<Diagnostic> {
	return Object.fromEntries(FIELDS.filter(key => d[key] !== undefined).map(key => [key, d[key]]))
}

const position = (value: unknown) => value === undefined || Number.isSafeInteger(value) && (value as number) > 0

const isDiagnostic = (d: unknown): d is WireDiagnostic => isRecord(d)
	&& Object.keys(d).every(key => key === 'message' || (FIELDS as readonly string[]).includes(key))
	&& typeof d.code === 'string' && d.code !== '' && typeof d.message === 'string' && position(d.line) && position(d.column)
	&& ['token', 'key', 'partial', 'path'].every(key => d[key] === undefined || typeof d[key] === 'string')

/** Check that a response has the request's id and exactly one well-formed variant, with a tagged mapping as a result. */
export function validResponse(value: unknown, request: Request): Response {
	if (!isRecord(value)) throw new Error(`response is not an object: ${JSON.stringify(value)}`)
	if (value.id !== request.id) throw new Error(`response ${JSON.stringify(value.id)} for request ${JSON.stringify(request.id)}`)
	const id = request.id
	const malformed = () => new Error(`malformed response for ${JSON.stringify(id)}: ${JSON.stringify(value)}`)
	const variant = Object.keys(value).filter(key => key !== 'id').sort().join(' ')
	if (variant === 'exception') {
		if (typeof value.exception !== 'string') throw malformed()
		return { id, exception: value.exception }
	}
	const { warnings } = value
	if (!Array.isArray(warnings) || !warnings.every(isDiagnostic)) throw malformed()
	switch (variant) {
		case 'result warnings': {
			const result = readTagged(value.result, `result for ${JSON.stringify(id)}`)
			if (result.type !== 'mapping') throw new Error(`result for ${JSON.stringify(id)} is not a mapping: ${JSON.stringify(value.result)}`)
			return { id, result, warnings }
		}
		case 'error warnings':
			if (!isDiagnostic(value.error)) throw malformed()
			return { id, error: value.error, warnings }
		case 'callError warnings':
			if (typeof value.callError !== 'string') throw malformed()
			return { id, callError: value.callError, warnings }
		default:
			throw malformed()
	}
}

/** Compare one response with the case outcome. Returns a failure, or undefined. */
export function checkResponse(c: Case, call: Call, response: Response): string | undefined {
	const { request, expected } = call
	if ('exception' in response) return `exception: ${response.exception}`
	const expectedWarnings = request.strict === undefined ? [] : expected.warnings ?? []
	const diagnostics = 'error' in response ? [...response.warnings, response.error] : response.warnings
	for (const d of diagnostics) {
		const problem = messageProblem(fields(d), d.message, c.messageIncludes)
		if (problem) return problem
	}
	const warnings = response.warnings.map(fields)
	if (!isDeepStrictEqual(warnings, expectedWarnings)) return `warnings ${JSON.stringify(warnings)}, expected ${JSON.stringify(expectedWarnings)}`
	if ('callError' in response) {
		if (!expected.callError) return `call error ${JSON.stringify(response.callError)}; expected ${JSON.stringify(expected.error ?? 'a mapping')}`
		return callErrorProblem(response.callError, request.text === null ? [] : unknownOptions(request.entry, effectiveOptions(request)))
	}
	if ('error' in response) {
		const actual = fields(response.error)
		return isDeepStrictEqual(actual, expected.error) ? undefined
			: `threw ${JSON.stringify(actual)}; expected ${expected.error ? JSON.stringify(expected.error) : expected.callError ? 'call error' : 'a mapping'}`
	}
	if (!expected.result) return `returned a value; expected ${JSON.stringify(expected.error ?? 'call error')}`
	const actual = canonical(response.result)
	const wanted = canonical(tagMapping(expected.result as Record<string, CorpusValue>, 'int'))
	if (!isDeepStrictEqual(actual, wanted)) return `returned ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

function spawnProbe(command: readonly string[], lines: unknown[]): unknown[] {
	const [program, ...args] = command
	const run = spawnSync(program, args, {
		input: lines.map(line => JSON.stringify(line) + '\n').join(''), maxBuffer: 1 << 30, timeout: 1_200_000,
	})
	if (run.error) throw run.error
	const stderr = run.stderr.toString().trim()
	if (run.status !== 0) throw new Error(`probe exited with ${run.status ?? run.signal}: ${stderr}`)
	const output = strictUtf8.decode(run.stdout).split('\n')
	if (output.pop() !== '') throw new Error('probe output must end with a line break')
	if (output.length !== lines.length) throw new Error(`probe answered ${output.length} of ${lines.length} requests: ${stderr}`)
	return output.map(line => JSON.parse(line))
}

/** Ask a probe which features its binding can express. */
export function probeCapabilities(command: readonly string[]): Capabilities {
	const [response] = spawnProbe(command, [{ id: 'capabilities', capabilities: true }])
	const capabilities = isRecord(response) && response.id === 'capabilities' ? response.capabilities : undefined
	if (!isRecord(capabilities) || !Object.values(capabilities).every(value => value === true || typeof value === 'string' && value.trim()))
		throw new Error(`malformed capabilities: ${JSON.stringify(response)}`)
	return capabilities as Capabilities
}

/** Run requests through a probe in one batch. Responses come back in request order, each checked on its own. */
export function runProbe(command: readonly string[], requests: Request[]): Response[] {
	return spawnProbe(command, requests.map(wireRequest)).map((value, i) => validResponse(value, requests[i]))
}

/** Which calls a binding cannot express, by the missing feature and its reason. */
export interface Inexpressible { feature: string; reason: string; ids: string[] }

export function runCorpus(cases: Case[], command: readonly string[]) {
	const capabilities = probeCapabilities(command)
	const calls: { c: Case; call: Call }[] = []
	const inexpressible = new Map<string, Inexpressible>()
	for (const c of cases) for (const call of caseCalls(c)) {
		const needs = requirements(call.request)
		const undeclared = needs.filter(feature => !Object.hasOwn(capabilities, feature))
		if (undeclared.length) throw new Error(`the probe declares nothing about ${undeclared.join(', ')} (${call.request.id})`)
		const missing = needs.find(feature => capabilities[feature] !== true)
		if (missing === undefined) calls.push({ c, call })
		else {
			const entry = inexpressible.get(missing) ?? { feature: missing, reason: capabilities[missing] as string, ids: [] }
			entry.ids.push(call.request.id)
			inexpressible.set(missing, entry)
		}
	}
	const responses = runProbe(command, calls.map(({ call }) => call.request))
	const failures: string[] = []
	calls.forEach(({ c, call }, i) => {
		const outcome = checkResponse(c, call, responses[i])
		if (outcome) failures.push(`${call.request.id}: ${outcome}`)
	})
	return { calls: calls.length, failures, inexpressible: [...inexpressible.values()] }
}
