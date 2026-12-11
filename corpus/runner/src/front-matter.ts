/**
 * The conformance suite of the front matter fences companion: its rules, read from the companion as the Lima 2.1
 * suite reads its own, and its cases, checked against their schema. [Case format](../../front-matter/README.md)
 *
 *   bun src/front-matter.ts [--probe <command> [arguments...]]
 *
 * With a probe, every case runs through it. [Protocol](../../lima-2/protocol.md)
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

/** A row of the conformance matrix: a distinction of a rule, its witnesses, and the members of the result it decides. */
export interface MatrixRow { rule: string; distinction: string; witnesses: string[]; members: string[] }

const RESULT_MEMBERS = ['kind', 'document', 'body', 'documentStart', 'documentEnd', 'bodyStart', 'finding']

const MATRIX_HEAD = ['| Rule | Distinction | Witnesses | A splitter without it gets wrong |', '| --- | --- | --- | --- |']

/**
 * The rows of the conformance matrix in the README of the suite: the table of its section, after the two lines of
 * its head. Every other line of a table there is a row, also one indented as Markdown still shows it, so a row that
 * is written wrongly is refused and not left out.
 */
export function readMatrix(readme: string): MatrixRow[] {
	const at = readme.indexOf('\n## Conformance matrix\n')
	if (at < 0) throw new Error('the README has no section "Conformance matrix"')
	const table = readme.slice(at + 1).split('\n## ')[0].split('\n').filter(line => line.trimStart().startsWith('|'))
	if (table[0] !== MATRIX_HEAD[0] || table[1] !== MATRIX_HEAD[1]) throw new Error(`conformance matrix: expected the table to start with ${MATRIX_HEAD.join(' and ')}`)
	const names = (cell: string, row: string) => cell.split(', ').map(name => {
		if (!/^`[^`]+`$/.test(name)) throw new Error(`conformance matrix: expected names in backticks, separated by a comma and a space, in ${row}`)
		return name.slice(1, -1)
	})
	return table.slice(2).map(row => {
		const cells = row.slice(2, -2).split(' | ')
		if (cells.length !== 4 || !row.startsWith('| ') || !row.endsWith(' |')) throw new Error(`conformance matrix: expected a rule, a distinction, witnesses and members in ${row}`)
		const rules = names(cells[0], row)
		if (rules.length !== 1) throw new Error(`conformance matrix: expected one rule in ${row}`)
		const [rule] = rules
		return { rule, distinction: cells[1], witnesses: names(cells[2], row), members: names(cells[3], row) }
	})
}

/**
 * The matrix against the suite: every rule has a row, every witness is a case that cites the rule of its row, every
 * case witnesses a row, and a row names members of a result.
 */
export function checkMatrix(rows: MatrixRow[], cases: Pick<FrontMatterCase, 'id' | 'rules'>[], rules: ReadonlySet<string>): void {
	const fail = (problem: string): never => { throw new Error(`conformance matrix: ${problem}`) }
	const byId = new Map(cases.map(c => [c.id, c]))
	for (const row of rows) {
		if (!rules.has(row.rule)) fail(`unknown rule ${row.rule}`)
		for (const witness of row.witnesses) {
			const c = byId.get(witness) ?? fail(`unknown case ${witness}`)
			if (!c.rules.includes(row.rule)) fail(`${witness} does not cite ${row.rule}, the rule of its row`)
		}
		for (const member of row.members) if (!RESULT_MEMBERS.includes(member)) fail(`${member} is no member of a result`)
	}
	for (const rule of rules) if (!rows.some(row => row.rule === rule)) fail(`no row for the rule ${rule}`)
	for (const c of cases) if (!rows.some(row => row.witnesses.includes(c.id))) fail(`the case ${c.id} witnesses no row`)
}

/**
 * The suite: every rule of the companion is cited, every cited rule exists, and the conformance matrix of the README
 * agrees with the cases.
 */
export function loadFrontMatterSuite(corpusRoot: string) {
	const read = (name: string) => readFileSync(join(corpusRoot, '..', 'docs', name), 'utf8')
	const spec = readSpec(read('front-matter-fences.md'), frontMatterForms)
	const limaRules = readSpec(read('lima-spec.md')).rules
	const directory = join(corpusRoot, 'front-matter')
	const cases = readdirSync(directory).filter(name => name.endsWith('.json')).sort()
		.map(file => loadFrontMatterFile(directory, file, limaRules))
	checkCoverage(cases, spec)
	const matrix = readMatrix(readFileSync(join(directory, 'README.md'), 'utf8'))
	checkMatrix(matrix, cases, spec.rules)
	return { cases, spec, matrix }
}

if (import.meta.main) {
	const args = process.argv.slice(2)
	const probe = args[0] === '--probe' ? args.slice(1) : undefined
	if (probe ? probe.length === 0 : args.length) throw new Error('usage: bun src/front-matter.ts [--probe <command> [arguments...]]')
	const { cases, spec, matrix } = loadFrontMatterSuite(join(import.meta.dirname, '..', '..'))
	console.log(`Front matter fences: ${cases.length} cases, ${spec.rules.size} rules, ${matrix.length} distinctions`)
	if (probe) {
		const { reportRun, runFrontMatterCorpus } = await import('./lima-2/protocol.ts')
		reportRun(probe, runFrontMatterCorpus(cases, probe))
	}
}
