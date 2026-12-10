/**
 * The conformance suite of the front matter fences companion: its rules, read from the companion as the Lima 2.1
 * suite reads its own, and its cases, checked against their schema. [Case format](../../front-matter/README.md)
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import schema from '../../schema/front-matter.schema.json' with { type: 'json' }
import { position } from './lima-2/fixture.ts'
import { validate } from './lima-2/schema.ts'
import { readSpec } from './lima-2/spec.ts'
import type { SpecForms } from './lima-2/spec-forms.ts'
import { checkCoverage, loadFixture, type Case as LimaCase } from './lima-2/suite.ts'
import { readJson } from './lima-2/wire.ts'

/** The forms of each section of the companion in source order, as spec-forms.ts lists those of the specification. */
export const frontMatterForms: SpecForms = {
	'2': [{ kind: 'numbered list', use: 'rules' }],
	'3': [{ kind: 'table', use: 'rules' }],
	'4': [{ kind: 'numbered list', use: 'rules' }],
	'5': [{ kind: 'table', use: 'excluded', reason: 'Summarises differences from the baseline.' }],
}

/** A one-based line and a column in Unicode code points (§1 of the companion). */
export interface Position { line: number; column: number }

export type Expected =
	| { kind: 'none'; body: string }
	| { kind: 'present'; document: string; body: string; documentStart: Position; documentEnd: Position; bodyStart: Position }
	| { kind: 'malformed'; finding: { id: 'frontmatter/unclosed'; line: number; column: number } }

/** A case decoded: its positions are numbers, and the reading of its document is a Lima 2.1 case. */
export interface FrontMatterCase {
	id: string
	specVersion: '1.0'
	rules: string[]
	notes?: string
	input: string
	expect: Expected
	parseCore?: LimaCase
}

type Written<T> = { [K in keyof T]: T[K] extends number ? string : T[K] extends object ? Written<T[K]> : T[K] }
type WrittenCase = Omit<FrontMatterCase, 'expect' | 'parseCore'> & {
	expect: Written<Expected>
	parseCore?: { rules: string[]; expect: LimaCase['expect'] }
}

/**
 * The offset in UTF-16 code units of a position in the input. A position lies on a line of the input, at most one
 * column after its last character. Line breaks are found here on their own, without the splitter's code.
 */
export function utf16Offset(input: string, { line, column }: Position): number {
	const breaks = /\r\n|\r|\n/g
	let start = 0
	for (let number = 1; number < line; number++) {
		if (!breaks.exec(input)) throw new Error(`line ${line} is beyond the input`)
		start = breaks.lastIndex
	}
	const end = breaks.exec(input)?.index ?? input.length
	const characters = [...input.slice(start, end)]
	if (column > characters.length + 1) throw new Error(`column ${column} is beyond line ${line}`)
	return start + characters.slice(0, column - 1).join('').length
}

function decodePosition(written: Written<Position>, input: string, where: string): Position {
	const decoded = { line: position(written.line, `${where}.line`), column: position(written.column, `${where}.column`) }
	try {
		utf16Offset(input, decoded)
	} catch (cause) {
		throw new Error(`${where}: ${(cause as Error).message}`)
	}
	return decoded
}

function decodeExpected(expect: Written<Expected>, input: string): Expected {
	switch (expect.kind) {
		case 'none':
			return expect
		case 'present':
			return {
				...expect,
				documentStart: decodePosition(expect.documentStart, input, 'expect.documentStart'),
				documentEnd: decodePosition(expect.documentEnd, input, 'expect.documentEnd'),
				bodyStart: decodePosition(expect.bodyStart, input, 'expect.bodyStart'),
			}
		case 'malformed':
			return { kind: 'malformed', finding: { id: expect.finding.id, ...decodePosition(expect.finding, input, 'expect.finding') } }
	}
}

/**
 * A case from the value of its file: checked against the schema, its positions decoded, and the reading of its
 * document decoded as the Lima 2.1 case it is. That reading cites rules of the Lima specification.
 */
export function loadFrontMatterCase(value: unknown, limaRules: ReadonlySet<string>): FrontMatterCase {
	validate(value, schema)
	const { parseCore, ...c } = value as WrittenCase
	const expect = decodeExpected(c.expect, c.input)
	if (!parseCore) return { ...c, expect }
	if (expect.kind !== 'present') throw new Error('parseCore reads a document, which only a present result has')
	for (const rule of parseCore.rules) if (!limaRules.has(rule)) throw new Error(`parseCore: unknown rule ${rule} of the Lima specification`)
	const reading = loadFixture('.', { id: c.id, specVersion: '2.1', rules: parseCore.rules, api: 'parseCore', input: expect.document, expect: parseCore.expect })
	return { ...c, expect, parseCore: reading }
}

/**
 * The case of one file of the suite. The file is printable ASCII, so its input writes a byte order mark, a CR or
 * any character beyond ASCII as an escape that shows.
 */
export function loadFrontMatterFile(directory: string, file: string, limaRules: ReadonlySet<string>): FrontMatterCase {
	try {
		const text = readFileSync(join(directory, file), 'utf8')
		if (/[^\n\x20-\x7e]/.test(text)) throw new Error('a case file is printable ASCII and LF: write every other character as an escape')
		const c = loadFrontMatterCase(readJson(text, 'the case file'), limaRules)
		if (file !== c.id + '.json') throw new Error('filename must match id')
		return c
	} catch (cause) {
		throw new Error(`${file}: ${(cause as Error).message}`)
	}
}

/** The suite: every rule of the companion is cited, and every cited rule exists. */
export function loadFrontMatterSuite(corpusRoot: string) {
	const read = (name: string) => readFileSync(join(corpusRoot, '..', 'docs', name), 'utf8')
	const spec = readSpec(read('front-matter-fences.md'), frontMatterForms)
	const limaRules = readSpec(read('lima-spec.md')).rules
	const directory = join(corpusRoot, 'front-matter')
	const cases = readdirSync(directory).filter(name => name.endsWith('.json')).sort()
		.map(file => loadFrontMatterFile(directory, file, limaRules))
	checkCoverage(cases, spec)
	return { cases, spec }
}

if (import.meta.main) {
	const { cases, spec } = loadFrontMatterSuite(join(import.meta.dirname, '..', '..'))
	console.log(`Front matter fences: ${cases.length} cases, ${spec.rules.size} rules`)
}
