/**
 * The probe protocol: the runner executes each case through a small program of any implementation, speaking JSON
 * lines over standard input and output. [Protocol](../../../lima-2/protocol.md)
 */
import { isUtf8 } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import type { CorpusValue } from '../corpus-values.ts'
import { callErrorProblem, declaredOptions, messageProblem, modeName, modes, unknownOptions } from './execute.ts'
import type { Diagnostic, Outcome } from './spec.ts'
import type { Case } from './suite.ts'
import { canonical, intTag, readTagged, stringOf, tagMapping, WIRE_DEPTH, wireDepth, wellFormed, wireString, type Tagged } from './wire.ts'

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

/** A diagnostic as a probe reports it: its message and the §10 fields that apply. */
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

// The request as written. Its values must read back under the wire grammar, so the case data and the encoder agree,
// and it stays within the wire's nesting bound.
export function wireRequest(request: Request): WireRequest {
	const { text, options: _, inheritedMode, ...rest } = request
	const options = effectiveOptions(request)
	const wire: WireRequest = {
		...rest,
		...(text === undefined ? {} : { text: text === null ? { type: 'null' } : wireString(text) }),
		...(options === undefined ? {} : { options: readTagged(tagMapping(options, 'float'), `${request.id}: options`, true) }),
		...(inheritedMode === undefined ? {} : { inheritedMode: wireString(inheritedMode) }),
	}
	if (wireDepth(wire) > WIRE_DEPTH) throw new Error(`${request.id}: the request nests deeper than ${WIRE_DEPTH} arrays and `
		+ 'objects. Supply deeper input through a named host fixture')
	return wire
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
		if (!declaredOptions[wire.entry].includes(name)) needs.add('unknown-option').add(`unknown-option:${name}`)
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

const TEXT_FIELDS = ['code', 'message', 'token', 'key', 'partial', 'path']

/**
 * A diagnostic on the wire: its message and fields of text as tagged strings, its line and column as tagged integers.
 * A field of another native type is a fault of the binding, so the probe fails rather than convert it.
 */
export const tagDiagnostic = (d: WireDiagnostic): Record<string, Tagged> => Object.fromEntries(['message', ...FIELDS]
	.filter(name => d[name as keyof WireDiagnostic] !== undefined).map(name => {
		const value: unknown = d[name as keyof WireDiagnostic]
		const position = name === 'line' || name === 'column'
		if (position ? !Number.isSafeInteger(value) : typeof value !== 'string')
			throw new Error(`diagnostic ${name} is not ${position ? 'an integer' : 'text'}: ${String(value)}`)
		return [name, position ? intTag(value as number) : wireString(value as string)]
	}))

function readDiagnostic(value: unknown, where: string): WireDiagnostic {
	if (!isRecord(value)) throw new Error(`${where}: expected a diagnostic: ${JSON.stringify(value)}`)
	const d: Record<string, string | number> = {}
	for (const [name, member] of Object.entries(value)) {
		const tagged = readTagged(member, `${where}.${name}`)
		if (TEXT_FIELDS.includes(name) && (tagged.type === 'string' || tagged.type === 'code-units')) d[name] = stringOf(tagged)
		else if ((name === 'line' || name === 'column') && tagged.type === 'int' && Number(tagged.value) > 0) d[name] = Number(tagged.value)
		else throw new Error(`${where}: unexpected ${name} ${JSON.stringify(member)}`)
	}
	if (typeof d.code !== 'string' || !/^[A-Z][A-Z_]*$/.test(d.code) || d.message === undefined)
		throw new Error(`${where}: a diagnostic has a code and a message: ${JSON.stringify(value)}`)
	return d as WireDiagnostic
}

/**
 * Check that a response has the request's id and exactly one well-formed variant, within the wire's nesting bound:
 * a result is a tagged mapping, a call error a tagged string and each diagnostic tagged member by member.
 */
export function validResponse(value: unknown, request: Request): Response {
	if (!isRecord(value)) throw new Error(`response is not an object: ${JSON.stringify(value)}`)
	if (value.id !== request.id) throw new Error(`response ${JSON.stringify(value.id)} for request ${JSON.stringify(request.id)}`)
	const id = request.id
	const where = `response for ${JSON.stringify(id)}`
	const malformed = () => new Error(`malformed ${where}: ${JSON.stringify(value)}`)
	if (wireDepth(value) > WIRE_DEPTH) throw new Error(`${where} nests deeper than ${WIRE_DEPTH} arrays and objects`)
	const variant = Object.keys(value).filter(key => key !== 'id').sort().join(' ')
	if (variant === 'exception') {
		if (typeof value.exception !== 'string') throw malformed()
		return { id, exception: value.exception }
	}
	if (!Array.isArray(value.warnings)) throw malformed()
	const warnings = value.warnings.map((warning, i) => readDiagnostic(warning, `${where}, warning ${i}`))
	switch (variant) {
		case 'result warnings': {
			const result = readTagged(value.result, `result for ${JSON.stringify(id)}`)
			if (result.type !== 'mapping') throw new Error(`result for ${JSON.stringify(id)} is not a mapping: ${JSON.stringify(value.result)}`)
			return { id, result, warnings }
		}
		case 'error warnings':
			return { id, error: readDiagnostic(value.error, `${where}, error`), warnings }
		case 'callError warnings': {
			const message = readTagged(value.callError, `${where}, call error`)
			if (message.type !== 'string' && message.type !== 'code-units') throw malformed()
			return { id, callError: stringOf(message), warnings }
		}
		default:
			throw malformed()
	}
}

// The document of a request as text: its string, or its bytes when they are well-formed UTF-8.
function requestDocument(request: Request): string | null | undefined {
	if (request.bytes === undefined) return request.text
	const bytes = Buffer.from(request.bytes, 'hex')
	return isUtf8(bytes) ? bytes.toString('utf8') : undefined
}

/**
 * The checks every response passes before it is compared, in the corpus run and in the differential: each message
 * describes its subject, a call error names an unknown option of the call, and text that is not well-formed comes
 * back only from a call that supplied some. Returns a failure, or undefined.
 */
export function responseProblem(response: Response, request: Request, messageIncludes?: string[]): string | undefined {
	if ('exception' in response) return `exception: ${response.exception}`
	const diagnostics = 'error' in response ? [...response.warnings, response.error] : response.warnings
	for (const d of diagnostics) {
		const problem = messageProblem(fields(d), d.message, messageIncludes, requestDocument(request))
		if (problem) return problem
	}
	if ('callError' in response) {
		const problem = callErrorProblem(response.callError, request.text === null ? [] : unknownOptions(request.entry, effectiveOptions(request)))
		if (problem) return problem
	}
	const illFormed = diagnostics.some(d => Object.values(d).some(value => typeof value === 'string' && !value.isWellFormed()))
		|| 'callError' in response && !response.callError.isWellFormed() || 'result' in response && !wellFormed(response.result)
	if (illFormed && !requirements(request).includes('lone-surrogate')) return 'text that is not well-formed, from a call that supplied none'
}

/** Compare one response with the case outcome. Returns a failure, or undefined. */
export function checkResponse(c: Case, call: Call, response: Response): string | undefined {
	const { request, expected } = call
	const problem = responseProblem(response, request, c.messageIncludes)
	if (problem || 'exception' in response) return problem
	const expectedWarnings = request.strict === undefined ? [] : expected.warnings ?? []
	const warnings = response.warnings.map(fields)
	if (!isDeepStrictEqual(warnings, expectedWarnings)) return `warnings ${JSON.stringify(warnings)}, expected ${JSON.stringify(expectedWarnings)}`
	if ('callError' in response)
		return expected.callError ? undefined : `call error ${JSON.stringify(response.callError)}; expected ${JSON.stringify(expected.error ?? 'a mapping')}`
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

/**
 * One line of probe output as JSON. JSON.parse keeps the last of two members with one name, so a second id or variant
 * would escape every check: a scan of the parsed line refuses a name repeated within one object.
 */
export function readOutputLine(line: string): unknown {
	const value: unknown = JSON.parse(line)
	const objects: (Set<string> | null)[] = [] // The names of each open object; null for an open array.
	const colon = /[ \t\n\r]*:/y
	for (let i = 0; i < line.length; i++) {
		const char = line[i]
		if (char === '{') objects.push(new Set())
		else if (char === '[') objects.push(null)
		else if (char === '}' || char === ']') objects.pop()
		else if (char === '"') {
			const start = i
			while (line[++i] !== '"') if (line[i] === '\\') i++
			const names = objects.at(-1)
			colon.lastIndex = i + 1
			// In an object, a string followed by a colon is a member name.
			if (!names || !colon.test(line)) continue
			const name = JSON.parse(line.slice(start, i + 1)) as string
			if (names.has(name)) throw new Error(`probe output repeats the member name ${JSON.stringify(name)}: ${line}`)
			names.add(name)
		}
	}
	return value
}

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
	return output.map(readOutputLine)
}

/** Ask a probe which features its binding can express. */
export function probeCapabilities(command: readonly string[]): Capabilities {
	const [response] = spawnProbe(command, [{ id: 'capabilities', capabilities: true }])
	const exact = isRecord(response) && response.id === 'capabilities' && Object.keys(response).length === 2
	const capabilities = exact ? response.capabilities : undefined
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
		// unknown-option:<name> only refines unknown-option: a probe declares it to decline that one name.
		const declared = (feature: string) => Object.hasOwn(capabilities, feature)
		const undeclared = needs.filter(feature => !declared(feature) && !feature.startsWith('unknown-option:'))
		if (undeclared.length) throw new Error(`the probe declares nothing about ${undeclared.join(', ')} (${call.request.id})`)
		const missing = needs.find(feature => declared(feature) && capabilities[feature] !== true)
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
