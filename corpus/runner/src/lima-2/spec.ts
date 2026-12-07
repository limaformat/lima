import { readResult } from './result-cell.ts'
import { exampleOptions, readOptions, type Options } from './options.ts'
import { specForms, type FormKind, type SpecForms } from './spec-forms.ts'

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

function outcome(text: string): Outcome {
	if (text === 'Call error') return { callError: true }
	if (text.startsWith('Error ')) return { error: JSON.parse(literal(text.slice(6))) }
	return { result: readResult(literal(text)) }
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
	const [first, ...rest] = result.split('<br>')
	if (first.startsWith('Strict ')) {
		const strict = outcome(first.slice(7).replace(/^error /, 'Error '))
		const [second, ...warnings] = rest
		if (!second?.startsWith('Non-strict ')) throw new Error('missing non-strict outcome')
		const nonStrict = outcome(second.slice(11).replace(/^error /, 'Error '))
		if (warnings.length) nonStrict.warnings = warnings.map(warning => {
			if (!warning.startsWith('Warning ')) throw new Error(`unknown diagnostic ${warning}`)
			return JSON.parse(literal(warning.slice(8)))
		})
		return { ...call, expect: { strict, nonStrict } }
	}
	if (rest.length) throw new Error(`unexpected example suffix ${rest.join('<br>')}`)
	const exactCall = (call.options !== undefined || call.jsOptions !== undefined)
		&& (argument == null || !Object.keys(argument).length || Object.hasOwn(argument, 'strict'))
	return { ...call, expect: exactCall ? { asCalled: outcome(first) } : { both: outcome(first) } }
}

function tableCells(line: string | undefined) {
	if (line === undefined || /^(?: {4}| *\t)/.test(line)) return
	const cells = line.trim().split(/(?<!\\)\|/)
	if (cells.length < 2) return
	if (cells[0] === '') cells.shift()
	if (cells.at(-1) === '') cells.pop()
	return cells.map(cell => cell.trim())
}

function numericCell(cell: string) {
	return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cell.replace(/^`(.*)`$/, '$1').trim())
}

// Read the specification's top-level Markdown blocks directly. Example
// cells use JSON with \u007c for a pipe.
export function readSpec(markdown: string, classification: SpecForms = specForms) {
	const rules = new Set<string>()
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
	function numbered(group: string, ordinal: string | number, wording: string) {
		const opening = wording.toLowerCase().match(/[a-z0-9]+/g)?.slice(0, 4).join('-')
		const key = `${section}/${group}/${opening}`
		if (!opening || openings.has(key)) throw new Error(`ambiguous rule opening ${key}`)
		openings.add(key)
		rule(`${group}-${ordinal}/${opening}`)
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
			const input = header.indexOf('Document (JSON string)')
			const result = header.includes('Lima 2.0') ? header.indexOf('Lima 2.0') : header.indexOf('Result')
			const readExamples = form.use === 'excluded' && form.examples
			if (readExamples) {
				if (input < 0) throw new Error('missing document column')
				if (result < 0) throw new Error('missing result column')
			}
			const group = header[0].split(' ')[0].toLowerCase()
			index++ // Skip the delimiter row.
			for (let row = 1; ; row++) {
				const cells = tableCells(lines[index + 1])
				if (!cells) break
				index++
				if (cells.length !== header.length) throw new Error('unexpected table layout')
				if (readExamples) examples.set(section + '/example-' + ++example, readExample(cells[input], cells[result]))
				if (form.use === 'rules') {
					const wording = numericCell(cells[0])
						? cells.slice(1).find(cell => /[a-z]/i.test(cell) && !numericCell(cell))
						: cells[0]
					if (!wording) throw new Error('rule table row has no wording')
					numbered(group, row, wording)
				}
			}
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
	return { rules, examples }
}
