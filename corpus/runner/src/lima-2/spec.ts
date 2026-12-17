import { specForms, type ChangedColumns, type FormKind, type SpecForms } from './spec-forms.ts'

/**
 * The markers around an example table. The table between them is rendered from the cases (examples.ts) and never
 * edited by hand. A marker is an HTML comment, which Markanto, CommonMark and GitHub render as nothing, and the only
 * HTML the specification holds.
 */
export const EXAMPLES_BEGIN = '<!-- examples -->'
export const EXAMPLES_END = '<!-- /examples -->'

/** The lines of a section's example table: its two markers, and its columns of readings if they compare editions. */
export interface ExampleTable { begin: number; end: number; changed?: ChangedColumns }

function tableCells(line: string | undefined) {
	if (line === undefined || /^(?: {4}| *\t)/.test(line)) return
	const cells = line.trim().split(/(?<!\\)\|/)
	if (cells.length < 2) return
	if (cells[0] === '') cells.shift()
	if (cells.at(-1) === '') cells.pop()
	return cells.map(cell => cell.trim())
}

// The specification renders as plain Markdown everywhere, so it holds no HTML outside code but its example markers.
// A marker is read before this as the whole of its line: it starts at column 0, and its comment closes on that line
// with nothing after it, which is the comment that every renderer shows as nothing. Any other comment is refused.
function rejectHtml(line: string) {
	const html = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>|<!--/i.exec(line.replace(/`[^`]*`/g, ''))
	if (html?.[0] === '<!--')
		throw new Error(`HTML <!-- outside code: the only comment is an example marker, the whole line ${EXAMPLES_BEGIN} or ${EXAMPLES_END}`)
	if (html) throw new Error(`HTML ${html[0]} outside code`)
}

function numericCell(cell: string) {
	return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cell.replace(/^`(.*)`$/, '$1').trim())
}

const listItem = /^([ \t]*)(\d{1,9})([.)])(?:([ \t]+)(.*))?$/

// Read the specification's top-level Markdown blocks directly: the rules, and where each section's example table
// stands. The rows of an example table are not read: the cases are their source.
export function readSpec(markdown: string, classification: SpecForms = specForms) {
	const rules = new Set<string>()
	// The cells of each rule table row, by its rule.
	const ruleRows = new Map<string, string[]>()
	const exampleTables = new Map<string, ExampleTable>()
	// The line of the opening marker, and the table found after it.
	let marked: { begin: number; changed?: ChangedColumns; table: boolean } | undefined
	const openings = new Set<string>()
	const lines = markdown.split(/\r?\n/)
	const sections = new Map<string, { line: number; forms: number }>()
	let section = ''
	let sectionState = { line: 1, forms: 0 }
	let list: { marker: string; rules: boolean; steps: number } | undefined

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
			if (line === EXAMPLES_BEGIN) {
				// After a blank line a comment starts a block of its own in every renderer. CommonMark also lets it
				// interrupt a paragraph, a rule the check does not expect of each of them. The line after the marker
				// and the line before the closing one belong to the rendering.
				if (lines[index - 1]?.trim())
					throw new Error('an opening example marker follows a blank line, where a comment starts a block of its own in every renderer')
				if (marked) throw new Error('example markers do not nest')
				if (exampleTables.has(section)) throw new Error(`a second example table in §${section}`)
				marked = { begin: index, table: false }
				continue
			}
			if (line === EXAMPLES_END) {
				if (!marked?.table) throw new Error(marked ? 'no example table between the example markers' : 'a closing example marker without its opening')
				exampleTables.set(section, { begin: marked.begin, end: index, ...(marked.changed === undefined ? {} : { changed: marked.changed }) })
				marked = undefined
				continue
			}
			rejectHtml(line)
			const heading = /^ {0,3}#{2,6} (\d+(?:\.\d+)*)\.? /.exec(line)
			if (heading) {
				if (marked) throw new Error('a heading between the example markers')
				section = heading[1]
				if (sections.has(section)) throw new Error(`duplicate section §${section}`)
				sectionState = { line: index + 1, forms: 0 }
				sections.set(section, sectionState)
				list = undefined
				continue
			}

			const step = listItem.exec(line)
			if (step && (list || step[1].length <= 3)) {
				const [, indent, ordinal, marker, padding, wording] = step
				if (indent && list) {
					if (list.rules)
						throw new Error(`a sub-step in §${section} must follow a one-line parent label ending with ":" or another sub-step`)
					continue
				}
				if (list?.marker !== marker) list = { marker, rules: classify('numbered list').use === 'rules', steps: 0 }
				if (!list.rules) continue
				if (indent) throw new Error(`step §${section} ${ordinal} must start in column 1`)
				if (ordinal !== String(++list.steps)) throw new Error(`expected step §${section} ${list.steps}`)
				const text = wording?.trim()
				if (!text || text === ':') throw new Error(`step §${section} ${ordinal} has no wording`)
				if (!text.endsWith(':')) {
					numbered('step', ordinal, text)
					continue
				}

				// The sub-list aligns with the label. With more than four columns of padding, Markdown reads code.
				const markerWidth = ordinal.length + 1
				const childIndent = [...padding].reduce((column, character) =>
					column + (character === '\t' ? 4 - column % 4 : 1), markerWidth)
				if (childIndent - markerWidth > 4)
					throw new Error(`label for step §${section} ${ordinal} starts inside indented code`)
				let children = 0
				for (let next = index + 1; next < lines.length; next++) {
					if (!lines[next].trim()) continue
					const child = listItem.exec(lines[next])
					if (!child?.[1]) break
					index = next
					rejectHtml(lines[index])
					const number = `${ordinal}.${++children}`
					const location = `sub-step §${section} ${number}`
					if (child[1] !== ' '.repeat(childIndent))
						throw new Error(`${location} must start in column ${childIndent + 1}`)
					if (child[3] !== '.') throw new Error(`${location} must use a "." marker`)
					if (child[2] !== String(children)) throw new Error(`expected sub-step ${number}`)
					if (!child[5]?.trim()) throw new Error(`${location} has no wording`)
					numbered('step', number, child[5])
				}
				if (children === 0) throw new Error(`label for step §${section} ${ordinal} must be followed by sub-steps`)
				continue
			}

			// A line of prose can lazily continue a list item. Keep the list open so that a numbered
			// line after that prose is checked, even when it is too far indented to open a list.
			if (line.trim() && !/^[ \t]/.test(line) && !lines[index - 1]?.trim()) list = undefined
			const header = tableCells(line)
			if (!header) continue
			const delimiter = tableCells(lines[index + 1])
			if (!delimiter?.length || !delimiter.every(cell => /^:?-+:?$/.test(cell))) continue
			const form = classify('table')
			if (header.length !== delimiter.length) throw new Error('unexpected table layout')
			list = undefined
			const examples = form.use === 'excluded' && form.examples === true
			if (examples && (!marked || marked.table)) throw new Error(`an example table stands alone between ${EXAMPLES_BEGIN} and ${EXAMPLES_END}`)
			if (!examples && marked) throw new Error('only an example table stands between the example markers')
			if (examples && marked) Object.assign(marked, { table: true }, form.changed === undefined ? {} : { changed: form.changed })
			const group = header[0].split(' ')[0].toLowerCase()
			index++ // Skip the delimiter row.
			for (let row = 1; ; row++) {
				const cells = tableCells(lines[index + 1])
				if (!cells) break
				index++
				rejectHtml(lines[index])
				if (cells.length !== header.length) throw new Error('unexpected table layout')
				if (form.use === 'rules') {
					const wording = numericCell(cells[0])
						? cells.slice(1).find(cell => /[a-z]/i.test(cell) && !numericCell(cell))
						: cells[0]
					if (!wording) throw new Error('rule table row has no wording')
					ruleRows.set(numbered(group, row, wording), cells)
				}
			}
		} catch (cause) {
			throw new Error(`specification line ${index + 1}: ${(cause as Error).message}`)
		}
	}
	if (marked) throw new Error(`specification line ${marked.begin + 1}: an opening example marker without its closing`)
	for (const [number, forms] of Object.entries(classification)) {
		const found = sections.get(number)
		if (!found) throw new Error(`specification line ${lines.length}: classification refers to missing section §${number}`)
		const missing = forms[found.forms]
		if (missing) {
			throw new Error(`specification line ${found.line}: missing ${missing.kind} for §${number} form ${found.forms + 1}`)
		}
	}
	return { rules, ruleRows, exampleTables }
}
