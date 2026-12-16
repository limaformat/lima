import { isDeepStrictEqual } from 'node:util'
import { checkWriterReading } from './writer-oracle.ts'
import { expressesCapabilities, probeExpresses, runWriters, validResponse, valueRequirements, type WriterResponse } from './protocol.ts'
import { answer, capabilities, entries } from './typescript-probe.ts'
import type { WriterCase, WriterOutcome } from './writer-fixture.ts'
import { writerHostFeature } from './writer-host.ts'
import type { Tagged } from './wire.ts'

type CheckReading = (input: Tagged, text: string) => void

function checkWriter({ expect, request }: WriterCase, response: WriterResponse, checkYaml: CheckReading | false): void {
	if ('exception' in response) throw new Error(response.exception)
	let actual: WriterOutcome
	if ('text' in response) actual = { text: response.text }
	else if ('hostException' in response) actual = { hostException: true }
	else if ('writeError' in response) {
		const { code, path } = response.writeError
		actual = { error: { code, path } }
	} else actual = { callError: true }
	if (!isDeepStrictEqual(actual, expect)) {
		const preview = (value: WriterOutcome) => JSON.stringify(value).slice(0, 200)
		const message = 'writeError' in response ? response.writeError.message : 'callError' in response ? response.callError : ''
		throw new Error(`expected ${preview(expect)}, received ${preview(actual)}${message ? ` (${message})` : ''}`)
	}
	if ('text' in response) {
		const input = 'args' in request ? request.args[0] : request.reading
		if (!input) throw new Error('writer success has no input to check')
		checkWriterReading(input, response.text)
		if (checkYaml !== false) checkYaml(input, response.text)
	}
}

export function runWriterCorpus(cases: WriterCase[], { checkYaml, command }: {
	checkYaml: CheckReading | false
	command?: readonly string[]
}) {
	const probe = command ? probeExpresses(command) : expressesCapabilities(capabilities)
	const calls = cases.filter(({ request }) => probe.expresses(request.id, ['stringifyCore']) &&
		probe.expresses(request.id, 'host' in request ? [writerHostFeature(request.host)] : valueRequirements(request.args)))
	const responses = command ? runWriters(command, calls.map(c => c.request)) :
		calls.map(({ request }) => validResponse(answer(request, entries), request))
	const failures: string[] = []
	for (const [i, c] of calls.entries()) {
		try { checkWriter(c, responses[i], checkYaml) }
		catch (error) { failures.push(`${c.id}: ${(error as Error).message}`) }
	}
	return { calls: calls.length, failures, inexpressible: probe.inexpressible() }
}
