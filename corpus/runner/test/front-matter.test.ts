import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	checkMatrix, frontMatterForms, loadFrontMatterCase, loadFrontMatterFile, loadFrontMatterSuite, readMatrix, utf16Offset,
} from '../src/front-matter.ts'
import { readSpec } from '../src/lima-2/spec.ts'
import { checkCoverage } from '../src/lima-2/suite.ts'

const corpus = join(import.meta.dirname, '..', '..')
const companion = readFileSync(join(corpus, '..', 'docs', 'front-matter-fences.md'), 'utf8')
const limaRules = readSpec(readFileSync(join(corpus, '..', 'docs', 'lima-spec.md'), 'utf8')).rules

const position = (line: string, column: string) => ({ line, column })
const present = {
	id: 'present', specVersion: '1.0', rules: ['2/step-4/on-a-closer-the'], input: '---\nk: |\n  a\n---\n',
	expect: { kind: 'present', document: 'k: |\n  a\n', body: '', documentStart: position('2', '1'), documentEnd: position('4', '1'), bodyStart: position('5', '1') },
}
const reading = { rules: ['5.3/step-4/remove-trailing-zero-length'], expect: { both: { result: { k: 'a\n' } } } }

test('the suite cites every rule of the companion, and each case loads', () => {
	const { cases, spec } = loadFrontMatterSuite(corpus)
	assert.ok(spec.rules.size > 0 && cases.length >= spec.rules.size)
	assert.deepEqual([...new Set(cases.map(c => c.expect.kind))].sort(), ['malformed', 'none', 'present'])
	assert.ok(cases.some(c => c.parseCore))
})

test('the gate fails on a rule without a case and on a citation of a rule that does not exist', () => {
	const spec = readSpec(companion, frontMatterForms)
	const { cases } = loadFrontMatterSuite(corpus)
	const [first] = spec.rules
	assert.throws(() => checkCoverage(cases.filter(c => !c.rules.includes(first)), spec), new RegExp(`uncovered rule ${RegExp.escape(first)}$`))
	const unknown = { ...cases[0], rules: [...cases[0].rules, '2/step-9/no-such-step'] }
	assert.throws(() => checkCoverage([unknown, ...cases.slice(1)], spec), /unknown rule 2\/step-9\/no-such-step$/)
	// A form of the companion that the classification does not list.
	assert.throws(() => readSpec(companion.replace('## 5. Differences', '1. A new step.\n\n## 5. Differences'), frontMatterForms),
		/unclassified numbered list at §4 form 2/)
})

// The matrix is the suite's claim of coverage: each distinction of a rule with the cases that show it. It is checked
// against the citations of the cases, so neither changes without the other.
test('the conformance matrix has a row for every rule, witnesses that cite the rule of their row, and every case', () => {
	const { cases, spec, matrix } = loadFrontMatterSuite(corpus)
	assert.ok(matrix.length > spec.rules.size)
	assert.deepEqual(matrix[0], { rule: '2/step-1/read-physical-lines-from', distinction: 'LF ends a line.', witnesses: ['line-feed-breaks'], members: ['kind'] })
	const readme = readFileSync(join(corpus, 'front-matter', 'README.md'), 'utf8')
	const check = (text: string, suite: { id: string; rules: string[] }[] = cases) => () => checkMatrix(readMatrix(text), suite, spec.rules)
	assert.doesNotThrow(check(readme))
	const row = '| `2/step-2/on-the-first-line` | An indented first line does not open. | `indented-opener` | `kind` |\n'
	assert.ok(readme.includes(row))
	const finding = /\n\| `4\/step-4\/the-finding-of-a` \|[^\n]*/g
	assert.equal(readme.match(finding)?.length, 2)
	const refused: [() => void, RegExp][] = [
		[check(readme.replace(finding, '')), /^Error: conformance matrix: no row for the rule 4\/step-4\/the-finding-of-a$/],
		[check(readme.replace(row, '')), /^Error: conformance matrix: the case indented-opener witnesses no row$/],
		[check(readme.replace(row, row.replace('`indented-opener`', '`indented-opener`, `no-such-case`'))), /^Error: conformance matrix: unknown case no-such-case$/],
		[check(readme.replace(row, row.replace('`indented-opener`', '`indented-opener`, `adjacent-fences`'))),
			/^Error: conformance matrix: adjacent-fences does not cite 2\/step-2\/on-the-first-line, the rule of its row$/],
		[check(readme.replace(row, row.replace('2/step-2/on-the-first-line', '2/step-9/no-such-step'))), /^Error: conformance matrix: unknown rule 2\/step-9\/no-such-step$/],
		[check(readme.replace(row, row.replace('`kind`', '`hint`'))), /^Error: conformance matrix: hint is no member of a result$/],
		[check(readme.replace(row, row.replace('`kind`', 'kind'))), /^Error: conformance matrix: expected names in backticks/],
		// A row that Markdown still shows as one is refused, and not left out of the count.
		[check(readme.replace(row, row.replace('`2/step-2/on-the-first-line`', '2/step-2/on-the-first-line'))), /^Error: conformance matrix: expected names in backticks/],
		[check(readme.replace(row, ` ${row}`)), /^Error: conformance matrix: expected a rule, a distinction, witnesses and members in/],
		[check(readme.replace(row, row.replace('`2/step-2/on-the-first-line`', '`2/step-2/on-the-first-line`, `2/step-9/no-such-step`'))),
			/^Error: conformance matrix: expected one rule in/],
		[check(readme.replace('| Rule | Distinction |', '| Rule | What it says |')), /^Error: conformance matrix: expected the table to start with \| Rule \| Distinction \|/],
		[check(readme.replace(row, row.replace(' | `kind`', ''))), /^Error: conformance matrix: expected a rule, a distinction, witnesses and members in/],
		[check(readme.replace('## Conformance matrix', '## Coverage')), /^Error: the README has no section "Conformance matrix"$/],
		// A case that is added without a row.
		[check(readme, [...cases, { id: 'new-case', rules: ['2/step-2/on-the-first-line'] }]), /^Error: conformance matrix: the case new-case witnesses no row$/],
	]
	for (const [refuse, message] of refused) assert.throws(refuse, message)
})

test('the gate fails on a case that its schema or its decoder refuses', () => {
	assert.equal(loadFrontMatterCase(present, limaRules).expect.kind, 'present')
	const refused: [unknown, RegExp][] = [
		[{ ...present, extra: true }, /^Error: case\.extra: unknown field$/],
		[{ ...present, specVersion: '2.1' }, /^Error: case\.specVersion: expected 1\.0$/],
		[{ ...present, rules: [] }, /^Error: case\.rules: too few items$/],
		[{ ...present, expect: { kind: 'none' } }, /^Error: case\.expect: expected one alternative/],
		[{ ...present, expect: { kind: 'malformed', finding: { id: 'frontmatter/other', line: '1', column: '1' } } }, /^Error: case\.expect: expected one alternative/],
		[{ ...present, expect: { ...present.expect, bodyStart: position('5', '01') } }, /^Error: expect\.bodyStart\.column: "01" is not the decimal spelling/],
		[{ ...present, expect: { ...present.expect, bodyStart: { line: 5, column: 1 } } }, /^Error: expect\.bodyStart\.line: an integer is the string of its decimal spelling/],
		[{ ...present, expect: { ...present.expect, bodyStart: position('6', '1') } }, /^Error: expect\.bodyStart: line 6 is beyond the input$/],
		[{ ...present, expect: { ...present.expect, documentEnd: position('4', '5') } }, /^Error: expect\.documentEnd: column 5 is beyond line 4$/],
		[{ ...present, parseCore: { ...reading, rules: ['5.3/step-9/no-such-step'] } }, /^Error: parseCore: unknown rule 5\.3\/step-9\/no-such-step of the Lima specification$/],
		[{ ...present, parseCore: { ...reading, expect: { both: { result: { k: 1 } } } } }, /^Error: present: expect\.both\.result\.k: a number is an int or a float marker/],
		[{ ...present, parseCore: { ...reading, expect: { always: {} } } }, /^Error: present: case\.expect: expected one alternative/],
		[{ ...present, expect: { kind: 'none', body: present.input }, parseCore: reading }, /^Error: parseCore reads a document, which only a present result has$/],
	]
	for (const [value, message] of refused) assert.throws(() => loadFrontMatterCase(value, limaRules), message, JSON.stringify(value))
})

test('a case file is printable ASCII, named by its id, and names each member once', () => {
	const directory = mkdtempSync(join(tmpdir(), 'front-matter-'))
	try {
		const load = (file: string, text: string) => {
			writeFileSync(join(directory, file), text)
			return () => loadFrontMatterFile(directory, file, limaRules)
		}
		const written = JSON.stringify(present, null, 2) + '\n'
		assert.equal(load('present.json', written)().id, 'present')
		assert.throws(load('other.json', written), /^Error: other\.json: filename must match id$/)
		assert.throws(load('present.json', written.replace('\\n---\\n', '\\n\u00a0---\\n')), /^Error: present\.json: a case file is printable ASCII and LF/)
		assert.throws(load('present.json', written.replace('\n', '\r\n')), /^Error: present\.json: a case file is printable ASCII and LF/)
		assert.throws(load('present.json', written.replace('"id": "present",', '"id": "present", "id": "present",')),
			/^Error: present\.json: the case file repeats the member name "id"$/)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('a position is an offset in UTF-16 code units, counted on its own line', () => {
	const input = '\uFEFF---\r\nkey: [😀, 1.10]\r\n---\r\nbody'
	assert.deepEqual([[1, 1], [1, 2], [2, 1], [2, 10], [3, 1], [4, 1], [4, 5]].map(([line, column]) => utf16Offset(input, { line, column })),
		[0, 1, 6, 16, 23, 28, 32])
	assert.equal(utf16Offset('a\rb\r\nc\nd', { line: 4, column: 2 }), 8)
	assert.equal(utf16Offset('---\n', { line: 2, column: 1 }), 4)
	assert.throws(() => utf16Offset('---', { line: 2, column: 1 }), /^Error: line 2 is beyond the input$/)
	assert.throws(() => utf16Offset('😀', { line: 1, column: 3 }), /^Error: column 3 is beyond line 1$/)
})
