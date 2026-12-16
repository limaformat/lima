/**
 * The TypeScript reference behind the probe protocol: one JSON request per line on standard input, one response per
 * line on standard output. [Protocol](../../../lima-2/protocol.md)
 */
import { readFileSync } from 'node:fs'
import { isCallError } from '../../../../js/src/api.ts'
import { CoreWriteError, LimaError, parse, parseCore, parseReferences, splitFrontMatter,
	stringifyCore } from '../../../../js/src/index.ts'
import { HOST_DATE_SENTINELS, HOST_NUMBERS } from '../corpus-values.ts'
import { hasOnlySafeOwnDataProperties } from '../normalize.ts'
import { hostExpressions, exampleOptions } from './options.ts'
import { tagDiagnostic, type Capabilities, type WireDiagnostic } from './protocol.ts'
import { typedResult } from './typescript.ts'
import { hostValue, intTag, readTagged, stringOf, wireString, type Tagged } from './wire.ts'
import { writerHostCall, writerHostCapabilities, writerValue } from './writer-host.ts'

export type Entries = Record<'parse' | 'parseCore' | 'parseReferences', (text: string, options?: any) => unknown>
	& { splitFrontMatter: typeof splitFrontMatter; stringifyCore: typeof stringifyCore }

export const entries: Entries = { parse, parseCore, parseReferences, splitFrontMatter, stringifyCore }

// JavaScript expresses every call of the corpus except a document given as bytes.
const readerCapabilities: Capabilities = Object.fromEntries([
	'lone-surrogate', 'null-text', 'parseReferences', 'splitFrontMatter', 'stringifyCore', 'inherited-option', 'unknown-option', 'invalid-mode',
	'core-partials',
	...['strict', 'onWarning', 'mode', 'partials'].flatMap(name => [`null:${name}`, `mistyped:${name}`]),
	...hostExpressions.map(expression => `host:${expression}`),
	...Object.keys(HOST_NUMBERS).map(value => `host-number:${value}`),
	...HOST_DATE_SENTINELS.map(value => `host-date:${value}`),
].map(feature => [feature, true as const]).concat([['bytes', 'the TypeScript API reads JavaScript strings']]))
export const capabilities: Capabilities = { ...readerCapabilities, ...writerHostCapabilities }


// A tagged value of a request that must be one of the given types.
function member(request: Record<string, unknown>, name: string, ...types: Tagged['type'][]): Tagged | undefined {
	if (request[name] === undefined) return
	const value = readTagged(request[name], name, true)
	if (!types.includes(value.type)) throw new Error(`${name} must be ${types.join(' or ')}`)
	return value
}

// A response as written: tagged values and diagnostics, or the probe's own exception.
export type Answer = { id: string } & Record<string, unknown>

// A native value in a message of the probe: text shows as text, so "1" is not taken for 1.
const shown = (value: unknown) => typeof value === 'string' ? JSON.stringify(value) : String(value)

// The position of a boundary that the binding gives as an offset in UTF-16 code units (§4 of the companion): its
// line is one more than the line breaks before it, and its column one more than the code points before it on that
// line. An offset that is none of the input, or that lies between a CR and its LF or between the two code units of
// a character, would convert to the position of another offset, so it is refused first.
function positionAt(input: string, offset: unknown, name: string) {
	if (typeof offset !== 'number' || !Number.isInteger(offset)) throw new Error(`${name} is not an integer: ${shown(offset)}`)
	if (offset < 0 || offset > input.length) throw new Error(`${name} ${offset} is no offset of an input of ${input.length} code units`)
	if (input[offset - 1] === '\r' && input[offset] === '\n') throw new Error(`${name} ${offset} lies between a CR and its LF`)
	if (offset > 0 && input.codePointAt(offset - 1)! > 0xffff) throw new Error(`${name} ${offset} lies inside a character`)
	const before = input.slice(0, offset)
	const breaks = [...before.matchAll(/\r\n|\r|\n/g)]
	const last = breaks.at(-1)
	const lineStart = last ? last.index + last[0].length : 0
	return { line: breaks.length + 1, column: [...before.slice(lineStart)].length + 1 }
}

// The members of a result by its kind (§3 of the companion), and of its finding. A none result has no document and
// no boundary, and a malformed one no document and no body.
const RESULT_MEMBERS: Record<string, string> = {
	none: 'body kind', present: 'body bodyStart document documentEnd documentStart documentStartLine kind', malformed: 'finding kind',
}
const FINDING_MEMBERS = 'column hint id line'

// A native value as the wire carries it. A value of another native type is a fault of the binding, also where the
// wire would write it as the same response: text that spells a number, or a String object, which JSON writes as the
// text it wraps. The probe fails rather than convert it.
function nativeText(value: unknown, name: string): Tagged {
	if (typeof value !== 'string') throw new Error(`${name} is not text: its type is ${value === null ? 'null' : typeof value}`)
	return wireString(value)
}
function nativeCount(value: unknown, name: string): Tagged {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`${name} is not an integer from 1: ${shown(value)}`)
	return intTag(value)
}
function members(value: unknown, names: string, what: string): Record<string, unknown> {
	const found = value !== null && typeof value === 'object' ? Object.keys(value).sort().join(' ') : String(value)
	if (found !== names) throw new Error(`${what} holds ${found}, not exactly ${names}`)
	return value as Record<string, unknown>
}

// The split of a file. The result is checked as the binding returned it, before any of it goes onto the wire: it
// holds the members of its kind and no others, each of its native type. Every position of a document or a body comes
// from the binding's offset alone. The result also names its document start line (§4 step 1), which must be the line
// of that offset. A finding has its hint, whose wording the binding's own tests check.
function respondSplit(id: string, input: string, split: Entries['splitFrontMatter']): Answer {
	const returned: unknown = split(input)
	const kind = (returned as { kind?: unknown } | null)?.kind
	if (typeof kind !== 'string' || !Object.hasOwn(RESULT_MEMBERS, kind)) throw new Error(`the result has the kind ${shown(kind)}`)
	const result = members(returned, RESULT_MEMBERS[kind], `a ${kind} result`)
	const position = (name: string) => positionAt(input, result[name], name)
	const tagged = ({ line, column }: { line: number; column: number }) => ({ line: intTag(line), column: intTag(column) })
	switch (kind) {
		case 'none':
			return { id, split: { kind: wireString(kind), body: nativeText(result.body, 'body') } }
		case 'present': {
			const documentStart = position('documentStart')
			if (result.documentStartLine !== documentStart.line)
				throw new Error(`the result names ${shown(result.documentStartLine)} as its document start line, and its document starts on line ${documentStart.line}`)
			return { id, split: {
				kind: wireString(kind), document: nativeText(result.document, 'document'), body: nativeText(result.body, 'body'),
				documentStart: tagged(documentStart), documentEnd: tagged(position('documentEnd')), bodyStart: tagged(position('bodyStart')),
			} }
		}
		default: {
			const finding = members(result.finding, FINDING_MEMBERS, 'a finding')
			if (typeof finding.hint !== 'string' || finding.hint.trim() === '') throw new Error(`the finding has the hint ${shown(finding.hint)}`)
			return { id, split: { kind: wireString(kind), finding: {
				id: nativeText(finding.id, 'finding.id'), line: nativeCount(finding.line, 'finding.line'), column: nativeCount(finding.column, 'finding.column'),
			} } }
		}
	}
}

// Only the public call's own exception is a Lima error or a call error. Reading the result again and checking it is
// the probe's work, so a failure there is an exception, as is any other failure of the probe.
function respondWriter(request: Record<string, unknown>, write: Entries['stringifyCore']): Answer {
	const id = request.id as string
	const fields = Object.keys(request).sort().join(' ')
	const call = typeof request.host === 'string' && (fields === 'entry host id' || fields === 'entry host id reading')
		? writerHostCall(request.host)
		: fields === 'args entry id' && Array.isArray(request.args)
			? { args: request.args.map((value, i) => writerValue(readTagged(value, `args[${i}]`, true))) }
			: undefined
	if (!call) throw new Error('a writer request supplies args or a named host fixture')
	let result: unknown
	try {
		result = Reflect.apply(write, undefined, call.args)
	} catch (error) {
		if (call.exception && error === call.exception) return { id, hostException: true }
		if (error instanceof CoreWriteError) {
			if (!Array.isArray(error.path)) throw new Error('writer error path must be a list')
			const path = error.path.map((part: unknown) => {
				if (typeof part === 'string') return wireString(part)
				if (typeof part === 'number' && Number.isSafeInteger(part) && part >= 0) return intTag(part)
				throw new Error('writer error path components must be strings or nonnegative integers')
			})
			return { id, writeError: { code: nativeText(error.code, 'code'), message: nativeText(error.message, 'message'), path } }
		}
		if (isCallError(error)) {
			const field = ['code', 'token', 'key', 'partial', 'path'].find(name => Object.hasOwn(error as object, name))
			if (field) throw new Error(`call error with the Lima field ${field}: ${(error as Error).message}`)
			return { id, callError: nativeText((error as Error).message, 'message') }
		}
		throw error
	}
	return { id, text: nativeText(result, 'writer result') }
}

function respond(request: Record<string, unknown>, entries: Entries): Answer {
	const id = request.id as string
	if (request.entry === 'splitFrontMatter')
		return respondSplit(id, hostValue(member(request, 'text', 'string', 'code-units')!) as string, entries.splitFrontMatter)
	if (request.entry === 'stringifyCore') return respondWriter(request, entries.stringifyCore)
	const entry = request.entry as Exclude<keyof Entries, 'splitFrontMatter' | 'stringifyCore'>
	const strict = request.strict as boolean | undefined
	if (request.bytes !== undefined) return { id, exception: 'bytes are not declared' }
	const text = hostValue(member(request, 'text', 'string', 'code-units', 'null')!)
	const options = member(request, 'options', 'mapping')
	const partials = options?.type === 'mapping' ? options.value.find(([key]) => stringOf(key) === 'partials')?.[1] : undefined
	const inheritedMode = member(request, 'inheritedMode', 'string', 'code-units')
	let getterRead = false
	const supplied = request.hostOptions !== undefined
		? exampleOptions(request.hostOptions as string, () => { getterRead = true }) as Record<string, unknown> | null | undefined
		: options && hostValue(options) as Record<string, unknown>
	const warnings: Record<string, Tagged>[] = []
	const onWarning = (d: WireDiagnostic) => { warnings.push(tagDiagnostic(d)) }
	// Each call owns fresh options. Adding these fields in place preserves accessors.
	const args = strict === undefined ? supplied : Object.assign(supplied ?? {}, { strict, onWarning })
	const omitOptions = strict === undefined && supplied === undefined && request.hostOptions === undefined
	const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'mode')
	if (inheritedMode) Object.defineProperty(Object.prototype, 'mode', {
		value: hostValue(inheritedMode), configurable: true, writable: true, enumerable: true,
	})
	let result
	try {
		result = Reflect.apply(entries[entry], undefined, omitOptions ? [text] : [text, args])
	} catch (error) {
		if (getterRead) return { id, exception: 'option getter invoked' }
		if (error instanceof LimaError) return { id, error: tagDiagnostic(error as WireDiagnostic), warnings }
		if (isCallError(error)) {
			// §2. A call error has no Lima code or subject. Its line and column can be the host's throw site.
			const field = ['code', 'token', 'key', 'partial', 'path'].find(name => Object.hasOwn(error as object, name))
			if (field) throw new Error(`call error with the Lima field ${field}: ${(error as Error).message}`)
			return { id, callError: wireString((error as Error).message), warnings }
		}
		throw error
	} finally {
		if (inheritedMode) {
			if (previous) Object.defineProperty(Object.prototype, 'mode', previous)
			else Reflect.deleteProperty(Object.prototype, 'mode')
		}
	}
	if (getterRead) return { id, exception: 'option getter invoked' }
	if (!hasOnlySafeOwnDataProperties(result)) return { id, exception: 'result has unsafe mapping properties' }
	const typed = typedResult(text as string, entry !== 'parseCore', partials, args as Parameters<typeof typedResult>[3], result)
	return { id, result: typed, warnings }
}

/** The response to one request line through the given entry points. A failure of the probe is an exception. */
export function answer(request: Record<string, unknown>, entries: Entries): Answer {
	if (request.capabilities === true) return { id: request.id as string, capabilities }
	try {
		return respond(request, entries)
	} catch (error) {
		return { id: request.id as string, exception: error instanceof Error ? error.stack ?? error.message : String(error) }
	}
}

if (import.meta.main) {
	const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
	process.stdout.write(requests.map(request => JSON.stringify(answer(request, entries)) + '\n').join(''))
}
