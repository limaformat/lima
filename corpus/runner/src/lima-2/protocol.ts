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

export interface Request {
	id: string
	entry: Entry
	/** The document as a host string. A JSON string can hold a lone surrogate. Null exercises a host call error. */
	text?: string | null
	/** The document as hexadecimal UTF-8 bytes, possibly ill-formed. */
	bytes?: string
	/** The options in the corpus's typed JSON. Absent: call without an options argument. */
	options?: Record<string, CorpusValue>
	/** A named host fixture from the corpus README, instead of options. */
	hostOptions?: string
	/** A property the options object inherits during the call. */
	inheritedMode?: string
	/** Set strictness explicitly and collect warnings with a callback. Absent: call as supplied, without a callback. */
	strict?: boolean
}

export type WireDiagnostic = Partial<Diagnostic> & { message?: unknown }

export type Response = { id: string } & (
	| { result: Record<string, CorpusValue>; warnings: WireDiagnostic[] }
	| { error: WireDiagnostic; warnings: WireDiagnostic[] }
	| { callError: string; warnings: WireDiagnostic[] }
	| { hostOnly: string }
	| { exception: string }
)

export interface Call { request: Request; expected: Outcome; mode: string }

export function caseCalls(c: Case): Call[] {
	const documents: Pick<Request, 'text' | 'bytes'>[] = [{ text: c.input }]
	if (c.rawBytes !== undefined) documents.push({ bytes: c.rawBytes })
	return modes(c).flatMap(([strict, expected]) => documents.map(document => ({
		expected,
		mode: modeName(strict) + ('bytes' in document ? ', bytes' : ''),
		request: {
			id: c.id, entry: c.api ?? 'parse', ...document, options: c.options, hostOptions: c.jsOptions,
			inheritedMode: c.inheritedMode, strict,
		},
	})))
}

/** A probe may decline a call only when its host cannot express the call's representation. */
export function hostSpecific(request: Request, expected: Outcome): boolean {
	const hostMarker = (value: unknown): boolean => value !== null && typeof value === 'object' && (Array.isArray(value)
		? value.some(hostMarker)
		: ['host-number', 'host-date'].includes((value as { $type?: unknown }).$type as string) || Object.values(value).some(hostMarker))
	return expected.callError === true || request.hostOptions !== undefined || request.inheritedMode !== undefined
		|| request.bytes !== undefined || request.text === null || request.text?.isWellFormed() === false
		|| request.entry === 'parseReferences' || Object.values(request.options ?? {}).some(value => value === null)
		|| hostMarker(request.options?.partials)
}

const instantSpelling = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/

// Numbers carry their kind and instants their time, so equal values compare equal however a reader spells them.
// Mapping members are sorted: their order has no meaning.
export function canonical(value: CorpusValue, response: boolean, root = false): unknown {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
	if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) throw new Error(`integer outside the safe range: ${value}`)
		return ['int', value]
	}
	if (Array.isArray(value)) return value.map(item => canonical(item, response))
	if (typeof value !== 'object') throw new Error(`unexpected ${typeof value}`)
	if (!root && Object.hasOwn(value, '$type')) {
		const marker = value as { $type: unknown; value: unknown }
		if (Object.keys(marker).length !== 2 || !Object.hasOwn(marker, 'value')) throw new Error(`malformed marker ${JSON.stringify(value)}`)
		switch (marker.$type) {
			case 'int':
			case 'float':
				if (typeof marker.value !== 'number' || !Number.isFinite(marker.value)) throw new Error(`malformed number ${JSON.stringify(value)}`)
				return [marker.$type, marker.value]
			case 'instant': {
				const time = typeof marker.value === 'string' ? Date.parse(marker.value) : NaN
				if (Number.isNaN(time) || response && !instantSpelling.test(marker.value as string))
					throw new Error(`malformed instant ${JSON.stringify(value)}`)
				return ['instant', time]
			}
			case 'mapping':
				return canonical(marker.value as CorpusValue, response, true)
			default:
				throw new Error(`unknown marker ${JSON.stringify(value)}`)
		}
	}
	const record = value as Record<string, CorpusValue>
	return Object.keys(record).sort().map(key => [key, canonical(record[key], response)])
}

const FIELDS = ['code', 'line', 'column', 'token', 'key', 'partial', 'path'] as const

function fields(d: WireDiagnostic): Partial<Diagnostic> {
	const present = FIELDS.filter(key => d[key] !== undefined && d[key] !== null)
	return Object.fromEntries(present.map(key => [key, d[key]]))
}

/** Compare one response with the case outcome. Returns a failure, 'host-only' for a permitted decline, or undefined. */
export function checkResponse(c: Case, call: Call, response: Response): string | undefined {
	const { request, expected } = call
	if (response.id !== request.id) return `response for ${JSON.stringify(response.id)}`
	if ('exception' in response) return `exception: ${response.exception}`
	if ('hostOnly' in response) return hostSpecific(request, expected) ? 'host-only' : 'declined a call without a host-specific representation'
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
		actual = canonical(response.result, true, true)
	} catch (error) {
		return `malformed result: ${(error as Error).message}`
	}
	if (!isDeepStrictEqual(actual, canonical(expected.result as CorpusValue, false, true))) return `returned ${JSON.stringify(response.result)}`
}

/** Run requests through a probe in one batch. Responses come back in request order. */
export function runProbe(command: readonly string[], requests: Request[]): Response[] {
	const [program, ...args] = command
	const run = spawnSync(program, args, {
		input: requests.map(request => JSON.stringify(request) + '\n').join(''),
		encoding: 'utf8', maxBuffer: 1 << 30, timeout: 1_200_000,
	})
	if (run.error) throw run.error
	if (run.status !== 0) throw new Error(`probe exited with ${run.status ?? run.signal}: ${run.stderr.trim()}`)
	const lines = run.stdout.split('\n')
	if (lines.pop() !== '') throw new Error('probe output must end with a line break')
	if (lines.length !== requests.length) throw new Error(`probe answered ${lines.length} of ${requests.length} requests: ${run.stderr.trim()}`)
	return lines.map(line => JSON.parse(line) as Response)
}

export function runCorpus(cases: Case[], command: readonly string[]) {
	const calls = cases.flatMap(c => caseCalls(c).map(call => ({ c, call })))
	const responses = runProbe(command, calls.map(({ call }) => call.request))
	const failures: string[] = []
	const hostOnly: string[] = []
	calls.forEach(({ c, call }, i) => {
		const outcome = checkResponse(c, call, responses[i])
		if (outcome === 'host-only') hostOnly.push(`${c.id} (${call.mode}): ${(responses[i] as { hostOnly: string }).hostOnly}`)
		else if (outcome) failures.push(`${c.id} (${call.mode}): ${outcome}`)
	})
	return { calls: calls.length, failures, hostOnly }
}
