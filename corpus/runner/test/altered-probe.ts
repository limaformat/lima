// The first argument selects a test variant of the TypeScript probe.
// empty-parse-core returns an empty mapping from parseCore even when the reference reading disagrees.
// other-messages rewords diagnostics.
// coded-call-error attaches a Lima code to a host argument error.
// added-key adds a member to a non-strict parse result for a comment ending in LF or text with a space.
// contains-hash reports a call error for text containing '#'.
// true-to-false changes every true in a result to false.
// batch-only makes the same boolean change in a batch and exits 1 on a single request.
// negative-zero sends a floating-point zero with a minus sign.
// fails-on-short exits 1 below six bytes and otherwise reports FAULT.
// error-by-id uses the first word of the request id as its error code.
// record appends the incoming wire requests to the file named by the second argument.
import { appendFileSync, readFileSync } from 'node:fs'
import { isCallError } from '../../../js/src/api.ts'
import { answer, entries, type Answer, type Entries } from '../src/lima-2/typescript-probe.ts'

const mode = process.argv[2]
const probes: Record<string, Entries> = {
	'empty-parse-core': { ...entries, parseCore: () => Object.create(null) },
	'other-messages': entries,
	'added-key': entries,
	'contains-hash': entries,
	'true-to-false': entries,
	'batch-only': entries,
	'negative-zero': entries,
	'fails-on-short': entries,
	'error-by-id': entries,
	'record': entries,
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
function alter(response: Answer, text: string, entry: string, strict: boolean): Answer {
	if (mode === 'added-key' && entry === 'parse' && !strict && response.result) {
		const flag = text.includes('#') && text.endsWith('\n')
		const key = flag ? /#(\w+)/.exec(text)?.[1] ?? 'flag' : text.includes(' ') ? 'space' : undefined
		if (key) {
			const result = response.result as { type: 'mapping'; value: unknown[] }
			const value = flag ? { type: 'bool', value: true } : { type: 'string', value: 'seen' }
			return { ...response, result: { ...result, value: [...result.value, [{ type: 'string', value: key }, value]] } }
		}
	}
	if (mode === 'contains-hash' && text.includes('#'))
		return { id: response.id, callError: { type: 'string', value: 'fault' }, warnings: [] }
	if (mode === 'fails-on-short' && Buffer.byteLength(text) < 6) process.exit(1)
	if (mode === 'fails-on-short' || mode === 'error-by-id') {
		const code = mode === 'error-by-id' ? response.id.split(' ')[0] : 'FAULT'
		return { id: response.id, error: { code: { type: 'string', value: code }, message: { type: 'string', value: 'fault' } }, warnings: [] }
	}
	if (mode !== 'other-messages' || !Array.isArray(response.warnings)) return response
	const altered: Answer = { ...response, warnings: response.warnings.map(reworded) }
	if (response.error) altered.error = reworded(response.error as Record<string, unknown>)
	return altered
}
const input = readFileSync(0, 'utf8')
if (mode === 'record') appendFileSync(process.argv[3], input)
const requests = input.split('\n').filter(line => line !== '').map(line => JSON.parse(line))
if (mode === 'batch-only' && requests.length === 1) process.exit(1)
process.stdout.write(requests.map(request => {
	const reply = alter(answer(request, probe), request.text?.value, request.entry, request.strict)
	return JSON.stringify(reply, (_key, value) => {
		if (reply.result && (mode === 'true-to-false' || mode === 'batch-only') && value?.type === 'bool') return { ...value, value: false }
		if (reply.result && mode === 'negative-zero' && value?.type === 'float' && value.value === 0)
			return { ...value, value: JSON.rawJSON('-0') }
		return value
	}) + '\n'
}).join(''))
