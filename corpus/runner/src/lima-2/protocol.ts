/**
 * The probe protocol: the runner executes each case through a small program of any implementation, speaking JSON
 * lines over standard input and output. [Protocol](../../../lima-2/protocol.md)
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Expected, FrontMatterCase, Position } from '../front-matter.ts'
import { declaredOptions, modeName, modes } from './execute.ts'
import { decodeMapping } from './fixture.ts'
import { decodeCase, type Case, type Decoded, type Diagnostic, type Options, type Outcome } from './suite.ts'
import { canonical, intTag, readJson, readTagged, stringOf, WIRE_DEPTH, wireDepth, wellFormed, wireString, type Tagged } from './wire.ts'
import type { WriterIssue, WriterRequest } from './writer-fixture.ts'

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
	/** The options as a fixture writes them. Absent: call without an options argument. */
	options?: Options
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

/** A diagnostic as a probe reports it: the §10 fields that apply, compared, and the binding's message, shown only. */
export type WireDiagnostic = Partial<Diagnostic> & { message: string }

export type Response = { id: string } & (
	| { result: Tagged; warnings: WireDiagnostic[] }
	| { error: WireDiagnostic; warnings: WireDiagnostic[] }
	| { callError: string; warnings: WireDiagnostic[] }
	| { exception: string }
)

/** A call of the split of the front matter fences companion: the whole Markdown file as a host string. */
export interface SplitRequest { id: string; entry: 'splitFrontMatter'; text: string }

/** A split as a probe reports it, in the terms of a case of the fences suite: positions, and a finding's id as given. */
export type Split = Exclude<Expected, { kind: 'malformed' }> | { kind: 'malformed'; finding: Position & { id: string } }

export type SplitResponse = { id: string } & ({ split: Split } | { exception: string })

export type WriterResponse = { id: string } & (
	{ text: string } | { callError: string } | { hostException: true } |
	{ writeError: WriterIssue & { message: string } } | { exception: string }
)

/** Each feature a call can need maps to true, or to the reason the binding cannot express it. */
export type Capabilities = Record<string, true | string>

export interface Call { request: Request; expected: Outcome }

const utf8 = new TextEncoder()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

// Every mode is a call. A byte-capable binding also reads each well-formed document as UTF-8 bytes, and each
// malformed byte fixture as given. The case is decoded first, so each call carries a decoded outcome.
export const caseCalls = (written: Case): Call[] => decodedCalls(decodeCase(written))

function decodedCalls(c: Decoded): Call[] {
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

// The request as written on the wire: its options decoded by fixture.ts, whether a case or a direct request holds
// them, and within the wire's nesting bound. Every option is decoded as supplied; only then do an explicit strictness
// and its warning callback replace the supplied ones. A failure names the request, which carries its case's id, and
// the field.
export function wireRequest(request: Request): WireRequest {
	const { text, options: supplied, inheritedMode, ...rest } = request
	const decoded = supplied === undefined ? undefined : decodeMapping(supplied, `${request.id}: options`, true)
	const options = decoded?.type === 'mapping' && request.strict !== undefined
		? { ...decoded, value: decoded.value.filter(([key]) => !['strict', 'onWarning'].includes(stringOf(key))) }
		: decoded
	const wire: WireRequest = {
		...rest,
		...(text === undefined ? {} : { text: text === null ? { type: 'null' } : wireString(text) }),
		...(options === undefined ? {} : { options }),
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
	// The declared options that have a value of their type.
	const typed = new Map<string, Tagged>()
	if (wire.options?.type === 'mapping') for (const [key, value] of wire.options.value) {
		const name = stringOf(key)
		const text = value.type === 'string' || value.type === 'code-units'
		if (!declaredOptions[wire.entry].includes(name)) needs.add('unknown-option').add(`unknown-option:${name}`)
		else if (value.type === 'null') needs.add(`null:${name}`)
		else if (name === 'onWarning' || name === 'strict' && value.type !== 'bool' || name === 'mode' && !text
			|| name === 'partials' && value.type !== 'mapping') needs.add(`mistyped:${name}`)
		else if (name === 'mode' && !(value.type === 'string' && (value.value === 'core' || value.value === 'references')))
			needs.add('invalid-mode')
		else typed.set(name, value)
	}
	const mode = typed.get('mode')
	if (mode?.type === 'string' && mode.value === 'core' && typed.has('partials')) needs.add('core-partials')
	valueRequirements([wire.text, wire.options, wire.inheritedMode]).forEach(need => needs.add(need))
	return [...needs]
}

export function valueRequirements(values: (Tagged | undefined)[]): string[] {
	const needs = new Set<string>()
	function visit(value: Tagged) {
		if (value.type === 'code-units') needs.add('lone-surrogate')
		else if (value.type === 'host-number' || value.type === 'host-date') needs.add(`${value.type}:${value.value}`)
		else if (value.type === 'sequence') value.value.forEach(visit)
		else if (value.type === 'mapping') for (const [key, member] of value.value) {
			visit(key)
			visit(member)
		}
	}
	for (const value of values) if (value) visit(value)
	return [...needs]
}

/** The features a split needs: its entry point, and text that is not well-formed where the file holds some. */
export const splitRequirements = (request: SplitRequest): string[] =>
	request.text.isWellFormed() ? ['splitFrontMatter'] : ['splitFrontMatter', 'lone-surrogate']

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

// A split has the members of its kind and no others. Each is a tagged value: a kind, a text and a finding's id
// strings, a line and a column integers from one.
const SPLIT_MEMBERS: Record<string, string> = {
	none: 'body kind', present: 'body bodyStart document documentEnd documentStart kind', malformed: 'finding kind',
}

function readSplit(value: unknown, where: string): Split {
	const members = (object: unknown, names: string, what: string): Record<string, unknown> => {
		if (!isRecord(object) || Object.keys(object).sort().join(' ') !== names)
			throw new Error(`${where}: ${what} has exactly ${names.replaceAll(' ', ', ')}: ${JSON.stringify(object)}`)
		return object
	}
	const text = (member: unknown, name: string): string => {
		const tagged = readTagged(member, `${where}.${name}`)
		if (tagged.type !== 'string' && tagged.type !== 'code-units') throw new Error(`${where}.${name} is not a string: ${JSON.stringify(member)}`)
		return stringOf(tagged)
	}
	const position = (object: Record<string, unknown>, name: string): Position => {
		const [line, column] = ['line', 'column'].map(axis => {
			const tagged = readTagged(object[axis], `${where}.${name}.${axis}`)
			if (tagged.type !== 'int' || Number(tagged.value) < 1) throw new Error(`${where}.${name}.${axis} is not an integer from 1: ${JSON.stringify(object[axis])}`)
			return Number(tagged.value)
		})
		return { line, column }
	}
	const at = (object: Record<string, unknown>, name: string) => position(members(object[name], 'column line', `${name} of a split`), name)
	if (!isRecord(value)) throw new Error(`${where}: expected a split: ${JSON.stringify(value)}`)
	const kind = text(value.kind, 'kind')
	if (!Object.hasOwn(SPLIT_MEMBERS, kind)) throw new Error(`${where}: unknown kind ${JSON.stringify(kind)}`)
	const split = members(value, SPLIT_MEMBERS[kind], `a ${kind} split`)
	switch (kind) {
		case 'none':
			return { kind, body: text(split.body, 'body') }
		case 'present':
			return { kind, document: text(split.document, 'document'), body: text(split.body, 'body'),
				documentStart: at(split, 'documentStart'), documentEnd: at(split, 'documentEnd'), bodyStart: at(split, 'bodyStart') }
		default: {
			const finding = members(split.finding, 'column id line', 'the finding of a split')
			return { kind: 'malformed', finding: { id: text(finding.id, 'finding.id'), ...position(finding, 'finding') } }
		}
	}
}

/**
 * Check that a response has the request's id and exactly one well-formed variant, within the wire's nesting bound:
 * a result is a tagged mapping, a call error a tagged string and each diagnostic tagged member by member. A split
 * answers a split request, which nothing else answers but an exception.
 */
export function validResponse(value: unknown, request: Request): Response
export function validResponse(value: unknown, request: SplitRequest): SplitResponse
export function validResponse(value: unknown, request: WriterRequest): WriterResponse
export function validResponse(value: unknown, request: Request | SplitRequest | WriterRequest): Response | SplitResponse | WriterResponse {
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
	if (request.entry === 'splitFrontMatter') {
		if (variant !== 'split') throw malformed()
		return { id, split: readSplit(value.split, `split for ${JSON.stringify(id)}`) }
	}
	if (request.entry === 'stringifyCore') {
		const text = (value: unknown, field: string) => {
			const tagged = readTagged(value, `${where}.${field}`)
			if (tagged.type !== 'string') throw malformed()
			return tagged.value
		}
		if (variant === 'text') return { id, text: text(value.text, 'text') }
		if (variant === 'callError') return { id, callError: text(value.callError, 'callError') }
		if (variant === 'hostException' && value.hostException === true && 'host' in request) return { id, hostException: true }
		const error = value.writeError
		if (variant !== 'writeError' || !isRecord(error) || Object.keys(error).sort().join(' ') !== 'code message path') throw malformed()
		const code = text(error.code, 'writeError.code')
		const message = text(error.message, 'writeError.message')
		if ((code !== 'RESOURCE_LIMIT' && code !== 'INVALID_VALUE') || !Array.isArray(error.path)) throw malformed()
		const path = error.path.map((part: unknown, i) => {
			const tagged = readTagged(part, `${where}.writeError.path[${i}]`)
			if (tagged.type === 'int' && Number(tagged.value) >= 0) return Number(tagged.value)
			if (tagged.type === 'string' || tagged.type === 'code-units' && 'args' in request && request.args.some(value => !wellFormed(value)))
				return stringOf(tagged)
			throw malformed()
		})
		return { id, writeError: { code, message, path } }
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

/**
 * The checks every response passes before it is compared, in the corpus run and in the differential: it is no
 * exception, and a result or a diagnostic field holds text that is not well-formed only for a call that supplied
 * some. A message is the binding's own text and is not examined. Returns a failure, or undefined.
 */
export function responseProblem(response: Response, request: Request): string | undefined {
	if ('exception' in response) return `exception: ${response.exception}`
	const diagnostics = 'error' in response ? [...response.warnings, response.error] : response.warnings
	const illFormed = diagnostics.some(d => Object.values(fields(d)).some(value => typeof value === 'string' && !value.isWellFormed()))
		|| 'result' in response && !wellFormed(response.result)
	if (illFormed && !requirements(request).includes('lone-surrogate')) return 'text that is not well-formed, from a call that supplied none'
}

/** The same checks for the response to a split request: its texts are the document, the body and the finding's id. */
export function splitProblem(response: SplitResponse, request: SplitRequest): string | undefined {
	if ('exception' in response) return `exception: ${response.exception}`
	const { split } = response
	const texts = split.kind === 'none' ? [split.body] : split.kind === 'present' ? [split.document, split.body] : [split.finding.id]
	if (texts.some(text => !text.isWellFormed()) && !splitRequirements(request).includes('lone-surrogate'))
		return 'text that is not well-formed, from a call that supplied none'
}

/** Compare one response with the decoded outcome of its call. Returns a failure, or undefined. */
export function checkResponse(call: Call, response: Response): string | undefined {
	const { request, expected } = call
	const problem = responseProblem(response, request)
	if (problem || 'exception' in response) return problem
	const expectedWarnings = request.strict === undefined ? [] : expected.warnings ?? []
	const warnings = response.warnings.map(fields)
	if (!isDeepStrictEqual(warnings, expectedWarnings)) return `warnings ${JSON.stringify(warnings)}, expected ${JSON.stringify(expectedWarnings)}`
	if ('callError' in response)
		return expected.callError ? undefined : `call error ${JSON.stringify(response.callError)}; expected ${JSON.stringify(expected.error ?? 'a mapping')}`
	if ('error' in response) {
		const actual = fields(response.error)
		const wanted = expected.error ? JSON.stringify(expected.error) : expected.callError ? 'call error' : 'a mapping'
		return isDeepStrictEqual(actual, expected.error) ? undefined
			: `threw ${JSON.stringify(actual)} (${response.error.message}); expected ${wanted}`
	}
	if (!expected.result) return `returned a value; expected ${JSON.stringify(expected.error ?? 'call error')}`
	const actual = canonical(response.result)
	const wanted = canonical(expected.result)
	if (!isDeepStrictEqual(actual, wanted)) return `returned ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })
export const REPLAY_TIMEOUT_MS = 60_000

function spawnProbe(command: readonly string[], lines: unknown[], timeoutMs?: number): unknown[] {
	// Nothing to ask starts no process.
	if (lines.length === 0) return []
	const [program, ...args] = command
	const timeout = timeoutMs ?? 1_200_000
	// The probe reads its requests from a file as its standard input, as LLVM's lit passes `< file`: on macOS, a probe
	// given them through a pipe of spawnSync now and then waited for their end until the timeout.
	const directory = mkdtempSync(join(tmpdir(), 'lima-probe-'))
	let run: SpawnSyncReturns<Buffer>
	try {
		const requests = join(directory, 'requests.jsonl')
		writeFileSync(requests, lines.map(line => JSON.stringify(line) + '\n').join(''))
		const input = openSync(requests, 'r')
		try {
			run = spawnSync(program, args, {
				stdio: [input, 'pipe', 'pipe'], maxBuffer: 1 << 30, timeout,
				// A stalled replay may ignore SIGTERM. Keep the usual termination signal for a batch.
				killSignal: timeoutMs === undefined ? 'SIGTERM' : 'SIGKILL',
			})
		} finally {
			closeSync(input)
		}
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
	if (run.error) {
		if ('code' in run.error && run.error.code === 'ETIMEDOUT') throw new Error(`probe timed out after ${timeout} ms`)
		throw run.error
	}
	const stderr = run.stderr.toString().trim()
	if (run.status !== 0) throw new Error(`probe exited with ${run.status ?? run.signal}${stderr ? ': ' + stderr : ''}`)
	const output = strictUtf8.decode(run.stdout).split('\n')
	if (output.pop() !== '') throw new Error('probe output must end with a line break')
	if (output.length !== lines.length) throw new Error(`probe answered ${output.length} of ${lines.length} requests: ${stderr}`)
	// A second id or variant in a response would escape every check.
	return output.map(line => readJson(line, `the probe output ${line}`))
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
export function runProbe(command: readonly string[], requests: Request[], timeoutMs?: number): Response[] {
	return spawnProbe(command, requests.map(wireRequest), timeoutMs).map((value, i) => validResponse(value, requests[i]))
}

/** Ask a probe for the split of each file in one batch, as runProbe asks for each call. */
export function runSplits(command: readonly string[], requests: SplitRequest[]): SplitResponse[] {
	return spawnProbe(command, requests.map(request => ({ ...request, text: wireString(request.text) })))
		.map((value, i) => validResponse(value, requests[i]))
}

export function runWriters(command: readonly string[], requests: WriterRequest[]): WriterResponse[] {
	return spawnProbe(command, requests).map((value, i) => validResponse(value, requests[i]))
}

/** Which calls a binding cannot express, by the missing feature and its reason. */
export interface Inexpressible { feature: string; reason: string; ids: string[] }

/**
 * What a probe declares, asked once for a run, as the test of each call: whether the binding can express a call with
 * these needs. A call it cannot is listed under the missing feature, and one that needs a feature the probe does not
 * declare stops the run.
 */
export function probeExpresses(command: readonly string[]) {
	return expressesCapabilities(probeCapabilities(command))
}

export function expressesCapabilities(capabilities: Capabilities) {
	const inexpressible = new Map<string, Inexpressible>()
	const expresses = (id: string, needs: string[]): boolean => {
		// unknown-option:<name> only refines unknown-option: a probe declares it to decline that one name.
		const declared = (feature: string) => Object.hasOwn(capabilities, feature)
		const undeclared = needs.filter(feature => !declared(feature) && !feature.startsWith('unknown-option:'))
		if (undeclared.length) throw new Error(`the probe declares nothing about ${undeclared.join(', ')} (${id})`)
		const missing = needs.find(feature => declared(feature) && capabilities[feature] !== true)
		if (missing === undefined) return true
		const entry = inexpressible.get(missing) ?? { feature: missing, reason: capabilities[missing] as string, ids: [] }
		entry.ids.push(id)
		inexpressible.set(missing, entry)
		return false
	}
	return { expresses, inexpressible: () => [...inexpressible.values()] }
}

// The failure of each call whose response differs from its decoded outcome, named by its request.
function callFailures(calls: Call[], responses: Response[]): string[] {
	return calls.flatMap((call, i) => {
		const outcome = checkResponse(call, responses[i])
		return outcome ? [`${call.request.id}: ${outcome}`] : []
	})
}

export function runCorpus(cases: Case[], command: readonly string[]) {
	// Every case is decoded and every request produced before the probe is started.
	const needed = cases.flatMap(c => caseCalls(c).map(call => ({ call, needs: requirements(call.request) })))
	const { expresses, inexpressible } = probeExpresses(command)
	const calls = needed.filter(({ call, needs }) => expresses(call.request.id, needs)).map(({ call }) => call)
	const failures = callFailures(calls, runProbe(command, calls.map(call => call.request)))
	return { calls: calls.length, failures, inexpressible: inexpressible() }
}

/**
 * Run the fences suite through a probe. Each case's file is split and the split compared with the case. A case with a
 * parseCore reading then has the document that the probe returned read by the same probe's parseCore, in each mode
 * of the reading, so the reader is shown the text its own split gives: the line break before the closing fence too.
 */
export function runFrontMatterCorpus(cases: FrontMatterCase[], command: readonly string[]) {
	// Every reading is decoded as the case it is, with the document its case expects, before the probe is started.
	const decoded = cases.map(c => ({ c, reading: c.parseCore && decodeCase(c.parseCore),
		request: { id: `${c.id} (split)`, entry: 'splitFrontMatter' as const, text: c.input } }))
	const { expresses, inexpressible } = probeExpresses(command)
	const asked = decoded.filter(({ request }) => expresses(request.id, splitRequirements(request)))
	const splits = runSplits(command, asked.map(({ request }) => request))
	const failures: string[] = []
	const readings: Call[] = []
	asked.forEach(({ c, reading, request }, i) => {
		const response = splits[i]
		const problem = splitProblem(response, request)
		if (problem || 'exception' in response) {
			failures.push(`${request.id}: ${problem}`)
			return
		}
		if (!isDeepStrictEqual(response.split, c.expect))
			failures.push(`${request.id}: split ${JSON.stringify(response.split)}, expected ${JSON.stringify(c.expect)}`)
		// The calls of the reading, asked of the document that came back, whatever it is. A split that is not present has
		// none, and has failed above.
		if (reading && response.split.kind === 'present') readings.push(...decodedCalls({ ...reading, input: response.split.document }))
	})
	const read = readings.filter(call => expresses(call.request.id, requirements(call.request)))
	failures.push(...callFailures(read, runProbe(command, read.map(call => call.request))))
	return { calls: asked.length + read.length, failures, inexpressible: inexpressible() }
}

/** Print the calls a binding cannot express, by the missing feature and its reason, and return how many they are. */
export function reportInexpressible(inexpressible: Inexpressible[]): number {
	for (const { feature, reason, ids } of inexpressible) {
		const shown = ids.length > 6 ? [...ids.slice(0, 6), '…'] : ids
		console.log(`not expressible, ${feature} (${reason}): ${ids.length} calls, ${shown.join('; ')}`)
	}
	return inexpressible.reduce((sum, { ids }) => sum + ids.length, 0)
}

/** Print a run of a suite through a probe: the calls the binding cannot express, the counts, and each failure. */
export function reportRun(probe: readonly string[], run: ReturnType<typeof runCorpus>): void {
	const { calls, failures } = run
	const declined = reportInexpressible(run.inexpressible)
	console.log(`${probe.join(' ')}: ${calls} calls, ${failures.length} failed, ${declined} not expressible`)
	for (const failure of failures) console.error(failure)
	if (failures.length) process.exitCode = 1
}
