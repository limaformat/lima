/**
 * The example tables of the specification, rendered from the cases. The cases are the one source of an example: a
 * case names each position at which the specification shows it, and the table of a section, between its markers,
 * is the rendering of the cases shown there. Nothing reads a row back.
 *
 *   bun src/lima-2/examples.ts            writes the tables into docs/lima-spec.md
 *   bun src/lima-2/examples.ts --check    fails when a table differs from its rendering, writing nothing
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FixtureValue } from './fixture.ts'
import { EXAMPLES_BEGIN, EXAMPLES_END, readSpec } from './spec.ts'
import { specForms, type ChangedColumns, type SpecForms } from './spec-forms.ts'
import { decodeCase, loadSuite, type Case, type Shown, type WrittenDiagnostic, type WrittenOutcome } from './suite.ts'

// A run of one character, or of zeroes, longer than this prints as the JavaScript expression that builds it.
const LONGEST_RUN = 64
// A chain of single-member mappings deeper than this prints as the expression that builds it.
const DEEPEST_CHAIN = 8

// A document too long to show, by the JavaScript expression the specification prints for it.
const builtDocuments: [printed: string, document: string][] = [
	['"junk\\n" + Array.from({length: 129}, (_, i) => i + ":").join("\\n")',
		'junk\n' + Array.from({ length: 129 }, (_, i) => i + ':').join('\n')],
	['Array.from({length: 17}, (_, i) => "k" + i + ": $(p)").concat("m: {}", "s: [" + Array(15).fill(0).join(",") + "]", "x: text ${m}").join("\\n")',
		Array.from({ length: 17 }, (_, i) => `k${i}: $(p)`).concat('m: {}', 's: [' + Array(15).fill(0).join(',') + ']', 'x: text ${m}').join('\n')],
	['"x: 0x" + "0".repeat(16384) + "1"', 'x: 0x' + '0'.repeat(16384) + '1'],
	['"long name: 1\\n" + "k: 1\\n".repeat(128)', 'long name: 1\n' + 'k: 1\n'.repeat(128)],
]

// JSON text inside a table cell: a vertical bar would end the cell and a backtick its code span, and a character that
// is no letter, mark, number, punctuation or symbol would not show, so each is written as an escape.
const inCell = (json: string): string => json.replace(/[|`]|[^\x20-\x7e\p{L}\p{M}\p{N}\p{P}\p{S}]/gu, character =>
	Array.from({ length: character.length }, (_, i) => '\\u' + character.charCodeAt(i).toString(16).padStart(4, '0')).join(''))

// A string, as JSON or, for a long run of one character, as the expression that builds it.
function text(value: string): string {
	const characters = [...value]
	const run = characters.length > LONGEST_RUN && characters.every(character => character === characters[0])
	return run ? `${inCell(JSON.stringify(characters[0]))}.repeat(${characters.length})` : inCell(JSON.stringify(value))
}

const isMapping = (value: FixtureValue): value is { [key: string]: FixtureValue } =>
	value !== null && typeof value === 'object' && !Array.isArray(value)

// A marker of a case value by its type, with the value it holds; undefined for any other value.
function marker(value: FixtureValue): { type: string; value: FixtureValue } | undefined {
	return isMapping(value) && Object.hasOwn(value, '$type') ? { type: value.$type as string, value: value.value } : undefined
}

// The members of a returned mapping in the example notation of §2. A name is a JSON string in full: the notation has
// no expression for one.
function resultMembers(members: { [key: string]: FixtureValue }): string {
	return '{' + Object.entries(members).map(([key, member]) => `${inCell(JSON.stringify(key))}:${resultValue(member)}`).join(',') + '}'
}

function resultValue(value: FixtureValue): string {
	if (typeof value === 'string') return text(value)
	if (Array.isArray(value)) return '[' + value.map(resultValue).join(',') + ']'
	if (!isMapping(value)) return JSON.stringify(value)
	const marked = marker(value)
	if (marked?.type === 'int' || marked?.type === 'float') return marked.value as string
	if (marked?.type === 'instant') return `{"$instant":${text(marked.value as string)}}`
	if (marked && marked.type !== 'mapping') throw new Error(`a result holds no ${marked.type} marker`)
	const members = (marked ? marked.value : value) as { [key: string]: FixtureValue }
	// A nested mapping whose members resemble a marker of the notation is wrapped, so that it reads as a mapping.
	const [only, ...others] = Object.keys(members)
	const resembles = others.length === 0 && (only === '$instant' || only === '$mapping')
	return resembles ? `{"$mapping":${resultMembers(members)}}` : resultMembers(members)
}

// The length of a chain of single-member mappings with the key k around an empty mapping; -1 for any other value.
function chain(value: FixtureValue): number {
	if (!isMapping(value)) return -1
	const keys = Object.keys(value)
	if (keys.length === 0) return 0
	const inner = keys.length === 1 && keys[0] === 'k' ? chain(value.k) : -1
	return inner < 0 ? -1 : inner + 1
}

const hostNumbers: Record<string, string> = { nan: 'NaN', infinity: 'Infinity', '-infinity': '-Infinity', '-0': '-0' }

// A value of the options as the JavaScript expression that supplies it.
function optionValue(value: FixtureValue): string {
	if (typeof value === 'string') return text(value)
	if (Array.isArray(value)) {
		const zeroes = value.length > LONGEST_RUN && value.every(item => optionValue(item) === '0')
		return zeroes ? `Array(${value.length}).fill(0)` : '[' + value.map(optionValue).join(', ') + ']'
	}
	if (!isMapping(value)) return JSON.stringify(value)
	const marked = marker(value)
	// JavaScript has one kind of number, and supplies a float.
	if (marked?.type === 'float') return String(Number(marked.value))
	if (marked?.type === 'host-number') return hostNumbers[marked.value as string]
	if (marked && marked.type !== 'mapping') throw new Error(`no JavaScript expression is known for a supplied ${marked.type}`)
	const members = (marked ? marked.value : value) as { [key: string]: FixtureValue }
	const depth = chain(members)
	if (depth > DEEPEST_CHAIN) return `Array.from({length: ${depth}}).reduce(v => ({k: v}), {})`
	return optionMembers(members)
}

// Members as an object literal. The options of a call are members, as the decoder reads them: a $type member at the
// root is an option of that name.
const optionMembers = (members: { [key: string]: FixtureValue }): string =>
	'{' + Object.entries(members).map(([key, member]) => `${memberName(key)}: ${optionValue(member)}`).join(', ') + '}'

// A member name of an object literal: a long run as a computed name, an identifier as it is, any other name quoted.
// The name __proto__ is computed too: written plainly or quoted, a literal sets the prototype and has no such member.
function memberName(key: string): string {
	const printed = text(key)
	if (!printed.endsWith('"') || key === '__proto__') return `[${printed}]`
	return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : printed
}

const code = (source: string): string => '`' + source + '`'

function documentCell(c: Case): string {
	if (c.input === null) throw new Error('an example shows a document')
	return code(builtDocuments.find(([, document]) => document === c.input)?.[0] ?? inCell(JSON.stringify(c.input)))
}

function optionsCell(c: Case): string {
	const options = c.jsOptions !== undefined ? code(c.jsOptions) : c.options ? code(optionMembers(c.options)) : ''
	return c.inheritedMode ? `${options}; inherited in this JavaScript realm: ${code(`Object.prototype.mode = ${JSON.stringify(c.inheritedMode)}`)}` : options
}

const FIELDS = ['code', 'line', 'column', 'token', 'key', 'partial', 'path'] as const

// A diagnostic as the API returns it: its structured fields in their order, its line and column as numbers, which
// are the spellings of the case.
const diagnosticCell = (d: WrittenDiagnostic): string => code('{' + FIELDS.filter(field => d[field] !== undefined)
	.map(field => `"${field}":${field === 'line' || field === 'column' ? d[field] : text(d[field]!)}`).join(',') + '}')

const outcomeCell = (outcome: WrittenOutcome): string => outcome.callError ? 'Call error'
	: outcome.error ? `Error ${diagnosticCell(outcome.error)}` : code(resultMembers(outcome.result!))

type Mode = 'both' | 'strict' | 'nonStrict' | 'asCalled'
const STRICTNESS: Record<Mode, string> = { both: '', strict: 'Strict', nonStrict: 'Non-strict', asCalled: 'As called' }

// The rows an example can take, each in the order of §2: one row, or a strict and then a non-strict row.
const ROWS: readonly (readonly Mode[])[] = [['both'], ['strict', 'nonStrict'], ['asCalled']]

// The rows that the members name, whatever the order in which a file writes them.
const rowsOf = (members: object): readonly Mode[] | undefined =>
	ROWS.find(modes => Object.keys(members).length === modes.length && modes.every(mode => Object.hasOwn(members, mode)))

// The rows of an example by the strictness of each. A case with one outcome for both settings takes two rows where
// its earlier readings differ.
function rowModes(c: Case, shown: Shown): readonly Mode[] {
	const expected = rowsOf(c.expect)
	if (!expected) throw new Error('an example gives the outcome of a call as shown, or of both settings, not of all three')
	if (!shown.earlier) return expected
	const earlier = rowsOf(shown.earlier)
	if (!earlier || earlier !== expected && !(expected === ROWS[0] && earlier === ROWS[1]))
		throw new Error(`the earlier readings (${Object.keys(shown.earlier).join(' ')}) do not follow the outcomes (${Object.keys(c.expect).join(' ')})`)
	return earlier
}

const outcomeOf = (c: Case, mode: Mode): WrittenOutcome => Reflect.get(c.expect, mode) ?? Reflect.get(c.expect, 'both')

interface Columns { entry: boolean; options: boolean; strictness: boolean; warnings: boolean }

/**
 * The table of a section: its examples in their order. A column of the call or of the warnings appears when an example
 * of the section fills it. A table of changed readings names its columns of readings, the earlier ones and the
 * edition its cases give, and its examples each say what changed.
 */
export function renderTable(examples: { c: Case; shown: Shown }[], changed?: ChangedColumns): string[] {
	// A failure names the position and its case.
	const named = <T>({ c, shown }: { c: Case; shown: Shown }, read: () => T): T => {
		try {
			return read()
		} catch (cause) {
			throw new Error(`${shown.at} (${c.id}): ${(cause as Error).message}`)
		}
	}
	// A table shows only a case that a run accepts: the decoder of a case reads each one first, and names it.
	for (const { c } of examples) decodeCase(c)
	const rows = examples.map(example => named(example, () => {
		const { c, shown } = example
		if ((shown.change === undefined) !== (changed === undefined) || (shown.earlier === undefined) !== (changed === undefined))
			throw new Error(`${changed === undefined ? 'only a table of changed readings shows' : 'a table of changed readings shows'} a change and an earlier reading`)
		for (const prose of [shown.change, ...Object.values(shown.earlier ?? {})])
			if (prose !== undefined && /[|\r\n]/.test(prose)) throw new Error('a cell holds no vertical bar and no line break')
		return { c, shown, modes: rowModes(c, shown) }
	}))
	const columns: Columns = {
		entry: rows.some(({ c }) => c.api !== undefined),
		options: rows.some(({ c }) => c.options !== undefined || c.jsOptions !== undefined || c.inheritedMode !== undefined),
		strictness: rows.some(({ modes }) => modes[0] !== 'both'),
		warnings: rows.some(({ c, modes }) => modes.some(mode => outcomeOf(c, mode).warnings?.length)),
	}
	// A column the table lacks is false.
	const line = (cells: (string | false)[]) => '|' + cells.filter(cell => cell !== false).map(cell => cell === '' ? ' ' : ` ${cell} `).join('|') + '|'
	const outcome = changed?.edition ?? 'Result'
	const header: (string | false)[] = [changed !== undefined && 'Changed reading and rule', 'Document (JSON string)',
		columns.entry && 'Entry point', columns.options && 'Options', columns.strictness && 'Strictness', changed?.earlier ?? false, outcome,
		columns.warnings && (changed === undefined ? 'Warnings' : `${outcome} warnings`)]
	const table = [line(header), line(header.map(cell => cell !== false && '---'))]
	for (const row of rows) {
		const { c, shown, modes } = row
		named(row, () => modes.forEach((mode, index) => {
			// A non-strict row leaves the cells of the call empty.
			const first = index === 0
			const expected = outcomeOf(c, mode)
			table.push(line([
				changed !== undefined && (first ? shown.change! : ''), first ? documentCell(c) : '',
				columns.entry && (first && c.api ? code(c.api) : ''), columns.options && (first ? optionsCell(c) : ''),
				columns.strictness && STRICTNESS[mode], changed !== undefined && shown.earlier![mode]!, outcomeCell(expected),
				columns.warnings && (expected.warnings ?? []).map(diagnosticCell).join(', '),
			]))
		}))
	}
	return table
}

/**
 * The specification with each example table rendered from the cases. Every section that shows examples has its
 * markers, and every pair of markers the examples of its section.
 */
export function renderExamples(markdown: string, cases: Case[], classification: SpecForms = specForms): string {
	const bySection = new Map<string, { c: Case; shown: Shown; number: number }[]>()
	for (const c of cases) for (const shown of c.examples ?? []) {
		const [section, number] = shown.at.split('/example-')
		bySection.set(section, [...(bySection.get(section) ?? []), { c, shown, number: Number(number) }])
	}
	const lines = markdown.split('\n')
	const { exampleTables } = readSpec(markdown, classification)
	for (const section of bySection.keys())
		if (!exampleTables.has(section)) throw new Error(`§${section} shows examples and has no ${EXAMPLES_BEGIN} … ${EXAMPLES_END} for their table`)
	// From the last table to the first, so that the lines of the tables before it keep their numbers.
	for (const [section, { begin, end, changed }] of [...exampleTables].reverse()) {
		const examples = bySection.get(section)
		if (!examples) throw new Error(`specification line ${begin + 1}: no case is an example of §${section}`)
		examples.sort((a, b) => a.number - b.number)
		lines.splice(begin + 1, end - begin - 1, '', ...renderTable(examples, changed), '')
	}
	return lines.join('\n')
}

if (import.meta.main) {
	const check = process.argv.length === 3 && process.argv[2] === '--check'
	if (process.argv.length > 2 && !check) throw new Error('usage: bun src/lima-2/examples.ts [--check]')
	const corpus = join(import.meta.dirname, '..', '..', '..')
	const path = join(corpus, '..', 'docs', 'lima-spec.md')
	const written = readFileSync(path, 'utf8')
	const rendered = renderExamples(written, loadSuite(corpus).cases)
	if (rendered === written) console.log('The example tables of docs/lima-spec.md are the rendering of the cases.')
	else if (check) {
		const [was, now] = [written.split('\n'), rendered.split('\n')]
		const line = was.findIndex((text, i) => text !== now[i])
		console.error(`docs/lima-spec.md line ${line + 1} differs from the rendering of the cases. Edit the case, not the table, and run `
			+ `bun src/lima-2/examples.ts in corpus/runner.\n  written:  ${was[line]}\n  rendered: ${now[line]}`)
		process.exitCode = 1
	} else {
		writeFileSync(path, rendered)
		console.log('Wrote the example tables of docs/lima-spec.md.')
	}
}
