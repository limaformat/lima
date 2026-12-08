// A faulty probe for the protocol tests. It declares only bytes, as inexpressible, and answers every other request
// with an empty mapping and no warnings. Its argument selects a fault instead: a digit exits with that status,
// 'silent' answers nothing, 'unterminated' omits the final line break, 'invalid-utf8' writes a byte that is not
// UTF-8 inside a string, 'wrong-id' answers for another request, 'exception' raises for every call and 'undeclared'
// declares no feature.
import { readFileSync } from 'node:fs'

const mode = process.argv[2] ?? ''
const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
const answer = (request: { id: string; capabilities?: true }) => request.capabilities
	? { id: request.id, capabilities: mode === 'undeclared' ? {} : { bytes: 'this probe reads no bytes' } }
	: mode === 'wrong-id' ? { id: 'other', result: {}, warnings: [] }
	: mode === 'exception' ? { id: request.id, exception: 'raised' }
	: { id: request.id, result: {}, warnings: [] }
const answers = requests.map(request => JSON.stringify(answer(request)) + '\n').join('')
if (/^[1-9]$/.test(mode)) process.exitCode = Number(mode)
else if (mode === 'unterminated') process.stdout.write(answers.trimEnd())
else if (mode === 'invalid-utf8') process.stdout.write(Buffer.concat(requests.flatMap(({ id }) => [
	Buffer.from(`{"id":${JSON.stringify(id)},"result":{"a":"`), Buffer.from([0xff]), Buffer.from('"},"warnings":[]}\n')])))
else if (mode !== 'silent') process.stdout.write(answers)
