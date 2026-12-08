import { readFileSync, readdirSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { runGenerator } from '../generators/index.ts'
import { exampleOptions } from './options.ts'
import { integerToken, readJson, readTagged, tagMapping } from './wire.ts'
import { validate } from './schema.ts'
import { readSpec, type Example } from './spec.ts'
import type { CorpusValue } from '../corpus-values.ts'

interface Metadata {
	id: string
	rules: string[]
	from?: string[]
	rewritten?: true
	notes?: string
}

export interface Case extends Metadata, Omit<Example, 'input'> {
	specVersion: '2.1'
	examples?: string[]
	input: string | null
	rawBytes?: string
	repeatPartials?: Record<string, number>
}

type CaseFile = Omit<Case, 'input' | 'examples'> & {
	input?: string | null
	inputFile?: string
	generator?: { name: string; parameters: Record<string, unknown> }
}

type Supplement = Metadata & { examples: string[] }

export function loadFixture(directory: string, value: unknown, rows?: ReadonlyMap<string, Example>): Case {
	validate(value)
	const record = value as CaseFile | Supplement
	if ('examples' in record) {
		const { examples, ...metadata } = record
		const published = examples.map(id => {
			const row = rows?.get(id)
			if (!row) throw new Error(`unknown example ${id}`)
			return row
		})
		const [first] = published
		for (let i = 1; i < published.length; i++) {
			if (!isDeepStrictEqual(first, published[i])) throw new Error(`${examples[0]} and ${examples[i]} need separate supplements`)
		}
		const joined: CaseFile = { ...metadata, ...first, specVersion: '2.1' }
		validate(joined)
		return { ...materializeFixture(directory, joined), examples }
	}
	return materializeFixture(directory, record)
}

function materializeFixture(directory: string, c: CaseFile): Case {
	let input = c.input
	let options = c.options
	if (c.inputFile) {
		// Keep U+FEFF and reject damaged sidecar bytes, including on Windows.
		input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(join(directory, c.inputFile)))
	} else if (c.generator) {
		const generated = runGenerator(c.generator.name, c.generator.parameters)
		input = generated.input
		if (generated.partials) {
			if (options?.partials !== undefined || c.jsOptions !== undefined) throw new Error('conflicting partials sources')
			options = { ...options, partials: generated.partials as Record<string, CorpusValue> }
		}
	}
	if (c.repeatPartials) {
		const seeds = options?.partials
		if (!seeds || typeof seeds !== 'object' || Array.isArray(seeds)) throw new Error('repeatPartials needs options.partials')
		const partials: Record<string, CorpusValue> = { ...seeds }
		let total = 0
		for (const [name, count] of Object.entries(c.repeatPartials)) {
			total += count
			if (total > 131072) throw new Error('repeatPartials exceeds the fixture size bound')
			const seed = partials[name]
			if (typeof seed === 'string' && [...seed].length === 1) partials[name] = seed.repeat(count)
			else if (Array.isArray(seed) && seed.length === 1 && typeof seed[0] === 'number') partials[name] = Array(count).fill(seed[0])
			else throw new Error('repeatPartials needs a single character or a singleton numeric array')
		}
		options = { ...options, partials }
	}
	if (c.rawBytes !== undefined) {
		const lines = Buffer.from(c.rawBytes, 'hex').toString('latin1').split(/\r\n|\r|\n/)
		const invalid = lines.findIndex(line => !isUtf8(Buffer.from(line, 'latin1')))
		if (invalid < 0 || typeof input !== 'string' || input.split(/\r\n|\r|\n/).findIndex(line => !line.isWellFormed()) !== invalid)
			throw new Error('rawBytes and input must contain ill-formed text on the same first failing line')
	}
	if (input === undefined) throw new Error('missing input')
	if (typeof input === 'string') {
		const lines = input.split(/\r\n|\r|\n/)
		for (const outcome of Object.values(c.expect)) {
			for (const d of [outcome.error, ...(outcome.warnings ?? [])]) {
				if (!d?.line) continue
				const line = lines[d.line - 1]
				if (line === undefined) throw new Error(`diagnostic line ${d.line} outside document`)
				if (d.token && ![...line].slice(d.column! - 1).join('').startsWith(d.token)) {
					throw new Error(`diagnostic token absent at line ${d.line}, column ${d.column}`)
				}
			}
		}
	}
	// A coordinate or a count is an integer token: JSON.parse rounds 1.0000000000000001 to 1 before the schema sees it.
	for (const [mode, outcome] of Object.entries(c.expect)) {
		for (const d of [outcome.error, ...(outcome.warnings ?? [])])
			if (d) for (const coordinate of ['line', 'column']) integerToken(d, coordinate, `case.expect.${mode}: ${coordinate}`)
	}
	for (const name of Object.keys(c.repeatPartials ?? {})) integerToken(c.repeatPartials!, name, `case.repeatPartials.${name}`)
	for (const name of Object.keys(c.generator?.parameters ?? {})) integerToken(c.generator!.parameters, name, `case.generator.parameters.${name}`)
	if (c.jsOptions !== undefined) exampleOptions(c.jsOptions)
	// The options and each result read back under the probe wire's grammar, so the case data and the encoder agree
	// however the case came in.
	if (options !== undefined) readTagged(tagMapping(options, 'float'), 'case.options', true)
	for (const [mode, outcome] of Object.entries(c.expect))
		if (outcome.result) readTagged(tagMapping(outcome.result as Record<string, CorpusValue>, 'int'), `case.expect.${mode}.result`)
	return { ...c, input, options }
}

export function checkCoverage(cases: Case[], spec: ReturnType<typeof readSpec>) {
	const ids = new Set<string>()
	const covered = new Set<string>()
	const examples = new Set<string>()
	for (const c of cases) {
		if (ids.has(c.id)) throw new Error(`duplicate case ${c.id}`)
		ids.add(c.id)
		for (const id of c.rules) {
			if (!spec.rules.has(id)) throw new Error(`${c.id}: unknown rule ${id}`)
			covered.add(id)
		}
		for (const id of c.examples ?? []) {
			if (examples.has(id)) throw new Error(`duplicate supplement for ${id}`)
			examples.add(id)
		}
	}
	for (const id of spec.rules) if (!covered.has(id)) throw new Error(`uncovered rule ${id}`)
	for (const id of spec.examples.keys()) if (!examples.has(id)) throw new Error(`missing supplement for ${id}`)
}

// A case file as JSON. JSON.parse rounds a number before any check sees it, so each number keeps its spelling for the
// check that knows its role (wire.ts).
export const readCaseFile = readJson

export function loadSuite(corpusRoot: string) {
	const spec = readSpec(readFileSync(join(corpusRoot, '..', 'docs', 'lima-spec.md'), 'utf8'))
	const directory = join(corpusRoot, 'lima-2')
	const cases = readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(file => {
		try {
			const c = loadFixture(directory, readCaseFile(readFileSync(join(directory, file), 'utf8')), spec.examples)
			if (file !== c.id + '.json') throw new Error('filename must match id')
			return c
		} catch (cause) {
			throw new Error(`${file}: ${(cause as Error).message}`)
		}
	})
	checkCoverage(cases, spec)
	return { cases, spec }
}
