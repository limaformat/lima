/**
 * The TypeScript reference behind the probe protocol: one JSON request per line on standard input, one response per
 * line on standard output. [Protocol](../../../lima-2/protocol.md)
 */
import { readFileSync } from 'node:fs'
import { isCallError } from '../../../../js/src/api.ts'
import { LimaError, parse, parseCore, parseReferences } from '../../../../js/src/index.ts'
import { HOST_DATE_SENTINELS, HOST_NUMBERS } from '../corpus-values.ts'
import { hasOnlySafeOwnDataProperties } from '../normalize.ts'
import { hostExpressions, exampleOptions } from './options.ts'
import { tagDiagnostic, type Capabilities, type WireDiagnostic } from './protocol.ts'
import { typedResult } from './typescript.ts'
import { hostValue, readTagged, stringOf, wireString, type Tagged } from './wire.ts'

export type Entries = Record<'parse' | 'parseCore' | 'parseReferences', (text: string, options?: any) => unknown>

export const entries: Entries = { parse, parseCore, parseReferences }

// JavaScript expresses every call of the corpus except a document given as bytes.
const capabilities: Capabilities = Object.fromEntries([
	'lone-surrogate', 'null-text', 'parseReferences', 'inherited-option', 'unknown-option', 'invalid-mode', 'core-partials',
	...['strict', 'onWarning', 'mode', 'partials'].flatMap(name => [`null:${name}`, `mistyped:${name}`]),
	...hostExpressions.map(expression => `host:${expression}`),
	...Object.keys(HOST_NUMBERS).map(value => `host-number:${value}`),
	...HOST_DATE_SENTINELS.map(value => `host-date:${value}`),
].map(feature => [feature, true as const]).concat([['bytes', 'the TypeScript API reads JavaScript strings']]))


// A tagged value of a request that must be one of the given types.
function member(request: Record<string, unknown>, name: string, ...types: Tagged['type'][]): Tagged | undefined {
	if (request[name] === undefined) return
	const value = readTagged(request[name], name, true)
	if (!types.includes(value.type)) throw new Error(`${name} must be ${types.join(' or ')}`)
	return value
}

// A response as written: tagged values and diagnostics, or the probe's own exception.
export type Answer = { id: string } & Record<string, unknown>

// Only the public call's own exception is a Lima error or a call error. Reading the result again and checking it is
// the probe's work, so a failure there is an exception, as is any other failure of the probe.
function respond(request: Record<string, unknown>, entries: Entries): Answer {
	const id = request.id as string
	const entry = request.entry as keyof Entries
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
