import { readFileSync, readdirSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { join } from 'node:path'
import { runGenerator } from '../generators/index.ts'
import { decodeMapping, integer, position, type FixtureValue } from './fixture.ts'
import { exampleOptions } from './options.ts'
import { validate } from './schema.ts'
import { readSpec } from './spec.ts'

/** An expected diagnostic: exactly its structured §10 fields. */
export interface Diagnostic {
	code: string
	line?: number
	column?: number
	token?: string
	key?: string
	partial?: string
	path?: string
}

/** An expected outcome. The result holds its members as the fixture writes them; fixture.ts decodes them. */
export interface Outcome {
	result?: Record<string, FixtureValue>
	error?: Diagnostic
	callError?: true
	warnings?: Diagnostic[]
}

export type Expectations = { both: Outcome } | { strict: Outcome; nonStrict: Outcome; asCalled?: Outcome } | { asCalled: Outcome }

/** The options of a call by name, as the fixture writes them. */
export type Options = Record<string, FixtureValue>

/**
 * A position at which the specification shows a case. A table of changed readings also shows what changed and the
 * earlier reading of each row, as Markdown.
 */
export interface Shown {
	at: string
	change?: string
	earlier?: Partial<Record<'both' | 'strict' | 'nonStrict' | 'asCalled', string>>
}

export interface Case {
	id: string
	specVersion: '2.1'
	rules: string[]
	from?: string[]
	rewritten?: true
	notes?: string
	examples?: Shown[]
	api?: 'parse' | 'parseCore' | 'parseReferences'
	input: string | null
	rawBytes?: string
	options?: Options
	jsOptions?: string
	inheritedMode?: 'core'
	expect: Expectations
}

// A case as its file holds it: one of three inputs, and every integer still its spelling.
type CaseFile = Omit<Case, 'input' | 'expect'> & {
	input?: string | null
	inputFile?: string
	generator?: { name: string; parameters: Record<string, unknown> }
	repeatPartials?: Record<string, unknown>
	expect: Record<string, Omit<Outcome, 'error' | 'warnings'> & { error?: Record<string, unknown>; warnings?: Record<string, unknown>[] }>
}

// An expected diagnostic with its line and column decoded.
function diagnostic(d: Record<string, unknown>, where: string): Diagnostic {
	const decoded = { ...d } as Record<string, unknown>
	for (const coordinate of ['line', 'column']) if (Object.hasOwn(d, coordinate)) decoded[coordinate] = position(d[coordinate], `${where}.${coordinate}`)
	return decoded as unknown as Diagnostic
}

/**
 * A case from the value of its file, or from the same value given directly: checked against the schema, its input
 * read or generated, and every integer and value decoded once by fixture.ts. A failure names the case and the field.
 */
export function loadFixture(directory: string, value: unknown): Case {
	const id: unknown = value !== null && typeof value === 'object' ? Reflect.get(value, 'id') : undefined
	try {
		validate(value)
		const { inputFile, generator, repeatPartials, expect: expected, ...c } = value as CaseFile
		let input = c.input
		let options = c.options
		if (inputFile) {
			// Keep U+FEFF and reject damaged sidecar bytes, including on Windows.
			input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(join(directory, inputFile)))
		} else if (generator) {
			const generated = runGenerator(generator.name, generator.parameters)
			input = generated.input
			if (generated.partials) {
				if (options?.partials !== undefined || c.jsOptions !== undefined) throw new Error('conflicting partials sources')
				options = { ...options, partials: generated.partials }
			}
		}
		if (repeatPartials) {
			const seeds = options?.partials
			if (!seeds || typeof seeds !== 'object' || Array.isArray(seeds)) throw new Error('repeatPartials needs options.partials')
			const partials: Record<string, FixtureValue> = { ...seeds }
			let total = 0
			for (const name of Object.keys(repeatPartials)) {
				const count = integer(repeatPartials[name], `repeatPartials.${name}`, 0, 65536)
				total += count
				if (total > 131072) throw new Error('repeatPartials exceeds the fixture size bound')
				const seed = partials[name]
				if (typeof seed === 'string' && [...seed].length === 1) partials[name] = seed.repeat(count)
				else if (Array.isArray(seed) && seed.length === 1 && isNumber(seed[0])) partials[name] = Array<FixtureValue>(count).fill(seed[0])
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
		if (c.jsOptions !== undefined) exampleOptions(c.jsOptions)
		if (options !== undefined) decodeMapping(options, 'options', true)
		const expect: Record<string, Outcome> = {}
		for (const [mode, outcome] of Object.entries(expected)) {
			const where = `expect.${mode}`
			if (outcome.result) decodeMapping(outcome.result, `${where}.result`)
			expect[mode] = {
				...outcome as Outcome,
				...(outcome.error ? { error: diagnostic(outcome.error, `${where}.error`) } : {}),
				...(outcome.warnings ? { warnings: outcome.warnings.map((d, i) => diagnostic(d, `${where}.warnings[${i}]`)) } : {}),
			}
		}
		if (typeof input === 'string') checkPositions(input, expect)
		return { ...c, input, ...(options ? { options } : {}), expect: expect as Expectations }
	} catch (cause) {
		throw new Error(`${typeof id === 'string' ? id : 'a case without an id'}: ${(cause as Error).message}`)
	}
}

const isNumber = (value: FixtureValue): boolean =>
	value !== null && typeof value === 'object' && !Array.isArray(value) && (value.$type === 'int' || value.$type === 'float')

// Each expected diagnostic lies on a line of the document, and its token at its column.
function checkPositions(input: string, expect: Record<string, Outcome>) {
	const lines = input.split(/\r\n|\r|\n/)
	for (const outcome of Object.values(expect)) {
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

/**
 * Check the suite as a whole: case IDs are unique, every rule of the specification is cited and every cited rule
 * exists, and the examples of each section are numbered from one without a gap. Returns the case of each example.
 */
export function checkCoverage(cases: Case[], spec: Pick<ReturnType<typeof readSpec>, 'rules'>): Map<string, Case> {
	const ids = new Set<string>()
	const covered = new Set<string>()
	const examples = new Map<string, Case>()
	const shown = new Map<string, number>()
	for (const c of cases) {
		if (ids.has(c.id)) throw new Error(`duplicate case ${c.id}`)
		ids.add(c.id)
		for (const id of c.rules) {
			if (!spec.rules.has(id)) throw new Error(`${c.id}: unknown rule ${id}`)
			covered.add(id)
		}
		for (const { at } of c.examples ?? []) {
			if (examples.has(at)) throw new Error(`${at} is an example of ${examples.get(at)!.id} and of ${c.id}`)
			examples.set(at, c)
			const section = at.slice(0, at.indexOf('/'))
			shown.set(section, (shown.get(section) ?? 0) + 1)
		}
	}
	for (const id of spec.rules) if (!covered.has(id)) throw new Error(`uncovered rule ${id}`)
	for (const [section, count] of shown) {
		for (let number = 1; number <= count; number++)
			if (!examples.has(`${section}/example-${number}`)) throw new Error(`§${section} shows ${count} examples and none is ${section}/example-${number}`)
	}
	return examples
}

export function loadSuite(corpusRoot: string) {
	const spec = readSpec(readFileSync(join(corpusRoot, '..', 'docs', 'lima-spec.md'), 'utf8'))
	const directory = join(corpusRoot, 'lima-2')
	const cases = readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(file => {
		try {
			const c = loadFixture(directory, JSON.parse(readFileSync(join(directory, file), 'utf8')))
			if (file !== c.id + '.json') throw new Error('filename must match id')
			return c
		} catch (cause) {
			throw new Error(`${file}: ${(cause as Error).message}`)
		}
	})
	return { cases, spec, examples: checkCoverage(cases, spec) }
}
