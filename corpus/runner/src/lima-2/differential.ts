/**
 * Differential run over the probe protocol: generated documents through the TypeScript reference and another
 * implementation, compared on value, selected error and warnings. Messages are binding prose and stay out of the
 * comparison. The documents come from the YAML claim test's generator, each followed by a few entries with
 * references and a set of typed partials, so References evaluation meets realistic front matter, from a generator
 * that combines wide whitespace with malformed structure, and from the grammar non-strict Lima shares with YAML.
 *
 *   bun src/lima-2/differential.ts [--seeds 13,37] [--documents N] --probe <command> [arguments...]
 *
 * The same seeds give the same documents on every machine. Exits 1 on any difference, printing each.
 */
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { combinedDocuments } from '../../../../compat/test/combining-generator.ts'
import { generatedDocuments } from '../../../../compat/test/frontmatter-generator.ts'
import { sharedDocuments } from '../../../../compat/test/shared-generator.ts'
import { seededRng, type Rng } from '../seeded-rng.ts'
import { float, int, type FixtureValue } from './fixture.ts'
import { requirements, responseProblem, runProbe, type Request, type Response, type WireDiagnostic } from './protocol.ts'
import { canonical, isInteger } from './wire.ts'

export const TYPESCRIPT_PROBE = [process.execPath, join(import.meta.dirname, 'typescript-probe.ts')] as const

const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!

// Names the claim generator defines, names it never defines, and the entries added below.
const DOCUMENT_TOKENS = ['${topic0}', '${topic1}', '${topic2}', '${topic0.topic1}', '${topic1.topic0}', '${山0}',
	'${deck/0}', '${topic0.deck/1}', '${2032}', '${true}', '${missing}', '${r0}', '${r1}', '${r2}', '${r1.a}', '${r0.a}']
const PARTIAL_TOKENS = ['$(p)', '$(p.k)', '$(p.list)', '$(p.k.k)', '$(p.k/s)', '$(n)', '$(f)', '$(d)', '$(people/a)', '$(gone)']
const OTHER = ['$$', '$${topic0}', '${', '$(', '${topic0', '$']

// The partials are values as a fixture writes them (fixture.ts): an integer and a float by their spelling.
// Supplied floats interpolate in ECMAScript notation (§9.3), including at both notation thresholds.
const FLOATS: FixtureValue[] = ['2.5', '3.0', '1e21', '1e20', '1e-7', '0.000001', '123456789.125', '5e-324', '-0.5', '1.7976931348623157e308']
	.map(float)
const SCALARS: FixtureValue[] = [
	'text', 'line ${topic0}', '', int('7'), int('-9007199254740991'), ...FLOATS, true, null,
	{ $type: 'instant', value: '2032-08-03T08:45:14Z' }, { $type: 'instant', value: '0050-03-01T00:00:00Z' },
]

function partialValue(rng: Rng, depth: number): FixtureValue {
	if (depth === 0 || rng() < 0.5) return pick(rng, SCALARS)
	if (rng() < 0.5) return Array.from({ length: Math.floor(rng() * 4) }, () => pick(rng, SCALARS))
	return { k: partialValue(rng, depth - 1), list: [pick(rng, SCALARS), pick(rng, SCALARS)], s: pick(rng, SCALARS) }
}

function token(rng: Rng): string {
	const r = rng()
	return r < 0.55 ? pick(rng, DOCUMENT_TOKENS) : r < 0.9 ? pick(rng, PARTIAL_TOKENS) : pick(rng, OTHER)
}

// One entry per call, in the inline, flow, block sequence and literal forms that carry active text.
function referenceEntry(rng: Rng, name: string): string[] {
	switch (pick(rng, ['pure', 'text', 'flow', 'map', 'items', 'literal', 'quoted'])) {
		case 'pure': return [`${name}: ${token(rng)}`]
		case 'text': return [`${name}: see ${token(rng)} and ${token(rng)}${pick(rng, ['', '.', ' # note'])}`]
		case 'flow': return [`${name}: [${token(rng)}, x, ${token(rng)}]`]
		case 'map': return [`${name}: {a: ${token(rng)}, b: ${pick(rng, ['1', 'two', token(rng)])}}`]
		case 'items': return [`${name}:`, `  - ${token(rng)}`, `  - a: ${token(rng)}`, `    b: text ${token(rng)}`]
		case 'literal': return [`${name}: ${pick(rng, ['|', '|-'])}`, `  ${token(rng)}`, `  ^^${token(rng)} end`]
		default: return [`${name}: "${token(rng)}"`]
	}
}

export interface Generated { document: string; partials: Record<string, FixtureValue> }

// count documents from the YAML claim test's generator with reference entries, then count that combine wide
// whitespace with comments, quotes, closers, keys, items and block scalars, then count from the grammar non-strict
// Lima shares with YAML: folded block scalars, loose date-times and implicit pairs. Each comes with a set of typed
// partials.
export function* differentialDocuments(seed: number, count: number): Generator<Generated> {
	const rng = seededRng(seed ^ 0x5eed)
	const partials = (): Record<string, FixtureValue> => ({
		p: partialValue(rng, 3), n: int(String(Math.floor(rng() * 2000) - 1000)), f: pick(rng, FLOATS),
		d: { $type: 'instant', value: '2024-02-29T23:59:59Z' }, 'people/a': partialValue(rng, 1),
	})
	for (const { source } of generatedDocuments(seed, count)) {
		const newline = /\r\n?|\n/.exec(source)?.[0] ?? '\n'
		const lines: string[] = []
		const entries = Math.floor(rng() * 4)
		for (let i = 0; i < entries; i++) lines.push(...referenceEntry(rng, `r${i}`))
		const document = lines.length === 0 ? source
			: source + (source === '' || /[\r\n]$/.test(source) ? '' : newline) + lines.join(newline)
		yield { document, partials: partials() }
	}
	for (const document of combinedDocuments(seed, count)) yield { document, partials: partials() }
	for (const { source } of sharedDocuments(seed, count)) yield { document: source, partials: partials() }
}

// Every generated call is one any binding can express: well-formed text and typed Lima values.
export function requests(generated: Generated, name: string): Request[] {
	const { document: text, partials } = generated
	const calls = [true, false].flatMap(strict => [
		{ id: `${name} parse ${strict ? 'strict' : 'non-strict'}`, entry: 'parse' as const, text, options: { partials }, strict },
		{ id: `${name} parseCore ${strict ? 'strict' : 'non-strict'}`, entry: 'parseCore' as const, text, strict },
	])
	for (const call of calls) if (requirements(call).length) throw new Error(`${call.id} needs ${requirements(call).join(', ')}`)
	return calls
}

// The observable outcome without binding prose: a result in canonical form, the error's fields or a call error, and
// the warnings. runProbe has already rejected a malformed response, and responseProblem an exception.
export function comparable(response: Response): unknown {
	const fields = ({ message: _, ...rest }: WireDiagnostic) => rest
	if ('exception' in response) return undefined
	if ('result' in response) return { result: canonical(response.result), warnings: response.warnings.map(fields) }
	if ('error' in response) return { error: fields(response.error), warnings: response.warnings.map(fields) }
	return { callError: true, warnings: response.warnings.map(fields) }
}

const outcomeName = (response: Response): string =>
	'error' in response ? response.error.code ?? 'error' : Object.keys(response).find(key => key !== 'id')!

export interface Tally { requests: number; differences: string[]; outcomes: Map<string, number> }

export function compareProbes(probe: readonly string[], seeds: number[], documents: number, chunk = 5000): Tally {
	const tally: Tally = { requests: 0, differences: [], outcomes: new Map() }
	// Every request is produced first, so the decoder has read each of them before a probe is started.
	const batches = seeds.flatMap(seed => {
		const all = [...differentialDocuments(seed, documents)]
		return Array.from({ length: Math.ceil(all.length / chunk) }, (_, n) => ({
			seed, batch: all.slice(n * chunk, (n + 1) * chunk).flatMap((generated, i) => requests(generated, `${seed}/${n * chunk + i}`)),
		}))
	})
	for (const { seed, batch } of batches) {
		const expected = runProbe(TYPESCRIPT_PROBE, batch)
		const actual = runProbe(probe, batch)
		batch.forEach((request, i) => {
			const outcome = `${request.entry} ${outcomeName(expected[i])}`
			tally.outcomes.set(outcome, (tally.outcomes.get(outcome) ?? 0) + 1)
			// Each side passes the common checks first, so an exception fails the run even when both sides agree on it.
			const problem = responseProblem(expected[i], request) ?? responseProblem(actual[i], request)
			if (problem || !isDeepStrictEqual(comparable(expected[i]), comparable(actual[i]))) tally.differences.push(
				`seed ${seed}, ${request.id}, strict ${request.strict}, document ${JSON.stringify(request.text)}\n` +
				`${problem ? `  ${problem}\n` : ''}  TypeScript ${JSON.stringify(expected[i])}\n  probe      ${JSON.stringify(actual[i])}`)
		})
		tally.requests += batch.length
	}
	return tally
}

/** The seeds of a differential run of the gate. */
export const GATE_SEEDS: readonly number[] = [13, 37, 61, 97]

/**
 * The command line of a differential run: its seeds, how many documents or files each seed generates, under the
 * option that names them, and the probe. A seed is the decimal spelling of an integer that the generators tell apart,
 * one of 32 bits, and names its documents in a request id, so no seed comes twice. A count is a positive safe integer.
 */
export function differentialArguments(args: string[], script: string, countOption: string, count: number) {
	const usage = () => new Error(`usage: bun ${script} [--seeds 13,37] [${countOption} N] --probe <command> [arguments...]`)
	const probeAt = args.indexOf('--probe')
	const probe = probeAt < 0 ? [] : args.slice(probeAt + 1)
	const options = probeAt < 0 ? args : args.slice(0, probeAt)
	let seeds = [...GATE_SEEDS]
	for (let i = 0; i < options.length; i += 2) {
		const value = options[i + 1] ?? ''
		if (options[i] === '--seeds' && value.split(',').every(seed => isInteger(seed, 0, 0xffffffff))) seeds = value.split(',').map(Number)
		else if (options[i] === countOption && isInteger(value, 1, Number.MAX_SAFE_INTEGER)) count = Number(value)
		else throw usage()
	}
	if (new Set(seeds).size < seeds.length) throw new Error(`--seeds names a seed twice: ${seeds.join(',')}`)
	if (probe.length === 0) throw new Error('--probe needs a command')
	return { seeds, count, probe }
}

if (import.meta.main) {
	const { seeds, count, probe } = differentialArguments(process.argv.slice(2), 'src/lima-2/differential.ts', '--documents', 2000)
	const tally = compareProbes(probe, seeds, count)
	const outcomes = [...tally.outcomes].sort(([a], [b]) => a < b ? -1 : 1).map(([k, n]) => `${k} ${n}`).join(', ')
	console.log(`${tally.requests / 4} documents, ${tally.requests} calls: ${outcomes}`)
	for (const difference of tally.differences.slice(0, 20)) console.error(difference)
	console.log(`${tally.differences.length} differences from the TypeScript reference`)
	if (tally.differences.length) process.exitCode = 1
}
