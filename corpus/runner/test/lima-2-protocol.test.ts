import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compareReplies } from '../src/lima-2/reduction.ts'
import { compareProbes, differentialDocuments, requests, TYPESCRIPT_PROBE } from '../src/lima-2/differential.ts'
import {
	caseCalls, checkResponse, fields, probeCapabilities, requirements, responseProblem, runCorpus, runProbe,
	tagDiagnostic, validResponse, wireRequest, type Request, type Response,
} from '../src/lima-2/protocol.ts'
import { renderTable } from '../src/lima-2/examples.ts'
import { runModes } from '../src/lima-2/execute.ts'
import { decodeMapping, float as aFloat, int as anInt, integer, position, type FixtureValue } from '../src/lima-2/fixture.ts'
import { decodeCase, loadFile, loadFixture, loadSuite, type Case } from '../src/lima-2/suite.ts'
import caseSchema from '../../schema/lima-2.schema.json' with { type: 'json' }
import * as typescript from '../src/lima-2/typescript.ts'
import { encode, typedResult } from '../src/lima-2/typescript.ts'
import { hostValue, intTag, readJson, readTagged, WIRE_DEPTH, type Tagged } from '../src/lima-2/wire.ts'

const corpus = join(import.meta.dirname, '..', '..')
const faulty = (mode = '') => [process.execPath, join(import.meta.dirname, 'protocol-probe.ts'), mode]
const altered = (mode: string) => [process.execPath, join(import.meta.dirname, 'altered-probe.ts'), mode]

const fixture = (expect: object, extra: object = {}) => loadFixture('.', {
	specVersion: '2.4', id: 'probe-case', input: 'a: 1', rules: ['6/step-3.1/for-number-without-fraction'], expect, ...extra,
})

const s = (value: string): Tagged => ({ type: 'string', value })
const units = (value: string): Tagged => ({ type: 'code-units', value })
const mapping = (...entries: [string | Tagged, Tagged][]): Tagged =>
	({ type: 'mapping', value: entries.map(([key, value]) => [typeof key === 'string' ? s(key) : key, value]) } as Tagged)
const empty = mapping()
const int = intTag
const nested = (levels: number): FixtureValue => Array.from({ length: levels }).reduce<FixtureValue>(v => ({ k: v }), aFloat('0.0'))

test('the TypeScript reference passes the whole corpus through the protocol and cannot express only bytes', () => {
	const { cases } = loadSuite(corpus)
	const { calls, failures, inexpressible } = runCorpus(cases, TYPESCRIPT_PROBE)
	assert.deepEqual(failures, [])
	assert.ok(calls >= cases.length * 2)
	assert.deepEqual(inexpressible.map(({ feature }) => feature), ['bytes'])
})

test('each mode is a call, with the UTF-8 bytes of a well-formed document or a malformed byte fixture', () => {
	const c = fixture({ both: { result: { a: anInt('1') } } }, { options: { strict: true } })
	assert.deepEqual(caseCalls(c).map(({ request }) => request.id), ['probe-case (strict)', 'probe-case (strict, bytes)',
		'probe-case (non-strict)', 'probe-case (non-strict, bytes)', 'probe-case (as called)', 'probe-case (as called, bytes)'])
	assert.deepEqual(caseCalls(c)[5].request, { id: 'probe-case (as called, bytes)', entry: 'parse', bytes: '613a2031',
		options: { strict: true }, hostOptions: undefined, inheritedMode: undefined, strict: undefined })
	assert.equal(caseCalls({ ...c, input: '\ud800', rawBytes: 'eda080' })[1].request.bytes, 'eda080')
	assert.deepEqual(caseCalls({ ...c, input: '\ud800' }).map(({ request }) => 'text' in request), [true, true, true])
	assert.equal(caseCalls({ ...c, input: null }).length, 3)
	const bytes = loadSuite(corpus).cases.flatMap(caseCalls).flatMap(({ request }) => request.bytes ?? [])
	for (const [name, form] of [['byte order mark', 'efbbbf'], ['CRLF', '0d0a'], ['non-BMP character', 'f0']])
		assert.ok(bytes.some(hex => hex.includes(form)), name)
})

test('a call needs the features its host has to express, in the document, the options and the partials', () => {
	const needs = (request: Partial<Request>) => requirements({ id: 'x', entry: 'parse', text: 'a: 1', ...request }).sort()
	assert.deepEqual(needs({}), [])
	assert.deepEqual(needs({ options: { strict: false, mode: 'references', partials: { p: [aFloat('1.0'), anInt('2')] } } }), [])
	// Core mode together with partials is a call error that a binding's types may rule out.
	assert.deepEqual(needs({ options: { mode: 'core', partials: {} } }), ['core-partials'])
	assert.deepEqual(needs({ options: { partials: { p: aFloat('1.0') }, mode: 'core' }, strict: false }), ['core-partials'])
	assert.deepEqual(needs({ options: { mode: 'core' } }), [])
	assert.deepEqual(needs({ options: { mode: 'core', partials: null } }), ['null:partials'])
	assert.deepEqual(needs({ options: { mode: 'core', partials: [] } }), ['mistyped:partials'])
	assert.deepEqual(needs({ text: '\ud800' }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { '\ud800': aFloat('1.0') } } }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { k: ['\udc00'] } } } } }), ['lone-surrogate'])
	// Members of a literal mapping are members, whatever their names.
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { $type: 'label', x: '\ud800' } } } } }),
		['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'host-number', value: 'nan' } } } }), ['host-number:nan'])
	assert.deepEqual(needs({ options: { '\ud800': aFloat('1.0') } }), ['lone-surrogate', 'unknown-option', 'unknown-option:\ud800'])
	assert.deepEqual(needs({ options: { mode: '\ud800' } }), ['invalid-mode', 'lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: null, strict: 'yes', onWarning: true, Strict: false } }),
		['mistyped:onWarning', 'mistyped:strict', 'null:partials', 'unknown-option', 'unknown-option:Strict'])
	// An explicit strictness and its callback replace the supplied ones.
	for (const strict of [true, false]) {
		assert.deepEqual(needs({ options: { partials: null, strict: 'yes', onWarning: true, Strict: false }, strict }),
			['null:partials', 'unknown-option', 'unknown-option:Strict'])
		assert.deepEqual(needs({ options: { strict: null, onWarning: '\ud800' }, strict }), [])
	}
	assert.deepEqual(needs({ entry: 'parseCore', options: { partials: null, mode: 'core' } }),
		['unknown-option', 'unknown-option:mode', 'unknown-option:partials'])
	assert.deepEqual(needs({ options: { mode: 'invalid', partials: [] } }), ['invalid-mode', 'mistyped:partials'])
	assert.deepEqual(needs({ text: null, bytes: undefined, hostOptions: 'null', inheritedMode: 'core', entry: 'parseReferences' }),
		['host:null', 'inherited-option', 'null-text', 'parseReferences'])
	assert.deepEqual(needs({ text: undefined, bytes: '61' }), ['bytes'])
})

test('every value on the wire is tagged, and ill-formed text travels as code units that any JSON decoder reads intact', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'a\ud800', strict: false, options: {
		strict: true, '\udc01': aFloat('0.0'), partials: {
			'\udc00': 'b\ud83d', ok: { $type: 'mapping', value: { $type: 'k', 'k\ud800': [aFloat('1.0')] } }, n: anInt('1'),
			d: { $type: 'instant', value: '2024-02-29T00:00:00Z' }, h: { $type: 'host-date', value: 'invalid' },
		},
	} }
	const wire = JSON.stringify(wireRequest(request))
	assert.ok(wire.isWellFormed() && !/\\u/i.test(wire), wire)
	const partials = mapping(
		[units('dc00'), units('0062d83d')],
		['ok', mapping(['$type', s('k')], [units('006bd800'), { type: 'sequence', value: [{ type: 'float', value: 1 }] }])],
		['n', int(1)], ['d', { type: 'instant', value: '2024-02-29T00:00:00Z' }],
		['h', { type: 'host-date', value: 'invalid' }])
	// The explicit strictness replaces the supplied one.
	const options = mapping([units('dc01'), { type: 'float', value: 0 }], ['partials', partials])
	assert.deepEqual(JSON.parse(wire), { id: 'x', entry: 'parse', strict: false, text: units('0061d800'), options })
	assert.deepEqual(readTagged(JSON.parse(wire).options, 'options', true), options)
	const host = hostValue(options) as Record<string, Record<string, unknown>>
	assert.deepEqual(Object.keys(host), ['\udc01', 'partials'])
	assert.deepEqual(host.partials.ok, { $type: 'k', 'k\ud800': [1] })
	assert.equal((host.partials.h as Date).getTime(), NaN)
	assert.deepEqual(JSON.parse(JSON.stringify(wireRequest({ id: 'y', entry: 'parse', text: 'é😀', inheritedMode: 'core', options: {} }))),
		{ id: 'y', entry: 'parse', text: s('é😀'), inheritedMode: s('core'), options: empty })
	assert.deepEqual(wireRequest({ id: 'z', entry: 'parse', text: null }).text, { type: 'null' })
})

test('the tagged grammar admits each value in one form only', () => {
	const valid: Tagged[] = [{ type: 'null' }, { type: 'bool', value: false }, int(-9007199254740991), int(9007199254740991), int(0),
		{ type: 'float', value: 0.5 }, s('é😀'), units('d800'), units('0041dc00'), { type: 'instant', value: '0001-01-01T00:00:00Z' },
		{ type: 'instant', value: '9999-12-31T23:59:59Z' }, { type: 'instant', value: '2024-02-29T23:59:59Z' },
		{ type: 'sequence', value: [{ type: 'null' }] }, mapping(['type', s('int')], ['value', int(1)], [units('d800'), empty]),
		{ type: 'host-number', value: 'nan' }, { type: 'host-date', value: 'year-overflow' }]
	for (const value of valid) assert.deepEqual(readTagged(value, 'v', true), value)
	const invalid = [null, 1, 'x', [], {}, { type: 'null', value: null }, { type: 'int' }, { type: 'int', value: 1, extra: 0 },
		{ type: 'int', value: 1 }, { type: 'int', value: '9007199254740992' }, { type: 'int', value: '-9007199254740992' },
		...['-0', '01', '+1', '1.0', '1e3', ' 1', ''].map(value => ({ type: 'int', value })), { type: 'float', value: '1' },
		// JSON.parse rounds this token to 1 before anything can look at it, so an integer travels as text.
		JSON.parse('{"type":"int","value":1.0000000000000001}'),
		{ type: 'string', value: '\ud800' }, { type: 'string', value: 1 }, units('0041'), units('D800'), units('d80'), units(''),
		{ type: 'instant', value: '2024-02-30T00:00:00Z' }, { type: 'instant', value: '0000-01-01T00:00:00Z' },
		{ type: 'instant', value: '2024-03-01T00:00:00.000Z' }, { type: 'instant', value: '2024-03-01T00:00:00+00:00' },
		{ type: 'instant', value: '+10000-01-01T00:00:00Z' }, { type: 'bool', value: 0 }, { type: 'sequence', value: {} },
		{ type: 'sequence', value: [1] }, { type: 'mapping', value: {} }, { type: 'mapping', value: [[s('a')]] },
		{ type: 'mapping', value: [[int(1), empty]] }, { type: 'mapping', value: [['a', empty]] },
		mapping(['a', empty], ['a', empty]), mapping([units('d800'), empty], [units('d800'), empty]),
		{ type: 'host-number', value: 'zero' }, { type: 'label', value: 1 }, { $type: 'int', value: 1 }]
	for (const value of invalid) assert.throws(() => readTagged(value, 'v', true), /^Error: v/, JSON.stringify(value))
	assert.throws(() => readTagged({ type: 'host-number', value: 'nan' }, 'result'), /unexpected host number/)
	assert.throws(() => readTagged({ type: 'host-date', value: 'invalid' }, 'result'), /unexpected host date/)
})

test('requests and responses stay within the wire nesting bound, and a case that needs more uses a host fixture', () => {
	const request = (levels: number): Request => ({ id: 'x', entry: 'parse', text: '', options: { partials: { p: nested(levels) } } })
	assert.ok(JSON.stringify(wireRequest(request(17))))
	assert.throws(() => wireRequest(request(43)), new RegExp(`x: the request nests deeper than ${WIRE_DEPTH}.*named host fixture`))
	const deepCase = fixture({ both: { result: {} } }, { options: { partials: { p: nested(43) } } })
	assert.throws(() => runCorpus([deepCase], faulty()), /nests deeper/)
	let deep: unknown = { type: 'null' }
	for (let i = 0; i < 32; i++) deep = { type: 'sequence', value: [deep] }
	assert.throws(() => validResponse({ id: 'x', result: mapping(['a', deep as Tagged]), warnings: [] }, request(0)),
		/nests deeper than 64/)
})

// A fixture holds no JSON number: JSON.parse rounds one before any check sees it, so 1.0000000000000001 and 1e0 would
// both arrive as the integer 1. An integer is the string of its decimal spelling, and the decoder of fixture.ts reads
// it whole and within the range of its field, wherever it stands and however it comes in. The text of a case file is
// read as loadFile reads it.
const file = (members: string) => loadFixture('.', readJson(
	`{"specVersion": "2.4", "id": "probe-case", "rules": ["6/step-3.1/for-number-without-fraction"], ${members}}`, 'the case file'))
const junk = (strict: string, nonStrict: string) => '"input": "junk", "expect": {"strict": {"error": {"code": "UNRECOGNIZED_LINE", '
	+ `"line": ${strict}}}, "nonStrict": {"result": {}, "warnings": [{"code": "UNRECOGNIZED_LINE", "line": ${nonStrict}}]}}`
const partial = (p: string) => `"input": "", "options": {"partials": {"p": ${p}}}, "expect": {"both": {"result": {}}}`
const result = (x: string) => `"input": "x: 1", "expect": {"both": {"result": {"x": ${x}}}}`
const marker = (type: string, value: string) => `{"$type": "${type}", "value": ${value}}`

// Each integer field of a case, by the name a failure gives it: the members of a case file with the given JSON text there.
const integerFields: Record<string, (integer: string) => string> = {
	'expect.strict.error.line': n => junk(n, '"1"'),
	'expect.nonStrict.warnings[0].line': n => junk('"1"', n),
	'expect.both.error.column': n => '"input": "${z}", "expect": {"both": {"error": '
		+ `{"code": "UNRESOLVED_REFERENCE", "line": "1", "column": ${n}, "token": "\${z}"}}}`,
	'repeatPartials.p': n => `"input": "", "options": {"partials": {"p": "x"}}, "repeatPartials": {"p": ${n}}, "expect": {"both": {"result": {}}}`,
	'generator.parameters.depth': n => `"generator": {"name": "nested-mappings", "parameters": {"depth": ${n}}}, "expect": {"both": {"result": {}}}`,
	'options.partials.p': n => partial(marker('int', n)),
	'options.partials.p[1].k.i': n => partial(`[null, {"k": ${marker('mapping', `{"$type": "label", "i": ${marker('int', n)}}`)}}]`),
	'expect.both.result.x': n => result(marker('int', n)),
	'expect.both.result.x[0].k': n => result(`[{"k": ${marker('int', n)}}]`),
}

// The spellings no integer field reads, as JSON text. The first is the JSON number that "1" replaces; JSON.parse has
// rounded the next two to it before anything can look.
const notIntegers = ['1', '1e0', '1.0000000000000001', '"1e0"', '"1.0000000000000001"', '"1.0"', '"2.5"', '"01"', '"+1"', '" 1"',
	'"1 "', '"1\\n"', '"-0"', '""', '"0x1"', '"\\u0661"', 'null', 'true', '["1"]', marker('int', '"1"')]

// The decoder's refusal of an integer, naming the fixture and the field.
const refusal = (id: string, field: string) => (error: Error) => {
	const at = `${id}: ${field}: `
	assert.ok(error.message.startsWith(at), error.message)
	assert.match(error.message.slice(at.length),
		/^(?:an integer is the string of its decimal spelling, such as "1", not |".*" is not the decimal spelling of an integer from -?[0-9]+ to [0-9]+$)/)
	return true
}

test('an integer of a case is the string of its one decimal spelling, in every field that holds one', () => {
	for (const [field, members] of Object.entries(integerFields)) {
		assert.equal(file(members('"1"')).id, 'probe-case', field)
		for (const spelling of notIntegers)
			assert.throws(() => file(members(spelling)), refusal('probe-case', field), `${field}: ${spelling}`)
	}
	// The messages, in full.
	assert.throws(() => file(junk('1', '"1"')), { message:
		'probe-case: expect.strict.error.line: an integer is the string of its decimal spelling, such as "1", not the JSON number 1' })
	assert.throws(() => file(result(marker('int', '"2.5"'))), { message:
		'probe-case: expect.both.result.x: "2.5" is not the decimal spelling of an integer from -9007199254740991 to 9007199254740991' })
	// A case holds what its file writes. Only decodeCase gives the positions and values that a run compares.
	const written = file(junk('"1"', '"1"'))
	assert.deepEqual(written.expect, { strict: { error: { code: 'UNRECOGNIZED_LINE', line: '1' } },
		nonStrict: { result: {}, warnings: [{ code: 'UNRECOGNIZED_LINE', line: '1' }] } })
	assert.deepEqual(decodeCase(written).expect, { strict: { error: { code: 'UNRECOGNIZED_LINE', line: 1 } },
		nonStrict: { result: empty, warnings: [{ code: 'UNRECOGNIZED_LINE', line: 1 }] } })
	assert.deepEqual(file(result(marker('int', '"1"'))).expect, { both: { result: { x: anInt('1') } } })
	assert.deepEqual(decodeCase(file(result(marker('int', '"1"')))).expect, { both: { result: mapping(['x', int(1)]) } })
})

test('each integer field has its range', () => {
	const refused = (members: string, field: string, range: string) =>
		assert.throws(() => file(members), new RegExp(`^Error: probe-case: ${field}: "-?[0-9]+" is not the decimal spelling of an integer from ${range}$`), members)
	const safe = '9007199254740991'
	// A line and a column count from one.
	for (const coordinate of ['0', '-1', '9007199254740992']) {
		refused(junk(`"${coordinate}"`, '"1"'), 'expect\\.strict\\.error\\.line', `1 to ${safe}`)
		refused(integerFields['expect.both.error.column'](`"${coordinate}"`), 'expect\\.both\\.error\\.column', `1 to ${safe}`)
	}
	assert.equal(position('1', 'line'), 1)
	assert.equal(position(safe, 'line'), Number.MAX_SAFE_INTEGER)
	// A count and a parameter bound the work a fixture asks for.
	const repeated = integerFields['repeatPartials.p']
	assert.deepEqual(file(repeated('"0"')).options, { partials: { p: '' } })
	assert.equal(Reflect.get(file(repeated('"65536"')).options!.partials as object, 'p').length, 65536)
	for (const count of ['65537', '-1']) refused(repeated(`"${count}"`), 'repeatPartials\\.p', '0 to 65536')
	const generated = integerFields['generator.parameters.depth']
	assert.equal(file(generated('"0"')).input, 'k: v')
	assert.equal(file(generated('"256"')).input!.split('\n').length, 257)
	for (const depth of ['257', '-1']) refused(generated(`"${depth}"`), 'generator\\.parameters\\.depth', '0 to 256')
	// An integer of Lima is a safe integer (§6).
	for (const [field, members] of [['options.partials.p', (n: string) => partial(marker('int', n))], ['expect.both.result.x', (n: string) => result(marker('int', n))]] as const) {
		for (const value of ['0', '-12', safe, `-${safe}`]) assert.equal(file(members(`"${value}"`)).id, 'probe-case', value)
		for (const value of ['9007199254740992', '-9007199254740992', '1'.repeat(400)])
			refused(members(`"${value}"`), field.replaceAll('.', '\\.'), `-${safe} to ${safe}`)
	}
	assert.equal(integer('-7', 'n', -7, 7), -7)
	assert.throws(() => integer('-8', 'n', -7, 7), /^Error: n: "-8" is not the decimal spelling of an integer from -7 to 7$/)
})

test('a number of a case is an int or a float marker, and a float is the spelling of its value', () => {
	// No value is a JSON number, in a call or in a result.
	for (const [field, members] of [['options.partials.p', partial], ['expect.both.result.x', result]] as const) {
		for (const number of ['1', '1.5', '1e0', '-0', '[["1", 1]]'])
			assert.throws(() => file(members(number)), new RegExp(`^Error: probe-case: ${field.replaceAll('.', '\\.')}(?:\\[0\\]\\[1\\])?: a number is an int or a `
				+ 'float marker with its spelling in a string, not the JSON number'), number)
		// A float has a fraction or an exponent, so that no spelling is both an integer and a float. It is one that Lima
		// reads (§6): finite, a zero only where its digits are zero, and no negative zero, which a call supplies as a
		// host number. A subnormal is a float like any other.
		for (const spelling of ['1.0', '1e0', '1.0000000000000001', '-50.0', '1E+21', '5e-324', '-5e-324', '3e-324', '0.0', '0e0', '0.000e-9999',
			'-0.5', '1.7976931348623157e308'])
			assert.equal(file(members(marker('float', `"${spelling}"`))).id, 'probe-case', spelling)
		const refused = (spelling: string, problem: string) => assert.throws(() => file(members(marker('float', spelling))),
			new RegExp(`^Error: probe-case: ${field.replaceAll('.', '\\.')}: ${problem}`), spelling)
		for (const spelling of ['1.5', '"1"', '".5"', '"1."', '"01.5"', '"+1.0"', '"NaN"', '"Infinity"', '" 1.0"', '""', 'null'])
			refused(spelling, '(?:a float is the string of its spelling, such as "1\\.0", not |".*" is not the spelling of a float, which has a fraction or an exponent$)')
		for (const spelling of ['"1e400"', '"-1e400"', '"1.8e308"']) refused(spelling, '".*" is beyond the finite floats$')
		for (const spelling of ['"1e-9999"', '"-1e-9999"', '"2e-324"', '"0.001e-400"', '"-0.5E-324"']) refused(spelling, '".*" rounds a nonzero value to zero$')
		for (const spelling of ['"-0.0"', '"-0e0"', '"-0.0e5"']) refused(spelling, '".*" is negative zero, which a call supplies as a host number$')
	}
	// A case keeps the spelling, which the specification shows; a call and a comparison take the value.
	const c = file(partial(`[${marker('float', '"1e0"')}, ${marker('float', '"1.0000000000000001"')}, ${marker('int', '"-12"')}]`))
	assert.deepEqual(c.options, { partials: { p: [aFloat('1e0'), aFloat('1.0000000000000001'), anInt('-12')] } })
	assert.deepEqual(decodeMapping(c.options, 'options', true), mapping(['partials', mapping(['p',
		{ type: 'sequence', value: [{ type: 'float', value: 1 }, { type: 'float', value: 1 }, int(-12)] }])]))
	// A marker has exactly a $type and a value of its kind. A mapping with a $type member of its own is written inside
	// a mapping marker, and its members are values of their own: $type is text there.
	const literal = marker('mapping', `{"$type": "int", "value": ${marker('float', '"2.5"')}, "text": "2.5"}`)
	assert.deepEqual(decodeMapping(file(partial(literal)).options, 'options', true), mapping(['partials', mapping(['p',
		mapping(['$type', s('int')], ['value', { type: 'float', value: 2.5 }], ['text', s('2.5')])])]))
	for (const [malformed, problem] of [
		[marker('mapping', '"42"'), /p: expected a mapping, not "42"/], [marker('mapping', '[]'), /p: expected a mapping, not \[\]/],
		['{"$type": "int", "value": "1", "x": "0"}', /p: a marker has exactly a \$type and a value/], ['{"$type": "int"}', /p: a marker has exactly/],
		['{"$type": null, "value": "1"}', /p: a marker has exactly/], ['{"$type": "0"}', /p: a marker has exactly/],
		[marker('label', '"1"'), /p: unknown marker "label"/], [marker('instant', '"2024-02-30T00:00:00Z"'), /p: expected a whole-second/],
		[marker('instant', '"5"'), /p: expected a whole-second/], [marker('host-number', '"zero"'), /p: unexpected host number "zero"/],
	] as const) assert.throws(() => file(partial(malformed)), problem, malformed)
	// A host value occurs only in a call.
	assert.equal(file(partial(marker('host-number', '"-0"'))).id, 'probe-case')
	assert.throws(() => file(result(marker('host-number', '"-0"'))), /probe-case: expect\.both\.result\.x: unexpected host number "-0"/)
	assert.throws(() => file(result(marker('host-date', '"invalid"'))), /probe-case: expect\.both\.result\.x: unexpected host date "invalid"/)
})

// A request and a case built in code hold what a case file would, and the same decoder reads them before anything
// runs: no path converts a number of its own. The probe of these calls exits with 3 if it is started at all, and the
// binding fails the test if it is invoked.
const neverStarted = [process.execPath, '-e', 'process.exit(3)']
const neverInvoked = { parse: assert.fail, parseCore: assert.fail, parseReferences: assert.fail, isCallError: () => false }
const loaded = fixture({ both: { result: { x: anInt('1') } } }, { input: 'x: 1' })

// Every entry that takes a case refuses one in the same words: a run, directly and through a probe, and a rendering.
function refusedEverywhere(c: Case, refused: RegExp | ((error: Error) => boolean), name: string) {
	assert.throws(() => runModes(c, neverInvoked), refused, name)
	assert.throws(() => runCorpus([loaded, c], neverStarted), refused, name)
	assert.throws(() => caseCalls(c), refused, name)
	assert.throws(() => renderTable([{ c, shown: { at: '2/example-1' } }]), refused, name)
	assert.throws(() => decodeCase(c), refused, name)
}

test('a request or a case built in code is refused by the decoder of a case, before a probe starts or a binding is invoked', () => {
	const values = [...notIntegers.map(text => ({ $type: 'int', value: JSON.parse(text) as unknown })), 1, 1.0000000000000001, -0]
	for (const value of values) {
		const p = value as FixtureValue
		const name = JSON.stringify(value)
		const at = (id: string, field: string) => typeof value !== 'number' ? refusal(id, field)
			: new RegExp(`^Error: ${id.replace(/[()]/g, '\\$&')}: ${field.replaceAll('.', '\\.')}: a number is an int or a float marker`)
		const request: Request = { id: 'direct (strict)', entry: 'parse', text: '', strict: true, options: { partials: { p } } }
		const refused = at('direct (strict)', 'options.partials.p')
		assert.throws(() => wireRequest(request), refused, name)
		assert.throws(() => requirements(request), refused, name)
		assert.throws(() => runProbe(neverStarted, [{ id: 'first', entry: 'parse', text: '' }, request]), refused, name)
		// A case that did not come through the loader, with the value supplied and with the value expected.
		refusedEverywhere({ ...loaded, id: 'direct', options: { partials: { p } } }, at('direct', 'options.partials.p'), name)
		refusedEverywhere({ ...loaded, id: 'direct', expect: { both: { result: { x: p } } } }, at('direct', 'expect.both.result.x'), name)
	}
	// The same requests with the integer spelled as one reach the probe.
	const request: Request = { id: 'direct (strict)', entry: 'parse', text: 'x: $(p)', strict: true, options: { partials: { p: anInt('1') } } }
	assert.throws(() => runProbe(neverStarted, [request]), /probe exited with 3/)
	assert.deepEqual(runProbe(TYPESCRIPT_PROBE, [request]), [{ id: 'direct (strict)', result: mapping(['x', int(1)]), warnings: [] }])
})

// A line and a column are integers of a case as well. The JSON number 1 is the line the binding reports for "oops",
// and 1.0000000000000001 is that number once JSON.parse has read it: a case built in code holds neither.
test('an expected diagnostic of a case built in code is decoded before a probe starts or a binding is invoked', () => {
	const oops = (error: object): Case => ({ ...loaded, id: 'direct', input: 'oops', expect: { asCalled: { error } } } as Case)
	for (const line of [1, 1.0000000000000001, '1e0', '1.0', '01', null])
		refusedEverywhere(oops({ code: 'UNRECOGNIZED_LINE', line }), refusal('direct', 'expect.asCalled.error.line'), String(line))
	for (const column of [4, '4.0'])
		refusedEverywhere(oops({ code: 'UNRESOLVED_REFERENCE', line: '1', column, token: 's' }), refusal('direct', 'expect.asCalled.error.column'), String(column))
	const warned = { ...loaded, id: 'direct', input: 'oops', expect: { strict: { error: { code: 'UNRECOGNIZED_LINE', line: '1' } },
		nonStrict: { result: {}, warnings: [{ code: 'UNRECOGNIZED_LINE', line: 1 }] } } } as unknown as Case
	refusedEverywhere(warned, refusal('direct', 'expect.nonStrict.warnings[0].line'), 'a warning')
	// A case that the schema refuses is refused as well, whatever built it.
	refusedEverywhere({ ...loaded, id: 'direct', expect: { both: { result: {}, error: { code: 'INVALID_NUMBER', line: '1' } } } } as Case,
		/^Error: direct: case\.expect/, 'two outcomes')
	// The same case with its line spelled as an integer runs, directly and through a probe.
	const c = oops({ code: 'UNRECOGNIZED_LINE', line: '1' })
	assert.deepEqual(runModes(c, typescript), [])
	assert.deepEqual(runCorpus([c], TYPESCRIPT_PROBE).failures, [])
	assert.throws(() => runCorpus([c], neverStarted), /probe exited with 3/)
})

// Every option is decoded as the case or the request writes it. Only then does an explicit strictness replace a
// supplied strict and onWarning, and a count of zero drop a seed: what no call receives is still what was written.
test('an option is decoded as written, before an explicit strictness or a count of zero drops it', () => {
	for (const option of ['onWarning', 'strict']) for (const strict of [true, false, undefined]) {
		const request: Request = { id: 'direct (set)', entry: 'parse', text: '', strict, options: { [option]: anInt('2.5') } }
		const refused = refusal('direct (set)', `options.${option}`)
		assert.throws(() => wireRequest(request), refused, option)
		assert.throws(() => requirements(request), refused, option)
		assert.throws(() => runProbe(neverStarted, [request]), refused, option)
		refusedEverywhere({ ...loaded, id: 'direct', options: { [option]: anInt('2.5') } }, refusal('direct', `options.${option}`), option)
		assert.throws(() => file(`"input": "", "options": {"${option}": ${marker('int', '"2.5"')}}, "expect": {"both": {"callError": true}}`),
			refusal('probe-case', `options.${option}`), option)
	}
	// The value is dropped once it is decoded: a call with an explicit strictness needs nothing for it.
	assert.deepEqual(wireRequest({ id: 'x', entry: 'parse', text: '', strict: true, options: { onWarning: anInt('2'), strict: aFloat('2.5') } }).options, empty)
	// A seed that is repeated no time at all, and one beside a seed that is.
	const seeded = (partials: string, counts: string) => `"input": "", "options": {"partials": ${partials}}, "repeatPartials": ${counts}, "expect": {"both": {"result": {}}}`
	for (const count of ['"0"', '"1"', '"2"']) {
		assert.throws(() => file(seeded(`{"p": [${marker('int', '"2.5"')}]}`, `{"p": ${count}}`)), refusal('probe-case', 'options.partials.p[0]'), count)
		assert.throws(() => file(seeded(`{"p": [${marker('float', '"1e-9999"')}]}`, `{"p": ${count}}`)),
			/^Error: probe-case: options\.partials\.p\[0\]: "1e-9999" rounds a nonzero value to zero$/, count)
		assert.throws(() => file(seeded(`{"p": "x", "q": [${marker('int', '"2.5"')}]}`, `{"p": ${count}}`)), refusal('probe-case', 'options.partials.q[0]'), count)
	}
	assert.deepEqual(file(seeded(`{"p": [${marker('int', '"2"')}]}`, '{"p": "0"}')).options, { partials: { p: [] } })
	assert.deepEqual(file(seeded(`{"p": [${marker('int', '"2"')}]}`, '{"p": "2"}')).options, { partials: { p: [anInt('2'), anInt('2')] } })
})

// The differential builds its partials with the constructors of fixture.ts, which take a spelling. A number is a type
// error; one forced in stays a number, so the decoder refuses the request where the differential produces it.
test('a marker built in code takes the spelling of its number, and the differential produces only requests the decoder reads', () => {
	assert.deepEqual([anInt('7'), aFloat('1e21')], [{ $type: 'int', value: '7' }, { $type: 'float', value: '1e21' }])
	// @ts-expect-error An integer marker takes the spelling, not a number that is already rounded.
	const rounded = anInt(1.0000000000000001)
	// @ts-expect-error A float marker takes the spelling too.
	const zero = aFloat(1e-9999)
	for (const [p, problem] of [[rounded, 'an integer is the string of its decimal spelling, such as "1", not the JSON number 1'],
		[zero, 'a float is the string of its spelling, such as "1.0", not the JSON number 0']] as const)
		assert.throws(() => requests({ document: '', partials: { p } }, 'forced'), { message: `forced parse strict: options.partials.p: ${problem}` })
	// Every number the differential supplies is a spelling, as generated: the computed integer n of each document too.
	const visit = (value: FixtureValue): void => {
		if (Array.isArray(value)) value.forEach(visit)
		else if (value !== null && typeof value === 'object') {
			if (value.$type === 'int' || value.$type === 'float') assert.equal(typeof value.value, 'string')
			else Object.values(value).forEach(visit)
		}
	}
	for (const generated of differentialDocuments(5, 100)) {
		visit(generated.partials)
		assert.match(Reflect.get(generated.partials.n as object, 'value'), /^(?:0|-?[1-9][0-9]{0,3})$/)
		assert.equal(requests(generated, 'x').length, 4)
	}
})

// The integer zero has one spelling, "0", as on the wire. A document's -0 is the integer 0 (§6) and is expected as "0";
// "-0" names no other integer, so a case that expects it is refused, wherever it is checked.
test('an expected integer zero has one spelling and one verdict, run directly and through a probe', () => {
	for (const input of ['x: 0', 'x: -0']) {
		const c = fixture({ both: { result: { x: anInt('0') } } }, { input })
		assert.deepEqual(runModes(c, typescript), [], input)
		assert.deepEqual(runCorpus([c], TYPESCRIPT_PROBE).failures, [], input)
		// A float zero is another value on both paths.
		const float = fixture({ both: { result: { x: aFloat('0.0') } } }, { input })
		assert.throws(() => runModes(float, typescript), /read .*"int".*expected .*"float"/)
		assert.equal(runCorpus([float], TYPESCRIPT_PROBE).failures.length, 3)
	}
	const refused = refusal('probe-case', 'expect.both.result.x')
	for (const zero of ['-0', '+0', '00', -0, 0])
		assert.throws(() => fixture({ both: { result: { x: { $type: 'int', value: zero } } } }, { input: 'x: 0' }), refused, String(zero))
	for (const zero of [-0, 0])
		assert.throws(() => fixture({ both: { result: { x: zero } } }, { input: 'x: 0' }), /probe-case: expect\.both\.result\.x: a number is an int or a float marker/)
})

// The schema gives a case its shape and types no number: an integer field refers to the integer of the decoder, which
// names the fixture and the field when it refuses one. A new integer field needs its decoding in the loader.
test('the case schema types no number, and the decoder reads each integer field it names', () => {
	const integers: string[] = []
	const visit = (node: unknown, path: string) => {
		if (node === null || typeof node !== 'object') return
		assert.ok(!['integer', 'number'].includes(Reflect.get(node, 'type')), `${path} types a JSON number`)
		if (Reflect.get(node, '$ref') === '#/$defs/integer') integers.push(path)
		for (const [key, member] of Object.entries(node)) visit(member, `${path}/${key}`)
	}
	visit(caseSchema, '')
	// The alternatives of a diagnostic name the same fields.
	assert.deepEqual([...new Set(integers.map(path => path.replace(/\/oneOf\/[0-9]+/g, '')))].sort(), [
		'/$defs/diagnostic/properties/column',
		'/$defs/diagnostic/properties/line',
		'/$defs/warning/properties/column',
		'/$defs/warning/properties/line',
		'/$defs/writer/properties/generator/properties/parameters/properties/offset',
		'/$defs/writerOutcome/properties/error/properties/path/items/properties/value',
		'/properties/repeatPartials/additionalProperties',
	])
})

test('no case file holds a JSON number', () => {
	const directory = join(corpus, 'lima-2')
	const files = readdirSync(directory).filter(name => name.endsWith('.json'))
	assert.ok(files.length > 0)
	for (const name of files) JSON.parse(readFileSync(join(directory, name), 'utf8'), (_, value: unknown) => {
		assert.notEqual(typeof value, 'number', name)
		return value
	})
})

test('results compare by value: kinds of collections and numbers apart, mappings without order', () => {
	const c = fixture({ both: { result: { a: anInt('1'), f: aFloat('1.0'), t: { $type: 'instant', value: '0050-03-01T09:00:00Z' },
		m: { $type: 'mapping', value: { $type: 'x', z: [anInt('1')] } }, e: {}, s: [] } } })
	const [call] = caseCalls(c)
	const entries: Record<string, Tagged> = { s: { type: 'sequence', value: [] }, e: empty,
		m: mapping(['z', { type: 'sequence', value: [int(1)] }], ['$type', s('x')]),
		t: { type: 'instant', value: '0050-03-01T09:00:00Z' }, f: { type: 'float', value: 1 }, a: int(1) }
	const respond = (replace: Record<string, Tagged> = {}) => checkResponse(call, { id: call.request.id,
		result: mapping(...Object.entries({ ...entries, ...replace })), warnings: [] })
	assert.equal(respond(), undefined)
	assert.match(respond({ f: int(1) })!, /returned/)
	assert.match(respond({ a: { type: 'float', value: 1 } })!, /returned/)
	assert.match(respond({ a: int(2) })!, /returned/)
	assert.match(respond({ e: { type: 'sequence', value: [] } })!, /returned/)
	assert.match(respond({ s: empty })!, /returned/)
	assert.match(respond({ t: { type: 'instant', value: '0050-03-01T09:00:01Z' } })!, /returned/)
	assert.match(respond({ m: mapping(['z', { type: 'sequence', value: [int(1)] }]) })!, /returned/)
})

test('diagnostics compare their fields and warnings their order, whatever their messages say', () => {
	const warning = { code: 'DUPLICATE_KEY', line: 2, key: 'a' }
	const written = { ...warning, line: '2' }
	const c = fixture({ strict: { error: { code: 'UNRECOGNIZED_LINE', line: '1' } },
		nonStrict: { result: {}, warnings: [written, written] } }, { input: 'a: 1\na: 2' })
	const [strict, , nonStrict, , asCalled] = caseCalls(c)
	const check = (call: typeof strict, response: object) => checkResponse(call, { id: call.request.id, ...response } as Response)
	const message = { message: 'duplicate key "a" at line 2' }
	const warnings = [{ ...warning, ...message }, { ...warning, ...message }]
	assert.equal(check(nonStrict, { result: empty, warnings }), undefined)
	assert.match(check(nonStrict, { result: empty, warnings: warnings.slice(1) })!, /^warnings/)
	// A message is the binding's own text: it is not examined, whatever it names and even when it is empty.
	for (const text of ['duplicate', 'duplicate key "b" at line 9', ''])
		assert.equal(check(nonStrict, { result: empty, warnings: [{ ...warning, message: text }, warnings[1]] }), undefined)
	assert.match(check(asCalled, { result: empty, warnings })!, /^warnings/)
	const error = { code: 'UNRECOGNIZED_LINE', line: 1, message: 'unrecognised line at line 1' }
	assert.equal(check(strict, { error, warnings: [] }), undefined)
	assert.match(check(strict, { error: { ...error, column: 1 }, warnings: [] })!,
		/^threw \{"code":"UNRECOGNIZED_LINE","line":1,"column":1\} \(unrecognised line at line 1\); expected/)
	assert.match(check(strict, { error: { ...error, line: 2 }, warnings: [] })!, /^threw/)
	assert.match(check(strict, { error: { ...error, code: 'INVALID_INDENTATION' }, warnings: [] })!, /^threw/)
	assert.match(check(strict, { callError: 'bad call', warnings: [] })!, /^call error/)
	assert.match(check(strict, { exception: 'boom' })!, /exception: boom/)
})

test('every response passes the common checks before it is compared', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'x: [' }
	const error = (message: string, extra = {}) => ({ id: 'x', error: { code: 'INVALID_FLOW_SYNTAX', line: 1, message, ...extra }, warnings: [] })
	for (const message of ['unclosed flow at line 1', 'unclosed flow', '']) assert.equal(responseProblem(error(message), request), undefined)
	assert.match(responseProblem({ id: 'x', exception: 'boom' }, request)!, /exception: boom/)
	// Text that is not well-formed comes back in a result or a field only from a call that supplied some.
	assert.match(responseProblem(error('unclosed flow at line 1', { token: '\ud800' }), request)!, /not well-formed/)
	assert.match(responseProblem({ id: 'x', result: mapping(['a', units('d800')]), warnings: [] }, request)!, /not well-formed/)
	const named: Request = { id: 'x', entry: 'parse', text: '', options: { partials: { '\ud800': aFloat('0.0') } } }
	const partial = { id: 'x', error: { code: 'INVALID_PARTIAL', partial: '\ud800', message: 'invalid partial "\\ud800"' }, warnings: [] }
	assert.equal(responseProblem(partial, named), undefined)
	assert.match(responseProblem(partial, { ...named, options: { partials: { ok: aFloat('0.0') } } })!, /not well-formed/)
})

test('a call error is compared by its kind alone', () => {
	const c = fixture({ asCalled: { callError: true } }, { api: 'parseCore', options: { mode: 'references' } })
	const [call] = caseCalls(c)
	const check = (response: object) => checkResponse(call, { id: call.request.id, ...response } as Response)
	for (const callError of ['Lima: unknown option "mode"', 'entirely unrelated', ''])
		assert.equal(check({ callError, warnings: [] }), undefined)
	assert.match(check({ result: empty, warnings: [] })!, /returned a value; expected "call error"/)
	assert.match(check({ error: { code: 'INVALID_PARTIAL', message: 'm' }, warnings: [] })!, /^threw .* expected call error/)
})

test('a response must carry its request id and exactly one well-formed variant, tagged throughout', () => {
	const request: Request = { id: 'x', entry: 'parse', text: '' }
	const decoded = { code: 'INVALID_PARTIAL', message: 'invalid partial at line 1', line: 1, partial: '\ud800' }
	const diagnostic = tagDiagnostic(decoded)
	assert.deepEqual(diagnostic, { code: s('INVALID_PARTIAL'), message: s('invalid partial at line 1'), line: int(1), partial: units('d800') })
	for (const [response, read] of [
		[{ id: 'x', result: mapping(['a', units('d800')]), warnings: [] }, undefined],
		[{ id: 'x', error: diagnostic, warnings: [diagnostic] }, { id: 'x', error: decoded, warnings: [decoded] }],
		[{ id: 'x', callError: units('d800'), warnings: [] }, { id: 'x', callError: '\ud800', warnings: [] }],
		[{ id: 'x', exception: 'e' }, undefined]] as const)
		assert.deepEqual(validResponse(response, request), read ?? response)
	assert.throws(() => validResponse({ id: 'y', result: empty, warnings: [] }, request), /response "y" for request "x"/)
	const { message: _, ...withoutMessage } = diagnostic
	for (const response of [{ id: 'x', result: empty, error: diagnostic, warnings: [] }, { id: 'x', result: empty },
		{ id: 'x', result: empty, warnings: [], extra: 1 }, { id: 'x', exception: 'e', warnings: [] }, { id: 'x', exception: 1 },
		{ id: 'x', callError: 1, warnings: [] }, { id: 'x', callError: 'm', warnings: [] }, { id: 'x', callError: int(1), warnings: [] },
		'x'])
		assert.throws(() => validResponse(response, request), /malformed response|not an object|call error/, JSON.stringify(response))
	// Each diagnostic member is a tagged value of its kind, and a diagnostic has a code and a message.
	for (const error of [decoded, { ...diagnostic, line: 1 }, { ...diagnostic, line: int(0) }, { ...diagnostic, line: s('1') },
		{ ...diagnostic, column: { type: 'null' } }, { ...diagnostic, path: int(1) }, { ...diagnostic, extra: s('x') },
		{ ...diagnostic, code: s('') }, { ...diagnostic, code: s('invalid') }, withoutMessage,
		// A plain JSON escape cannot carry the lone surrogate: the string form must be well-formed.
		{ ...diagnostic, partial: JSON.parse('{"type":"string","value":"\\ud800"}') }])
		assert.throws(() => validResponse({ id: 'x', error, warnings: [] }, request), /response for "x", error/, JSON.stringify(error))
	assert.throws(() => validResponse({ id: 'x', result: empty, warnings: [{ code: s('C') }] }, request), /warning 0/)
	// A result is a tagged mapping, valid at every level.
	for (const [result, problem] of [[{}, /expected a tagged value/], [{ type: 'sequence', value: [] }, /not a mapping/],
		[(mapping(['a', s('x')]) as { value: unknown }).value, /expected a tagged value/], [{ a: s('x') }, /expected a tagged value/],
		[mapping(['m', mapping(['d', { type: 'instant', value: '2024-02-30T00:00:00Z' }])]), /result for "x"\.m\.d: expected a whole-second/],
		[mapping(['d', { type: 'instant', value: '0000-01-01T00:00:00Z' }]), /years 0001 to 9999/],
		[mapping(['n', { type: 'host-number', value: 'nan' }]), /unexpected host number/]] as const)
		assert.throws(() => validResponse({ id: 'x', result, warnings: [] }, request), problem, JSON.stringify(result))
})

test('a probe can decline one unknown option by name, and unknown-option decides the others', () => {
	const unknown = (options: object, id: string) => fixture({ both: { callError: true } }, { id, input: '', options })
	const run = runCorpus([unknown({ on_warning: null }, 'snake'), unknown({ Strict: aFloat('0.0') }, 'capital')], faulty('declines-snake-case'))
	assert.equal(run.calls, 3)
	assert.deepEqual(run.inexpressible.map(({ feature, ids }) => [feature, ids.length]),
		[['unknown-option:on_warning', 3], ['bytes', 6]])
})

test('a faulty or malformed probe fails the run, and undeclared features stop it', () => {
	const cases = loadSuite(corpus).cases.filter(c => caseCalls(c).every(({ request }) => requirements(request).every(n => n === 'bytes')))
	const run = runCorpus(cases.slice(0, 20), faulty())
	assert.ok(run.failures.length > 0)
	assert.deepEqual(run.inexpressible.map(({ feature, reason }) => [feature, reason]), [['bytes', 'this probe reads no bytes']])
	assert.ok(runCorpus(cases.slice(0, 5), faulty('exception')).failures.every(failure => /exception: raised/.test(failure)))
	assert.throws(() => runCorpus(cases.slice(0, 1), faulty('undeclared')), /declares nothing about bytes/)
	assert.throws(() => runCorpus(cases.slice(0, 1), faulty('malformed-instant')), /expected a whole-second UTC instant/)
	const request = [{ id: 'x', entry: 'parse' as const, text: '' }]
	assert.throws(() => runProbe(faulty('3'), request), /probe exited with 3/)
	assert.throws(() => runProbe(faulty('unterminated'), request), /end with a line break/)
	assert.throws(() => runProbe(faulty('silent'), request), /answered 0 of 1/)
	assert.throws(() => runProbe(faulty('invalid-utf8'), request), TypeError)
	assert.throws(() => runProbe(faulty('wrong-id'), request), /response "other" for request "x"/)
	assert.throws(() => probeCapabilities([process.execPath, '-e', 'process.stdout.write(\'{"id":"capabilities","capabilities":{"bytes":""}}\\n\')']),
		/malformed capabilities/)
	// Output written as given: a probe that prints the argument's line for every request.
	const printing = (line: string) => [process.execPath, '-e', `process.stdout.write(${JSON.stringify(line + '\n')})`]
	const answer = '"result":{"type":"mapping","value":[]},"warnings":[]'
	assert.throws(() => runProbe(printing(`{"id":"wrong","id":"x",${answer}}`), request), /repeats the member name "id"/)
	assert.deepEqual(runProbe(printing(`{"id":"x",${answer}}`), request), [{ id: 'x', result: { type: 'mapping', value: [] }, warnings: [] }])
	assert.throws(() => probeCapabilities(printing('{"id":"capabilities","exception":"setup failed","capabilities":{"bytes":true}}')),
		/malformed capabilities/)
	assert.deepEqual(probeCapabilities(printing('{"id":"capabilities","capabilities":{"bytes":true}}')), { bytes: true })
})

test('probe output and a case file name each member of an object once', () => {
	const read = (text: string) => readJson(text, 'the text')
	assert.deepEqual(read('{"a":{"a":["a",{"a":1}]},"b":"a"}'), { a: { a: ['a', { a: 1 }] }, b: 'a' })
	assert.deepEqual(read('{"a" : "}\\"{\\\\", "b":[":"]}'), { a: '}"{\\', b: [':'] })
	assert.deepEqual(read('{\n\t"a": [\n\t\t{"a": "1"},\n\t\t{"a": "2"}\n\t]\n}\n'), { a: [{ a: '1' }, { a: '2' }] })
	for (const line of ['{"a":1,"a":2}', '{"a":"x","\\u0061":2}', '{"x":[{"b":{},"b":0}]}', '{"s":"\\"","s" :0}', '{\n  "a": 1,\n  "a": 2\n}\n'])
		assert.throws(() => read(line), /^Error: the text repeats the member name "[abs]"$/, line)
	assert.throws(() => read('{"a":'), SyntaxError)
})

// JSON.parse keeps the last of two members of one name, so the first could hold anything: a number where the decoder
// would refuse one, or an outcome that no check sees.
test('a case file that repeats a member name is refused, as a probe response is', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const write = (x: string, expect = `{"both": {"result": {"x": ${x}}}}`) => writeFileSync(join(directory, 'probe-case.json'),
			`{\n\t"specVersion": "2.4",\n\t"id": "probe-case",\n\t"rules": ["6/step-3.1/for-number-without-fraction"],\n\t"input": "x: 1",\n\t"expect": ${expect}\n}\n`)
		write('{"$type": "int", "value": "1"}')
		assert.deepEqual(runModes(loadFile(directory, 'probe-case.json'), typescript), [])
		write('{"$type": "int", "value": 2.5, "value": "1"}')
		assert.throws(() => loadFile(directory, 'probe-case.json'), { message: 'probe-case.json: the case file repeats the member name "value"' })
		write('{"$type": "int", "value": "1"}', '{"both": {"error": {"code": "INVALID_NUMBER", "line": 1, "line": "1"}}, "both": {"result": {"x": {"$type": "int", "value": "1"}}}}')
		assert.throws(() => loadFile(directory, 'probe-case.json'), { message: 'probe-case.json: the case file repeats the member name "line"' })
		// A name may recur in another object, and a file names its case.
		write('[{"value": "1"}, {"value": "1"}]')
		assert.equal(loadFile(directory, 'probe-case.json').id, 'probe-case')
		writeFileSync(join(directory, 'other.json'), readFileSync(join(directory, 'probe-case.json')))
		assert.throws(() => loadFile(directory, 'other.json'), { message: 'other.json: filename must match id' })
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('the reference keeps a supplied integer kind inside a mapping whose members resemble markers', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'x: $(p.i)\ny: $(p)', strict: true, options: {
		partials: { p: { $type: 'mapping', value: { $type: 'label', i: anInt('1') } } },
	} }
	assert.deepEqual(runProbe(TYPESCRIPT_PROBE, [request]), [{ id: 'x', warnings: [], result: mapping(['x', int(1)],
		['y', mapping(['$type', s('label')], ['i', int(1)])]) }])
	// Members that resemble a marker are members, also when they hold text that is not well-formed.
	const call = (p: FixtureValue) => runProbe(TYPESCRIPT_PROBE, [{ id: 'x', entry: 'parse', text: 'x: $(p)', strict: true, options: { partials: { p } } }])
	assert.deepEqual(call({ $type: 'mapping', value: { $type: 'code-units', value: '0041' } }), [{ id: 'x', warnings: [],
		result: mapping(['x', mapping(['$type', s('code-units')], ['value', s('0041')])]) }])
	const [response] = call({ $type: 'mapping', value: { $type: 'label', x: '\ud800' } })
	assert.deepEqual('error' in response && fields(response.error), { code: 'INVALID_PARTIAL', partial: 'p', path: 'p.x' })
})

test('a failure after the public call fails the probe instead of passing as its outcome', () => {
	const cases = [
		fixture({ strict: { error: { code: 'INVALID_FLOW_SYNTAX', line: '1' } },
			nonStrict: { result: { x: '[' }, warnings: [{ code: 'INVALID_FLOW_SYNTAX', line: '1' }] } },
			{ id: 'unclosed', input: 'x: [', api: 'parseCore' }),
		fixture({ both: { result: { x: anInt('1') } } }, { id: 'one', input: 'x: 1', api: 'parseCore' }),
	]
	assert.deepEqual(runCorpus(cases, TYPESCRIPT_PROBE).failures, [])
	// The sabotaged parseCore returns an empty mapping. Reading the call again then throws the Lima error for "x: [",
	// and the result for "x: 1" disagrees with the tree; neither may count as the public call's outcome.
	const { calls, failures } = runCorpus(cases, altered('empty-parse-core'))
	assert.equal(calls, 6)
	assert.deepEqual(failures.map(failure => /^(\w+) \(.*\): exception: \S+: (Lima: unclosed|the public result disagrees)/.exec(failure)?.slice(1)),
		[['unclosed', 'Lima: unclosed'], ['unclosed', 'the public result disagrees'], ['unclosed', 'Lima: unclosed'],
			...Array(3).fill(['one', 'the public result disagrees'])])
})

test('a call error with a Lima field fails the probe', () => {
	const cases = [fixture({ both: { callError: true } }, { id: 'extra', input: '', options: { extra: aFloat('1.0') } })]
	assert.deepEqual(runCorpus(cases, TYPESCRIPT_PROBE).failures, [])
	const { failures } = runCorpus(cases, altered('coded-call-error'))
	assert.equal(failures.length, 3)
	assert.ok(failures.every(failure => /exception: Error: call error with the Lima field code/.test(failure)), failures.join('\n'))
})

test('a diagnostic field of the wrong native type fails the probe instead of being converted', () => {
	const diagnostic = { code: 'C', message: 'm at line 1', line: 1 }
	assert.deepEqual(tagDiagnostic(diagnostic), { code: s('C'), message: s('m at line 1'), line: int(1) })
	for (const wrong of [{ line: '1' }, { line: 1.5 }, { column: '2' }, { token: 1 }, { message: 7 }])
		assert.throws(() => tagDiagnostic({ ...diagnostic, ...wrong } as never), /^Error: diagnostic \w+ is not/, JSON.stringify(wrong))
})

test('a negative zero in the public result fails the probe before a conversion can hide it', () => {
	for (const kind of ['int', 'float'] as const)
		assert.throws(() => encode(-0, { id: 0, kind, value: -0, spelling: '-0' }, undefined, 'the result["i"]'),
			/negative zero in the public result at the result\["i"\]/)
	assert.deepEqual(encode(0, { id: 0, kind: 'int', value: 0, spelling: '0' }, undefined, 'x'), int(0))
})

test('the reference fails when its public result disagrees with the abstract tree', () => {
	const record = (members: object) => Object.assign(Object.create(null), members)
	assert.deepEqual(typedResult('a: {}\nb: [1, 1.0]', true, undefined, {}, record({ a: record({}), b: [1, 1] })),
		mapping(['a', empty], ['b', { type: 'sequence', value: [int(1), { type: 'float', value: 1 }] }]))
	const disagreeing: [string, unknown][] = [
		['a: {}', record({ a: [] })], ['a: []', record({ a: record({}) })],
		// Every mapping is prototype-free, the root included.
		['a: {}', record({ a: {} })], ['a: 1', { a: 1 }],
		['a: 1', record({ a: 2 })], ['a: 1', record({ a: '1' })], ['a: 1.5', record({ a: 1.25 })], ['a: x', record({ a: 'y' })],
		['a: x', record({ a: 'x', b: 'x' })], ['b: x', record({ a: 'x' })], ['a: true', record({ a: 1 })],
		['a: [1]', record({ a: [1, 2] })], ['a: ~', record({ a: undefined })],
		['a: 2024-03-01', record({ a: new Date(Date.UTC(2024, 2, 1, 0, 0, 1)) })], ['a: 2024-03-01', record({ a: Date.UTC(2024, 2, 1) })],
	]
	for (const [input, result] of disagreeing)
		assert.throws(() => typedResult(input, true, undefined, {}, result), /disagrees with the abstract/, input)
})

test('the differential documents are reproducible and exercise references and partials', () => {
	const documents = (seed: number) => [...differentialDocuments(seed, 300)]
	assert.deepEqual(documents(5), documents(5))
	assert.notDeepEqual(documents(6), documents(5))
	const text = documents(5).map(({ document }) => document).join('\n')
	for (const construct of ['${topic0}', '$(p', '$$', ': |', '  - a: ', '[$', '{a: $', ': >-', '^^caret', 'deck/0:', '${deck/0}'])
		assert.ok(text.includes(construct), construct)
	// A loose date-time and an implicit pair, from the grammar non-strict Lima shares with YAML.
	assert.match(text, /: [0-9-]{10} [0-9:]{8} [+-][0-9]{4}/)
	assert.match(text, /: \[[^\]\n]*\b(?:k|name|x-y)[0-9]: /)
	assert.equal(documents(5).length, 900)
	const [first] = documents(5)
	assert.deepEqual(requests(first, '5/0').map(({ id }) => id),
		['5/0 parse strict', '5/0 parseCore strict', '5/0 parse non-strict', '5/0 parseCore non-strict'])
})

test('the differential compares outcomes without messages and fails on every difference or exception', () => {
	const path = (a: Response, b: Response) => compareReplies(['probe'], { id: 'x', entry: 'parse', text: '', strict: true }, a, b)?.path
	const error = (line: number, message: string): Response => ({ id: 'x', error: { code: 'C', line, message }, warnings: [] })
	assert.equal(path(error(1, 'one'), error(1, 'two')), undefined)
	assert.deepEqual(path(error(1, 'one'), error(2, 'two')), ['error', 'line'])
	const result = (value: Tagged, warnings: { code: string; message: string }[] = []): Response => ({ id: 'x', result: value, warnings })
	const a = result(mapping(['b', int(1)], ['a', int(2)]))
	const b = result(mapping(['a', int(2)], ['b', int(1)]))
	assert.equal(path(a, b), undefined)
	assert.deepEqual(path(a, result(mapping(['a', { type: 'float', value: 2 }]))), ['result', 'a'])
	const warn = (code: string, message: string) => result(mapping(), [{ code, message }])
	assert.equal(path(warn('W', 'one'), warn('W', 'two')), undefined)
	assert.deepEqual(path(warn('W', 'one'), warn('X', 'one')), ['warnings', 0, 'code'])
	const kind = (a: Response, b: Response) => compareReplies(['probe'], { id: 'x', entry: 'parse' }, a, b)?.signature.kind
	assert.equal(kind(error(1, 'one'), error(2, 'two')), 'error/line')
	assert.equal(kind(warn('W', 'one'), warn('X', 'one')), 'warnings/code')
	const two = result(mapping(), [{ code: 'W', message: '' }, { code: 'X', message: '' }])
	assert.equal(kind(warn('W', ''), two), 'warnings/missing')
	assert.equal(kind(result(mapping()), two), 'warnings/missing')
	const sequence = (value: Tagged[]) => result(mapping(['items', { type: 'sequence', value }]))
	assert.equal(kind(sequence([int(1)]), sequence([])), 'result/int/missing')
	assert.equal(kind(sequence([]), sequence([int(1)])), 'result/missing/int')
	assert.deepEqual(path(sequence([]), sequence([int(1)])), ['result', 'items', 0])
	assert.equal(kind(sequence([{ type: 'string', value: '1' }]), sequence([int(1)])), 'result/string/int')
	assert.equal(compareProbes(TYPESCRIPT_PROBE, [3], 100).differences, 0)
	const tally = compareProbes(faulty(), [3], 100)
	assert.ok(tally.differences > 0 && tally.requests === 1200)
	assert.equal(compareProbes(faulty('exception'), [3], 10).differences, 120)
	// Messages stay out of the comparison altogether: a probe that says something else in each agrees.
	assert.equal(compareProbes(altered('other-messages'), [3], 100).differences, 0)
	// Each response is checked on its own, so the same malformed result on both sides cannot compare equal.
	assert.throws(() => compareProbes(faulty('malformed-instant'), [3], 10), /result for "3\/0 parse strict"\.m\.d: expected a whole-second/)
	assert.throws(() => compareProbes(faulty('year-zero'), [3], 10), /years 0001 to 9999/)
})
