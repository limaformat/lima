// The TypeScript probe with one fault, selected by the argument. 'empty-parse-core' replaces the public parseCore by
// one that returns an empty mapping whatever the input, so reading the call again fails on its own and must not pass
// as the call's outcome. 'blank-messages' empties the message of every diagnostic it reports. 'coded-call-error'
// attaches a Lima code to the binding's genuine argument error from parse, which §2 rules out. 'bare-spellings'
// reduces the message of each date and number diagnostic to its line.
import { readFileSync } from 'node:fs'
import { isCallError } from '../../../js/src/api.ts'
import { answer, entries, type Answer, type Entries } from '../src/lima-2/typescript-probe.ts'

const mode = process.argv[2]
const probes: Record<string, Entries> = {
	'empty-parse-core': { ...entries, parseCore: () => Object.create(null) },
	'blank-messages': entries,
	'bare-spellings': entries,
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
const blank = (d: Record<string, unknown>) => {
	if (mode === 'blank-messages') return { ...d, message: { type: 'string', value: '' } }
	const code = (d.code as { value: string }).value
	const line = (d.line as { value: string } | undefined)?.value
	return code === 'INVALID_DATE' || code === 'INVALID_NUMBER' ? { ...d, message: { type: 'string', value: `at line ${line}` } } : d
}
function alter(response: Answer): Answer {
	if (mode !== 'blank-messages' && mode !== 'bare-spellings' || !Array.isArray(response.warnings)) return response
	const altered: Answer = { ...response, warnings: response.warnings.map(blank) }
	if (response.error) altered.error = blank(response.error as Record<string, unknown>)
	return altered
}
const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
process.stdout.write(requests.map(request => JSON.stringify(alter(answer(request, probe))) + '\n').join(''))
