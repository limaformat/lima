/**
 * The TypeScript reference behind the probe protocol: one JSON request per line on standard input, one response per
 * line on standard output. [Protocol](../../../lima-2/protocol.md)
 */
import { readFileSync } from 'node:fs'
import { isCallError } from '../../../../js/src/api.ts'
import { LimaError, parse, parseCore, parseReferences } from '../../../../js/src/index.ts'
import { materializeMapping } from '../corpus-values.ts'
import { hasOnlySafeOwnDataProperties } from '../normalize.ts'
import { exampleOptions } from './options.ts'
import type { Request, Response, WireDiagnostic } from './protocol.ts'
import { typedResult } from './typescript.ts'

const entries = { parse, parseCore, parseReferences }

function wire(d: WireDiagnostic): WireDiagnostic {
	const { code, message, line, column, token, key, partial, path } = d
	return JSON.parse(JSON.stringify({ code, message, line, column, token, key, partial, path }))
}

function respond(request: Request): Response {
	const { id, strict } = request
	if (request.bytes !== undefined) return { id, hostOnly: 'the TypeScript API reads JavaScript strings' }
	let getterRead = false
	const options = request.hostOptions !== undefined
		? exampleOptions(request.hostOptions, () => { getterRead = true }) as Record<string, unknown> | null | undefined
		: request.options !== undefined ? materializeMapping(request.options) : undefined
	const warnings: WireDiagnostic[] = []
	let collecting = true
	const onWarning = (d: WireDiagnostic) => { if (collecting) warnings.push(wire(d)) }
	// Each call owns fresh options. Adding these fields in place preserves accessors.
	const args = strict === undefined ? options : Object.assign(options ?? {}, { strict, onWarning })
	const omitOptions = strict === undefined && request.options === undefined && request.hostOptions === undefined
	const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'mode')
	if (request.inheritedMode !== undefined) Object.defineProperty(Object.prototype, 'mode', {
		value: request.inheritedMode, configurable: true, writable: true, enumerable: true,
	})
	try {
		const result = Reflect.apply(entries[request.entry], undefined, omitOptions ? [request.text] : [request.text, args])
		if (getterRead) return { id, exception: 'option getter invoked' }
		if (!hasOnlySafeOwnDataProperties(result)) return { id, exception: 'result has unsafe mapping properties' }
		collecting = false
		const typed = typedResult(request.text as string, request.entry !== 'parseCore', request.options?.partials,
			args as Parameters<typeof typedResult>[3], result)
		return { id, result: typed, warnings }
	} catch (error) {
		if (getterRead) return { id, exception: 'option getter invoked' }
		if (error instanceof LimaError) return { id, error: wire(error), warnings }
		if (isCallError(error)) return { id, callError: (error as Error).message, warnings }
		return { id, exception: error instanceof Error ? error.stack ?? error.message : String(error) }
	} finally {
		if (request.inheritedMode !== undefined) {
			if (previous) Object.defineProperty(Object.prototype, 'mode', previous)
			else Reflect.deleteProperty(Object.prototype, 'mode')
		}
	}
}

const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line) as Request)
process.stdout.write(requests.map(request => JSON.stringify(respond(request)) + '\n').join(''))
