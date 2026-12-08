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
import type { Capabilities, Response, WireDiagnostic } from './protocol.ts'
import { typedResult } from './typescript.ts'
import { hostValue, readTagged, stringOf, type Tagged } from './wire.ts'

const entries = { parse, parseCore, parseReferences }

// JavaScript expresses every call of the corpus except a document given as bytes.
const capabilities: Capabilities = Object.fromEntries([
	'lone-surrogate', 'null-text', 'parseReferences', 'inherited-option', 'unknown-option', 'invalid-mode',
	...['strict', 'onWarning', 'mode', 'partials'].flatMap(name => [`null:${name}`, `mistyped:${name}`]),
	...hostExpressions.map(expression => `host:${expression}`),
	...Object.keys(HOST_NUMBERS).map(value => `host-number:${value}`),
	...HOST_DATE_SENTINELS.map(value => `host-date:${value}`),
].map(feature => [feature, true as const]).concat([['bytes', 'the TypeScript API reads JavaScript strings']]))

function wire(d: WireDiagnostic): WireDiagnostic {
	const { code, message, line, column, token, key, partial, path } = d
	return JSON.parse(JSON.stringify({ code, message, line, column, token, key, partial, path }))
}

// A tagged value of a request that must be one of the given types.
function member(request: Record<string, unknown>, name: string, ...types: Tagged['type'][]): Tagged | undefined {
	if (request[name] === undefined) return
	const value = readTagged(request[name], name, true)
	if (!types.includes(value.type)) throw new Error(`${name} must be ${types.join(' or ')}`)
	return value
}

function respond(request: Record<string, unknown>): Response {
	const id = request.id as string
	const entry = request.entry as keyof typeof entries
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
	const warnings: WireDiagnostic[] = []
	const onWarning = (d: WireDiagnostic) => { warnings.push(wire(d)) }
	// Each call owns fresh options. Adding these fields in place preserves accessors.
	const args = strict === undefined ? supplied : Object.assign(supplied ?? {}, { strict, onWarning })
	const omitOptions = strict === undefined && supplied === undefined && request.hostOptions === undefined
	const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'mode')
	if (inheritedMode) Object.defineProperty(Object.prototype, 'mode', {
		value: hostValue(inheritedMode), configurable: true, writable: true, enumerable: true,
	})
	try {
		const result = Reflect.apply(entries[entry], undefined, omitOptions ? [text] : [text, args])
		if (getterRead) return { id, exception: 'option getter invoked' }
		if (!hasOnlySafeOwnDataProperties(result)) return { id, exception: 'result has unsafe mapping properties' }
		const typed = typedResult(text as string, entry !== 'parseCore', partials, args as Parameters<typeof typedResult>[3], result)
		return { id, result: typed, warnings }
	} catch (error) {
		if (getterRead) return { id, exception: 'option getter invoked' }
		if (error instanceof LimaError) return { id, error: wire(error as WireDiagnostic), warnings }
		if (isCallError(error)) return { id, callError: (error as Error).message, warnings }
		return { id, exception: error instanceof Error ? error.stack ?? error.message : String(error) }
	} finally {
		if (inheritedMode) {
			if (previous) Object.defineProperty(Object.prototype, 'mode', previous)
			else Reflect.deleteProperty(Object.prototype, 'mode')
		}
	}
}

const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
process.stdout.write(requests.map(request => JSON.stringify(request.capabilities === true
	? { id: request.id, capabilities } : respond(request)) + '\n').join(''))
