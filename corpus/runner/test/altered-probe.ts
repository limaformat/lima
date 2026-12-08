// The TypeScript probe with one fault, selected by the argument. 'empty-parse-core' replaces the public parseCore by
// one that returns an empty mapping whatever the input, so reading the call again fails on its own and must not pass
// as the call's outcome. 'blank-messages' empties the message of every diagnostic it reports.
import { readFileSync } from 'node:fs'
import { answer, entries, type Answer } from '../src/lima-2/typescript-probe.ts'

const mode = process.argv[2]
if (mode !== 'empty-parse-core' && mode !== 'blank-messages') throw new Error('Expected empty-parse-core or blank-messages')
const probe = mode === 'empty-parse-core' ? { ...entries, parseCore: () => Object.create(null) } : entries
const blank = (d: Record<string, unknown>) => ({ ...d, message: { type: 'string', value: '' } })
function alter(response: Answer): Answer {
	if (mode !== 'blank-messages' || !Array.isArray(response.warnings)) return response
	const altered: Answer = { ...response, warnings: response.warnings.map(blank) }
	if (response.error) altered.error = blank(response.error as Record<string, unknown>)
	return altered
}
const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
process.stdout.write(requests.map(request => JSON.stringify(alter(answer(request, probe))) + '\n').join(''))
