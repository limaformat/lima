import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { IMPLEMENTED, runGenerator } from '../src/generators/index.ts'
import { renderExamples, renderTable } from '../src/lima-2/examples.ts'
import { float, int } from '../src/lima-2/fixture.ts'
import { PARAMETERS } from '../src/lima-2/generated.ts'
import { EXAMPLES_BEGIN, EXAMPLES_END, readSpec } from '../src/lima-2/spec.ts'
import type { SpecForms } from '../src/lima-2/spec-forms.ts'
import { checkCoverage, decodeCase, loadFile, loadFixture, loadSuite, type Case, type Shown } from '../src/lima-2/suite.ts'
import { runModes, type Binding } from '../src/lima-2/execute.ts'
import { hostValue } from '../src/lima-2/wire.ts'

const isCallError = (error: unknown) => error instanceof TypeError
const corpus = join(import.meta.dirname, '..', '..')

const markdown = [
	'## 3. Keys',
	'1. Decode.',
	'```ebnf',
	'key = "k" ;',
	'```',
	'',
	EXAMPLES_BEGIN,
	'',
	'| Document (JSON string) | Result |',
	'| --- | --- |',
	'| `"k: x"` | `{"k":"x"}` |',
	'',
	EXAMPLES_END,
	'',
	'## 7. Limits',
	'| Quantity | Maximum | What is measured |',
	'| --- | ---: | --- |',
	'| Keys | 1 | Keys |',
].join('\n')
const forms: SpecForms = {
	'3': [
		{ kind: 'numbered list', use: 'rules' },
		{ kind: 'ebnf fence', use: 'rules' },
		{ kind: 'table', use: 'excluded', examples: true, reason: 'Shows a call and its outcome.' },
	],
	'7': [{ kind: 'table', use: 'rules' }],
}
const readFixtureSpec = (source: string) => readSpec(source, forms)
const rules = ['3/key', '3/step-1/decode', '7/quantity-1/keys']
const fixture = { specVersion: '2.4', id: 'key', input: 'k: x', rules, expect: { both: { result: { k: 'x' } } } }
const example = { ...fixture, examples: [{ at: '3/example-1' }] }

// The rows of the table that shows the given cases, each at the position 3/example-N of its place in the list.
type Shape = Record<string, unknown> & { shown?: Omit<Shown, 'at'> }
function rows(...cases: Shape[]): string[] {
	const changed = cases.some(c => c.shown) ? { earlier: 'Earlier reading', edition: 'Lima 2.1' } : undefined
	return renderTable(cases.map(({ shown, ...c }, i) => {
		const at = `3/example-${i + 1}`
		return { c: loadFixture('.', { ...fixture, ...c }), shown: { at, ...shown } }
	}), changed)
}

test('a case is its own source: its call, its outcome, and the positions at which the specification shows it', () => {
	const metadata = { from: ['earlier-key'], rewritten: true, notes: 'Key decoding.' }
	const c = loadFixture('.', { ...example, ...metadata })
	assert.deepEqual(c, { ...example, ...metadata })
	assert.deepEqual([...checkCoverage([c], readFixtureSpec(markdown)).keys()], ['3/example-1'])
	assert.equal(renderExamples(markdown, [c], forms), markdown)
	for (const api of ['parse', 'parseCore', 'parseReferences']) assert.equal(loadFixture('.', { ...fixture, api }).api, api)
})

test('the check fails when a row is edited by hand, when a case changes without rendering, and when a marker is missing', () => {
	const c = loadFixture('.', example)
	const stale = (source: string, cases: Case[] = [c]) => renderExamples(source, cases, forms) !== source
	assert.equal(stale(markdown), false)
	// A hand edit of a row, of the header, or a row added or removed.
	for (const edited of [markdown.replace('{"k":"x"}', '{"k":"y"}'), markdown.replace('| Result |', '| Value |'),
		markdown.replace('| `"k: x"` | `{"k":"x"}` |', '$&\n$&'), markdown.replace('| `"k: x"` | `{"k":"x"}` |\n', '')])
		assert.equal(renderExamples(edited, [c], forms), markdown)
	// A case edited without rendering: its outcome, its document, its position.
	assert.ok(stale(markdown, [loadFixture('.', { ...example, expect: { both: { result: { k: 'y' } } } })]))
	assert.ok(stale(markdown, [loadFixture('.', { ...example, input: 'k:  x' })]))
	assert.ok(stale(markdown, [c, loadFixture('.', { ...example, id: 'second', examples: [{ at: '3/example-2' }] })]))
	// A missing marker, or a table that is not what stands between them.
	const lines = markdown.split('\n')
	const without = (...markers: string[]) => lines.filter(line => !markers.includes(line)).join('\n')
	assert.throws(() => renderExamples(without(EXAMPLES_BEGIN), [c], forms),
		/specification line 8: an example table stands alone between <!-- examples --> and <!-- \/examples -->$/)
	assert.throws(() => renderExamples(without(EXAMPLES_END), [c], forms), /specification line 14: a heading between the example markers/)
	assert.throws(() => renderExamples(without(EXAMPLES_BEGIN, EXAMPLES_END), [c], forms), /specification line 8: an example table stands alone between/)
	assert.throws(() => renderExamples(markdown.replace(EXAMPLES_END, `${EXAMPLES_END}\n${EXAMPLES_END}`), [c], forms), /line 14: a closing example marker without its opening/)
	assert.throws(() => renderExamples(markdown.replace(EXAMPLES_BEGIN, `${EXAMPLES_BEGIN}\n\n${EXAMPLES_BEGIN}`), [c], forms), /line 9: example markers do not nest/)
	assert.throws(() => renderExamples(markdown.replace(/\| Doc[^]*\{"k":"x"\}` \|\n/, ''), [c], forms), /line 10: no example table between the example markers/)
	assert.throws(() => renderExamples(markdown + `\n\n${EXAMPLES_BEGIN}`, [c], forms), /line 20: an opening example marker without its closing/)
	const ruleTable = '| Quantity | Maximum | What is measured |'
	assert.throws(() => renderExamples(markdown.replace(ruleTable, `\n${EXAMPLES_BEGIN}\n\n${ruleTable}`), [c], forms), /only an example table stands between/)
	// Every section that shows examples has its table, and every table its examples.
	assert.throws(() => renderExamples(markdown, [], forms), /specification line 7: no case is an example of §3/)
	assert.throws(() => renderExamples(markdown, [c, loadFixture('.', { ...example, id: 'limit', examples: [{ at: '7/example-1' }] })], forms),
		/§7 shows examples and has no <!-- examples --> … <!-- \/examples --> for their table/)
})

test('the example tables of the specification are the rendering of the cases', () => {
	const path = join(corpus, '..', 'docs', 'lima-spec.md')
	const written = readFileSync(path, 'utf8')
	const { cases, examples } = loadSuite(corpus)
	assert.equal(renderExamples(written, cases), written, 'run bun src/lima-2/examples.ts in corpus/runner')
	// Every row between the markers comes from a case, and the text of a row holds no number of its own.
	assert.ok(examples.size > 0 && readSpec(written).exampleTables.size > 0)
	const edited = written.replace('Error `{"code":"INVALID_ESCAPE","line":1}`', 'Error `{"code":"INVALID_ESCAPE","line":1e0}`')
	assert.notEqual(edited, written)
	assert.equal(renderExamples(edited, cases), written)
	assert.throws(() => renderExamples(written.replace(EXAMPLES_BEGIN + '\n', ''), cases), /an example table stands alone between/)
	// A marker that does not follow a blank line, though every table is still its rendering.
	assert.throws(() => renderExamples(written.replace('\n\n' + EXAMPLES_BEGIN, '\n' + EXAMPLES_BEGIN), cases),
		/^Error: specification line [0-9]+: an opening example marker follows a blank line, where a comment starts a block of its own in every renderer$/)
})

// A marker is an HTML comment. Markanto and CommonMark both render it as nothing where it is the whole of its line:
// from column 0, closed on that line, with nothing after it. Only that line is a marker, and the specification holds
// no other comment, so the check refuses a marker that breaks one of these rules.
test('an example marker is the whole of its line', () => {
	const c = loadFixture('.', example)
	const broken: [rule: string, write: (marker: string) => string][] = [
		['starts at column 0', marker => ' ' + marker],
		['has nothing before it', marker => 'See ' + marker],
		['has nothing after it', marker => marker + ' and text'],
		['has no space after it', marker => marker + ' '],
		['closes on its line', marker => marker.replace(' -->', '\n-->')],
	]
	for (const [marker, line] of [[EXAMPLES_BEGIN, 7], [EXAMPLES_END, 13]] as const) for (const [rule, write] of broken) {
		const written = markdown.replace(marker, write(marker))
		const refused = { message: `specification line ${line}: HTML <!-- outside code: the only comment is an example marker, the whole line <!-- examples --> or <!-- /examples -->` }
		assert.throws(() => renderExamples(written, [c], forms), refused, `${marker} ${rule}`)
		assert.throws(() => readFixtureSpec(written), refused, `${marker} ${rule}`)
	}
})

// After a blank line a comment starts a block of its own in every renderer. The renderer writes the blank lines inside
// the markers and leaves the line before the opening one alone, so the check refuses an opening marker that follows
// text: it does not expect each renderer to let a comment interrupt a paragraph, as CommonMark does.
test('an opening example marker follows a blank line', () => {
	const c = loadFixture('.', example)
	assert.equal(renderExamples(markdown, [c], forms), markdown)
	// The line before the marker is not the renderer's, so the rendering would leave it there.
	for (const before of ['A paragraph.', '- An item.', '| A | row |']) {
		const joined = markdown.replace('\n' + EXAMPLES_BEGIN, before + '\n' + EXAMPLES_BEGIN)
		const refused = { message: 'specification line 7: an opening example marker follows a blank line, where a comment starts a block of its own in every renderer' }
		assert.throws(() => renderExamples(joined, [c], forms), refused, before)
		assert.throws(() => readFixtureSpec(joined), refused, before)
	}
	const separated = markdown.replace(EXAMPLES_BEGIN, 'A paragraph.\n\n' + EXAMPLES_BEGIN)
	assert.equal(renderExamples(separated, [c], forms), separated)
})

test('a table has the columns its examples fill, and a row for each strictness', () => {
	assert.deepEqual(rows({}), ['| Document (JSON string) | Result |', '| --- | --- |', '| `"k: x"` | `{"k":"x"}` |'])
	const warning = { code: 'UNRECOGNIZED_LINE', line: '1' }
	const split = { strict: { error: warning }, nonStrict: { result: {}, warnings: [warning, warning] } }
	assert.deepEqual(rows({ input: 'junk', expect: split }, { api: 'parseCore', options: { strict: false }, expect: { asCalled: { callError: true } } }), [
		'| Document (JSON string) | Entry point | Options | Strictness | Result | Warnings |',
		'| --- | --- | --- | --- | --- | --- |',
		'| `"junk"` | | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |',
		'| | | | Non-strict | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}`, `{"code":"UNRECOGNIZED_LINE","line":1}` |',
		'| `"k: x"` | `parseCore` | `{strict: false}` | As called | Call error | |',
	])
	// A diagnostic shows its fields in their order, whatever the order of the case.
	const token = { token: '${z}', column: '4', line: '1', code: 'UNRESOLVED_REFERENCE' }
	assert.equal(rows({ input: 'k: ${z}', expect: { both: { error: token } } })[2],
		'| `"k: ${z}"` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${z}"}` |')
	assert.equal(rows({ expect: { both: { error: { partial: 'p', code: 'INVALID_PARTIAL', path: 'p.a[0]' } } } })[2],
		'| `"k: x"` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p.a[0]"}` |')
	assert.equal(rows({ jsOptions: '{get strict() { return false }}', expect: { asCalled: { callError: true } } })[2],
		'| `"k: x"` | `{get strict() { return false }}` | As called | Call error |')
	assert.equal(rows({ options: { strict: true }, inheritedMode: 'core', expect: { asCalled: { callError: true } } })[2],
		'| `"k: x"` | `{strict: true}`; inherited in this JavaScript realm: `Object.prototype.mode = "core"` | As called | Call error |')
	// An example gives the outcome of the call as shown or of both settings, and shows a document.
	assert.throws(() => rows({ expect: { ...split, asCalled: split.strict } }), /3\/example-1 \(key\): an example gives the outcome/)
	assert.throws(() => rows({ input: null, expect: { asCalled: { callError: true } } }), /3\/example-1 \(key\): an example shows a document/)
})

// The rows of an example are chosen by the names of its outcomes and stand in the order of §2, strict and then
// non-strict. The order in which a file writes the members of expect and of earlier says nothing.
test('the rows of an example follow §2, whatever the order in which its case writes the outcomes', () => {
	const warning = { code: 'UNRECOGNIZED_LINE', line: '1' }
	const outcomes = { strict: { error: warning }, nonStrict: { result: {}, warnings: [warning] }, asCalled: { error: warning } }
	const ordered = (...modes: (keyof typeof outcomes)[]) => Object.fromEntries(modes.map(mode => [mode, outcomes[mode]]))
	const table = [
		'| Document (JSON string) | Strictness | Result | Warnings |',
		'| --- | --- | --- | --- |',
		'| `"junk"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |',
		'| | Non-strict | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |',
	]
	assert.deepEqual(Object.keys(ordered('nonStrict', 'strict')), ['nonStrict', 'strict'])
	assert.deepEqual(rows({ input: 'junk', expect: ordered('strict', 'nonStrict') }), table)
	assert.deepEqual(rows({ input: 'junk', expect: ordered('nonStrict', 'strict') }), table)
	// All three outcomes are no example, in whichever order.
	for (const modes of [['strict', 'nonStrict', 'asCalled'], ['nonStrict', 'asCalled', 'strict'], ['asCalled', 'nonStrict', 'strict'], ['nonStrict', 'strict', 'asCalled']] as const)
		assert.throws(() => rows({ input: 'junk', expect: ordered(...modes) }),
			{ message: '3/example-1 (key): an example gives the outcome of a call as shown, or of both settings, not of all three' }, modes.join(' '))
	// The earlier readings likewise, beside two outcomes and beside one for both settings.
	const earlier = { nonStrict: 'Skipped', strict: 'Refused' }
	const changed = rows({ input: 'junk', expect: ordered('nonStrict', 'strict'), shown: { change: 'A skipped line warns', earlier } },
		{ shown: { change: 'Keys', earlier } })
	assert.deepEqual(changed.slice(2), [
		'| A skipped line warns | `"junk"` | Strict | Refused | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |',
		'| | | Non-strict | Skipped | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |',
		'| Keys | `"k: x"` | Strict | Refused | `{"k":"x"}` | |',
		'| | | Non-strict | Skipped | `{"k":"x"}` | |',
	])
})

// A call as supplied has no warning callback (§2), so no call delivers a warning to compare. An outcome written for
// that call lists none: the table would show a warning that no run saw.
test('an outcome written for the call as supplied lists no warning, and a run as supplied compares none', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const warning = { code: 'UNRECOGNIZED_LINE', line: '1' }
	const skipped = { result: {}, warnings: [warning] }
	const c = { ...fixture, input: 'junk', options: { strict: false } }
	const refused = { message: 'key: expect.asCalled.warnings: a call as supplied has no warning callback, so its outcome lists no warning' }
	for (const expect of [{ asCalled: skipped }, { strict: { error: warning }, nonStrict: skipped, asCalled: skipped }]) {
		assert.throws(() => loadFixture('.', { ...c, expect }), refused)
		// A case built in code is refused where it is run and where it is rendered.
		const built = { ...c, expect } as Case
		assert.throws(() => runModes(built, binding), refused)
		assert.throws(() => renderTable([{ c: built, shown: { at: '3/example-1' } }]), refused)
	}
	// Written without the warning, the outcome is what the call gives, and what the table shows.
	const asCalled = loadFixture('.', { ...c, expect: { asCalled: { result: {}, warnings: [] } } })
	assert.deepEqual(runModes(asCalled, binding), [])
	assert.deepEqual(rows({ ...c, expect: { asCalled: { result: {} } } }).slice(2), ['| `"junk"` | `{strict: false}` | As called | `{}` |'])
	// A case with a strict and a non-strict outcome is run as supplied too, against the outcome of the setting in
	// force. That run compares no warning, though the non-strict outcome lists one.
	const both = loadFixture('.', { ...c, expect: { strict: { error: warning }, nonStrict: skipped } })
	assert.deepEqual(runModes(both, binding), [])
	const silent: Binding = { ...binding, parse: (input, options) => binding.parse(input, { ...options, onWarning: undefined }) }
	assert.deepEqual(runModes(both, silent), ['key (non-strict): warnings [], expected [{"code":"UNRECOGNIZED_LINE","line":1}]'])
})

test('a table of changed readings shows what changed and the earlier reading of each row', () => {
	const error = { code: 'UNRECOGNIZED_LINE', line: '1' }
	const table = rows(
		{ shown: { change: 'Keys (§3)', earlier: { both: '`{}`' } } },
		// One outcome for both settings takes two rows where the earlier readings differ.
		{ shown: { change: 'Padding (§3)', earlier: { strict: 'Error `{"line":1}`', nonStrict: '`{}`, as before' } } },
		{ input: 'junk', expect: { strict: { error }, nonStrict: { result: {}, warnings: [error] } },
			shown: { change: 'A skipped line warns (§5.1)', earlier: { strict: '`{}`', nonStrict: '`{}`' } } },
		{ options: {}, expect: { asCalled: { result: { k: 'x' } } }, shown: { change: 'Default (§2)', earlier: { asCalled: 'Call error' } } })
	assert.deepEqual(table, [
		'| Changed reading and rule | Document (JSON string) | Options | Strictness | Earlier reading | Lima 2.1 | Lima 2.1 warnings |',
		'| --- | --- | --- | --- | --- | --- | --- |',
		'| Keys (§3) | `"k: x"` | | | `{}` | `{"k":"x"}` | |',
		'| Padding (§3) | `"k: x"` | | Strict | Error `{"line":1}` | `{"k":"x"}` | |',
		'| | | | Non-strict | `{}`, as before | `{"k":"x"}` | |',
		'| A skipped line warns (§5.1) | `"junk"` | | Strict | `{}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |',
		'| | | | Non-strict | `{}` | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |',
		'| Default (§2) | `"k: x"` | `{}` | As called | Call error | `{"k":"x"}` | |',
	])
	const shown = { change: 'Keys (§3)', earlier: { both: '`{}`' } }
	const failures: [Shape, RegExp][] = [
		[{ shown: { change: 'Keys (§3)' } }, /3\/example-1 \(key\): a table of changed readings shows a change and an earlier reading/],
		[{ shown: { earlier: { both: '`{}`' } } }, /a table of changed readings shows a change and an earlier reading/],
		[{ shown: { ...shown, earlier: { asCalled: '`{}`' } } }, /the earlier readings \(asCalled\) do not follow the outcomes \(both\)/],
		[{ shown: { ...shown, earlier: { strict: '`{}`' } } }, /the earlier readings \(strict\) do not follow the outcomes \(both\)/],
		[{ shown: { ...shown, earlier: { both: '`{}`' } }, expect: { asCalled: { callError: true } } }, /\(both\) do not follow the outcomes \(asCalled\)/],
		[{ shown: { ...shown, change: 'a | b' } }, /a cell holds no vertical bar and no line break/],
		[{ shown: { ...shown, earlier: { both: 'one\ntwo' } } }, /a cell holds no vertical bar and no line break/],
	]
	for (const [c, problem] of failures) assert.throws(() => rows(c), problem)
	// Only such a table shows them.
	assert.throws(() => renderTable([{ c: loadFixture('.', fixture), shown: { at: '3/example-1', ...shown } }]), /only a table of changed readings shows/)
	// The specification names the two columns of readings where it classifies the table.
	const columns = { earlier: 'Lima 2.2', edition: 'Lima 2.3' }
	const changed: SpecForms = { ...forms, '3': [forms['3'][0], forms['3'][1], { kind: 'table', use: 'excluded', examples: true, changed: columns, reason: 'Compares readings.' }] }
	const c = loadFixture('.', { ...fixture, examples: [{ at: '3/example-1', ...shown }] })
	assert.match(renderExamples(markdown, [c], changed), /\| Changed reading and rule \| Document \(JSON string\) \| Lima 2\.2 \| Lima 2\.3 \|\n.*\n\| Keys \(§3\) \| `"k: x"` \| `\{\}` \| `\{"k":"x"\}` \|/)
})

test('a cell writes what would not show or would end it as an escape, and a long input as the expression that builds it', () => {
	const cell = (c: Shape, column = 0) => rows(c)[2].split(' | ')[column].replace(/^\| /, '').replace(/ \|$/, '')
	const result = (members: object) => cell({ expect: { both: { result: members } } }, 1)
	const options = (partials: object, extra: object = {}) => cell({ options: { partials }, ...extra }, 1)
	assert.equal(cell({ input: 'a: |\n  `x`  　﻿\ud800 ë…😀\t"\\' }),
		'`"a: \\u007c\\n  \\u0060x\\u0060\\u00a0\\u2009\\u3000\\ufeff\\ud800 ë…😀\\t\\"\\\\"`')
	assert.equal(cell({ input: '\u{e0001} ' }), '`"\\udb40\\udc01\\u2028"`')
	// A document too long to show is the expression that builds it, when it is exactly that document.
	const junk = 'junk\n' + Array.from({ length: 129 }, (_, i) => i + ':').join('\n')
	const resourceLimit = { expect: { both: { error: { code: 'RESOURCE_LIMIT', line: '1' } } } }
	assert.equal(cell({ ...resourceLimit, input: junk }), '`"junk\\n" + Array.from({length: 129}, (_, i) => i + ":").join("\\n")`')
	assert.ok(cell({ ...resourceLimit, input: junk + '\n129:' }).startsWith('`"junk\\n0:\\n1:\\n'))
	// A result in the notation of §2: an integer and a float by their spellings, an instant, and a mapping whose
	// members resemble a marker of the notation.
	assert.equal(result({ x: [int('1'), float('1e0'), float('1.0'), float('-50.0'), float('1e21'), int('-7')], '1.0': '1e0', n: null, t: true }),
		'`{"x":[1,1e0,1.0,-50.0,1e21,-7],"1.0":"1e0","n":null,"t":true}`')
	const utc = '2024-01-01T00:00:00Z'
	assert.equal(result({ date: { $type: 'instant', value: utc }, text: utc, $instant: 'root' }),
		'`{"date":{"$instant":"2024-01-01T00:00:00Z"},"text":"2024-01-01T00:00:00Z","$instant":"root"}`')
	assert.equal(result({ x: { $instant: 'text' }, y: { $mapping: int('0') }, z: { $instant: 'a', b: 'c' },
		m: { $type: 'mapping', value: { $type: 'int', value: int('1') } } }),
		'`{"x":{"$mapping":{"$instant":"text"}},"y":{"$mapping":{"$mapping":0}},"z":{"$instant":"a","b":"c"},"m":{"$type":"int","value":1}}`')
	assert.equal(result({ x: '🌱'.repeat(65), y: 'y'.repeat(64) }), '`{"x":"🌱".repeat(65),"y":"' + 'y'.repeat(64) + '"}`')
	// A name of a result is a JSON string in full, however long: the notation has an expression for a value only, and
	// "x".repeat(65) before a colon is no member of an object.
	for (const key of ['x'.repeat(65), '0'.repeat(300), 'k'.repeat(64)]) {
		const printed = result({ [key]: 'value', nested: { [key]: [{ [key]: null }] } })
		assert.equal(printed, `\`{"${key}":"value","nested":{"${key}":[{"${key}":null}]}}\``)
		assert.deepEqual(JSON.parse(printed.slice(1, -1)), { [key]: 'value', nested: { [key]: [{ [key]: null }] } })
	}
	// Options as a JavaScript expression: one kind of number, names unquoted where they are identifiers.
	assert.equal(options({ _a: 'A', 'people/zoë': [float('0.0'), [float('1.5')]], '\ud800': null, $x: {} }, { repeatPartials: {} }),
		'`{partials: {_a: "A", "people/zoë": [0, [1.5]], "\\ud800": null, $x: {}}}`')
	assert.equal(options({ b: { $type: 'host-number', value: 'nan' }, a: [float('0.0')], s: 'x', t: 'y' }, { repeatPartials: { a: '4096', s: '9000', t: '64' } }),
		'`{partials: {b: NaN, a: Array(4096).fill(0), s: "x".repeat(9000), t: "' + 'y'.repeat(64) + '"}}`')
	const nested = (levels: number) => Array.from({ length: levels }).reduce<object>(v => ({ k: v }), {})
	assert.equal(options({ p: nested(16), q: [nested(9)], r: nested(8), ['k'.repeat(129)]: float('0.0') }),
		'`{partials: {p: Array.from({length: 16}).reduce(v => ({k: v}), {}), q: [Array.from({length: 9}).reduce(v => ({k: v}), {})], '
		+ 'r: {k: {k: {k: {k: {k: {k: {k: {k: {}}}}}}}}}, ["k".repeat(129)]: 0}}`')
	assert.equal(options({ p: { $type: 'mapping', value: { $type: 'label', k: {} } } }), '`{partials: {p: {$type: "label", k: {}}}}`')
	// The options of a call are members, as the decoder reads them: a $type member at the root is an option of that
	// name, and no marker.
	const root = (members: object) => cell({ options: members, expect: { asCalled: { callError: true } } }, 1)
	assert.equal(root({ $type: 'mapping', value: {} }), '`{$type: "mapping", value: {}}`')
	assert.equal(root({ $type: 'int', value: '1' }), '`{$type: "int", value: "1"}`')
	assert.equal(root({}), '`{}`')
	// An object literal that writes __proto__ plainly or quoted sets its prototype and has no such member, so the name
	// is computed, at the root and below it.
	const proto = (value: unknown) => JSON.parse(`{"__proto__": ${JSON.stringify(value)}}`)
	assert.equal(root(proto({ strict: true })), '`{["__proto__"]: {strict: true}}`')
	assert.equal(options(proto(proto('x'))), '`{partials: {["__proto__"]: {["__proto__"]: "x"}}}`')
	assert.equal(options({ p: { $type: 'mapping', value: { $type: 'x', ...proto(null) } } }), '`{partials: {p: {$type: "x", ["__proto__"]: null}}}`')
	// Each printed expression builds the value that the run of its case supplies.
	for (const members of [{ $type: 'mapping', value: {} }, proto({ strict: true }), { partials: proto(proto('x')) }, { strict: false, partials: { p: [float('1e0')] } }]) {
		const supplied: unknown = new Function(`return ${root(members).slice(1, -1)}`)()
		assert.deepStrictEqual(supplied, hostValue(decodeCase(loadFixture('.', { ...fixture, options: members, expect: { asCalled: { callError: true } } })).supplied!))
		assert.deepEqual(Object.keys(supplied as object), Object.keys(members))
	}
	// A supplied value that no printed expression is known for is refused, not guessed.
	for (const p of [int('1'), { $type: 'instant', value: utc }, { $type: 'host-date', value: 'invalid' }])
		assert.throws(() => options({ p }), /3\/example-1 \(key\): no JavaScript expression is known for a supplied (int|instant|host-date)/)
})

test('one case can be shown at two positions', () => {
	const row = '| `"k: x"` | `{"k":"x"}` |'
	const table = markdown.replace(row, row + '\n' + row)
	const c = loadFixture('.', { ...fixture, examples: [{ at: '3/example-1' }, { at: '3/example-2' }] })
	assert.deepEqual([...checkCoverage([c], readFixtureSpec(table)).keys()], ['3/example-1', '3/example-2'])
	assert.equal(renderExamples(markdown, [c], forms), table)
})

test('the specification holds no HTML outside code', () => {
	assert.doesNotThrow(() => readFixtureSpec(markdown.replace('`"k: x"`', '`"<br>"`')))
	for (const html of ['<br>', '<br/>', '</td>', '<div class="x">', '<!-- note -->'])
		assert.throws(() => readFixtureSpec(markdown.replace('1. Decode.', `1. Decode.${html}`)), /specification line 2: HTML </)
	assert.doesNotThrow(() => readFixtureSpec(markdown.replace('1. Decode.', '1. Decode <https://example.org> and a < b.')))
	// Table rows too, in example and rule tables alike.
	assert.throws(() => readFixtureSpec(markdown.replace('`{"k":"x"}` |', '`{"k":"x"}`<br> |')), /specification line 11: HTML <br>/)
	assert.throws(() => readFixtureSpec(markdown.replace('| Keys | 1 | Keys |', '| Keys | 1 | Keys<br> |')), /specification line 18: HTML <br>/)
})

test('case IDs are unique, each position shows one case, and the examples of a section are numbered without a gap', () => {
	const spec = readFixtureSpec(markdown)
	const c = loadFixture('.', example)
	checkCoverage([c], spec)
	assert.throws(() => checkCoverage([c, loadFixture('.', fixture)], spec), /duplicate case key/)
	assert.throws(() => checkCoverage([c, { ...c, id: 'another' }], spec), /3\/example-1 is an example of key and of another/)
	assert.throws(() => checkCoverage([{ ...c, examples: [{ at: '3/example-2' }] }], spec), /§3 shows 1 examples and none is 3\/example-1/)
	assert.throws(() => checkCoverage([{ ...c, examples: [{ at: '3/example-1' }, { at: '3/example-3' }] }], spec), /§3 shows 2 examples and none is 3\/example-2/)
	const repeatedSection = '\n## 3. More keys\n'
	assert.throws(() => readFixtureSpec(markdown + repeatedSection), /specification line 19: duplicate section §3/)
	assert.throws(() => checkCoverage([{ ...c, rules: ['3/missing'] }], spec), /unknown rule/)
	assert.throws(() => checkCoverage([{ ...c, rules: ['3/key'] }], spec), /uncovered rule/)
})

test('reordering numbered decisions with the same set of ordinals invalidates their citations', () => {
	const original = readFixtureSpec(markdown.replace('1. Decode.', '1. Decode.\n2. Compare.'))
	const reordered = readFixtureSpec(markdown.replace('1. Decode.', '1. Compare.\n2. Decode.'))
	const c = loadFixture('.', { ...example, rules: [...original.rules] })
	checkCoverage([c], original)
	assert.throws(() => checkCoverage([c], reordered), /unknown rule/)
})

test('sub-steps require a citation or a gap, and covered or removed rules invalidate a gap', () => {
	const source = [
		'## 9. Values',
		'',
		'1. Inspect the input:',
		'   1. Read the input.',
		'   2. Compare the values.',
		'2.  Prepare the value:',
		'    1. Preserve its kind.',
		'3. Return the result.',
	].join('\n')
	const classification: SpecForms = { '9': [{ kind: 'numbered list', use: 'rules' }] }
	const spec = readSpec(source, classification)
	const gap = '9/step-1.2/compare-the-values'
	const cited = ['9/step-1.1/read-the-input', '9/step-2.1/preserve-its-kind', '9/step-3/return-the-result']
	assert.deepEqual([...spec.rules], [cited[0], gap, ...cited.slice(1)])

	const cases = [loadFixture('.', { ...fixture, rules: cited })]
	assert.throws(() => checkCoverage(cases, spec), { message: `uncovered rule ${gap}` })
	checkCoverage(cases, spec, new Set([gap]))
	assert.throws(() => checkCoverage([{ ...cases[0], rules: [cited[0], cited[2]] }], spec, new Set([gap])),
		{ message: `uncovered rule ${cited[1]}` })
	const covered = loadFixture('.', { ...fixture, id: 'compare', rules: [gap] })
	assert.throws(() => checkCoverage([...cases, covered], spec, new Set([gap])),
		{ message: `coverage gap already has a case for ${gap}` })
	assert.throws(() => checkCoverage(cases, readSpec(source.replace('   2. Compare the values.\n', ''), classification), new Set([gap])),
		{ message: `coverage gap refers to unknown rule ${gap}` })
	assert.throws(() => readSpec(source.replace('   2. Compare', '   3. Compare'), classification), /expected sub-step 1\.2/)
})

test('the suite resolves generated writer rule IDs against its specification', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-writer-rules-'))
	try {
		const docs = join(directory, 'docs')
		const cases = join(directory, 'corpus', 'lima-2')
		mkdirSync(docs)
		mkdirSync(cases, { recursive: true })
		const spec = readFileSync(join(corpus, '..', 'docs', 'lima-spec.md'), 'utf8')
		writeFileSync(join(docs, 'lima-spec.md'), spec.replace('Write a string value as a literal', 'Write the string value as a literal'))
		writeFileSync(join(cases, 'coverage-gaps.txt'), '')
		assert.throws(() => loadSuite(join(directory, 'corpus')),
			{ message: 'generated-write-plain-0: unknown rule 13/step-5.9/write-a-string-value' })
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

for (const [invalid, lines, message] of [
	['a first step outside column one', [' 1. Read.'], 'line 3: step §9 1 must start in column 1'],
	['a skipped top-level ordinal', ['1. Read.', '3. Return.'], 'line 4: expected step §9 2'],
	['a sub-step at the wrong column', ['1. Inspect:', '  1. Read.'], 'line 4: sub-step §9 1.1 must start in column 4'],
	['a sub-step misaligned with its label', ['1.  Inspect:', '   1. Read.'], 'line 4: sub-step §9 1.1 must start in column 5'],
	['a label indented as code', ['1.     Inspect:', '      1. Read.'], 'line 3: label for step §9 1 starts inside indented code'],
	['a third level of numbering', ['1. Inspect:', '   1. Read.', '      1. Compare.'], 'line 5: sub-step §9 1.2 must start in column 4'],
	['a bare step', ['1.', '2. Return.'], 'line 3: step §9 1 has no wording'],
	['a bare parent', ['1.', '   1. Read.'], 'line 3: step §9 1 has no wording'],
	['an empty label', ['1. :', '   1. Read.'], 'line 3: step §9 1 has no wording'],
	['a label without sub-steps', ['1. Inspect:', '2. Return.'], 'line 3: label for step §9 1 must be followed by sub-steps'],
	['continuation text after a label', ['1. Inspect:', '   the input', '   1. Read.'],
		'line 3: label for step §9 1 must be followed by sub-steps'],
	['HTML in a sub-step', ['1. Inspect:', '   1. Read.<br>'], 'line 4: HTML <br> outside code'],
	['a sub-step with a closing parenthesis marker', ['1. Inspect:', '   1) Read.'], 'line 4: sub-step §9 1.1 must use a "." marker'],
	['an empty sub-step', ['1. Inspect:', '   1.'], 'line 4: sub-step §9 1.1 has no wording'],
	['a sub-step under a rule', ['1. Read.', '   1. Compare.'],
		'line 4: a sub-step in §9 must follow a one-line parent label ending with ":" or another sub-step'],
] as const) {
	test(`rule lists reject ${invalid}`, () => {
		const source = ['## 9. Values', '', ...lines].join('\n')
		assert.throws(() => readSpec(source, { '9': [{ kind: 'numbered list', use: 'rules' }] }),
			{ message: `specification ${message}` })
	})
}

test('a numbered line after text continuing a rule list is never silently dropped', () => {
	for (const text of ['lazy text', ' lazy text', '\tlazy text']) {
		const source = ['## 9. Values', '', '1. Inspect:', '   1. Read.', text, '    2. Compare.'].join('\n')
		assert.throws(() => readSpec(source, { '9': [{ kind: 'numbered list', use: 'rules' }] }),
			{ message: 'specification line 6: a sub-step in §9 must follow a one-line parent label ending with ":" or another sub-step' })
	}
})

test('the suite rejects malformed coverage gap records and repeated rules', () => {
	const root = mkdtempSync(join(tmpdir(), 'lima-coverage-'))
	const suite = join(root, 'corpus', 'lima-2')
	const docs = join(root, 'docs')
	try {
		mkdirSync(suite, { recursive: true })
		mkdirSync(docs)
		writeFileSync(join(docs, 'lima-spec.md'), readFileSync(join(corpus, '..', 'docs', 'lima-spec.md')))
		const path = join(suite, 'coverage-gaps.txt')
		const id = '2/step-1.1/the-input-type-is'
		for (const line of [id, `${id}\t`, `${id}\tA reason.\tExtra field.`]) {
			writeFileSync(path, line + '\n')
			assert.throws(() => loadSuite(join(root, 'corpus')),
				{ message: 'coverage-gaps.txt:1: expected a rule ID and a reason separated by a tab' })
		}
		writeFileSync(path, `${id}\tFirst reason.\n${id}\tSecond reason.\n`)
		assert.throws(() => loadSuite(join(root, 'corpus')),
			{ message: `coverage-gaps.txt:2: duplicate coverage gap ${id}` })
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})

test('classification controls extraction by form position within a section', () => {
	const source = [
		'## 9. Values',
		'1. Background.',
		'   1. An illustration.',
		'',
		'The procedure follows.',
		'',
		'1. Convert.',
		'',
		'2. Return.',
		'',
		'```ebnf',
		'value = "v" ;',
		'```',
		'',
		'| Kind | Result |',
		'| --- | --- |',
		'| Text | Verbatim |',
	].join('\n')
	const spec = readSpec(source, { '9': [
		{ kind: 'numbered list', use: 'excluded', reason: 'Describes the background.' },
		{ kind: 'numbered list', use: 'rules' },
		{ kind: 'ebnf fence', use: 'rules' },
		{ kind: 'table', use: 'rules' },
	] })
	assert.deepEqual([...spec.rules], ['9/step-1/convert', '9/step-2/return', '9/value', '9/kind-1/text'])
})

test('a form missing from the classification reports its opening line', () => {
	for (const [kind, block] of [
		['numbered list', '1) Convert.'],
		['table', 'Kind | Result\n--- | ---\nText | Verbatim'],
		['ebnf fence', '~~~ebnf\nvalue = "v" ;\n~~~'],
	]) {
		const source = '## 9. Values\n\n' + block
		assert.throws(() => readSpec(source, {}), { message: `specification line 3: unclassified ${kind} at §9 form 1` })
	}
})

test('stale classification entries report their expected form and specification line', () => {
	const classification: SpecForms = { '9': [{ kind: 'numbered list', use: 'rules' }] }
	assert.throws(() => readSpec('## 9. Values\n\n', classification),
		/specification line 1: missing numbered list for §9 form 1/)
	assert.throws(() => readSpec('## 8. Partials', classification),
		/specification line 1: classification refers to missing section §9/)
	assert.throws(() => readSpec('## 9. Values\n\n| Kind |\n| --- |', classification),
		/specification line 3: classification for §9 form 1 expects numbered list, found table/)
})

test('fences of other languages hide apparent rule forms and markers', () => {
	const source = [
		'## 9. Values',
		'````',
		'## 10. Diagnostics',
		'1. Convert.',
		EXAMPLES_BEGIN,
		'| Kind |',
		'| --- |',
		'```ebnf',
		'value = "v" ;',
		'```',
		'````',
		'1. Return.',
	].join('\n')
	const spec = readSpec(source, { '9': [{ kind: 'numbered list', use: 'rules' }] })
	assert.deepEqual([...spec.rules], ['9/step-1/return'])
	assert.equal(spec.exampleTables.size, 0)
})

test('a numeric first column takes opening words from the first text column', () => {
	const source = [
		'## 9. Values',
		'| Index | Limit | Rule |',
		'| --- | --- | --- |',
		'| 7 | 1e3 | Keep every original spelling intact. |',
		'| `8` | -1.5 | Join array elements in order. |',
	].join('\n')
	const classification: SpecForms = { '9': [{ kind: 'table', use: 'rules' }] }
	assert.deepEqual([...readSpec(source, classification).rules],
		['9/index-1/keep-every-original-spelling', '9/index-2/join-array-elements-in'])
	assert.throws(() => readSpec(source.replace('Join array elements in order.', '42'), classification),
		/specification line 5: rule table row has no wording/)
})

test('check each diagnostic field combination, the warning list and the input alternative', () => {
	const invalid = [
		{ both: { error: { code: 'UNRESOLVED_REFERENCE', line: '1' } } },
		{ both: { error: { code: 'DUPLICATE_KEY', line: '1' } } },
		{ both: { error: { code: 'INVALID_PARTIAL', partial: 'p', path: 'p', line: '1' } } },
		{ both: { result: {}, warnings: [{ code: 'RESOURCE_LIMIT', line: '1' }] } },
		{ strict: { callError: true } },
		{ both: { error: { code: 'INVALID_NUMBER', line: '1' }, result: {} } },
		{ both: { result: { v: { $type: 'instant', value: 'Monday' } } } },
	]
	for (const expect of invalid) assert.throws(() => loadFixture('.', { ...fixture, expect }), /^Error: key: /)
	assert.throws(() => loadFixture('.', { ...fixture, inputFile: 'other.lima' }))
	const { input, ...withoutInput } = fixture
	assert.throws(() => loadFixture('.', { ...withoutInput, generator: {
		name: 'nested-mappings', parameters: { depth: '1000000' },
	} }), /key: generator\.parameters\.depth: "1000000" is not the decimal spelling of an integer from 0 to 256/)
	assert.throws(() => loadFixture('.', { ...fixture, jsOptions: 'unknown()' }), /unknown options expression/)
	const { id, ...anonymous } = fixture
	assert.throws(() => loadFixture('.', anonymous), /^Error: a case without an id: case: missing id/)
})

// The generators serve the frozen corpora as well, whose cases supply an integer parameter as a JSON number. That
// contract is not Lima 2.4's to change: a 2.4 case supplies strings, and generated.ts decodes them at its own boundary.
test('the generators keep the numeric contract of the frozen corpora, and a 2.4 case supplies strings at its own boundary', () => {
	const read = (directory: string, name: string) => JSON.parse(readFileSync(join(corpus, directory, name), 'utf8'))
	const frozen = read('core', 'limits-nesting-depth-allowed.json').generator
	assert.deepEqual(frozen, { name: 'nested-mappings', parameters: { depth: 16 } })
	const counterpart = loadFile(join(corpus, 'lima-2'), 'core-limits-nesting-depth-allowed.json')
	assert.deepEqual(read('lima-2', 'core-limits-nesting-depth-allowed.json').generator, { name: 'nested-mappings', parameters: { depth: '16' } })
	assert.equal(runGenerator(frozen.name, frozen.parameters).input, counterpart.input)
	// Every generated case of an earlier corpus runs as its file writes it.
	let generated = 0
	for (const directory of readdirSync(corpus, { withFileTypes: true })) {
		if (!directory.isDirectory() || ['lima-2', 'runner', 'schema'].includes(directory.name)) continue
		for (const name of readdirSync(join(corpus, directory.name))) {
			const generator = name.endsWith('.json') ? read(directory.name, name).generator : undefined
			if (generator === undefined) continue
			generated++
			assert.equal(typeof runGenerator(generator.name, generator.parameters).input, 'string', `${directory.name}/${name}`)
		}
	}
	assert.ok(generated > 0)
})

// A generator reads the parameters it takes and no other, so one it does not take would reach no check at all: a
// JSON number there would be a number in a case. Every parameter a 2.4 case supplies is a string, and each is one of
// the selected generator's.
test('a 2.4 case supplies a generator its own parameters, each as a string', () => {
	const { input: _, ...withoutInput } = fixture
	const generate = (name: string, parameters: object) => loadFixture('.', { ...withoutInput, generator: { name, parameters } })
	assert.equal(generate('nested-mappings', { depth: '0' }).input, 'k: v')
	assert.equal(generate('nested-mappings', { depth: '1', key: 'a', leafValue: 'b' }).input, 'a:\n  a: b')
	const outside = { message: 'key: generator.parameters.count: nested-mappings takes depth, key, leafValue' }
	// 1.0000000000000001 is the JSON number 1 by the time anything can look.
	for (const count of [1.0000000000000001, 1, '1', 'x', null]) assert.throws(() => generate('nested-mappings', { depth: '0', count }), outside, String(count))
	assert.throws(() => generate('partial-count', { count: '1', length: '1' }), { message: 'key: generator.parameters.length: partial-count takes count, namePrefix' })
	assert.throws(() => generate('nested-mappings', { depth: 16 }),
		{ message: 'key: generator.parameters.depth: an integer is the string of its decimal spelling, such as "1", not the JSON number 16' })
	for (const key of [1, 1.5, true, ['k']]) assert.throws(() => generate('nested-mappings', { depth: '0', key }),
		{ message: `key: generator.parameters.key: a parameter is a string, not ${JSON.stringify(key)}` })
	assert.throws(() => generate('nested', { depth: '0' }), /^Error: key: case\.generator\.name: expected one of /)
	// What a generator computes for the call enters the case as a fixture writes it: a number as a float marker.
	assert.deepEqual(generate('result-node-expansion', { topLevelKeys: '1', partialNodes: '3' }).options, { partials: { big: [float('1e+0'), float('1e+0')] } })
	assert.deepEqual(generate('partial-count', { count: '2' }).options, { partials: { p0: 'v', p1: 'v' } })
	// The table of the boundary names what each generator reads, with its kind: an integer that the generator takes
	// as a number and text that it takes as a string, and nothing else.
	assert.deepEqual(Object.keys(PARAMETERS).sort(), Object.keys(IMPLEMENTED).sort())
	for (const [name, { integers, text }] of Object.entries(PARAMETERS)) {
		const valid: Record<string, unknown> = Object.fromEntries([...Object.keys(integers).map(parameter => [parameter, 20]),
			...text.map(parameter => [parameter, parameter === 'referenceSyntax' ? '2.0' : 'x'])])
		const read = new Set<string>()
		const note = (key: string | symbol) => { read.add(String(key)) }
		runGenerator(name, new Proxy(valid, {
			get: (target, key) => (note(key), Reflect.get(target, key)),
			has: (target, key) => (note(key), Reflect.has(target, key)),
			getOwnPropertyDescriptor: (target, key) => (note(key), Reflect.getOwnPropertyDescriptor(target, key)),
		}))
		assert.deepEqual([...read].sort(), Object.keys(valid).sort(), name)
		for (const parameter of Object.keys(integers))
			assert.throws(() => runGenerator(name, { ...valid, [parameter]: '20' }), /must be a non-negative integer/, `${name} ${parameter}`)
		for (const parameter of text) assert.throws(() => runGenerator(name, { ...valid, [parameter]: 20 }), /must be/, `${name} ${parameter}`)
	}
})

test('read sidecars without stripping BOM or replacing malformed UTF-8', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const { input, ...metadata } = fixture
		const c = { ...metadata, inputFile: 'source.lima' }
		const file = join(directory, c.inputFile)
		writeFileSync(file, '﻿' + input + '\r\n')
		assert.equal(loadFixture(directory, c).input, '﻿' + input + '\r\n')
		writeFileSync(file, Uint8Array.of(0xff))
		assert.throws(() => loadFixture(directory, c))
		assert.throws(() => loadFixture(directory, { ...c, inputFile: '../source.lima' }))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('compare warnings emitted before a throw in delivery order, and require exact error fields', () => {
	const first = { code: 'DUPLICATE_KEY', line: 2, key: 'k' }
	const second = { code: 'INVALID_FLOW_SYNTAX', line: 3 }
	const error = { code: 'INVALID_REFERENCE_SHAPE', line: 4, column: 3, token: '${k}' }
	const written = (d: object) => Object.fromEntries(Object.entries(d).map(([field, value]) => [field, String(value)]))
	const c = loadFixture('.', { ...fixture, input: 'k: 1\nk: 2\nx: {bad.key: 0}\n- ${k}',
		expect: { both: { error: written(error), warnings: [written(first), written(second)] } } })
	// A case holds what was written, and a run compares what decodeCase reads from it.
	assert.deepEqual(c.expect, { both: { error: written(error), warnings: [written(first), written(second)] } })
	assert.deepEqual(decodeCase(c).expect, { both: { error, warnings: [first, second] } })
	const binding = (warnings: object[], extra = {}) => ({
		parse(_: string, options: { onWarning: (d: object) => void }) {
			for (const warning of warnings) options?.onWarning?.({ ...warning, message: `key k at line ${Reflect.get(warning, 'line')}` })
			throw Object.assign(new Error('invalid ${k} at line 4'), error, extra)
		},
		isCallError, parseCore: assert.fail, parseReferences: assert.fail,
	}) satisfies Binding
	assert.deepEqual(runModes(c, binding([first, second])), [])
	assert.equal(runModes(c, binding([second, first])).length, 2)
	assert.equal(runModes(c, binding([first, second], { key: 'extra' })).length, 3)
})

test('as-called passes the exact argument, including instance, null and undefined', () => {
	for (const expression of ['new (class Options {})()', 'null', 'undefined']) {
		const c = loadFixture('.', { ...fixture, jsOptions: expression, expect: { asCalled: { callError: true } } })
		let received: unknown[] = []
		const parse = (...args: unknown[]) => {
			received = args
			throw new TypeError('invalid argument')
		}
		assert.deepEqual(runModes(c, { parse, isCallError, parseCore: assert.fail, parseReferences: assert.fail }), [])
		assert.equal(received.length, 2)
		const observed = received[1]
		if (expression === 'null') assert.equal(observed, null)
		else if (expression === 'undefined') assert.equal(observed, undefined)
		else assert.equal((observed as object).constructor.name, 'Options')
	}
})

test('accessor options preserve the supplied option and detect a read even before a call error', () => {
	const c = loadFixture('.', { ...fixture, input: 'junk', jsOptions: '{get strict() { return false }}', expect: { asCalled: { callError: true } } })
	const binding: Binding = {
		parse(_, options) {
			// Returning a mapping if the descriptor was lost makes the case fail.
			if (Object.getOwnPropertyDescriptor(options, 'strict')?.get) throw new TypeError('accessor')
			return {}
		},
		isCallError, parseCore: assert.fail, parseReferences: assert.fail,
	}
	assert.deepEqual(runModes(c, binding), [])
	binding.parse = (_, options) => {
		void options.strict
		throw new TypeError('accessor')
	}
	assert.match(runModes(c, binding).join('\n'), /getter invoked/)
})

test('adding explicit modes and a warning callback preserves other option descriptors', () => {
	const c = loadFixture('.', { ...fixture, jsOptions: '{get partials() { return {} }}', expect: { both: { callError: true } } })
	const modes: boolean[] = []
	const parse: Binding['parse'] = (_, options) => {
		modes.push(options.strict)
		if (options.strict !== undefined) assert.equal(typeof options.onWarning, 'function')
		if (Object.getOwnPropertyDescriptor(options, 'partials')?.get) {
			throw new TypeError('accessor')
		}
		return {}
	}
	assert.deepEqual(runModes(c, { parse, isCallError, parseCore: assert.fail, parseReferences: assert.fail }), [])
	assert.deepEqual(modes, [true, false, undefined])
})

test('expected values keep literal marker-shaped mappings and distinguish instants from UTC text', () => {
	const utc = '2024-01-01T00:00:00Z'
	const marker = { $type: 'int', value: int('1') }
	const result = { $type: 'instant', value: 'text', copy: { $type: 'mapping', value: marker }, date: { $type: 'instant', value: utc }, text: utc }
	const input = ['"$type": instant', 'value: text', 'copy: {"$type": int, value: 1}', 'date: 2024-01-01', 'text: "' + utc + '"'].join('\n')
	const c = loadFixture('.', { ...fixture, input, expect: { both: { result } } })
	const mapping = (v: object) => Object.assign(Object.create(null), v)
	const returned = { $type: 'instant', value: 'text', copy: mapping({ $type: 'int', value: 1 }), date: utc, text: utc }
	const parse = () => mapping(returned)
	assert.equal(runModes(c, { parse, isCallError, parseCore: assert.fail, parseReferences: assert.fail }).length, 3)
	assert.deepEqual(runModes(c, { parse: () => mapping({ ...returned, date: new Date(utc) }), isCallError, parseCore: assert.fail, parseReferences: assert.fail }), [])
})

test('a diagnostic lies on a line of the document, and its token at its column in code points', () => {
	assert.throws(() => loadFixture('.', { ...fixture, expect: { both: { error: { code: 'INVALID_NUMBER', line: '2' } } } }),
		/key: diagnostic line 2 outside document/)
	const error = { code: 'UNRESOLVED_REFERENCE', line: '2', column: '7', token: '${z}' }
	const c = { ...fixture, input: 'k: 1\rx: 😀\t ${z}', expect: { both: { error } } }
	loadFixture('.', c)
	assert.throws(() => loadFixture('.', { ...c, input: c.input.replace('😀', 'ab') }), /token absent/)
})

test('a different host exception cannot satisfy a call-error case', () => {
	const c = loadFixture('.', { ...fixture, input: null, expect: { asCalled: { callError: true } } })
	const binding: Binding = {
		parse() { throw new TypeError('internal exception') },
		parseCore: assert.fail, parseReferences: assert.fail,
		isCallError: error => error instanceof TypeError && error.message === 'invalid argument',
	}
	assert.equal(runModes(c, binding).length, 1)
	binding.parse = () => { throw new TypeError('invalid argument') }
	assert.deepEqual(runModes(c, binding), [])
})

test('a call error is compared by its kind, and a diagnostic by its fields, whatever the message says', () => {
	const call = loadFixture('.', { ...fixture, options: { Strict: false }, expect: { asCalled: { callError: true } } })
	const refused = (message: string): Binding => ({
		parse() { throw new TypeError(message) }, parseCore: assert.fail, parseReferences: assert.fail, isCallError: () => true,
	})
	for (const message of ['unknown option "Strict"', 'entirely unrelated', '']) assert.deepEqual(runModes(call, refused(message)), [])
	const error = { code: 'INVALID_NUMBER', line: 1 }
	const c = loadFixture('.', { ...fixture, input: 'n: -9007199254740992', expect: { both: { error: { code: 'INVALID_NUMBER', line: '1' } } } })
	const binding = (message: string, fields: object = error): Binding => ({
		// Bun gives an Error its own throw-site column, which a reader's diagnostic masks.
		parse() { throw Object.assign(new Error(message), { column: undefined }, fields) },
		parseCore: assert.fail, parseReferences: assert.fail, isCallError,
	})
	for (const message of ['integer outside safe range: "-9007199254740992" at line 1', '"n" at line 7', ''])
		assert.deepEqual(runModes(c, binding(message)), [])
	// A wrong field fails, and the failure shows the binding's message.
	const failures = runModes(c, binding('integer outside safe range at line 2', { code: 'INVALID_NUMBER', line: 2 }))
	assert.equal(failures.length, 3)
	assert.match(failures[0], /threw \{"code":"INVALID_NUMBER","line":2\} \(integer outside safe range at line 2\); expected \{"code":"INVALID_NUMBER","line":1\}/)
})

test('the reference binding distinguishes numeric kinds through pure copies', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const options = { partials: { p: int('1'), q: float('1.0') } }
	for (const [source, expected] of [['1.0', int('1')], ['1', float('1.0')], ['$(p)', float('1.0')], ['$(q)', int('1')]] as const) {
		const c = loadFixture('.', { ...fixture, input: 'k: ' + source, options, expect: { both: { result: { k: expected } } } })
		assert.throws(() => runModes(c, binding), /read .*"(int|float)".*expected .*"(int|float)"/)
	}
})

test('typed partial markers survive copying a nested array and mapping', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const p = [{ i: int('7'), f: float('7.0') }]
	const c = loadFixture('.', { ...fixture, input: 'k: $(p)', options: { partials: { p } },
		expect: { both: { result: { k: p } } } })
	assert.deepEqual(runModes(c, binding), [])
})

test('a diagnostic may identify a decoded key with a Unicode escape', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const key = 'a‮b'
	const d = { code: 'DUPLICATE_KEY', line: '2', key }
	const c = loadFixture('.', { ...fixture, input: '"' + key + '": 1\n"' + key + '": 2',
		expect: { strict: { error: d }, nonStrict: { result: { [key]: int('2') }, warnings: [d] } } })
	assert.deepEqual(runModes(c, binding), [])
})

// §10. Every recovery warns. Each row of the diagnostics tables that does not throw in non-strict mode says so, and a
// case that cites the row shows it: strict mode refuses the document with the row's code, and non-strict mode goes on
// and reports that code at the same line.
test('every recovery in the diagnostics tables warns, and a case shows each', () => {
	const { cases, spec } = loadSuite(corpus)
	const rows = [...spec.ruleRows].filter(([id]) => /^10\/(?:core|references)-/.test(id))
	let recoveries = 0
	for (const [id, [, codeCell, , recovery]] of rows) {
		if (/^Throw\b/.test(recovery)) continue
		recoveries++
		assert.match(recovery, /\*\*[Ww]arns?\*\*/, `${id} recovers without a warning`)
		const code = codeCell.replaceAll('`', '')
		const shown = cases.some(({ rules, expect }) => {
			if (!rules.includes(id) || !('strict' in expect)) return false
			const refused = expect.strict.error
			return refused?.code === code && expect.nonStrict.warnings?.[0]?.code === code && expect.nonStrict.warnings[0].line === refused.line
		})
		assert.ok(shown, `${id}: no case shows the strict ${code} as the first non-strict warning`)
	}
	// 8 Core rows and 7 References rows throw in both modes.
	assert.equal(rows.length - recoveries, 15)
	assert.ok(recoveries >= 35)
})
