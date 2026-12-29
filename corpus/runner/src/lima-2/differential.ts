/**
 * Differential run over the probe protocol: generated documents through the TypeScript reference and another
 * implementation, compared on value, selected error and warnings. Messages are binding prose and stay out of the
 * comparison. The documents come from the YAML claim test's generator, each followed by a few entries with
 * references and a set of typed partials, so References evaluation meets realistic front matter, from a generator
 * that combines wide whitespace with malformed structure, and from the grammar non-strict Lima shares with YAML.
 *
 *   bun src/lima-2/differential.ts [--explore] [--output DIRECTORY] [--seeds 13,37] [--documents N] --probe <command> [arguments...]
 *
 * The same seeds give the same documents on every machine. Exits 1 on any difference, reporting one representative document per signature.
 */
import { randomInt } from 'node:crypto'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { combinedDocuments } from '../../../../compat/test/combining-generator.ts'
import { generatedDocuments } from '../../../../compat/test/frontmatter-generator.ts'
import { sharedDocuments } from '../../../../compat/test/shared-generator.ts'
import { seededRng, type Rng } from '../seeded-rng.ts'
import { corpusDirectory, openCapture, outputDirectory, type Difference, type Group, type ReplayFailure } from './capture.ts'
import { float, int, type FixtureValue } from './fixture.ts'
import { caseCalls, REPLAY_TIMEOUT_MS, requirements, runProbe, type Response } from './protocol.ts'
import { compareReplies, linesOf, outcomeName, reduceDocument } from './reduction.ts'
import { loadSuite } from './suite.ts'
import { isInteger } from './wire.ts'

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

export interface Generated { document: string; partials: Record<string, FixtureValue>; corpusCase?: string }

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
export function requests(generated: Generated, name: string) {
	const { document: text, partials } = generated
	const calls = [true, false].flatMap(strict => [
		{ id: `${name} parse ${strict ? 'strict' : 'non-strict'}`, entry: 'parse' as const, text, options: { partials }, strict },
		{ id: `${name} parseCore ${strict ? 'strict' : 'non-strict'}`, entry: 'parseCore' as const, text, strict },
	])
	for (const call of calls) if (requirements(call).length) throw new Error(`${call.id} needs ${requirements(call).join(', ')}`)
	return calls
}

// A byte insertion at a character boundary keeps all original UTF-8 bytes.
function mutate(text: string, rng: Rng): string {
	if (text.length && rng() < 0.5) {
		const lines = linesOf(text)
		const i = Math.floor(rng() * lines.length)
		if (rng() < 0.5) lines.splice(i, 1)
		else lines.splice(i, 0, lines[i])
		return lines.join('')
	}
	const bytes = Buffer.from(text)
	let at = Math.floor(rng() * (bytes.length + 1))
	while ((bytes[at] & 0xc0) === 0x80) at--
	const byte = Buffer.from([Math.floor(rng() * 128)])
	return Buffer.concat([bytes.subarray(0, at), byte, bytes.subarray(at)]).toString('utf8')
}

function corpusInputs() {
	const { cases } = loadSuite(dirname(corpusDirectory))
	return cases.sort((a, b) => a.id < b.id ? -1 : 1).flatMap(c => {
		if (typeof c.input !== 'string' || !c.input.isWellFormed()) return []
		const portable = caseCalls(c).every(({ request }) => request.bytes !== undefined || requirements(request).length === 0)
		if (!portable) return []
		const partials = c.options?.partials ?? {}
		if (typeof partials !== 'object' || Array.isArray(partials)) throw new Error(`${c.id}: expected a partials mapping`)
		return [{ id: c.id, input: c.input, partials }]
	})
}

export function* mutations(seed: number, inputs = corpusInputs()): Generator<Generated> {
	const rng = seededRng(seed)
	for (const { id, input, partials } of inputs) yield { corpusCase: id, document: mutate(input, rng), partials }
}

export function schedule(seed: number, index: number, generated: Generated) {
	const { corpusCase, partials } = generated
	const origin = { seed, index, corpusCase }
	return requests(generated, `${seed}/${index}`).map(request => ({ request, origin, partials }))
}

export function groupDifference(groups: Map<string, Group>, signature: Group['signature'], difference: Difference) {
	const key = JSON.stringify(signature)
	const group: Group = groups.get(key) ?? { signature, shortest: difference, count: 0, paths: [] }
	group.count++
	if (group.paths.length < 3 && !group.paths.some(path => isDeepStrictEqual(path, difference.path)))
		group.paths.push(difference.path)
	if (Buffer.byteLength(difference.request.text) < Buffer.byteLength(group.shortest.request.text)) group.shortest = difference
	groups.set(key, group)
	return group
}

export function compareBatches(probe: readonly string[], batches: ReturnType<typeof schedule>[], output?: string) {
	const groups = new Map<string, Group>(), outcomes = new Map<string, number>()
	let capture: ReturnType<typeof openCapture> | undefined
	let requests = 0, differences = 0
	for (const batch of batches) {
		const calls = batch.map(item => item.request)
		const expected = runProbe(TYPESCRIPT_PROBE, calls), actual = runProbe(probe, calls)
		batch.forEach((item, i) => {
			const { request } = item
			const outcome = `${request.entry} ${outcomeName(expected[i])}`
			outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)
			const differs = compareReplies(probe, request, expected[i], actual[i])
			if (!differs) return
			const difference = { ...item, reference: expected[i], actual: actual[i], path: differs.path }
			const group = groupDifference(groups, differs.signature, difference)
			if (output !== undefined) {
				capture ??= openCapture(output)
				capture.original(difference, group)
			}
			differences++
		})
		requests += calls.length
	}
	return { requests, differences, outcomes, groups, capture }
}

export function compareProbes(probe: readonly string[], seeds: number[], documents: number, chunk = 5000,
	options: { explore?: boolean; output?: string } = {}) {
	const inputs = options.explore ? corpusInputs() : []
	// Every request is produced first, so the decoder has read each of them before a probe is started.
	const batches = seeds.flatMap(seed => {
		const all = [...differentialDocuments(seed, documents), ...mutations(seed, inputs)]
		return Array.from({ length: Math.ceil(all.length / chunk) }, (_, n) =>
			all.slice(n * chunk, (n + 1) * chunk).flatMap((doc, i) => schedule(seed, n * chunk + i, doc)))
	})
	return compareBatches(probe, batches, options.output)
}

export function reduceGroup(group: Group, limit?: number, replay = runProbe) {
	let shortest = group.shortest, failed = 0
	let firstFailure: ReplayFailure | undefined
	const { probe } = group.signature
	const reduction = reduceDocument(shortest.request.text, text => {
		const request = { ...shortest.request, text }
		let reference: Response, actual: Response
		let side: ReplayFailure['side'] = 'TypeScript'
		try {
			reference = replay(TYPESCRIPT_PROBE, [request], REPLAY_TIMEOUT_MS)[0]
			side = 'probe'
			actual = replay(probe, [request], REPLAY_TIMEOUT_MS)[0]
		} catch (error) {
			failed++
			firstFailure ??= { side, message: (error as Error).message.split(/[\r\n]/, 1)[0] }
			return false
		}
		const differs = compareReplies(probe, request, reference, actual)
		if (!differs || !isDeepStrictEqual(differs.signature, group.signature)) return false
		shortest = { ...shortest, request, reference, actual, path: differs.path }
		return true
	}, limit)
	return { ...reduction, shortest, failed, firstFailure }
}

// Counts set the reduction budget's priority. The key is the signature's JSON, independent of discovery order.
export function* groupReports({ groups, capture }: ReturnType<typeof compareBatches>, replay = runProbe) {
	const ranked = [...groups].sort(([a, left], [b, right]) => right.count - left.count || (a < b ? -1 : a > b ? 1 : 0))
	for (const [i, [key, group]] of ranked.entries()) {
		const summary = `${key} ${group.count} difference${group.count === 1 ? '' : 's'}, paths ${JSON.stringify(group.paths)}`
		if (i >= 10) {
			yield `${summary}, not reduced, document ${JSON.stringify(group.shortest.request.text)}`
			continue
		}
		const reduced = reduceGroup(group, undefined, replay)
		const { failed, firstFailure } = reduced
		let status = `${failed} failed`
		if (firstFailure) status = `${failed} replay${failed === 1 ? '' : 's'} failed, first: ${firstFailure.message} (${firstFailure.side})`
		else if (!reduced.limited) status += ' (single-byte minimal)'
		if (reduced.limited) status += ' (limit reached)'
		capture?.candidate(`candidate-${i + 1}`, group, reduced.shortest, TYPESCRIPT_PROBE, reduced)
		yield `${summary}, ${reduced.attempts} replay pairs, ${status}, document ${JSON.stringify(reduced.document)}`
	}
}

/** The seeds of a differential run of the gate. */
export const GATE_SEEDS: readonly number[] = [13, 37, 61, 97]

export function explorationSeeds(): number[] {
	const seeds = new Set<number>()
	while (seeds.size < GATE_SEEDS.length) seeds.add(randomInt(0x100000000))
	return [...seeds]
}

/**
 * The command line of a differential run: its seeds, how many documents or files each seed generates, under the
 * option that names them, and the probe. A seed is the decimal spelling of an integer that the generators tell apart,
 * one of 32 bits, and names its documents in a request id, so no seed comes twice. A count is a positive safe integer.
 */
export function differentialArguments(args: string[], script: string, countOption: string, count: number, acceptsExploration: boolean) {
	const extra = acceptsExploration ? ' [--explore] [--output DIRECTORY]' : ''
	const usage = () => new Error(`usage: bun ${script}${extra} [--seeds 13,37] [${countOption} N] --probe <command> [arguments...]`)
	const probeAt = args.indexOf('--probe')
	const probe = probeAt < 0 ? [] : args.slice(probeAt + 1)
	const options = probeAt < 0 ? args : args.slice(0, probeAt)
	let seeds: number[] | undefined, output: string | undefined, explore = false
	for (let i = 0; i < options.length; i++) {
		const option = options[i]
		if (acceptsExploration && option === '--explore') {
			explore = true
			continue
		}
		const value = options[++i] ?? ''
		if (option === '--seeds' && value.split(',').every(seed => isInteger(seed, 0, 0xffffffff))) seeds = value.split(',').map(Number)
		else if (option === countOption && isInteger(value, 1, Number.MAX_SAFE_INTEGER)) count = Number(value)
		else if (acceptsExploration && option === '--output' && value && !value.startsWith('--')) output = outputDirectory(value)
		else throw usage()
	}
	seeds ??= explore ? explorationSeeds() : [...GATE_SEEDS]
	if (new Set(seeds).size < seeds.length) throw new Error(`--seeds names a seed twice: ${seeds.join(',')}`)
	if (probe.length === 0) throw new Error('--probe needs a command')
	return { seeds, count, probe, ...(explore && { explore }), ...(output && { output }) }
}

if (import.meta.main) {
	const { seeds, count, probe, explore, output } = differentialArguments(process.argv.slice(2), 'src/lima-2/differential.ts', '--documents', 2000, true)
	console.log(`--seeds ${seeds.join(',')}`)
	const tally = compareProbes(probe, seeds, count, undefined, { explore, output })
	const outcomes = [...tally.outcomes].sort(([a], [b]) => a < b ? -1 : 1).map(([k, n]) => `${k} ${n}`).join(', ')
	console.log(`${tally.requests / 4} documents, ${tally.requests} calls: ${outcomes}`)
	for (const line of groupReports(tally)) console.error(line)
	if (tally.capture) console.log(`Capture: ${tally.capture.run}`)
	console.log(`${tally.differences} differences from the TypeScript reference`)
	if (tally.differences) process.exitCode = 1
}
