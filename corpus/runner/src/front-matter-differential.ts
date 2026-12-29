/**
 * Differential run of the split over the probe protocol: generated Markdown files through the TypeScript reference
 * and another implementation, compared on the whole split: its kind, its document and body, its positions and its
 * finding. A probe that declares it cannot split is asked nothing, and its files count as not expressible.
 *
 *   bun src/front-matter-differential.ts [--seeds 13,37] [--files N] --probe <command> [arguments...]
 *
 * The same seeds give the same files on every machine. Exits 1 on any difference, printing each.
 * [Protocol](../../lima-2/protocol.md)
 */
import { isDeepStrictEqual } from 'node:util'
import { differentialArguments, TYPESCRIPT_PROBE } from './lima-2/differential.ts'
import {
	probeExpresses, reportInexpressible, runSplits, splitProblem, splitRequirements, type Inexpressible, type SplitRequest,
} from './lima-2/protocol.ts'
import { seededRng } from './seeded-rng.ts'

/** Each shape a generated file has by its construction, and so the kind of its split. */
export const SHAPES = { 'no opener': 'none', unclosed: 'malformed', closed: 'present', 'closed with decoys': 'present' } as const
export type Shape = keyof typeof SHAPES

/**
 * The contexts that every run holds, each in its place: file n of a seed is built for context n modulo SLOT_PERIOD,
 * where there is one. A context that only chance would bring can leave the files when the generator changes.
 */
export const CONTEXTS = [
	'an indented --- in a folded block scalar', 'an indented --- in a literal block scalar', 'a padded closer at the end of the input',
	'a closer at the end of the input', 'an opener alone', 'an opener and its line break', 'an empty input',
] as const
export type Context = typeof CONTEXTS[number]
export const SLOT_PERIOD = 20
/** How many files of each seed a run of the gate generates. */
export const GATE_FILES = 5000

export interface MarkdownFile { text: string; shape: Shape; context?: Context }

// The domain of ordinary text: a line of text is a few of these units, more of them plain than not. No unit holds a
// hyphen, a CR or an LF, so a line of text is one line and never a fence line: only the shape of a file puts a fence
// into it.
const PLAIN = ['a', 'b', 'k', 'e', '1', ':', ' ', ' ', '.', '>', '|', '#', '*', '+', '_', '=', '~']
const BEYOND_PLAIN: Record<string, readonly string[]> = {
	'combining marks': ['e\u0301', 'a\u0308', '\u0301', '\u00e9'],
	controls: ['\t', '\u0000', '\u000b', '\u000c', '\u001c', '\u001f', '\u007f'],
	'line ends elsewhere': ['\u0085', '\u2028', '\u2029'],
	'whitespace beyond ASCII': ['\u00a0', '\u3000', '\ufeff'],
	supplementary: ['\u{1F600}', '\u{1D4B3}'],
}
// A lone surrogate of either half, in one file of eight. Such a file is not well-formed, and its split needs the
// feature lone-surrogate.
const LONE_SURROGATES = ['\ud800', '\udc00']

// A fence line is three hyphens and padding, the whole of its line. A near-fence is one with exactly one condition
// changed: its marker, the count of its hyphens, their standing in a row, what pads it, an indent, a prefix, or text
// after it.
const PADDING = [' ', '\t']
const NEAR_FENCES = ['marker', 'count', 'row', 'padding', 'indent', 'prefix', 'text after'] as const
const MARKERS = ['*', '+', '.', '_', '=', '~']
const OTHER_COUNTS = ['-', '--', '----', '-----']
const NOT_PADDING = ['\u000c', '\u000b', '\u00a0', '\u3000', '\u0085', '\u2028', '\u2029', '\u0000', '\ufeff']
const INDENTS = [' ', '  ', '    ', '\t']
// One byte order mark before the hyphens is a prefix on a later line only: the first line passes over it.
const PREFIXES = ['\ufeff\ufeff', 'a', '> ', '\u2028', '\u0085', '\u00a0']
const TAILS = ['lima', 'yaml', ' text', ' #', 'x', '\u2028---', '\u2029---', '\u0085---']
// A file keeps to one line break or mixes the three. Two in a row around a blank line can meet as CRLF, which
// leaves the blank line out and every other line as it is.
const BREAKS = ['\n', '\r\n', '\r']

/**
 * count Markdown files. Each has a shape first: no opener, an opener without a closer, a closed document, or a closed
 * document with near-fences in it. The shape places the fence lines, and only then are the characters chosen: the
 * padding of each fence, the condition that each near-fence changes, the units of each line of text, and the line
 * breaks. The first line may follow a byte order mark. A file of a context is built around what the context needs.
 */
export function* markdownFiles(seed: number, count: number): Generator<MarkdownFile> {
	const rng = seededRng(seed ^ 0xfe5ce)
	const chance = (share: number) => rng() < share
	const below = (limit: number) => Math.floor(rng() * limit)
	const pick = <T>(items: readonly T[]): T => items[below(items.length)]!
	for (let n = 0; n < count; n++) {
		const style = pick([...BREAKS, 'mixed'])
		const lineBreak = () => style === 'mixed' ? pick(BREAKS) : style
		const illFormed = chance(1 / 8)
		const classes = [...Object.values(BEYOND_PLAIN), ...(illFormed ? [LONE_SURROGATES, LONE_SURROGATES] : [])]
		const tails = illFormed ? [...TAILS, ...LONE_SURROGATES] : TAILS
		const unit = () => pick(chance(0.6) ? PLAIN : pick(classes))
		const text = () => Array.from({ length: below(7) }, unit).join('')
		const padded = (length: number) => Array.from({ length }, () => pick(PADDING)).join('')
		const padding = () => padded(chance(0.6) ? 0 : 1 + below(8))
		const fence = () => '---' + padding()
		const nearFence = (first = false) => {
			switch (pick(NEAR_FENCES)) {
				case 'marker': return pick(MARKERS).repeat(3) + padding()
				case 'count': return pick(OTHER_COUNTS) + padding()
				case 'row': {
					// The three hyphens with one of them replaced, or with something between them: a space, a tab or a unit
					// of text.
					const other = () => chance(0.5) ? pick(PADDING) : unit()
					const replaced = [0, 1, 2].map(place => () => ['-', '-', '-'].with(place, other()).join(''))
					const apart = [() => '-' + other() + '--', () => '--' + other() + '-', () => '-' + other() + '-' + other() + '-']
					return pick([...replaced, ...apart])() + padding()
				}
				case 'padding': return '---' + padding() + pick(NOT_PADDING) + padding()
				case 'indent': return pick(INDENTS) + fence()
				case 'prefix': return pick(first ? PREFIXES : ['\ufeff', ...PREFIXES]) + fence()
				case 'text after': return fence() + pick(tails)
			}
		}
		// The first line of a file, at times after a byte order mark, which leaves it what it is.
		const afterMark = (line: string) => chance(0.25) ? '\ufeff' + line : line
		const opener = () => afterMark(fence())
		const several = (most: number, line: () => string) => Array.from({ length: below(most + 1) }, line)
		// A line between the fences: text, or a near-fence as a decoy. A line of the body, or after a first line that
		// opens nothing, can be a fence line as well.
		const enclosed = () => chance(0.5) ? text() : nearFence()
		const free = () => pick([text, text, nearFence, fence])()
		const blockScalar = (indicator: string) => [...several(2, text), 'k: ' + indicator, pick(INDENTS) + fence(), ...several(2, enclosed)]
		const context: Context | undefined = CONTEXTS[n % SLOT_PERIOD]
		const file = (shape: Shape, lines: string[], lineBreakAtEnd = chance(0.5)): MarkdownFile =>
			({ text: lines.map((line, i) => i === 0 ? line : lineBreak() + line).join('') + (lineBreakAtEnd ? lineBreak() : ''), shape, context })

		switch (context) {
			case 'an indented --- in a folded block scalar':
				yield file('closed with decoys', [opener(), ...blockScalar('>'), fence(), ...several(4, free)])
				continue
			case 'an indented --- in a literal block scalar':
				yield file('closed with decoys', [opener(), ...blockScalar('|'), fence(), ...several(4, free)])
				continue
			case 'a padded closer at the end of the input':
				yield file('closed', [opener(), ...several(4, text), '---' + padded(1 + below(8))], false)
				continue
			case 'a closer at the end of the input':
				yield file('closed', [opener(), ...several(4, text), '---'], false)
				continue
			case 'an opener alone':
				yield file('unclosed', [opener()], false)
				continue
			case 'an opener and its line break':
				yield file('unclosed', [opener()], true)
				continue
			case 'an empty input':
				yield file('no opener', [''], false)
				continue
		}
		const shape = pick(Object.keys(SHAPES) as Shape[])
		switch (shape) {
			case 'no opener':
				yield file(shape, [chance(0.6) ? afterMark(nearFence(true)) : text(), ...several(8, free)])
				break
			case 'unclosed':
				yield file(shape, [opener(), ...several(8, enclosed)])
				break
			case 'closed':
				yield file(shape, [opener(), ...several(6, text), fence(), ...several(5, free)])
				break
			case 'closed with decoys':
				yield file(shape, [opener(), ...several(4, enclosed), nearFence(), ...several(4, enclosed), fence(), ...several(5, free)])
				break
		}
	}
}

export interface SplitTally { files: number; differences: string[]; kinds: Map<string, number>; inexpressible: Inexpressible[] }

/**
 * Split the files of each seed through the reference, the TypeScript probe, and through the given probe, and list
 * where the two differ. A file whose split by the reference is not of the kind that its shape gives is a difference
 * as well: the generator places the fence lines itself and shares no code with a splitter.
 */
export function compareSplits(probe: readonly string[], seeds: number[], files: number, reference: readonly string[] = TYPESCRIPT_PROBE): SplitTally {
	const { expresses, inexpressible } = probeExpresses(probe)
	const generated = seeds.flatMap(seed => Array.from(markdownFiles(seed, files),
		({ text, shape }, i) => ({ shape, request: { id: `${seed}/${i}`, entry: 'splitFrontMatter', text } satisfies SplitRequest })))
		.filter(({ request }) => expresses(request.id, splitRequirements(request)))
	const requests = generated.map(({ request }) => request)
	const expected = runSplits(reference, requests)
	const actual = runSplits(probe, requests)
	const tally: SplitTally = { files: requests.length, differences: [], kinds: new Map(), inexpressible: inexpressible() }
	generated.forEach(({ shape, request }, i) => {
		const kind = 'split' in expected[i] ? expected[i].split.kind : 'exception'
		tally.kinds.set(kind, (tally.kinds.get(kind) ?? 0) + 1)
		// Each side passes the common checks first, so an exception fails the run even when both sides agree on it.
		const problem = splitProblem(expected[i], request) ?? splitProblem(actual[i], request)
			?? (kind === SHAPES[shape] ? undefined : `the file is built as ${shape}, which splits as ${SHAPES[shape]}`)
		if (problem || !isDeepStrictEqual(expected[i], actual[i])) tally.differences.push(
			`${request.id}, file ${JSON.stringify(request.text)}\n${problem ? `  ${problem}\n` : ''}` +
			`  reference ${JSON.stringify(expected[i])}\n  probe     ${JSON.stringify(actual[i])}`)
	})
	return tally
}

if (import.meta.main) {
	const { seeds, count, probe } = differentialArguments(process.argv.slice(2), 'src/front-matter-differential.ts', '--files', GATE_FILES, false)
	const tally = compareSplits(probe, seeds, count)
	const declined = reportInexpressible(tally.inexpressible)
	const kinds = [...tally.kinds].sort(([a], [b]) => a < b ? -1 : 1).map(([kind, n]) => `, ${kind} ${n}`).join('')
	console.log(`${tally.files} files, ${declined} not expressible${kinds}`)
	for (const difference of tally.differences.slice(0, 20)) console.error(difference)
	console.log(`${tally.differences.length} differences from the TypeScript reference`)
	if (tally.differences.length) process.exitCode = 1
}
