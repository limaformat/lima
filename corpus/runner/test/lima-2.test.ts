import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readSpec } from '../src/lima-2/spec.ts'
import { checkCoverage, loadFixture } from '../src/lima-2/suite.ts'
import { runModes, type Binding } from '../src/lima-2/execute.ts'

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
const fixture = {
	specVersion: '2.0', id: 'key', input: 'k: x', rules: ['3/key', '3/step-1/decode', '7/quantity-1/keys'],
	examples: ['3/example-1'], expect: { both: { result: { k: 'x' } } },
}

test('match example arguments and complete outcomes, and check coverage in both directions', () => {
	const c = loadFixture('.', fixture)
	const spec = readSpec(markdown)
	checkCoverage([c], spec)
	assert.throws(() => checkCoverage([c, c], spec), /duplicate case/)
	assert.throws(() => checkCoverage([{ ...c, rules: ['3/missing'] }], spec), /unknown rule/)
	assert.throws(() => checkCoverage([{ ...c, rules: ['3/key'] }], spec), /uncovered rule/)
	assert.throws(() => checkCoverage([c], readSpec(markdown.replace('1. Decode', '2. Decode'))), /unknown rule/)
	assert.throws(() => checkCoverage([{ ...c, examples: [] }], spec), /missing example/)
	assert.throws(() => checkCoverage([{ ...c, options: {} }], spec), /differs from/)
	assert.throws(() => checkCoverage([{ ...c, api: 'parseCore' }], spec), /differs from/)
	assert.throws(() => checkCoverage([c], readSpec(markdown.replace('{"k":"x"}', '{"k":"z"}'))), /differs from/)
	assert.throws(() => readSpec(markdown.replace('| Result |', '| Value |')), /missing result column/)
})

test('reordering numbered decisions with the same set of ordinals invalidates their citations', () => {
	const original = readSpec(markdown.replace('1. Decode.', '1. Decode.\n2. Compare.'))
	const reordered = readSpec(markdown.replace('1. Decode.', '1. Compare.\n2. Decode.'))
	const c = loadFixture('.', { ...fixture, rules: [...original.rules] })
	checkCoverage([c], original)
	assert.throws(() => checkCoverage([c], reordered), /unknown rule/)
})

test('document cells accept registered builders and identify an unknown spelling at its source line', () => {
	const builder = '"junk\\n" + Array.from({length: 129}, (_, i) => i + ":").join("\\n")'
	const table = markdown.replace('"k: x"', builder)
	const input = readSpec(table).examples.get('3/example-1')?.input
	assert.equal(input?.split('\n').length, 130)
	assert.ok(input?.endsWith('\n128:'))
	assert.throws(() => readSpec(table.replace('129', '130')), /specification line 8: .*document builder.*130/)
})

test('check each diagnostic field combination, the warning list and the input alternative', () => {
	const invalid = [
		{ both: { error: { code: 'UNRESOLVED_REFERENCE', line: 1 } } },
		{ both: { error: { code: 'DUPLICATE_KEY', line: 1 } } },
		{ both: { error: { code: 'INVALID_PARTIAL', partial: 'p', path: 'p', line: 1 } } },
		{ both: { result: {}, warnings: [{ code: 'INVALID_ESCAPE', line: 1 }] } },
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
			for (const warning of warnings) options?.onWarning?.({ ...warning, message: 'free wording' })
			throw Object.assign(new Error('free wording'), error, extra)
		},
		parseCore: assert.fail, parseReferences: assert.fail,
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
		assert.deepEqual(runModes(c, { parse, parseCore: assert.fail, parseReferences: assert.fail }), [])
		assert.equal(received.length, 2)
		const observed = received[1]
		if (expression === 'null') assert.equal(observed, null)
		else if (expression === 'undefined') assert.equal(observed, undefined)
		else assert.equal((observed as object).constructor.name, 'Options')
	}
})

test('accessor examples preserve the supplied option and detect a read even before a call error', () => {
	const jsOptions = '{get strict() { return false }}'
	const table = markdown.replace('| `"k: x"` | `{"k":"x"}` |', `| \`"junk"\`<br>Options \`${jsOptions}\` | Call error |`)
	const c = loadFixture('.', { ...fixture, input: 'junk', jsOptions, expect: { asCalled: { callError: true } } })
	checkCoverage([c], readSpec(table))
	const binding: Binding = {
		parse(_, options) {
			// Returning a mapping if the descriptor was lost makes the case fail.
			if (Object.getOwnPropertyDescriptor(options, 'strict')?.get) throw new TypeError('accessor')
			return {}
		},
		parseCore: assert.fail, parseReferences: assert.fail,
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
	assert.deepEqual(runModes(c, { parse, parseCore: assert.fail, parseReferences: assert.fail }), [])
	assert.deepEqual(modes, [true, false, undefined])
})

test('example JSON preserves literal marker-shaped mappings and distinguishes typed instants during execution', () => {
	const value = { $type: 'instant', value: '2024-01-01T00:00:00Z' }
	const expect = { both: { result: { $type: 'instant', value: 'text', copy: { $type: 'mapping', value }, date: value } } }
	const c = loadFixture('.', { ...fixture, expect })
	const json = { $type: 'instant', value: 'text', copy: value, date: value.value }
	checkCoverage([c], readSpec(markdown.replace('{"k":"x"}', JSON.stringify(json))))
	const mapping = (v: object) => Object.assign(Object.create(null), v)
	const parse = () => mapping({ ...json, copy: mapping(value) })
	assert.equal(runModes(c, { parse, parseCore: assert.fail, parseReferences: assert.fail }).length, 3)
})

test('diagnostic columns count code points on physical lines', () => {
	const error = { code: 'UNRESOLVED_REFERENCE', line: 2, column: 7, token: '${z}' }
	const c = { ...fixture, input: 'k: 1\rx: 😀\t ${z}', expect: { both: { error } } }
	loadFixture('.', c)
	assert.throws(() => loadFixture('.', { ...c, input: c.input.replace('😀', 'ab') }), /token absent/)
})
