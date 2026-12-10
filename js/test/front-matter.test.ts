import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadFrontMatterSuite, utf16Offset } from '../../corpus/runner/src/front-matter.ts'
import { runModes } from '../../corpus/runner/src/lima-2/execute.ts'
import * as binding from '../../corpus/runner/src/lima-2/typescript.ts'
import { seededRng } from '../../corpus/runner/src/seeded-rng.ts'
import { isCallError } from '../src/api.ts'
import { splitFrontMatter, type FrontMatterSplit } from '../src/index.ts'

// A finding's hint is prose, which no case compares (§3 of the companion).
const withoutHint = (split: FrontMatterSplit) =>
	split.kind === 'malformed' ? { kind: split.kind, finding: { ...split.finding, hint: undefined } } : split

const { cases } = loadFrontMatterSuite(join(import.meta.dirname, '..', '..', 'corpus'))
for (const c of cases) test(`front matter case ${c.id}`, () => {
	const split = splitFrontMatter(c.input)
	const { expect } = c
	if (expect.kind === 'none') assert.deepEqual(split, expect)
	if (expect.kind === 'malformed') {
		assert.deepEqual(withoutHint(split), { kind: 'malformed', finding: { ...expect.finding, hint: undefined } })
		assert.ok(split.kind === 'malformed' && split.finding.hint.includes('---'), 'the hint asks for a closing ---')
	}
	if (expect.kind === 'present') {
		assert.deepEqual(split, {
			kind: 'present',
			document: expect.document,
			body: expect.body,
			documentStartLine: expect.documentStart.line,
			documentStart: utf16Offset(c.input, expect.documentStart),
			documentEnd: utf16Offset(c.input, expect.documentEnd),
			bodyStart: utf16Offset(c.input, expect.bodyStart),
		})
		assert.ok(split.kind === 'present')
		// §4 step 3: line l of the document is line documentStartLine + l - 1 of the input. The document is the input
		// between its boundaries, so a line of it that starts where that line of the input starts holds the same
		// characters in the same columns. One walk over the line starts of the input and the lines of the document.
		assert.equal(c.input.slice(split.documentStart, split.documentEnd), split.document)
		const lineStarts = [0, ...Array.from(c.input.matchAll(/\r\n|\r|\n/g), found => found.index + found[0].length)]
		let line = split.documentStartLine
		let offset = split.documentStart
		for (const text of split.document.match(/[^\r\n]*(?:\r\n|\r|\n)/g) ?? []) {
			assert.equal(lineStarts[line - 1], offset, `line ${line}`)
			line++
			offset += text.length
		}
		// The end of the document is column 1 of the closing line.
		assert.equal(lineStarts[line - 1], split.documentEnd)
		// The reader reads the document that the split gives.
		if (c.parseCore) assert.deepEqual(runModes({ ...c.parseCore, input: split.document }, binding), [])
	}
})

test('the worked example has the offsets 6, 23 and 28, and the 1 of 1.10 at line 2, column 10 of the file', () => {
	const input = '\uFEFF---\r\nkey: [😀, 1.10]\r\n---\r\nbody'
	const split = splitFrontMatter(input)
	assert.ok(split.kind === 'present')
	assert.deepEqual([split.documentStart, split.documentEnd, split.bodyStart], [6, 23, 28])
	// The 1 is at line 1, column 10 of the document, and so at line 2, column 10 of the file, offset 16.
	const at = { line: split.documentStartLine + 1 - 1, column: 10 }
	assert.equal([...split.document.split('\r\n')[0]][at.column - 1], '1')
	assert.equal([...input.split('\r\n')[at.line - 1]][at.column - 1], '1')
	assert.equal(utf16Offset(input, at), 16)
})

test('the decision of this companion: an opener without a closer is malformed, not a file without front matter', () => {
	for (const input of ['---', '---\n', '---\r\ntitle: x\r\n', '--- \t\ntitle: x\n----\n--- #\n...\n']) {
		assert.deepEqual(withoutHint(splitFrontMatter(input)),
			{ kind: 'malformed', finding: { id: 'frontmatter/unclosed', line: 1, column: 1, hint: undefined } }, JSON.stringify(input))
	}
	const split = splitFrontMatter('\uFEFF---\ntitle: x\n')
	assert.ok(split.kind === 'malformed')
	assert.equal(split.finding.column, 2)
	assert.match(split.finding.hint, /^Close the front matter with a line ---/)
})

test('a call with an input that is not a string is a call error', () => {
	for (const input of [undefined, null, 1, new String('---\n---\n')])
		assert.throws(() => splitFrontMatter(input as string), (error: unknown) => isCallError(error))
})

// An independent reference of §2: its own list of lines, read character by character, sharing no code with the
// function. Each line records where it starts and where the next one starts, after its line break.
function reference(input: string): unknown {
	const lines: { start: number; text: string; next: number }[] = []
	for (let start = 0; ;) {
		let end = start
		while (end < input.length && input[end] !== '\r' && input[end] !== '\n') end++
		const next = input.startsWith('\r\n', end) ? end + 2 : Math.min(end + 1, input.length)
		lines.push({ start, text: input.slice(start, end), next })
		if (end === input.length) break
		start = next
	}
	const isFence = (text: string) => text.startsWith('---') && [...text.slice(3)].every(c => c === ' ' || c === '\t')
	const byteOrderMark = input.startsWith('\uFEFF')
	if (!isFence(byteOrderMark ? lines[0].text.slice(1) : lines[0].text)) return { kind: 'none', body: input }
	const closer = lines.findIndex((line, index) => index > 0 && isFence(line.text))
	if (closer < 0) return { kind: 'malformed', finding: { id: 'frontmatter/unclosed', line: 1, column: byteOrderMark ? 2 : 1, hint: undefined } }
	return {
		kind: 'present',
		document: input.slice(lines[1].start, lines[closer].start),
		body: input.slice(lines[closer].next),
		documentStartLine: 2,
		documentStart: lines[1].start,
		documentEnd: lines[closer].start,
		bodyStart: lines[closer].next,
	}
}

test('the function agrees with the independent reference on generated files', () => {
	// Lines that open, close, stay in the document or come near a fence line, and the three line breaks. Two breaks
	// in a row can meet as CRLF, and the last line may end the input without one.
	const openers = ['---', '\uFEFF---', '--- \t', '\uFEFF\uFEFF---', '----', '', 'a: 1']
	const lines = ['---', '---', '--- \t', '\uFEFF---', '----', '--- #', '---\u00a0', '  ---', '...', '', 'a: 1', '😀: x', '\uD800']
	const breaks = ['\n', '\n', '\r\n', '\r']
	const kinds = new Map<string, number>()
	for (let seed = 0; seed < 5000; seed++) {
		const random = seededRng(seed ^ 0xf3e7)
		const pick = (list: string[]) => list[Math.floor(random() * list.length)]
		let input = pick(openers)
		for (let count = Math.floor(random() * 7); count > 0; count--) input += pick(breaks) + pick(lines)
		if (random() < 0.5) input += pick(breaks)
		const split = splitFrontMatter(input)
		assert.deepEqual(withoutHint(split), reference(input), JSON.stringify(input))
		kinds.set(split.kind, (kinds.get(split.kind) ?? 0) + 1)
	}
	assert.deepEqual([...kinds.keys()].sort(), ['malformed', 'none', 'present'])
	for (const count of kinds.values()) assert.ok(count > 500, `each kind is generated often: ${[...kinds]}`)
})
