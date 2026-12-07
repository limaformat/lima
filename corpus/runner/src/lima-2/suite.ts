import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { runGenerator } from '../generators/index.ts'
import { exampleOptions, type Options } from './options.ts'
import { validate } from './schema.ts'
import { readSpec, type Example, type Expectations } from './spec.ts'
import type { CorpusValue } from '../corpus-values.ts'

export interface Case {
	id: string
	rules: string[]
	examples?: string[]
	api?: 'parse' | 'parseCore' | 'parseReferences'
	input: string | null
	options?: Options
	jsOptions?: string
	inheritedMode?: 'core'
	expect: Expectations
}

type CaseFile = Omit<Case, 'input'> & {
	input?: string | null
	inputFile?: string
	generator?: { name: string; parameters: Record<string, unknown> }
}

export function loadFixture(directory: string, value: unknown): Case {
	validate(value)
	const c = value as CaseFile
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
	if (c.jsOptions !== undefined) exampleOptions(c.jsOptions)
	return { ...c, input, options }
}

// Section 2 prints instants as UTC strings and both numeric kinds as JSON
// numbers. Retain the typed expectations in the corpus itself for execution.
function printedMapping(mapping: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(mapping).map(([key, value]) => [key, printedValue(value)]))
}

function printedValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(printedValue)
	if (value === null || typeof value !== 'object') return value
	const mapping = value as Record<string, unknown>
	if (mapping.$type === 'mapping') return printedMapping(mapping.value as Record<string, unknown>)
	if (Object.hasOwn(mapping, '$type')) return mapping.value
	return printedMapping(mapping)
}

function exampleNotation(expect: Expectations): Expectations {
	return Object.fromEntries(Object.entries(expect).map(([mode, outcome]) => [
		mode, outcome.result ? { ...outcome, result: printedMapping(outcome.result) } : outcome,
	])) as Expectations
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
			const row = spec.examples.get(id)
			if (!row) throw new Error(`${c.id}: unknown example ${id}`)
			if (examples.has(id)) throw new Error(`duplicate example ${id}`)
			examples.add(id)
			if (typeof c.input !== 'string') throw new Error(`${c.id}: example requires document text`)
			const call: Example = { input: c.input, expect: exampleNotation(c.expect) }
			if (c.api) call.api = c.api
			if (c.jsOptions !== undefined) call.jsOptions = c.jsOptions
			if (c.inheritedMode) call.inheritedMode = c.inheritedMode
			if (c.options !== undefined) call.options = c.options
			if (!isDeepStrictEqual(call, row)) throw new Error(`${c.id}: differs from ${id}`)
		}
	}
	for (const id of spec.rules) if (!covered.has(id)) throw new Error(`uncovered rule ${id}`)
	for (const id of spec.examples.keys()) if (!examples.has(id)) throw new Error(`missing example ${id}`)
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
	checkCoverage(cases, spec)
	return { cases, spec }
}
