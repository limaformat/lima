import { isDeepStrictEqual } from 'node:util'
import { readResult } from './result-cell.ts'
import { readOptions, type Options } from './options.ts'
import { specForms, type FormKind, type SpecForms } from './spec-forms.ts'
import { readJson } from './wire.ts'

export interface Diagnostic {
	code: string
	line?: number
	column?: number
	token?: string
	key?: string
	partial?: string
	path?: string
}

export interface Outcome {
	result?: Record<string, unknown>
	error?: Diagnostic
	callError?: true
	warnings?: Diagnostic[]
}

export type Expectations = { both: Outcome } | { strict: Outcome; nonStrict: Outcome; asCalled?: Outcome } | { asCalled: Outcome }

export interface Example {
	input: string
	api?: 'parse' | 'parseCore' | 'parseReferences'
	options?: Options
	jsOptions?: string
	inheritedMode?: 'core'
	expect: Expectations
}

function literal(cell: string): string {
	if (!/^`[^`]*`$/.test(cell)) throw new Error(`expected a code span in ${cell}`)
	return cell.slice(1, -1)
}

// An outcome cell and the warnings cell beside it, a list of code spans.
function outcome(text: string, warnings: string): Outcome {
	const read: Outcome = text === 'Call error' ? { callError: true }
		: text.startsWith('Error ') ? { error: readJson(literal(text.slice(6))) as Diagnostic } : { result: readResult(literal(text)) }
	if (warnings === '') return read
	if (!/^`[^`]+`(?:, `[^`]+`)*$/.test(warnings)) throw new Error(`expected warnings as code spans in ${warnings}`)
	read.warnings = warnings.match(/`[^`]+`/g)!.map(span => readJson(literal(span)) as Diagnostic)
	return read
}

const documentBuilders: Record<string, () => string> = {
	'"junk\\n" + Array.from({length: 129}, (_, i) => i + ":").join("\\n")': () =>
		'junk\n' + Array.from({ length: 129 }, (_, i) => i + ':').join('\n'),
	'Array.from({length: 17}, (_, i) => "k" + i + ": $(p)").concat("m: {}", "s: [" + Array(15).fill(0).join(",") + "]", "x: text ${m}").join("\\n")': () =>
		Array.from({ length: 17 }, (_, i) => `k${i}: $(p)`)
			.concat('m: {}', 's: [' + Array(15).fill(0).join(',') + ']', 'x: text ${m}').join('\n'),
}

function readDocument(spelling: string): string {
	if (Object.hasOwn(documentBuilders, spelling)) return documentBuilders[spelling]()
	let input: unknown
	try {
		input = JSON.parse(spelling)
	} catch {
		throw new Error(`expected a JSON string or known document builder, got ${spelling}`)
	}
	if (typeof input !== 'string') throw new Error('expected a document string')
	return input
}

// The columns of an example table, by index. Only the document and the outcome are always present.
interface Columns { document: number; entry: number; options: number; strictness: number; result: number; warnings: number }

// Every column an example table may have, by the part of an example it gives. A comparison with an earlier reading
// calls its outcome Lima 2.1 and describes the change and the earlier reading, of the earlier specifications or of
// Lima 2.0, in columns the parser does not read.
const COLUMN_NAMES: Record<string, keyof Columns | 'change' | 'earlier'> = {
	'Changed reading and rule': 'change', 'Document (JSON string)': 'document', 'Entry point': 'entry', Options: 'options',
	Strictness: 'strictness', 'Earlier reading': 'earlier', 'Lima 2.0': 'earlier', Result: 'result', Warnings: 'warnings',
	'Lima 2.1': 'result', 'Lima 2.1 warnings': 'warnings',
}

// Each column of an example table is known and gives its part once; warnings are named after their outcome.
function readColumns(header: string[]): Columns {
	const columns: Columns = { document: -1, entry: -1, options: -1, strictness: -1, result: -1, warnings: -1 }
	const parts = new Set<string>()
	header.forEach((name, index) => {
		if (!Object.hasOwn(COLUMN_NAMES, name)) throw new Error(`unknown example column ${JSON.stringify(name)}`)
		const part = COLUMN_NAMES[name]
		if (parts.has(part)) throw new Error(`a second ${part} column ${JSON.stringify(name)}`)
		parts.add(part)
		if (Object.hasOwn(columns, part)) columns[part as keyof Columns] = index
	})
	if (columns.document < 0) throw new Error('missing document column')
	if (columns.result < 0) throw new Error('missing result column')
	const outcome = header[columns.result]
	if (columns.warnings >= 0 && header[columns.warnings] !== (outcome === 'Result' ? 'Warnings' : `${outcome} warnings`))
		throw new Error(`warnings column ${JSON.stringify(header[columns.warnings])} beside ${JSON.stringify(outcome)}`)
	return columns
}

const INHERITED = '; inherited in this JavaScript realm: `Object.prototype.mode = "core"`'

function readCall(row: string[], columns: Columns): Omit<Example, 'expect'> {
	const call: Omit<Example, 'expect'> = { input: readDocument(literal(row[columns.document])) }
	const entry = row[columns.entry] ?? ''
	if (entry !== '') {
		const api = literal(entry)
		if (api !== 'parse' && api !== 'parseCore' && api !== 'parseReferences') throw new Error(`unknown entry point ${entry}`)
		call.api = api
	}
	let options = row[columns.options] ?? ''
	if (options.endsWith(INHERITED)) {
		call.inheritedMode = 'core'
		options = options.slice(0, -INHERITED.length)
	}
	if (options !== '') Object.assign(call, readOptions(literal(options)))
	return call
}

// One example: a row, or a strict row and a non-strict row that leaves the call cells empty. An empty strictness gives
// one outcome for both settings, as does the same outcome in both rows. As called gives the outcome of the call as
// shown, for options that set strictness or test its default.
function readExample(rows: string[][], columns: Columns): Example {
	const [first, second, ...more] = rows
	if (more.length) throw new Error('an example has at most a strict and a non-strict row')
	const call = readCall(first, columns)
	const strictness = (row: string[]) => row[columns.strictness] ?? ''
	const read = (row: string[]) => outcome(row[columns.result], row[columns.warnings] ?? '')
	const single = read(first)
	if (second) {
		if (strictness(first) !== 'Strict' || strictness(second) !== 'Non-strict') throw new Error('expected a strict and then a non-strict row')
		if ([columns.entry, columns.options].some(column => (second[column] ?? '') !== '')) throw new Error('a non-strict row repeats no call cell')
		const nonStrict = read(second)
		if (single.warnings) throw new Error('strict mode reports no warnings')
		if (!isDeepStrictEqual(single, nonStrict)) return { ...call, expect: { strict: single, nonStrict } }
	} else if (strictness(first) !== '' && strictness(first) !== 'As called') {
		throw new Error(`a single row is As called or names no strictness, not ${strictness(first)}`)
	}
	if (single.warnings) throw new Error('warnings belong to a non-strict outcome')
	return { ...call, expect: strictness(first) === 'As called' ? { asCalled: single } : { both: single } }
}

function tableCells(line: string | undefined) {
	if (line === undefined || /^(?: {4}| *\t)/.test(line)) return
	const cells = line.trim().split(/(?<!\\)\|/)
	if (cells.length < 2) return
	if (cells[0] === '') cells.shift()
	if (cells.at(-1) === '') cells.pop()
	return cells.map(cell => cell.trim())
}

// The specification renders as plain Markdown everywhere, so it holds no HTML outside code.
function rejectHtml(line: string) {
	const html = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>|<!--/i.exec(line.replace(/`[^`]*`/g, ''))
	if (html) throw new Error(`HTML ${html[0]} outside code`)
}

function numericCell(cell: string) {
	return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cell.replace(/^`(.*)`$/, '$1').trim())
}

// Read the specification's top-level Markdown blocks directly. Example
// cells use JSON with \u007c for a pipe.
export function readSpec(markdown: string, classification: SpecForms = specForms) {
	const rules = new Set<string>()
	// The cells of each rule table row, by its rule.
	const ruleRows = new Map<string, string[]>()
	const examples = new Map<string, Example>()
	const openings = new Set<string>()
	const lines = markdown.split(/\r?\n/)
	const sections = new Map<string, { line: number; forms: number }>()
	let section = ''
	let sectionState = { line: 1, forms: 0 }
	let list: { marker: string; rules: boolean } | undefined
	let example = 0

	function classify(kind: FormKind) {
		const position = ++sectionState.forms
		const form = classification[section]?.[position - 1]
		const location = section ? `§${section} form ${position}` : `form ${position} before the first numbered section`
		if (!form) throw new Error(`unclassified ${kind} at ${location}`)
		if (form.kind !== kind) throw new Error(`classification for ${location} expects ${form.kind}, found ${kind}`)
		return form
	}

	function rule(id: string) {
		const key = section + '/' + id
		if (rules.has(key)) throw new Error(`duplicate rule ${key}`)
		rules.add(key)
	}
	// Include a short piece of the rule itself. Swapping two steps or rows
	// can leave every ordinal present while changing what those ordinals mean.
	function numbered(group: string, ordinal: string | number, wording: string): string {
		const opening = wording.toLowerCase().match(/[a-z0-9]+/g)?.slice(0, 4).join('-')
		const key = `${section}/${group}/${opening}`
		if (!opening || openings.has(key)) throw new Error(`ambiguous rule opening ${key}`)
		openings.add(key)
		const id = `${group}-${ordinal}/${opening}`
		rule(id)
		return `${section}/${id}`
	}
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]
		try {
			const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*(\S*)/.exec(line)
			if (fence) {
				list = undefined
				const marker = fence[1]
				const readRules = fence[2] === 'ebnf' && classify('ebnf fence').use === 'rules'
				const closing = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \t]*$`)
				const start = index
				while (lines[++index] !== undefined && !closing.test(lines[index])) {
					const production = /^ *(\w[\w-]*)(?:\(\w+\))?\s*=/.exec(lines[index])
					if (readRules && production) rule(production[1])
				}
				if (index === lines.length) {
					index = start
					throw new Error('unclosed code fence')
				}
				continue
			}
			rejectHtml(line)
			const heading = /^ {0,3}#{2,6} (\d+(?:\.\d+)*)\.? /.exec(line)
			if (heading) {
				section = heading[1]
				if (sections.has(section)) throw new Error(`duplicate section §${section}`)
				sectionState = { line: index + 1, forms: 0 }
				sections.set(section, sectionState)
				list = undefined
				example = 0
				continue
			}

			const step = /^ {0,3}(\d{1,9})([.)])(?:[ \t]+(.*))?$/.exec(line)
			if (step) {
				if (list?.marker !== step[2]) list = { marker: step[2], rules: classify('numbered list').use === 'rules' }
				if (list.rules) numbered('step', step[1], step[3] ?? '')
				continue
			}

			if (line.trim() && !/^ {2,}\S/.test(line)) list = undefined
			const header = tableCells(line)
			if (!header) continue
			const delimiter = tableCells(lines[index + 1])
			if (!delimiter?.length || !delimiter.every(cell => /^:?-+:?$/.test(cell))) continue
			const form = classify('table')
			if (header.length !== delimiter.length) throw new Error('unexpected table layout')
			list = undefined
			const readExamples = form.use === 'excluded' && form.examples
			const columns = readExamples ? readColumns(header) : undefined
			let rows: string[][] = []
			const flush = () => {
				if (rows.length && columns) examples.set(section + '/example-' + ++example, readExample(rows, columns))
				rows = []
			}
			const group = header[0].split(' ')[0].toLowerCase()
			index++ // Skip the delimiter row.
			for (let row = 1; ; row++) {
				const cells = tableCells(lines[index + 1])
				if (!cells) break
				index++
				rejectHtml(lines[index])
				if (cells.length !== header.length) throw new Error('unexpected table layout')
				if (columns) {
					// A row with an empty document continues the example above in its other strictness.
					if (cells[columns.document] !== '') flush()
					else if (!rows.length) throw new Error('a continuation row follows no example')
					rows.push(cells)
				}
				if (form.use === 'rules') {
					const wording = numericCell(cells[0])
						? cells.slice(1).find(cell => /[a-z]/i.test(cell) && !numericCell(cell))
						: cells[0]
					if (!wording) throw new Error('rule table row has no wording')
					ruleRows.set(numbered(group, row, wording), cells)
				}
			}
			flush()
		} catch (cause) {
			throw new Error(`specification line ${index + 1}: ${(cause as Error).message}`)
		}
	}
	for (const [number, forms] of Object.entries(classification)) {
		const found = sections.get(number)
		if (!found) throw new Error(`specification line ${lines.length}: classification refers to missing section §${number}`)
		const missing = forms[found.forms]
		if (missing) {
			throw new Error(`specification line ${found.line}: missing ${missing.kind} for §${number} form ${found.forms + 1}`)
		}
	}
	return { rules, ruleRows, examples }
}
