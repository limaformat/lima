// The TypeScript probe with one fault, selected by the argument. 'empty-parse-core' replaces the public parseCore by
// one that returns an empty mapping whatever the input, so reading the call again fails on its own and must not pass
// as the call's outcome. 'other-messages' replaces the message of every diagnostic it reports, which changes no
// outcome. 'coded-call-error' attaches a Lima code to the binding's genuine argument error from parse, which §2
// rules out.
import { readFileSync } from 'node:fs'
import { isCallError } from '../../../js/src/api.ts'
import { answer, entries, type Answer, type Entries } from '../src/lima-2/typescript-probe.ts'

const mode = process.argv[2]
const probes: Record<string, Entries> = {
	'empty-parse-core': { ...entries, parseCore: () => Object.create(null) },
	'other-messages': entries,
	'coded-call-error': { ...entries, parse(text, options) {
		try {
			return entries.parse(text, options)
		} catch (error) {
			if (isCallError(error)) Object.assign(error as object, { code: 'INVALID_PARTIAL' })
			throw error
		}
	} },
}
if (!Object.hasOwn(probes, mode)) throw new Error(`Expected one of ${Object.keys(probes).join(', ')}`)
const probe = probes[mode]
const reworded = (d: Record<string, unknown>) => ({ ...d, message: { type: 'string', value: 'another text' } })
function alter(response: Answer): Answer {
	if (mode !== 'other-messages' || !Array.isArray(response.warnings)) return response
	const altered: Answer = { ...response, warnings: response.warnings.map(reworded) }
	if (response.error) altered.error = reworded(response.error as Record<string, unknown>)
	return altered
}
const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
process.stdout.write(requests.map(request => JSON.stringify(alter(answer(request, probe))) + '\n').join(''))
