// A faulty probe for the protocol tests. It declares only bytes, as inexpressible, and answers every other request
// with an empty mapping and no warnings. Its argument selects a fault instead: a digit exits with that status,
// 'silent' answers nothing, 'unterminated' omits the final line break, 'invalid-utf8' writes a byte that is not
// UTF-8 inside a string, 'wrong-id' answers for another request, 'exception' raises for every call, 'undeclared'
// declares no feature, 'malformed-instant' returns an impossible date inside a mapping, 'year-zero' an instant in
// year 0, and 'declines-snake-case' also declares unknown options but declines the one named on_warning.
// Three more declare lone surrogates and the split: 'cannot-split' declares the split as inexpressible,
// 'split-exception' raises for every call, and 'ill-formed-split' answers every call with a split whose body is a
// lone surrogate.
import { readFileSync } from 'node:fs'

const mode = process.argv[2] ?? ''
const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
const empty = { type: 'mapping', value: [] }
const instant = (value: string) => ({ type: 'mapping', value: [[{ type: 'string', value: 'm' }, { type: 'mapping', value: [
	[{ type: 'string', value: 'd' }, { type: 'instant', value }]] }]] })
const answer = (request: { id: string; capabilities?: true }) => request.capabilities
	? { id: request.id, capabilities: mode === 'undeclared' ? {} : mode === 'declines-snake-case'
		? { bytes: 'this probe reads no bytes', 'unknown-option': true, 'unknown-option:on_warning': 'the native spelling of onWarning' }
		: mode === 'cannot-split' ? { bytes: 'this probe reads no bytes', 'lone-surrogate': true, splitFrontMatter: 'this probe splits no file' }
		: mode === 'split-exception' || mode === 'ill-formed-split' ? { bytes: 'this probe reads no bytes', 'lone-surrogate': true, splitFrontMatter: true }
		: { bytes: 'this probe reads no bytes' } }
	: mode === 'wrong-id' ? { id: 'other', result: empty, warnings: [] }
	: mode === 'exception' || mode === 'split-exception' ? { id: request.id, exception: 'raised' }
	: mode === 'ill-formed-split' ? { id: request.id, split: { kind: { type: 'string', value: 'none' }, body: { type: 'code-units', value: 'd800' } } }
	: mode === 'malformed-instant' ? { id: request.id, result: instant('2024-02-30T00:00:00Z'), warnings: [] }
	: mode === 'year-zero' ? { id: request.id, result: instant('0000-01-01T00:00:00Z'), warnings: [] }
	: { id: request.id, result: empty, warnings: [] }
const answers = requests.map(request => JSON.stringify(answer(request)) + '\n').join('')
if (/^[1-9]$/.test(mode)) process.exitCode = Number(mode)
else if (mode === 'unterminated') process.stdout.write(answers.trimEnd())
else if (mode === 'invalid-utf8') process.stdout.write(Buffer.concat(requests.flatMap(({ id }) => [
	Buffer.from(`{"id":${JSON.stringify(id)},"result":{"type":"mapping","value":[[{"type":"string","value":"a"},{"type":"string","value":"`),
	Buffer.from([0xff]), Buffer.from('"}]]},"warnings":[]}\n')])))
else if (mode !== 'silent') process.stdout.write(answers)
