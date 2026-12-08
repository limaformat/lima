import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readSpec } from '../src/lima-2/spec.ts'
import type { SpecForms } from '../src/lima-2/spec-forms.ts'
import { checkCoverage, loadFixture, loadSuite } from '../src/lima-2/suite.ts'
import { runModes, type Binding } from '../src/lima-2/execute.ts'
import { namesSpelling, PREVIEW_CODE_POINTS, refusedSpellings } from '../src/lima-2/subjects.ts'

const isCallError = (error: unknown) => error instanceof TypeError

const markdown = [
	'## 3. Keys',
	'1. Decode.',
	'```ebnf',
	'key = "k" ;',
	'```',
	'| Document (JSON string) | Result |',
	'| --- | --- |',
	'| `"k: x"` | `{"k":"x"}` |',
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

// The fixture specification with its example table replaced by the given columns and rows.
function withExamples(columns: string[], ...rows: string[][]) {
	const line = (cells: string[]) => '| ' + cells.join(' | ') + ' |'
	return markdown.replace('| Document (JSON string) | Result |\n| --- | --- |\n| `"k: x"` | `{"k":"x"}` |',
		() => [line(columns), line(columns.map(() => '---')), ...rows.map(line)].join('\n'))
}
const rules = ['3/key', '3/step-1/decode', '7/quantity-1/keys']
const fixture = { specVersion: '2.1', id: 'key', input: 'k: x', rules, expect: { both: { result: { k: 'x' } } } }
const supplement = { id: 'key', examples: ['3/example-1'], rules }

test('a supplement supplies metadata and the row supplies the call and outcome', () => {
	const metadata = { ...supplement, from: ['earlier-key'], rewritten: true, notes: 'Key decoding.' }
	const c = loadFixture('.', metadata, readFixtureSpec(markdown).examples)
	assert.deepEqual(c, { ...fixture, ...metadata, options: undefined })

	const table = withExamples(['Document (JSON string)', 'Entry point', 'Options', 'Strictness', 'Result'],
		['`"k: z"`', '`parseCore`', '`{strict: false}`', 'As called', '`{"k":"z"}`'])
	assert.deepEqual(loadFixture('.', metadata, readFixtureSpec(table).examples), {
		...metadata, specVersion: '2.1', input: 'k: z', api: 'parseCore', options: { strict: false },
		expect: { asCalled: { result: { k: 'z' } } },
	})
	for (const api of ['parse', 'parseReferences']) {
		const rows = readFixtureSpec(table.replace('`parseCore`', '`' + api + '`')).examples
		assert.equal(loadFixture('.', metadata, rows).api, api)
	}
})

test('an example table has only known columns, each part once', () => {
	const failures: [string[], RegExp][] = [
		[['Document (JSON string)', 'Value'], /unknown example column "Value"/],
		[['Document (JSON string)', 'Entry points', 'Result'], /unknown example column "Entry points"/],
		[['Document (JSON string)', 'Options', 'Options', 'Result'], /a second options column "Options"/],
		[['Document (JSON string)', 'Result', 'Lima 2.1'], /a second result column "Lima 2.1"/],
		[['Document (JSON string)', 'Result', 'Lima 2.1 warnings'], /warnings column "Lima 2.1 warnings" beside "Result"/],
		[['Document (JSON string)', 'Lima 2.1', 'Warnings'], /warnings column "Warnings" beside "Lima 2.1"/],
		[['Document (JSON string)', 'Earlier reading', 'Lima 2.0', 'Lima 2.1'], /a second earlier column "Lima 2.0"/],
		[['Document (JSON string)', 'Lima 2.0'], /missing result column/],
		[['Document (JSON string)', 'Options'], /missing result column/],
		[['Options', 'Result'], /missing document column/],
	]
	for (const [columns, problem] of failures)
		assert.throws(() => readFixtureSpec(withExamples(columns, columns.map(() => '`""`'))), problem)
	// The earlier reading, of the earlier specifications or of Lima 2.0, is described and not read.
	for (const earlier of ['Earlier reading', 'Lima 2.0']) {
		const comparison = ['Changed reading and rule', 'Document (JSON string)', earlier, 'Lima 2.1', 'Lima 2.1 warnings']
		assert.deepEqual(readFixtureSpec(withExamples(comparison, ['Change', '`"k: x"`', '`{}`', '`{"k":"x"}`', ''])).examples.get('3/example-1'),
			{ input: 'k: x', expect: { both: { result: { k: 'x' } } } })
	}
})

test('an example takes a row, or a strict and a non-strict row, with its warnings and options in their own columns', () => {
	const columns = ['Document (JSON string)', 'Options', 'Strictness', 'Result', 'Warnings']
	const read = (...rows: string[][]) => readFixtureSpec(withExamples(columns, ...rows)).examples.get('3/example-1')
	const warning = '`{"code":"W","line":1}`'
	assert.deepEqual(read(['`"k: x"`', '', 'Strict', 'Error `{"code":"E","line":1}`', ''], ['', '', 'Non-strict', '`{"k":"x"}`', `${warning}, ${warning}`]),
		{ input: 'k: x', expect: { strict: { error: { code: 'E', line: 1 } }, nonStrict: { result: { k: 'x' }, warnings: [{ code: 'W', line: 1 }, { code: 'W', line: 1 }] } } })
	// The same outcome in both settings is one outcome, as a single row gives it.
	assert.deepEqual(read(['`"k: x"`', '', 'Strict', '`{"k":"x"}`', ''], ['', '', 'Non-strict', '`{"k":"x"}`', '']),
		read(['`"k: x"`', '', '', '`{"k":"x"}`', '']))
	// As called is read from its label alone, whatever the options; an empty cell always gives both settings.
	const inherited = '`{strict: true}`; inherited in this JavaScript realm: `Object.prototype.mode = "core"`'
	assert.deepEqual(read(['`"k: x"`', inherited, 'As called', 'Call error', '']),
		{ input: 'k: x', options: { strict: true }, inheritedMode: 'core', expect: { asCalled: { callError: true } } })
	assert.deepEqual(read(['`"k: x"`', '`{strict: true}`', '', 'Call error', '']),
		{ input: 'k: x', options: { strict: true }, expect: { both: { callError: true } } })
	assert.deepEqual(read(['`"k: x"`', '', 'As called', '`{}`', '']), { input: 'k: x', expect: { asCalled: { result: {} } } })
	const strict = ['`"k: x"`', '', 'Strict', 'Call error', '']
	const nonStrict = ['', '', 'Non-strict', '`{}`', '']
	const failures: [string[][], RegExp][] = [
		[[nonStrict], /continuation row follows no example/],
		[[strict, nonStrict, nonStrict], /at most a strict and a non-strict row/],
		[[strict, strict.map((cell, i) => i === 0 ? '' : cell)], /a strict and then a non-strict row/],
		[[strict, ['', '`{}`', 'Non-strict', '`{}`', '']], /repeats no call cell/],
		[[[...strict.slice(0, 4), warning], nonStrict], /strict mode reports no warnings/],
		[[['`"k: x"`', '', '', '`{}`', warning]], /warnings belong to a non-strict outcome/],
		[[['`"k: x"`', '', 'Strict', '`{}`', '']], /As called or names no strictness, not Strict/],
		[[['`"k: x"`', '', 'as called', '`{}`', '']], /As called or names no strictness, not as called/],
		[[['`"k: x"`', '', 'As called', '`{}`', warning]], /warnings belong to a non-strict outcome/],
		[[['`"k: x"`', '', 'As called', '`{}`', ''], nonStrict], /a strict and then a non-strict row/],
		[[strict, ['', '', 'Non-strict', '`{}`', 'W']], /expected warnings as code spans/],
	]
	for (const [rows, problem] of failures) assert.throws(() => read(...rows), problem)
	assert.throws(() => readFixtureSpec(withExamples(['Document (JSON string)', 'Entry point', 'Result'], ['`"k: x"`', '`run`', '`{}`'])),
		/unknown entry point/)
})

test('the specification holds no HTML outside code', () => {
	assert.equal(readFixtureSpec(markdown.replace('`"k: x"`', '`"<br>"`')).examples.get('3/example-1')?.input, '<br>')
	for (const html of ['<br>', '<br/>', '</td>', '<div class="x">', '<!-- note -->'])
		assert.throws(() => readFixtureSpec(markdown.replace('1. Decode.', `1. Decode.${html}`)), /specification line 2: HTML </)
	assert.doesNotThrow(() => readFixtureSpec(markdown.replace('1. Decode.', '1. Decode <https://example.org> and a < b.')))
	// Table rows too, in example and rule tables alike.
	assert.throws(() => readFixtureSpec(markdown.replace('`{"k":"x"}` |', '`{"k":"x"}`<br> |')), /specification line 8: HTML <br>/)
	assert.throws(() => readFixtureSpec(markdown.replace('| Keys | 1 | Keys |', '| Keys | 1 | Keys<br> |')), /specification line 13: HTML <br>/)
})

test('each example belongs to exactly one supplement and case IDs are unique', () => {
	const spec = readFixtureSpec(markdown)
	const c = loadFixture('.', supplement, spec.examples)
	const complete = loadFixture('.', fixture)
	checkCoverage([c], spec)
	assert.throws(() => checkCoverage([c, complete], spec), /duplicate case key/)
	assert.throws(() => checkCoverage([c, { ...c, id: 'another' }], spec), /duplicate supplement for 3\/example-1/)
	assert.throws(() => checkCoverage([complete], spec), /missing supplement for 3\/example-1/)
	assert.throws(() => loadFixture('.', { ...supplement, examples: ['3/example-2'] }, spec.examples), /unknown example 3\/example-2/)
	const repeatedSection = '\n## 3. More keys\n| Document (JSON string) | Result |\n| --- | --- |\n| `""` | `{}` |'
	assert.throws(() => readFixtureSpec(markdown + repeatedSection), /specification line 14: duplicate section §3/)
	assert.throws(() => checkCoverage([{ ...c, rules: ['3/missing'] }], spec), /unknown rule/)
	assert.throws(() => checkCoverage([{ ...c, rules: ['3/key'] }], spec), /uncovered rule/)
})

test('one case can exercise the same published call at two positions', () => {
	const row = '| `"k: x"` | `{"k":"x"}` |'
	const table = markdown.replace(row, row + '\n' + row)
	const spec = readFixtureSpec(table)
	const repeated = { ...supplement, examples: ['3/example-1', '3/example-2'] }
	const c = loadFixture('.', repeated, spec.examples)
	checkCoverage([c], spec)
	assert.deepEqual(c.examples, repeated.examples)
	assert.throws(() => loadFixture('.', repeated, readFixtureSpec(table.replace('{"k":"x"}', '{}')).examples), /separate supplements/)
})

test('reordering numbered decisions with the same set of ordinals invalidates their citations', () => {
	const original = readFixtureSpec(markdown.replace('1. Decode.', '1. Decode.\n2. Compare.'))
	const reordered = readFixtureSpec(markdown.replace('1. Decode.', '1. Compare.\n2. Decode.'))
	const c = loadFixture('.', { ...supplement, rules: [...original.rules] }, original.examples)
	checkCoverage([c], original)
	assert.throws(() => checkCoverage([c], reordered), /unknown rule/)
})

test('classification controls extraction by form position within a section', () => {
	const source = [
		'## 9. Values',
		'1. Background.',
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

test('fences of other languages hide apparent rule forms', () => {
	const source = [
		'## 9. Values',
		'````',
		'## 10. Diagnostics',
		'1. Convert.',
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

test('document cells accept registered builders and identify an unknown spelling at its source line', () => {
	const builder = '"junk\\n" + Array.from({length: 129}, (_, i) => i + ":").join("\\n")'
	const table = markdown.replace('"k: x"', builder)
	const input = readFixtureSpec(table).examples.get('3/example-1')?.input
	assert.equal(input?.split('\n').length, 130)
	assert.ok(input?.endsWith('\n128:'))
	assert.throws(() => readFixtureSpec(table.replace('129', '130')), /specification line 8: .*document builder.*130/)
})

test('check each diagnostic field combination, the warning list and the input alternative', () => {
	const invalid = [
		{ both: { error: { code: 'UNRESOLVED_REFERENCE', line: 1 } } },
		{ both: { error: { code: 'DUPLICATE_KEY', line: 1 } } },
		{ both: { error: { code: 'INVALID_PARTIAL', partial: 'p', path: 'p', line: 1 } } },
		{ both: { result: {}, warnings: [{ code: 'RESOURCE_LIMIT', line: 1 }] } },
		{ strict: { callError: true } },
		{ both: { error: { code: 'INVALID_NUMBER', line: 1 }, result: {} } },
		{ both: { result: { v: { $type: 'instant', value: 'Monday' } } } },
	]
	for (const expect of invalid) assert.throws(() => loadFixture('.', { ...fixture, expect }))
	assert.throws(() => loadFixture('.', { ...fixture, inputFile: 'other.lima' }))
	const { input, ...withoutInput } = fixture
	assert.throws(() => loadFixture('.', { ...withoutInput, generator: {
		name: 'nested-mappings', parameters: { depth: 1000000 },
	} }), /above maximum/)
	assert.throws(() => loadFixture('.', { ...fixture, jsOptions: 'unknown()' }), /unknown options expression/)
})

test('read sidecars without stripping BOM or replacing malformed UTF-8', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const { input, ...metadata } = fixture
		const c = { ...metadata, inputFile: 'source.lima' }
		const file = join(directory, c.inputFile)
		writeFileSync(file, '\uFEFF' + input + '\r\n')
		assert.equal(loadFixture(directory, c).input, '\uFEFF' + input + '\r\n')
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
	const c = loadFixture('.', { ...fixture, input: 'k: 1\nk: 2\nx: {bad.key: 0}\n- ${k}',
		expect: { both: { error, warnings: [first, second] } } })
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

test('accessor examples preserve the supplied option and detect a read even before a call error', () => {
	const jsOptions = '{get strict() { return false }}'
	const table = withExamples(['Document (JSON string)', 'Options', 'Strictness', 'Result'],
		['`"junk"`', '`' + jsOptions + '`', 'As called', 'Call error'])
	const c = loadFixture('.', supplement, readFixtureSpec(table).examples)
	checkCoverage([c], readFixtureSpec(table))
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

function published(document: string, result: object, options?: string) {
	const call = ['`' + JSON.stringify(document) + '`', ...options === undefined ? [] : ['`' + options + '`']]
	const columns = ['Document (JSON string)', ...options === undefined ? [] : ['Options'], 'Result']
	const table = withExamples(columns, [...call, '`' + JSON.stringify(result) + '`'])
	return loadFixture('.', supplement, readFixtureSpec(table).examples)
}

test('published values preserve literal marker-shaped mappings and distinguish instants from UTC text', () => {
	const utc = '2024-01-01T00:00:00Z'
	const marker = { $type: 'int', value: 1 }
	const result = { $type: 'instant', value: 'text', copy: marker, date: utc, text: utc }
	const input = ['"$type": instant', 'value: text', 'copy: {"$type": int, value: 1}', 'date: 2024-01-01', 'text: "' + utc + '"'].join('\n')
	const c = published(input, { ...result, date: { $instant: utc } })
	assert.deepEqual(c.expect, { both: { result: { ...result, copy: { $type: 'mapping', value: marker }, date: { $type: 'instant', value: utc } } } })
	const mapping = (v: object) => Object.assign(Object.create(null), v)
	const parse = () => mapping({ ...result, copy: mapping(marker) })
	assert.equal(runModes(c, { parse, isCallError, parseCore: assert.fail, parseReferences: assert.fail }).length, 3)
	assert.deepEqual(runModes(c, { parse: () => mapping({ ...parse(), date: new Date(utc) }), isCallError, parseCore: assert.fail, parseReferences: assert.fail }), [])
})

test('printed number kinds are independent of document and partial values', () => {
	const cell = '{"x":[1,1e0,1.0,0.25],"p":{"n":1.0},"1.0":"1e0"}'
	const c = readFixtureSpec(markdown.replace('{"k":"x"}', cell)).examples.get('3/example-1')!
	const float = (value: number) => ({ $type: 'float', value })
	assert.deepEqual(c.expect, { both: { result: { x: [1, float(1), float(1), float(0.25)], p: { n: float(1) }, '1.0': '1e0' } } })
})

test('report malformed result cells and diagnostic positions at the example', () => {
	assert.throws(() => readFixtureSpec(markdown.replace('{"k":"x"}', '[]')), /specification line 8: expected a result mapping/)
	const invalid = readFixtureSpec(markdown.replace('`{"k":"x"}`', 'Error `{"code":"INVALID_NUMBER","line":2}`'))
	assert.throws(() => loadFixture('.', supplement, invalid.examples), /diagnostic line 2 outside document/)
})

test('diagnostic columns count code points on physical lines', () => {
	const error = { code: 'UNRESOLVED_REFERENCE', line: 2, column: 7, token: '${z}' }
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

test('a call error describes itself and names the unknown option of a call with a string input', () => {
	const c = loadFixture('.', { ...fixture, options: { Strict: false }, expect: { asCalled: { callError: true } } })
	const binding = (message: string): Binding => ({
		parse() { throw new TypeError(message) }, parseCore: assert.fail, parseReferences: assert.fail, isCallError: () => true,
	})
	assert.deepEqual(runModes(c, binding('unknown option "Strict"')), [])
	assert.deepEqual(runModes(c, binding('got an unexpected keyword argument \'Strict\'')), [])
	assert.match(runModes(c, binding('')).join(), /no descriptive message/)
	assert.match(runModes(c, binding('unknown option')).join(), /omits the unknown option "Strict"/)
	assert.match(runModes(c, binding('unknown option Strict')).join(), /omits the unknown option "Strict"/)
	const empty = { ...c, options: { '': false } }
	assert.deepEqual(runModes(empty, binding('unknown option ""')), [])
	assert.match(runModes(empty, binding('entirely unrelated')).join(), /omits the unknown option ""/)
	assert.deepEqual(runModes({ ...c, input: null }, binding('input must be a string')), [])
})

test('repeated result text and number spellings are scanned outside quoted strings', () => {
	const row = (cell: string) => readFixtureSpec(markdown.replace('{"k":"x"}', () => cell)).examples.get('3/example-1')!
	assert.deepEqual(row('{"x":"🌱".repeat(3),"y":"1e5","z":[1e0,1]}').expect, {
		both: { result: { x: '🌱🌱🌱', y: '1e5', z: [{ $type: 'float', value: 1 }, 1] } },
	})
	for (const cell of ['{"x":01}', '{"x":1e}', '{"x":"a".repeat(16385)}'])
		assert.throws(() => row(cell), /specification line 8/)
})

test('example notation can quote a mapping that looks like an instant or an escape', () => {
	const cell = '{"x":{"$mapping":{"$instant":"text"}},"y":{"$mapping":{"$mapping":0}}}'
	const row = readFixtureSpec(markdown.replace('{"k":"x"}', () => cell)).examples.get('3/example-1')!
	assert.deepEqual(row.expect, { both: { result: { x: { $instant: 'text' }, y: { $mapping: 0 } } } })
})

test('the reference binding distinguishes numeric kinds through pure copies', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const options = { partials: { p: { $type: 'int', value: 1 }, q: { $type: 'float', value: 1 } } }
	for (const [source, expected] of [['1.0', 1], ['1', { $type: 'float', value: 1 }], ['$(p)', { $type: 'float', value: 1 }], ['$(q)', { $type: 'int', value: 1 }]]) {
		const c = loadFixture('.', { ...fixture, input: 'k: ' + source, options, expect: { both: { result: { k: expected } } } })
		assert.throws(() => runModes(c, binding), /read .*"(int|float)".*expected .*"(int|float)"/)
	}
})

test('a number diagnostic names the offending spelling of its line', () => {
	const error = { code: 'INVALID_NUMBER', line: 1 }
	const c = loadFixture('.', { ...fixture, input: 'n: -9007199254740992', expect: { both: { error } } })
	const binding = (message: string): Binding => ({
		// Bun gives an Error its own throw-site column, which a reader's diagnostic masks.
		parse() { throw Object.assign(new Error(message), error, { column: undefined }) },
		parseCore: assert.fail, parseReferences: assert.fail, isCallError,
	})
	assert.deepEqual(runModes(c, binding('integer outside safe range: "-9007199254740992" at line 1')), [])
	assert.match(runModes(c, binding('at line 1')).join('\n'), /names no offending spelling of line 1/)
	assert.match(runModes(c, binding('"n" at line 1')).join('\n'), /names no offending spelling of line 1/)
})

// §10. The runner reads the line itself for the spellings a code can mean, so a message that names another spelling
// of the line, such as a valid date beside the invalid one, does not pass.
test('the offending spellings of a line are those its rule refuses', () => {
	assert.deepEqual(refusedSpellings('INVALID_NUMBER', 'x: [1, -2.5, 1e400, 2e-324, 0e999, 9007199254740992, -9007199254740991]'),
		['1e400', '2e-324', '9007199254740992'])
	assert.deepEqual(refusedSpellings('INVALID_DATE', 'x: [2024-02-29, 2023-02-29, 2024-03-01T09:00:00+14:00, 2024-03-01T09:00:00+14:01, 2024-03-01 09:00:00 +0100]'),
		['2023-02-29', '2024-03-01T09:00:00+14:01', '2024-03-01 09:00:00 +0100'])
	assert.deepEqual(refusedSpellings('INVALID_DATE', 'x: [0000-01-01, 0001-01-01T00:00:00+00:01, 9999-12-31T23:59:59-00:01, 2024-13-01, 2024-03-01T24:00:00Z, 2024-03-01T09:00]'),
		['0000-01-01', '0001-01-01T00:00:00+00:01', '9999-12-31T23:59:59-00:01', '2024-13-01', '2024-03-01T24:00:00Z', '2024-03-01T09:00'])
	assert.deepEqual(refusedSpellings('INVALID_ESCAPE', 'x: "\\\\ \\n \\q \\x4 \\u00e9 \\uD800 \\U0010FFFF \\U00110000 \\😀"'),
		['\\q', '\\x4', '\\uD800', '\\U00110000', '\\😀'])
	assert.equal(refusedSpellings('UNSUPPORTED_YAML', 'x: 1e400'), undefined)
})

test('a message names a spelling as it stands, in a JSON string, or as the preview of a long one', () => {
	assert.ok(namesSpelling('number 1e400 too large at line 1', '1e400'))
	assert.ok(namesSpelling('invalid escape: "\\\\q" at line 1', '\\q'))
	assert.ok(!namesSpelling('number "1e40" too large at line 1', '1e400'))
	const long = '9'.repeat(PREVIEW_CODE_POINTS + 1)
	assert.ok(namesSpelling(`integer outside safe range: "${long}" at line 1`, long))
	assert.ok(namesSpelling(`integer outside safe range: "${long.slice(0, PREVIEW_CODE_POINTS)}…" at line 1`, long))
	assert.ok(namesSpelling(`integer ${long}… out of range at line 1`.replace(long, long.slice(0, -1)), long))
	// A preview keeps at least the first 120 code points and ends at the ellipsis. A short spelling has no preview.
	assert.ok(!namesSpelling(`integer "${long.slice(0, PREVIEW_CODE_POINTS - 1)}…" at line 1`, long))
	assert.ok(!namesSpelling(`integer "${long.slice(0, PREVIEW_CODE_POINTS)}" at line 1`, long))
	assert.ok(!namesSpelling('number "1e4…" too large at line 1', '1e400'))
})

test('a document diagnostic identifies its line, subject and occurrence', () => {
	const error = { code: 'INVALID_ESCAPE', line: 1 }
	const c = loadFixture('.', { ...fixture, messageIncludes: ['\\q'], expect: { both: { error } } })
	for (const message of ['', 'invalid escape at line 1', 'invalid \\q at line 10']) {
		const parse = () => { throw Object.assign(new Error(message), error) }
		assert.equal(runModes(c, { parse, parseCore: assert.fail, parseReferences: assert.fail, isCallError }).length, 3)
	}
})

test('typed partial markers survive copying a nested array and mapping', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const p = [{ i: { $type: 'int', value: 7 }, f: { $type: 'float', value: 7 } }]
	const c = loadFixture('.', { ...fixture, input: 'k: $(p)', options: { partials: { p } },
		expect: { both: { result: { k: p } } } })
	assert.deepEqual(runModes(c, binding), [])
})

test('a diagnostic may identify a decoded key with a Unicode escape', async () => {
	const binding = await import('../src/lima-2/typescript.ts')
	const key = 'a\u202eb'
	const d = { code: 'DUPLICATE_KEY', line: 2, key }
	const c = loadFixture('.', { ...fixture, input: '"' + key + '": 1\n"' + key + '": 2',
		expect: { strict: { error: d }, nonStrict: { result: { [key]: 2 }, warnings: [d] } } })
	assert.deepEqual(runModes(c, binding), [])
})

// §10. Every recovery warns. Each row of the diagnostics tables that does not throw in non-strict mode says so, and a
// case that cites the row shows it: strict mode refuses the document with the row's code, and non-strict mode goes on
// and reports that code at the same line.
test('every recovery in the diagnostics tables warns, and a case shows each', () => {
	const { cases, spec } = loadSuite(join(import.meta.dirname, '..', '..'))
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
