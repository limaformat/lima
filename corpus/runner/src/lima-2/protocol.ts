/**
 * The probe protocol: the runner executes each case through a small program of any implementation, speaking JSON
 * lines over standard input and output. [Protocol](../../../lima-2/protocol.md)
 */
import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import type { CorpusValue } from '../corpus-values.ts'
import { messageProblem, modeName, modes } from './execute.ts'
import type { Diagnostic, Outcome } from './spec.ts'
import type { Case } from './suite.ts'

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

export type WireDiagnostic = Partial<Diagnostic> & { message: string }

export type Response = { id: string } & (
	| { result: Record<string, unknown>; warnings: WireDiagnostic[] }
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

const DECLARED: Record<Entry, readonly string[]> = {
	parse: ['strict', 'onWarning', 'mode', 'partials'],
	parseReferences: ['strict', 'onWarning', 'mode', 'partials'],
	parseCore: ['strict', 'onWarning'],
}

const isMapping = (value: unknown): value is Record<string, CorpusValue> =>
	value !== null && typeof value === 'object' && !Array.isArray(value)

/** The features a call needs beyond well-formed strings, Lima values in typed JSON and well-typed declared options. */
export function requirements(request: Request): string[] {
	const needs = new Set<string>()
	if (request.bytes !== undefined) needs.add('bytes')
	if (request.text === null) needs.add('null-text')
	if (typeof request.text === 'string' && !request.text.isWellFormed()) needs.add('lone-surrogate')
	if (request.entry === 'parseReferences') needs.add('parseReferences')
	if (request.hostOptions !== undefined) needs.add(`host:${request.hostOptions}`)
	if (request.inheritedMode !== undefined) needs.add('inherited-option')
	for (const [name, value] of Object.entries(request.options ?? {})) {
		if (!DECLARED[request.entry].includes(name)) needs.add('unknown-option')
		else if (value === null) needs.add(`null:${name}`)
		else if (name === 'onWarning' || name === 'strict' && typeof value !== 'boolean' || name === 'mode' && typeof value !== 'string'
			|| name === 'partials' && !(isMapping(value) && !Object.hasOwn(value, '$type'))) needs.add(`mistyped:${name}`)
		else if (name === 'mode' && value !== 'core' && value !== 'references') needs.add('invalid-mode')
	}
	function visit(value: CorpusValue) {
		if (typeof value === 'string' && !value.isWellFormed()) needs.add('lone-surrogate')
		if (Array.isArray(value)) value.forEach(visit)
		else if (isMapping(value)) {
			const marker = value.$type
			if (marker === 'host-number' || marker === 'host-date') needs.add(`${marker}:${value.value}`)
			else if (marker === 'mapping') visit(value.value)
			else if (typeof marker !== 'string') for (const [key, member] of Object.entries(value)) {
				if (!key.isWellFormed()) needs.add('lone-surrogate')
				visit(member)
			}
		}
	}
	if (isMapping(request.options?.partials)) visit(request.options.partials)
	return [...needs]
}

// Ill-formed text travels as UTF-16 code units, which every JSON decoder reads intact. A mapping with an ill-formed
// key becomes a list of entries.
const wireString = (text: string): unknown => text.isWellFormed() ? text : {
	$type: 'code-units', value: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join(''),
}

function wireValue(value: CorpusValue): unknown {
	if (typeof value === 'string') return wireString(value)
	if (Array.isArray(value)) return value.map(wireValue)
	if (!isMapping(value) || typeof value.$type === 'string' && value.$type !== 'mapping') return value
	const members = value.$type === 'mapping' ? value.value as Record<string, CorpusValue> : value
	const entries = Object.entries(members)
	if (entries.some(([key]) => !key.isWellFormed()))
		return { $type: 'entries', value: entries.map(([key, member]) => [wireString(key), wireValue(member)]) }
	const wire = Object.fromEntries(entries.map(([key, member]) => [key, wireValue(member)]))
	return value.$type === 'mapping' ? { $type: 'mapping', value: wire } : wire
}

export function wireRequest(request: Request): unknown {
	const { text, options, ...rest } = request
	return {
		...rest,
		...(text === undefined ? {} : { text: text === null ? null : wireString(text) }),
		...(options === undefined ? {} : { options: Object.fromEntries(Object.entries(options).map(([k, v]) => [k, wireValue(v)])) }),
	}
}

function codeUnits(units: string): string {
	let text = ''
	for (let i = 0; i < units.length; i += 4) text += String.fromCharCode(parseInt(units.slice(i, i + 4), 16))
	return text
}

/** Decode a request written by wireRequest, for the TypeScript probe. */
export function fromWire(value: unknown): CorpusValue {
	if (value === null || typeof value !== 'object') return value as CorpusValue
	if (Array.isArray(value)) return value.map(fromWire)
	const marker = value as { $type?: unknown; value?: unknown }
	if (marker.$type === 'code-units') return codeUnits(marker.value as string)
	if (marker.$type === 'entries') return {
		$type: 'mapping', value: Object.fromEntries((marker.value as [unknown, unknown][]).map(([k, v]) => [fromWire(k), fromWire(v)])),
	}
	if (marker.$type === 'mapping') return { $type: 'mapping', value: fromWire(marker.value) as Record<string, CorpusValue> }
	if (typeof marker.$type === 'string') return value as CorpusValue
	return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromWire(v)]))
}

const instantSpelling = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/

// An instant is its exact whole-second UTC spelling, which the date it names must reproduce.
function instant(spelling: unknown): string {
	const time = typeof spelling === 'string' && instantSpelling.test(spelling) ? Date.parse(spelling) : NaN
	if (Number.isNaN(time) || new Date(time).toISOString() !== (spelling as string).replace('Z', '.000Z'))
		throw new Error(`malformed instant ${JSON.stringify(spelling)}`)
	return spelling as string
}

/** A mapping in canonical form: its members sorted, since their order has no meaning. */
export function canonicalMapping(value: unknown): unknown {
	if (!isMapping(value)) throw new Error(`expected a mapping, found ${JSON.stringify(value)}`)
	return ['mapping', Object.keys(value).sort().map(key => [key, canonical(value[key])])]
}

// A value in canonical form: mappings apart from sequences, numbers with their kind, instants by their spelling.
function canonical(value: unknown): unknown {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
	if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) throw new Error(`integer outside the safe range: ${value}`)
		return ['int', value]
	}
	if (Array.isArray(value)) return ['array', value.map(canonical)]
	if (!isMapping(value)) throw new Error(`unexpected ${typeof value}`)
	if (!Object.hasOwn(value, '$type')) return canonicalMapping(value)
	if (Object.keys(value).length !== 2 || !Object.hasOwn(value, 'value')) throw new Error(`malformed marker ${JSON.stringify(value)}`)
	switch (value.$type) {
		case 'int':
			if (!Number.isSafeInteger(value.value)) throw new Error(`malformed integer ${JSON.stringify(value)}`)
			return ['int', value.value]
		case 'float':
			if (typeof value.value !== 'number' || !Number.isFinite(value.value)) throw new Error(`malformed float ${JSON.stringify(value)}`)
			return ['float', value.value]
		case 'instant':
			return ['instant', instant(value.value)]
		case 'mapping':
			return canonicalMapping(value.value)
		default:
			throw new Error(`unknown marker ${JSON.stringify(value)}`)
	}
}

const FIELDS = ['code', 'line', 'column', 'token', 'key', 'partial', 'path'] as const

export function fields(d: WireDiagnostic): Partial<Diagnostic> {
	return Object.fromEntries(FIELDS.filter(key => d[key] !== undefined).map(key => [key, d[key]]))
}

const isDiagnostic = (d: unknown): d is WireDiagnostic => isMapping(d)
	&& Object.keys(d).every(key => key === 'message' || (FIELDS as readonly string[]).includes(key))
	&& typeof d.code === 'string' && typeof d.message === 'string'
	&& ['line', 'column'].every(key => d[key] === undefined || Number.isSafeInteger(d[key]))
	&& ['token', 'key', 'partial', 'path'].every(key => d[key] === undefined || typeof d[key] === 'string')

/** Check that a response has the request's id and exactly one well-formed variant. */
export function validResponse(value: unknown, request: Request): Response {
	if (!isMapping(value)) throw new Error(`response is not an object: ${JSON.stringify(value)}`)
	if (value.id !== request.id) throw new Error(`response ${JSON.stringify(value.id)} for request ${JSON.stringify(request.id)}`)
	const keys = Object.keys(value).filter(key => key !== 'id').sort().join(' ')
	const r = value as Record<string, unknown>
	const warnings = Array.isArray(r.warnings) && r.warnings.every(isDiagnostic)
	const valid = keys === 'result warnings' ? isMapping(r.result) && warnings
		: keys === 'error warnings' ? isDiagnostic(r.error) && warnings
		: keys === 'callError warnings' ? typeof r.callError === 'string' && warnings
		: keys === 'exception' && typeof r.exception === 'string'
	if (!valid) throw new Error(`malformed response for ${JSON.stringify(request.id)}: ${JSON.stringify(value)}`)
	return value as Response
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
	if ('callError' in response) return expected.callError ? undefined : `call error ${JSON.stringify(response.callError)}; expected ${JSON.stringify(expected.error ?? 'a mapping')}`
	if ('error' in response) {
		const actual = fields(response.error)
		return isDeepStrictEqual(actual, expected.error) ? undefined
			: `threw ${JSON.stringify(actual)}; expected ${expected.error ? JSON.stringify(expected.error) : expected.callError ? 'call error' : 'a mapping'}`
	}
	if (!expected.result) return `returned a value; expected ${JSON.stringify(expected.error ?? 'call error')}`
	let actual: unknown
	try {
		actual = canonicalMapping(response.result)
	} catch (error) {
		return `malformed result: ${(error as Error).message}`
	}
	if (!isDeepStrictEqual(actual, canonicalMapping(expected.result))) return `returned ${JSON.stringify(response.result)}`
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
	const capabilities = isMapping(response) && response.id === 'capabilities' ? response.capabilities : undefined
	if (!isMapping(capabilities) || !Object.values(capabilities).every(value => value === true || typeof value === 'string' && value.trim()))
		throw new Error(`malformed capabilities: ${JSON.stringify(response)}`)
	return capabilities as Capabilities
}

/** Run requests through a probe in one batch. Responses come back in request order. */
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
