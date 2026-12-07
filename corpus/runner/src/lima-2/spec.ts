import { exampleResult } from './example-values.ts'
import { exampleOptions, readOptions, type Options } from './options.ts'

// Read the draft's numbered procedures, EBNF and tables directly. Example
// cells use JSON with \u007c for a pipe; no Markdown renderer is involved.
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

function outcome(text: string, input: string, options: unknown): Outcome {
	if (text === 'Call error') return { callError: true }
	if (text.startsWith('Error ')) return { error: JSON.parse(literal(text.slice(6))) }
	return { result: exampleResult(JSON.parse(literal(text)), input, options) }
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

function readExample(document: string, result: string): Example {
	const [source, ...options] = document.split('<br>')
	const input = readDocument(literal(source))
	const call: Omit<Example, 'expect'> = { input }
	for (const item of options) {
		if (item === '`parseCore`') call.api = 'parseCore'
		else if (item === '`parseReferences`') call.api = 'parseReferences'
		else if (item === '`parse`') call.api = 'parse'
		else if (item.startsWith('Options ')) Object.assign(call, readOptions(literal(item.slice(8))))
		else if (item === 'Inherited in this JavaScript realm: `Object.prototype.mode = "core"`') call.inheritedMode = 'core'
		else throw new Error(`unknown example qualifier ${item}`)
	}
	const argument = call.jsOptions === undefined ? call.options : exampleOptions(call.jsOptions)
	const readOutcome = (text: string) => outcome(text, input, argument)
	const [first, ...rest] = result.split('<br>')
	if (first.startsWith('Strict ')) {
		const strict = readOutcome(first.slice(7).replace(/^error /, 'Error '))
		const [second, ...warnings] = rest
		if (!second?.startsWith('Non-strict ')) throw new Error('missing non-strict outcome')
		const nonStrict = readOutcome(second.slice(11).replace(/^error /, 'Error '))
		if (warnings.length) nonStrict.warnings = warnings.map(warning => {
			if (!warning.startsWith('Warning ')) throw new Error(`unknown diagnostic ${warning}`)
			return JSON.parse(literal(warning.slice(8)))
		})
		return { ...call, expect: { strict, nonStrict } }
	}
	if (rest.length) throw new Error(`unexpected example suffix ${rest.join('<br>')}`)
	const exactCall = (call.options !== undefined || call.jsOptions !== undefined)
		&& (argument == null || !Object.keys(argument).length || Object.hasOwn(argument, 'strict'))
	return { ...call, expect: exactCall ? { asCalled: readOutcome(first) } : { both: readOutcome(first) } }
}

export function readSpec(markdown: string) {
	const rules = new Set<string>()
	const examples = new Map<string, Example>()
	const openings = new Set<string>()
	let section = ''
	let fence = ''
	let header: string[] = []
	let row = 0
	let example = 0
	function rule(id: string) {
		const key = section + '/' + id
		if (rules.has(key)) throw new Error(`duplicate rule ${key}`)
		rules.add(key)
	}
	// Include a short piece of the rule itself. Swapping two steps or rows
	// can leave every ordinal present while changing what those ordinals mean.
	function numbered(group: string, ordinal: string | number, wording: string) {
		const opening = wording.toLowerCase().match(/[a-z0-9]+/g)?.slice(0, 4).join('-')
		const key = `${section}/${group}/${opening}`
		if (!opening || openings.has(key)) throw new Error(`ambiguous rule opening ${key}`)
		openings.add(key)
		rule(`${group}-${ordinal}/${opening}`)
	}
	for (const [index, line] of markdown.split(/\r?\n/).entries()) {
		try {
			if (line.startsWith('```')) {
				fence = fence ? '' : line.slice(3)
				continue
			}
			if (fence) {
				const production = /^(\w[\w-]*)(?:\(\w+\))?\s*=/.exec(line)
				if (fence === 'ebnf' && production && /^[3-68](\.|$)/.test(section)) rule(production[1])
				continue
			}
			const heading = /^#{2,3} (\d+(?:\.\d+)*)\.? /.exec(line)
			if (heading) {
				section = heading[1]
				example = 0
			}
			// Section 11 numbers release decisions, which have no parser input.
			const step = /^(\d+)\. (.+)/.exec(line)
			if (step && section !== '11') numbered('step', step[1], step[2])
			if (!line.startsWith('|')) {
				header = []
				continue
			}
			const cells = line.slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim())
			if (!header.length) {
				header = cells
				row = 0
				continue
			}
			if (cells.length !== header.length || !line.endsWith('|')) throw new Error('unexpected table layout')
			if (cells.every(cell => /^:?-+:?$/.test(cell))) continue
			row++
			const input = header.indexOf('Document (JSON string)')
			if (input >= 0) {
				const result = header.includes('Lima 2.0') ? header.indexOf('Lima 2.0') : header.indexOf('Result')
				if (result < 0) throw new Error('missing result column')
				const id = section + '/example-' + ++example
				if (examples.has(id)) throw new Error(`duplicate example ${id}`)
				examples.set(id, readExample(cells[input], cells[result]))
			} else if (['7', '10', '10.1'].includes(section)) {
				const table = header[0].split(' ')[0].toLowerCase()
				numbered(table, row, cells[0])
			}
		} catch (cause) {
			throw new Error(`specification line ${index + 1}: ${(cause as Error).message}`)
		}
	}
	return { rules, examples }
}
