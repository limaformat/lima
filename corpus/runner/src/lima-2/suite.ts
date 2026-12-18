import { readFileSync, readdirSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { join } from 'node:path'
import { decodeMapping, integer, position, type FixtureValue } from './fixture.ts'
import { generate } from './generated.ts'
import { exampleOptions } from './options.ts'
import { validate } from './schema.ts'
import { readSpec } from './spec.ts'
import { readJson, type Tagged } from './wire.ts'
import { loadWriterCase, type WriterCase } from './writer-fixture.ts'
import { generatedWriterCases } from './writer-generated.ts'

/** A diagnostic: exactly its structured §10 fields. */
export interface Diagnostic {
	code: string
	line?: number
	column?: number
	token?: string
	key?: string
	partial?: string
	path?: string
}

/** An expected outcome, decoded: its result as a tagged mapping. */
export interface Outcome {
	result?: Tagged
	error?: Diagnostic
	callError?: true
	warnings?: Diagnostic[]
}

/** A diagnostic as a case writes it: its line and column are integers of a case, so strings. */
export type WrittenDiagnostic = Omit<Diagnostic, 'line' | 'column'> & { line?: string; column?: string }

/** An outcome as a case writes it: its result holds the members as written. */
export interface WrittenOutcome {
	result?: Record<string, FixtureValue>
	error?: WrittenDiagnostic
	callError?: true
	warnings?: WrittenDiagnostic[]
}

/** The outcomes of a case by mode: one for both settings, one for each of them, or one for the call as supplied. */
export type Expectations<O> = { both: O } | { strict: O; nonStrict: O; asCalled?: O } | { asCalled: O }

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

/**
 * A case as written, with its input read or generated and its partials repeated. Nothing in it is decoded: every run
 * and every rendering starts from decodeCase, whether loadFixture returned the case or code built it.
 */
export interface Case {
	id: string
	specVersion: '2.3'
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
	expect: Expectations<WrittenOutcome>
}

/** A case decoded: the options its call supplies and the outcomes it is compared with. Only decodeCase makes one. */
export interface Decoded extends Omit<Case, 'expect'> {
	supplied?: Tagged
	expect: Expectations<Outcome>
}

// A case as its file holds it: one of three inputs, and its partials not yet repeated.
type CaseFile = Omit<Case, 'input'> & {
	input?: string | null
	inputFile?: string
	generator?: { name: string; parameters: Record<string, unknown> }
	repeatPartials?: Record<string, unknown>
}

// A failure names the case.
function named<T>(value: unknown, read: () => T): T {
	const id: unknown = value !== null && typeof value === 'object' ? Reflect.get(value, 'id') : undefined
	try {
		return read()
	} catch (cause) {
		throw new Error(`${typeof id === 'string' ? id : 'a case without an id'}: ${(cause as Error).message}`)
	}
}

/**
 * A case from the value of its file, or from the same value built in code: checked against the schema, its input
 * read or generated, its partials repeated, and refused unless decodeCase reads it.
 */
export function loadFixture(directory: string, value: unknown): Case {
	return named(value, () => {
		validate(value)
		const c = resolve(directory, value as CaseFile)
		decode(c)
		return c
	})
}

/**
 * The decoder of a case: the one reading of its options and outcomes, for a case from a file and for one built in
 * code. Every run and every rendering begins here, before a binding is invoked or a probe started. The case is checked
 * against the schema, and fixture.ts decodes every number and value. A failure names the case and the field.
 */
export function decodeCase(value: unknown): Decoded {
	return named(value, () => {
		validate(value)
		return decode(value as Case)
	})
}

// The input of a case and the partials its call supplies, from whichever of them the file gives.
function resolve(directory: string, file: CaseFile): Case {
	const { inputFile, generator, repeatPartials, ...c } = file
	let { input, options } = c
	if (inputFile) {
		// Keep U+FEFF and reject damaged sidecar bytes, including on Windows.
		input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(join(directory, inputFile)))
	} else if (generator) {
		const generated = generate(generator)
		input = generated.input
		if (generated.partials) {
			if (options?.partials !== undefined || c.jsOptions !== undefined) throw new Error('conflicting partials sources')
			options = { ...options, partials: generated.partials }
		}
	}
	if (repeatPartials) {
		// The options are decoded as written, before a count of zero can drop a seed.
		decodeMapping(options ?? {}, 'options', true)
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
	if (input === undefined) throw new Error('missing input')
	return { ...c, input, ...(options ? { options } : {}) }
}

const isNumber = (value: FixtureValue): boolean =>
	value !== null && typeof value === 'object' && !Array.isArray(value) && (value.$type === 'int' || value.$type === 'float')

// A diagnostic with its line and column decoded, its fields in the order written.
const diagnostic = (d: WrittenDiagnostic, where: string) => Object.fromEntries(Object.entries(d).map(([field, value]) =>
	[field, field === 'line' || field === 'column' ? position(value, `${where}.${field}`) : value])) as unknown as Diagnostic

function decode(c: Case & { repeatPartials?: unknown }): Decoded {
	if (c.input === undefined || c.repeatPartials !== undefined)
		throw new Error('a case is decoded as loadFixture returns it, with its input read or generated and its partials repeated')
	if (c.rawBytes !== undefined) {
		const lines = Buffer.from(c.rawBytes, 'hex').toString('latin1').split(/\r\n|\r|\n/)
		const invalid = lines.findIndex(line => !isUtf8(Buffer.from(line, 'latin1')))
		if (invalid < 0 || typeof c.input !== 'string' || c.input.split(/\r\n|\r|\n/).findIndex(line => !line.isWellFormed()) !== invalid)
			throw new Error('rawBytes and input must contain ill-formed text on the same first failing line')
	}
	if (c.jsOptions !== undefined) exampleOptions(c.jsOptions)
	const expect: Record<string, Outcome> = {}
	for (const [mode, written] of Object.entries(c.expect) as [string, WrittenOutcome][]) {
		const where = `expect.${mode}`
		// A call as supplied has no warning callback, so no call delivers a warning that its outcome lists.
		if (mode === 'asCalled' && written.warnings?.length) throw new Error(`${where}.warnings: a call as supplied has no warning callback, so its outcome lists no warning`)
		expect[mode] = {
			...(written.result ? { result: decodeMapping(written.result, `${where}.result`) } : {}),
			...(written.error ? { error: diagnostic(written.error, `${where}.error`) } : {}),
			...(written.callError ? { callError: true } : {}),
			...(written.warnings ? { warnings: written.warnings.map((d, i) => diagnostic(d, `${where}.warnings[${i}]`)) } : {}),
		}
	}
	if (typeof c.input === 'string') checkPositions(c.input, expect)
	return { ...c, ...(c.options ? { supplied: decodeMapping(c.options, 'options', true) } : {}), expect: expect as Expectations<Outcome> }
}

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
 * Check the suite as a whole: case IDs are unique, every rule exists and has either a citation or a recorded gap,
 * and the examples of each section are numbered from one without a gap. Returns the case of each example.
 */
export function checkCoverage<C extends Pick<Case, 'id' | 'rules' | 'examples'>>(cases: C[],
	spec: Pick<ReturnType<typeof readSpec>, 'rules'>, gaps: ReadonlySet<string> = new Set(),
	writerCases: WriterCase[] = []): Map<string, C> {
	const ids = new Set<string>()
	const covered = new Set<string>()
	const examples = new Map<string, C>()
	const shown = new Map<string, number>()
	for (const c of [...cases, ...writerCases]) {
		if (ids.has(c.id)) throw new Error(`duplicate case ${c.id}`)
		ids.add(c.id)
		for (const id of c.rules) {
			if (!spec.rules.has(id)) throw new Error(`${c.id}: unknown rule ${id}`)
			covered.add(id)
		}
	}
	for (const c of cases) {
		for (const { at } of c.examples ?? []) {
			if (examples.has(at)) throw new Error(`${at} is an example of ${examples.get(at)!.id} and of ${c.id}`)
			examples.set(at, c)
			const section = at.slice(0, at.indexOf('/'))
			shown.set(section, (shown.get(section) ?? 0) + 1)
		}
	}
	for (const id of gaps) {
		if (!spec.rules.has(id)) throw new Error(`coverage gap refers to unknown rule ${id}`)
		if (covered.has(id)) throw new Error(`coverage gap already has a case for ${id}`)
	}
	for (const id of spec.rules) if (!covered.has(id) && !gaps.has(id)) throw new Error(`uncovered rule ${id}`)
	for (const [section, count] of shown) {
		for (let number = 1; number <= count; number++)
			if (!examples.has(`${section}/example-${number}`)) throw new Error(`§${section} shows ${count} examples and none is ${section}/example-${number}`)
	}
	return examples
}

/** The case of one file of the suite. A member name repeated in its JSON is refused, as in a probe's response. */
export function loadFile(directory: string, file: string): Case {
	return readCaseFile(directory, file, value => loadFixture(directory, value))
}

function readCaseFile<C extends { id: string }>(directory: string, file: string, read: (value: unknown) => C): C {
	try {
		const c = read(readJson(readFileSync(join(directory, file), 'utf8'), 'the case file'))
		if (file !== c.id + '.json') throw new Error('filename must match id')
		return c
	} catch (cause) {
		throw new Error(`${file}: ${(cause as Error).message}`)
	}
}

export function loadSuite(corpusRoot: string) {
	const spec = readSpec(readFileSync(join(corpusRoot, '..', 'docs', 'lima-spec.md'), 'utf8'))
	const directory = join(corpusRoot, 'lima-2')
	const cases: Case[] = []
	const writerCases: WriterCase[] = []
	for (const file of readdirSync(directory).filter(name => name.endsWith('.json')).sort()) {
		const c = readCaseFile<Case | WriterCase>(directory, file, value =>
			value !== null && typeof value === 'object' && Object.hasOwn(value, 'writer')
				? loadWriterCase(value) : loadFixture(directory, value))
		if ('request' in c) writerCases.push(c)
		else cases.push(c)
	}
	const gapsFile = 'coverage-gaps.txt'
	const gaps = new Set<string>()
	for (const [index, line] of readFileSync(join(directory, gapsFile), 'utf8').split(/\r?\n/).entries()) {
		if (!line.trim()) continue
		const [id, reason, extra] = line.split('\t')
		if (!id || !reason?.trim() || extra !== undefined)
			throw new Error(`${gapsFile}:${index + 1}: expected a rule ID and a reason separated by a tab`)
		if (gaps.has(id)) throw new Error(`${gapsFile}:${index + 1}: duplicate coverage gap ${id}`)
		gaps.add(id)
	}
	const generatedWriters = generatedWriterCases()
	const examples = checkCoverage(cases, spec, gaps, [...writerCases, ...generatedWriters])
	return { cases, writerCases, generatedWriters, spec, examples }
}
