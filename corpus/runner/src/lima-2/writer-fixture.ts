import { decode, integer, ordered, type FixtureValue } from './fixture.ts'
import { validate } from './schema.ts'
import { WIRE_DEPTH, wireDepth, type Tagged } from './wire.ts'
import { writerHostFeature } from './writer-host.ts'

export type WriterPath = (string | number)[]
export type WriterIssue = { code: 'INVALID_VALUE' | 'RESOURCE_LIMIT'; path: WriterPath }
export type WriterOutcome = { text: string } | { callError: true } | { hostException: true } |
	{ error: WriterIssue }

export type WriterRequest = { id: string; entry: 'stringifyCore' } &
	({ args: Tagged[] } | { host: string; reading?: Tagged })
export interface WriterCase {
	id: string
	rules: string[]
	request: WriterRequest
	expect: WriterOutcome
}

type WrittenOutcome = Exclude<WriterOutcome, { error: WriterIssue }> | { generatedText: true } |
	{ error: Omit<WriterIssue, 'path'> & { path: (string | { $type: 'int'; value: string })[] } }
type WrittenCall = { expect: WrittenOutcome } & ({ args: FixtureValue[] } |
	{ host: string; reading?: FixtureValue } | { generator: Generator })
type Generator = { name: string; parameters: Record<string, unknown> }
export const writerMaxima = {
	'root entries': 128, 'depth': 16, 'key length': 128, 'string length': 16384, 'UTF-8 bytes': 65536,
}
type Bound = keyof typeof writerMaxima

// Golden inputs and text use the declared boundary, independently of the writer. The case selects its verdict.
function boundary(generator: Generator, id: string): { value: FixtureValue; text: string } {
	const { name, parameters: { bound, offset, malformed, following, ...extra } } = generator
	if (name !== 'writer-boundary') throw new Error(`${id}: unknown writer generator ${name}`)
	if (typeof bound !== 'string' || !Object.hasOwn(writerMaxima, bound)) throw new Error(`${id}: unknown writer bound ${bound}`)
	if (Object.keys(extra).length) throw new Error(`${id}: unknown writer generator parameters ${Object.keys(extra).join(', ')}`)
	if (malformed !== undefined && (malformed !== 'true' || bound !== 'key length' && bound !== 'string length'))
		throw new Error(`${id}: malformed is only available for key and string lengths`)
	if (following !== undefined && (bound !== 'UTF-8 bytes' || following !== 'block' && following !== 'invalid'))
		throw new Error(`${id}: following is only available for the byte bound`)
	const count = writerMaxima[bound as Bound] + integer(offset, `${id}: offset`, -1, 1)
	switch (bound as Bound) {
		case 'root entries': {
			const keys = Array.from({ length: count }, (_, i) => `k${i}`)
			return { value: ordered(keys.map(key => [key, null])), text: keys.map(key => `${key}: null\n`).join('') }
		}
		case 'depth': {
			let child = ordered([])
			for (let i = 1; i < count; i++) child = ordered([['k', child]])
			const lines = Array.from({ length: count }, (_, i) => `${'  '.repeat(i)}${i === 0 ? 'v' : 'k'}:`)
			return { value: ordered([['v', child]]), text: lines.join('\n') + ' {}\n' }
		}
		case 'key length': {
			const key = '𐐀'.repeat(count - 1) + (malformed ? '\ud800' : '𐐀')
			return { value: ordered([[key, null]]), text: `${key}: null\n` }
		}
		case 'string length': {
			const value = 'a'.repeat(count - 1) + (malformed ? '\ud800' : '𐐀')
			return { value: { v: value }, text: `v: ${value}\n` }
		}
		case 'UTF-8 bytes': {
			const zeros = Math.floor((count - 6) / 6)
			const tail = 'a'.repeat(count - 6 - zeros * 6)
			const v = '\0'.repeat(zeros) + tail
			const value: FixtureValue = following === 'block' ? { v, later: { bad: [[null]] } }
				: following === 'invalid' ? { v, later: '\udfff' } : { v }
			return { value, text: `v: "${'\\u0000'.repeat(zeros)}${tail}"\n` }
		}
	}
}

export function loadWriterCase(value: unknown): WriterCase {
	validate(value)
	const { id, rules, writer } = value as { id: string; rules: string[]; writer: WrittenCall }
	if (writer === undefined) throw new Error(`${id}: missing writer call`)
	const base = { id, entry: 'stringifyCore' as const }
	if ('reading' in writer && !('host' in writer)) throw new Error(`${id}: reading needs a host fixture`)
	const generated = 'generator' in writer ? boundary(writer.generator, id) : undefined
	let request: WriterRequest
	if ('host' in writer) {
		writerHostFeature(writer.host)
		const reading = writer.reading === undefined ? undefined : decode(writer.reading, `${id}: reading`, 'writer')
		if (reading?.type !== ('text' in writer.expect ? 'mapping' : undefined))
			throw new Error(`${id}: a successful host call supplies its reading as a mapping`)
		request = { ...base, host: writer.host, ...(reading === undefined ? {} : { reading }) }
	} else {
		const args = 'args' in writer ? writer.args : [generated!.value]
		request = { ...base, args: args.map((arg, i) => decode(arg, `${id}: args[${i}]`, 'writer')) }
	}
	if (wireDepth(request) > WIRE_DEPTH) throw new Error(`${id}: writer request exceeds the wire depth of ${WIRE_DEPTH}`)
	const written = writer.expect
	if ('generatedText' in written && !generated) throw new Error(`${id}: generatedText needs a generator`)
	if ('hostException' in written && !('host' in request)) throw new Error(`${id}: hostException needs a host fixture`)
	const expect = 'generatedText' in written ? { text: generated!.text } : written
	if ('text' in expect && !expect.text.isWellFormed()) throw new Error(`${id}: expected text must be well-formed`)
	if ('error' in expect) {
		const path = expect.error.path.map((part, i) => typeof part === 'string' ? part :
			integer(part.value, `${id}: error.path[${i}]`, 0, Number.MAX_SAFE_INTEGER))
		return { id, rules, request, expect: { error: { ...expect.error, path } } }
	}
	return { id, rules, request, expect }
}
