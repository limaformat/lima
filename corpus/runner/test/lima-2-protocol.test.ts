import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { comparable, compareProbes, differentialDocuments, requests, TYPESCRIPT_PROBE } from '../src/lima-2/differential.ts'
import {
	caseCalls, checkResponse, fields, probeCapabilities, readOutputLine, requirements, responseProblem, runCorpus, runProbe,
	tagDiagnostic, validResponse, wireRequest, type Request, type Response,
} from '../src/lima-2/protocol.ts'
import type { CorpusValue } from '../src/corpus-values.ts'
import { loadFixture, loadSuite, readCaseFile } from '../src/lima-2/suite.ts'
import caseSchema from '../../schema/lima-2.schema.json' with { type: 'json' }
import { encode, typedResult } from '../src/lima-2/typescript.ts'
import { hostValue, intTag, readTagged, tagMapping, WIRE_DEPTH, type Tagged } from '../src/lima-2/wire.ts'

const corpus = join(import.meta.dirname, '..', '..')
const faulty = (mode = '') => [process.execPath, join(import.meta.dirname, 'protocol-probe.ts'), mode]
const altered = (mode: string) => [process.execPath, join(import.meta.dirname, 'altered-probe.ts'), mode]

const fixture = (expect: object, extra: object = {}) => loadFixture('.', {
	specVersion: '2.1', id: 'probe-case', input: 'a: 1', rules: ['2/step-1/check-the-call-contract'], expect, ...extra,
})

const s = (value: string): Tagged => ({ type: 'string', value })
const units = (value: string): Tagged => ({ type: 'code-units', value })
const mapping = (...entries: [string | Tagged, Tagged][]): Tagged =>
	({ type: 'mapping', value: entries.map(([key, value]) => [typeof key === 'string' ? s(key) : key, value]) } as Tagged)
const empty = mapping()
const int = intTag
const nested = (levels: number): CorpusValue => Array.from({ length: levels }).reduce<CorpusValue>(v => ({ k: v }), 0)

test('the TypeScript reference passes the whole corpus through the protocol and cannot express only bytes', () => {
	const { cases } = loadSuite(corpus)
	const { calls, failures, inexpressible } = runCorpus(cases, TYPESCRIPT_PROBE)
	assert.deepEqual(failures, [])
	assert.ok(calls >= cases.length * 2)
	assert.deepEqual(inexpressible.map(({ feature }) => feature), ['bytes'])
})

test('each mode is a call, with the UTF-8 bytes of a well-formed document or a malformed byte fixture', () => {
	const c = fixture({ both: { result: { a: 1 } } }, { options: { strict: true } })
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
	assert.deepEqual(needs({ options: { strict: false, mode: 'references', partials: { p: [1, { $type: 'int', value: 2 }] } } }), [])
	// Core mode together with partials is a call error that a binding's types may rule out.
	assert.deepEqual(needs({ options: { mode: 'core', partials: {} } }), ['core-partials'])
	assert.deepEqual(needs({ options: { partials: { p: 1 }, mode: 'core' }, strict: false }), ['core-partials'])
	assert.deepEqual(needs({ options: { mode: 'core' } }), [])
	assert.deepEqual(needs({ options: { mode: 'core', partials: null } }), ['null:partials'])
	assert.deepEqual(needs({ options: { mode: 'core', partials: [] } }), ['mistyped:partials'])
	assert.deepEqual(needs({ text: '\ud800' }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { '\ud800': 1 } } }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { k: ['\udc00'] } } } } }), ['lone-surrogate'])
	// Members of a literal mapping are members, whatever their names.
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { $type: 'label', x: '\ud800' } } } } }),
		['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'host-number', value: 'nan' } } } }), ['host-number:nan'])
	assert.deepEqual(needs({ options: { '\ud800': 1 } }), ['lone-surrogate', 'unknown-option', 'unknown-option:\ud800'])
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
		strict: true, '\udc01': 0, partials: {
			'\udc00': 'b\ud83d', ok: { $type: 'mapping', value: { $type: 'k', 'k\ud800': [1] } }, n: { $type: 'int', value: 1 },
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

test('every request producer refuses a marker that is not of its kind before converting it', () => {
	const send = (p: unknown) => wireRequest({ id: 'x', entry: 'parse', text: '', options: { partials: { p: p as CorpusValue } } })
	for (const p of [{ $type: 'mapping', value: 42 }, { $type: 'mapping', value: [] }, { $type: 'int', value: '1' },
		{ $type: 'int', value: 1.5 }, { $type: 'float', value: '1' }, { $type: 'instant', value: 5 }, { $type: 'int', value: 1, x: 0 },
		{ $type: 'int' }])
		assert.throws(() => send(p), /malformed (mapping|int|float|instant) marker|an int marker holds 1\.5, which is no safe integer/, JSON.stringify(p))
	assert.deepEqual((send({ $type: 'int', value: 1 }) as { options: unknown }).options, mapping(['partials', mapping(['p', int(1)])]))
	// A $type member makes a marker. A mapping that has such a member of its own is written inside a mapping marker.
	assert.throws(() => send({ $type: 0 }), /malformed 0 marker/)
	assert.throws(() => send({ $type: null, value: 1 }), /malformed null marker/)
	assert.deepEqual((send({ $type: 'mapping', value: { $type: 0 } }) as { options: unknown }).options,
		mapping(['partials', mapping(['p', mapping(['$type', { type: 'float', value: 0 }])])]))
})

// JSON.parse rounds a number before any check sees it. A number keeps its spelling until the role of its value is
// known, and one check reads the value whether a case file or a direct request gives it.
test('a number of a case is checked by its role, however the case comes in', () => {
	const file = (members: string) => loadFixture('.', readCaseFile(
		`{"specVersion": "2.1", "id": "probe-case", "input": "x: 1", "rules": ["2/step-1/check-the-call-contract"], ${members}}`))
	const partial = (p: string) => file(`"options": {"partials": {"p": ${p}}}, "expect": {"both": {"result": {"x": 1}}}`)
	const result = (x: string) => file(`"expect": {"both": {"result": {"x": ${x}}}}`)
	// An int marker and an unmarked number of a result are integers, spelled as integers.
	for (const token of ['1.0000000000000001', '1.0', '1e3']) {
		assert.throws(() => partial(`{"$type": "int", "value": ${token}}`), new RegExp(`an int marker holds ${token.replace('.', '\\.')}, which is not spelled`))
		assert.throws(() => result(token), new RegExp(`a result holds ${token.replace('.', '\\.')}, which is not spelled as an integer`))
		assert.throws(() => result(`[{"k": ${token}}]`), /a result holds .* not spelled as an integer/)
		assert.equal(partial(token).options!.partials instanceof Object, true)
		assert.deepEqual(result(`{"$type": "float", "value": ${token}}`).expect, { both: { result: { x: { $type: 'float', value: Number(token) } } } })
	}
	assert.deepEqual(partial('{"$type": "int", "value": -12}').options, { partials: { p: { $type: 'int', value: -12 } } })
	// A value is spelled as a document spells an integer, so a sign before zero is the integer zero. Only a coordinate
	// or a count has one spelling.
	assert.deepEqual(wireRequest({ id: 'x', entry: 'parse', text: '', options: partial('{"$type": "int", "value": -0}').options }).options,
		mapping(['partials', mapping(['p', int(0)])]))
	assert.deepEqual(result('-0').expect, { both: { result: { x: -0 } } })
	assert.throws(() => result('9007199254740993'), /case\.expect\.both\.result\.x: above maximum/)
	assert.throws(() => tagMapping({ x: 2 ** 53 }, 'int'), /a result holds 9007199254740992, which is no safe integer/)
	// The members of a literal mapping are values of their own: $type is text and value any number of the role.
	const literal = '{"$type": "mapping", "value": {"$type": "int", "value": 2.5}}'
	const inMemory = fixture({ both: { result: { x: 1 } } }, { input: 'x: 1', options: { partials: { p: JSON.parse(literal) } } })
	assert.deepEqual(partial(literal).options, inMemory.options)
	assert.deepEqual(wireRequest({ id: 'x', entry: 'parse', text: '', options: partial(literal).options }).options,
		mapping(['partials', mapping(['p', mapping(['$type', s('int')], ['value', { type: 'float', value: 2.5 }])])]))
	assert.throws(() => result(literal), /case\.expect\.both\.result\.x\.value\.value: expected integer/)
	assert.throws(() => result(literal.replace('2.5', '2.0')), /a result holds 2\.0, which is not spelled as an integer/)
	// A direct request is held to the case schema: a $type member that is no marker name is refused.
	assert.throws(() => fixture({ both: { result: { x: { $type: 0 } } } }), /case\.expect/)
})

// A coordinate or a count is an integer token. JSON.parse rounds 1.0000000000000001 to 1 before the schema's integer
// check sees it, so the loader reads the token itself.
test('a fixture spells its coordinates and counts as canonical integer tokens', () => {
	const file = (members: string) => loadFixture('.', readCaseFile(
		`{"specVersion": "2.1", "id": "probe-case", "rules": ["2/step-1/check-the-call-contract"], ${members}}`))
	const junk = (strictLine: string, warningLine: string) => file(`"input": "junk", "expect": {"strict": {"error": `
		+ `{"code": "UNRECOGNIZED_LINE", "line": ${strictLine}}}, "nonStrict": {"result": {}, "warnings": [{"code": "UNRECOGNIZED_LINE", "line": ${warningLine}}]}}`)
	const token = (column: string) => file('"input": "a: ${x}", "expect": {"both": {"error": '
		+ `{"code": "INVALID_INTERPOLATION", "line": 1, "column": ${column}, "token": "\${x}"}}}`)
	const repeated = (count: string) => file(`"input": "", "options": {"partials": {"p": "x"}}, "repeatPartials": {"p": ${count}}, "expect": {"both": {"result": {}}}`)
	const generated = (depth: string) => file(`"generator": {"name": "nested-mappings", "parameters": {"depth": ${depth}, "key": "x"}}, "expect": {"both": {"result": {}}}`)
	assert.equal(junk('1', '1').id, 'probe-case')
	assert.equal(token('4').id, 'probe-case')
	assert.equal(repeated('2').options!.partials && Reflect.get(repeated('2').options!.partials as object, 'p'), 'xx')
	assert.match(generated('3').input!, /^x:/)
	for (const spelling of ['1.0000000000000001', '1.0', '1e0', '10e-1']) {
		const shown = spelling.replace('.', '\\.')
		assert.throws(() => junk(spelling, '1'), new RegExp(`case\\.expect\\.strict: line is spelled ${shown}, not as an integer`))
		assert.throws(() => junk('1', spelling), new RegExp(`case\\.expect\\.nonStrict: line is spelled ${shown}, not as an integer`))
	}
	assert.throws(() => token('4.0'), /case\.expect\.both: column is spelled 4\.0, not as an integer/)
	assert.throws(() => repeated('2.0'), /case\.repeatPartials\.p is spelled 2\.0, not as an integer/)
	assert.throws(() => generated('3.0'), /case\.generator\.parameters\.depth is spelled 3\.0, not as an integer/)
	// The same case built in memory has no tokens, and its numbers are what they are.
	assert.equal(fixture({ strict: { error: { code: 'UNRECOGNIZED_LINE', line: 1.0 } }, nonStrict: { result: {},
		warnings: [{ code: 'UNRECOGNIZED_LINE', line: 1 }] } }, { input: 'junk' }).id, 'probe-case')
})

// The loader checks the token of every integer field of the schema. A new one needs its check there, or in the tagging
// of result and call values (wire.ts).
test('the integer fields of the case schema are those whose tokens are checked', () => {
	const integers: string[] = []
	const visit = (node: unknown, path: string) => {
		if (node === null || typeof node !== 'object') return
		if (Reflect.get(node, 'type') === 'integer') integers.push(path)
		for (const [key, member] of Object.entries(node)) visit(member, `${path}/${key}`)
	}
	visit(caseSchema, '')
	assert.deepEqual(integers.map(path => path.replace(/\/oneOf\/[0-9]+/g, '')).filter((path, i, all) => all.indexOf(path) === i).sort(), [
		'/$defs/callValue/properties/value',
		'/$defs/diagnostic/properties/column',
		'/$defs/diagnostic/properties/line',
		'/$defs/generator/properties/parameters/additionalProperties',
		'/$defs/generator/properties/parameters/properties/depth',
		'/$defs/value',
		'/$defs/value/properties/value',
		'/$defs/warning/properties/column',
		'/$defs/warning/properties/line',
		'/properties/repeatPartials/additionalProperties',
	])
})

test('case options read back under the wire grammar when the case loads', () => {
	const load = (p: CorpusValue) => fixture({ both: { result: {} } }, { input: '', options: { partials: { p } } })
	assert.throws(() => load({ $type: 'int', value: 1e30 }), /case\.options/)
	assert.throws(() => load({ $type: 'instant', value: '2024-02-30T00:00:00Z' }), /options\.partials\.p: expected a whole-second/)
	assert.deepEqual(load({ $type: 'mapping', value: { $type: 'label', i: { $type: 'int', value: 1 } } }).options,
		{ partials: { p: { $type: 'mapping', value: { $type: 'label', i: { $type: 'int', value: 1 } } } } })
})

test('results compare by value: kinds of collections and numbers apart, mappings without order', () => {
	const c = fixture({ both: { result: { a: 1, f: { $type: 'float', value: 1 }, t: { $type: 'instant', value: '0050-03-01T09:00:00Z' },
		m: { $type: 'mapping', value: { $type: 'x', z: [1] } }, e: {}, s: [] } } })
	const [call] = caseCalls(c)
	const entries: Record<string, Tagged> = { s: { type: 'sequence', value: [] }, e: empty,
		m: mapping(['z', { type: 'sequence', value: [int(1)] }], ['$type', s('x')]),
		t: { type: 'instant', value: '0050-03-01T09:00:00Z' }, f: { type: 'float', value: 1 }, a: int(1) }
	const respond = (replace: Record<string, Tagged> = {}) => checkResponse(c, call, { id: call.request.id,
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
	const c = fixture({ strict: { error: { code: 'UNRECOGNIZED_LINE', line: 1 } },
		nonStrict: { result: {}, warnings: [warning, warning] } }, { input: 'a: 1\na: 2' })
	const [strict, , nonStrict, , asCalled] = caseCalls(c)
	const check = (call: typeof strict, response: object) => checkResponse(c, call, { id: call.request.id, ...response } as Response)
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
	const named: Request = { id: 'x', entry: 'parse', text: '', options: { partials: { '\ud800': 0 } } }
	const partial = { id: 'x', error: { code: 'INVALID_PARTIAL', partial: '\ud800', message: 'invalid partial "\\ud800"' }, warnings: [] }
	assert.equal(responseProblem(partial, named), undefined)
	assert.match(responseProblem(partial, { ...named, options: { partials: { ok: 0 } } })!, /not well-formed/)
})

test('a call error is compared by its kind alone', () => {
	const c = fixture({ asCalled: { callError: true } }, { api: 'parseCore', options: { mode: 'references' } })
	const [call] = caseCalls(c)
	const check = (response: object) => checkResponse(c, call, { id: call.request.id, ...response } as Response)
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
	const run = runCorpus([unknown({ on_warning: null }, 'snake'), unknown({ Strict: 0 }, 'capital')], faulty('declines-snake-case'))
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

test('probe output names each member of an object once', () => {
	assert.deepEqual(readOutputLine('{"a":{"a":["a",{"a":1}]},"b":"a"}'), { a: { a: ['a', { a: 1 }] }, b: 'a' })
	assert.deepEqual(readOutputLine('{"a" : "}\\"{\\\\", "b":[":"]}'), { a: '}"{\\', b: [':'] })
	for (const line of ['{"a":1,"a":2}', '{"a":"x","\\u0061":2}', '{"x":[{"b":{},"b":0}]}', '{"s":"\\"","s" :0}'])
		assert.throws(() => readOutputLine(line), /repeats the member name/, line)
	assert.throws(() => readOutputLine('{"a":'), SyntaxError)
})

test('the reference keeps a supplied integer kind inside a mapping whose members resemble markers', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'x: $(p.i)\ny: $(p)', strict: true, options: {
		partials: { p: { $type: 'mapping', value: { $type: 'label', i: { $type: 'int', value: 1 } } } },
	} }
	assert.deepEqual(runProbe(TYPESCRIPT_PROBE, [request]), [{ id: 'x', warnings: [], result: mapping(['x', int(1)],
		['y', mapping(['$type', s('label')], ['i', int(1)])]) }])
	// Members that resemble a marker are members, also when they hold text that is not well-formed.
	const call = (p: CorpusValue) => runProbe(TYPESCRIPT_PROBE, [{ id: 'x', entry: 'parse', text: 'x: $(p)', strict: true, options: { partials: { p } } }])
	assert.deepEqual(call({ $type: 'mapping', value: { $type: 'code-units', value: '0041' } }), [{ id: 'x', warnings: [],
		result: mapping(['x', mapping(['$type', s('code-units')], ['value', s('0041')])]) }])
	const [response] = call({ $type: 'mapping', value: { $type: 'label', x: '\ud800' } })
	assert.deepEqual('error' in response && fields(response.error), { code: 'INVALID_PARTIAL', partial: 'p', path: 'p.x' })
})

test('a failure after the public call fails the probe instead of passing as its outcome', () => {
	const cases = [
		fixture({ strict: { error: { code: 'INVALID_FLOW_SYNTAX', line: 1 } },
			nonStrict: { result: { x: '[' }, warnings: [{ code: 'INVALID_FLOW_SYNTAX', line: 1 }] } },
			{ id: 'unclosed', input: 'x: [', api: 'parseCore' }),
		fixture({ both: { result: { x: 1 } } }, { id: 'one', input: 'x: 1', api: 'parseCore' }),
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
	const cases = [fixture({ both: { callError: true } }, { id: 'extra', input: '', options: { extra: 1 } })]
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
	for (const construct of ['${topic0}', '$(p', '$$', ': |', '  - a: ', '[$', '{a: $', ': >-', '^^caret'])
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
	assert.deepEqual(comparable({ id: 'x', error: { code: 'C', line: 1, message: 'one' }, warnings: [{ code: 'W', message: 'two' }] }),
		{ error: { code: 'C', line: 1 }, warnings: [{ code: 'W' }] })
	assert.deepEqual(comparable({ id: 'x', result: mapping(['b', int(1)], ['a', int(2)]), warnings: [] }),
		comparable({ id: 'x', result: mapping(['a', int(2)], ['b', int(1)]), warnings: [] }))
	assert.notDeepEqual(comparable({ id: 'x', result: mapping(['a', int(2)]), warnings: [] }),
		comparable({ id: 'x', result: mapping(['a', { type: 'float', value: 2 }]), warnings: [] }))
	assert.deepEqual(compareProbes(TYPESCRIPT_PROBE, [3], 100).differences, [])
	const tally = compareProbes(faulty(), [3], 100)
	assert.ok(tally.differences.length > 0 && tally.requests === 1200)
	assert.equal(compareProbes(faulty('exception'), [3], 10).differences.length, 120)
	// Messages stay out of the comparison altogether: a probe that says something else in each agrees.
	assert.deepEqual(compareProbes(altered('other-messages'), [3], 100).differences, [])
	// Each response is checked on its own, so the same malformed result on both sides cannot compare equal.
	assert.throws(() => compareProbes(faulty('malformed-instant'), [3], 10), /result for "3\/0 parse strict"\.m\.d: expected a whole-second/)
	assert.throws(() => compareProbes(faulty('year-zero'), [3], 10), /years 0001 to 9999/)
})
