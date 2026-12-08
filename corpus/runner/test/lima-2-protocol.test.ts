import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { comparable, compareProbes, differentialDocuments, requests, TYPESCRIPT_PROBE } from '../src/lima-2/differential.ts'
import {
	caseCalls, checkResponse, fields, probeCapabilities, requirements, runCorpus, runProbe, validResponse, wireRequest,
	type Request, type Response,
} from '../src/lima-2/protocol.ts'
import type { CorpusValue } from '../src/corpus-values.ts'
import { loadFixture, loadSuite } from '../src/lima-2/suite.ts'
import { typedResult } from '../src/lima-2/typescript.ts'
import { hostValue, readTagged, type Tagged } from '../src/lima-2/wire.ts'

const corpus = join(import.meta.dirname, '..', '..')
const faulty = (mode = '') => [process.execPath, join(import.meta.dirname, 'protocol-probe.ts'), mode]

const fixture = (expect: object, extra: object = {}) => loadFixture('.', {
	specVersion: '2.0', id: 'probe-case', input: 'a: 1', rules: ['2/step-1/check-the-call-contract'], expect, ...extra,
})

const s = (value: string): Tagged => ({ type: 'string', value })
const units = (value: string): Tagged => ({ type: 'code-units', value })
const mapping = (...entries: [string | Tagged, Tagged][]): Tagged =>
	({ type: 'mapping', value: entries.map(([key, value]) => [typeof key === 'string' ? s(key) : key, value]) } as Tagged)
const empty = mapping()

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
	assert.deepEqual(needs({ options: { strict: false, mode: 'core', partials: { p: [1, { $type: 'int', value: 2 }] } } }), [])
	assert.deepEqual(needs({ text: '\ud800' }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { '\ud800': 1 } } }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { k: ['\udc00'] } } } } }), ['lone-surrogate'])
	// Members of a literal mapping are members, whatever their names.
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { $type: 'label', x: '\ud800' } } } } }),
		['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'host-number', value: 'nan' } } } }), ['host-number:nan'])
	assert.deepEqual(needs({ options: { '\ud800': 1 } }), ['lone-surrogate', 'unknown-option'])
	assert.deepEqual(needs({ options: { mode: '\ud800' } }), ['invalid-mode', 'lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: null, strict: 'yes', onWarning: true, Strict: false } }),
		['mistyped:onWarning', 'mistyped:strict', 'null:partials', 'unknown-option'])
	// An explicit strictness and its callback replace the supplied ones.
	for (const strict of [true, false]) {
		assert.deepEqual(needs({ options: { partials: null, strict: 'yes', onWarning: true, Strict: false }, strict }),
			['null:partials', 'unknown-option'])
		assert.deepEqual(needs({ options: { strict: null, onWarning: '\ud800' }, strict }), [])
	}
	assert.deepEqual(needs({ entry: 'parseCore', options: { partials: null, mode: 'core' } }), ['unknown-option'])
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
		['n', { type: 'int', value: 1 }], ['d', { type: 'instant', value: '2024-02-29T00:00:00Z' }],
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
	const valid: Tagged[] = [{ type: 'null' }, { type: 'bool', value: false }, { type: 'int', value: -9007199254740991 },
		{ type: 'float', value: 0.5 }, s('é😀'), units('d800'), units('0041dc00'), { type: 'instant', value: '0001-01-01T00:00:00Z' },
		{ type: 'instant', value: '9999-12-31T23:59:59Z' }, { type: 'instant', value: '2024-02-29T23:59:59Z' },
		{ type: 'sequence', value: [{ type: 'null' }] }, mapping(['type', s('int')], ['value', { type: 'int', value: 1 }], [units('d800'), empty]),
		{ type: 'host-number', value: 'nan' }, { type: 'host-date', value: 'year-overflow' }]
	for (const value of valid) assert.deepEqual(readTagged(value, 'v', true), value)
	const invalid = [null, 1, 'x', [], {}, { type: 'null', value: null }, { type: 'int' }, { type: 'int', value: 1, extra: 0 },
		{ type: 'int', value: 2 ** 53 }, { type: 'int', value: '1' }, { type: 'int', value: 1.5 }, { type: 'float', value: '1' },
		{ type: 'string', value: '\ud800' }, { type: 'string', value: 1 }, units('0041'), units('D800'), units('d80'), units(''),
		{ type: 'instant', value: '2024-02-30T00:00:00Z' }, { type: 'instant', value: '0000-01-01T00:00:00Z' },
		{ type: 'instant', value: '2024-03-01T00:00:00.000Z' }, { type: 'instant', value: '2024-03-01T00:00:00+00:00' },
		{ type: 'instant', value: '+10000-01-01T00:00:00Z' }, { type: 'bool', value: 0 }, { type: 'sequence', value: {} },
		{ type: 'sequence', value: [1] }, { type: 'mapping', value: {} }, { type: 'mapping', value: [[s('a')]] },
		{ type: 'mapping', value: [[{ type: 'int', value: 1 }, empty]] }, { type: 'mapping', value: [['a', empty]] },
		mapping(['a', empty], ['a', empty]), mapping([units('d800'), empty], [units('d800'), empty]),
		{ type: 'host-number', value: 'zero' }, { type: 'label', value: 1 }, { $type: 'int', value: 1 }]
	for (const value of invalid) assert.throws(() => readTagged(value, 'v', true), /^Error: v/, JSON.stringify(value))
	assert.throws(() => readTagged({ type: 'host-number', value: 'nan' }, 'result'), /unexpected host number/)
	assert.throws(() => readTagged({ type: 'host-date', value: 'invalid' }, 'result'), /unexpected host date/)
})

test('results compare by value: kinds of collections and numbers apart, mappings without order', () => {
	const c = fixture({ both: { result: { a: 1, f: { $type: 'float', value: 1 }, t: { $type: 'instant', value: '0050-03-01T09:00:00Z' },
		m: { $type: 'mapping', value: { $type: 'x', z: [1] } }, e: {}, s: [] } } })
	const [call] = caseCalls(c)
	const entries: Record<string, Tagged> = { s: { type: 'sequence', value: [] }, e: empty,
		m: mapping(['z', { type: 'sequence', value: [{ type: 'int', value: 1 }] }], ['$type', s('x')]),
		t: { type: 'instant', value: '0050-03-01T09:00:00Z' }, f: { type: 'float', value: 1 }, a: { type: 'int', value: 1 } }
	const respond = (replace: Record<string, Tagged> = {}) => checkResponse(c, call, { id: call.request.id,
		result: mapping(...Object.entries({ ...entries, ...replace })), warnings: [] })
	assert.equal(respond(), undefined)
	assert.match(respond({ f: { type: 'int', value: 1 } })!, /returned/)
	assert.match(respond({ a: { type: 'float', value: 1 } })!, /returned/)
	assert.match(respond({ a: { type: 'int', value: -0 } })!, /returned/)
	assert.match(respond({ e: { type: 'sequence', value: [] } })!, /returned/)
	assert.match(respond({ s: empty })!, /returned/)
	assert.match(respond({ t: { type: 'instant', value: '0050-03-01T09:00:01Z' } })!, /returned/)
	assert.match(respond({ m: mapping(['z', { type: 'sequence', value: [{ type: 'int', value: 1 }] }]) })!, /returned/)
})

test('diagnostics compare their fields and warnings their order, and messages describe their subject', () => {
	const warning = { code: 'DUPLICATE_KEY', line: 2, key: 'a' }
	const c = fixture({ strict: { error: { code: 'UNRECOGNIZED_LINE', line: 1 } },
		nonStrict: { result: {}, warnings: [warning, warning] } }, { input: 'a: 1\na: 2' })
	const [strict, , nonStrict, , asCalled] = caseCalls(c)
	const check = (call: typeof strict, response: object) => checkResponse(c, call, { id: call.request.id, ...response } as Response)
	const message = { message: 'duplicate key "a" at line 2' }
	const warnings = [{ ...warning, ...message }, { ...warning, ...message }]
	assert.equal(check(nonStrict, { result: empty, warnings }), undefined)
	assert.match(check(nonStrict, { result: empty, warnings: warnings.slice(1) })!, /^warnings/)
	assert.match(check(nonStrict, { result: empty, warnings: [{ ...warning, message: 'duplicate' }, warnings[1]] })!, /omits line 2/)
	assert.match(check(asCalled, { result: empty, warnings })!, /^warnings/)
	const error = { code: 'UNRECOGNIZED_LINE', line: 1, message: 'unrecognised line at line 1' }
	assert.equal(check(strict, { error, warnings: [] }), undefined)
	assert.match(check(strict, { error: { ...error, column: 1 }, warnings: [] })!, /^threw/)
	assert.match(check(strict, { callError: 'bad call', warnings: [] })!, /^call error/)
	assert.match(check(strict, { exception: 'boom' })!, /exception: boom/)
})

test('a call error describes itself and names an unknown option', () => {
	const c = fixture({ asCalled: { callError: true } }, { api: 'parseCore', options: { mode: 'references' } })
	const [call] = caseCalls(c)
	const check = (callError: string, request: Partial<Request> = {}) =>
		checkResponse(c, { ...call, request: { ...call.request, ...request } }, { id: call.request.id, callError, warnings: [] })
	assert.equal(check('Lima: unknown option mode'), undefined)
	assert.match(check('')!, /no descriptive message/)
	assert.match(check(' ')!, /no descriptive message/)
	assert.match(check('Lima: unknown option')!, /omits the unknown option "mode"/)
	// The input type is checked first.
	assert.equal(check('Lima: input must be a string', { text: null }), undefined)
	assert.equal(check('got an unexpected keyword argument \'\ud800\'', { options: { '\ud800': 0 } }), undefined)
	assert.equal(check('Lima: strict must be boolean', { options: { strict: 'yes' } }), undefined)
	// An explicit strictness replaces a supplied one, which then cannot be the unknown option.
	assert.match(check('Lima: unknown option', { entry: 'parse', options: { Strict: 0 }, strict: true })!, /"Strict"/)
})

test('a response must carry its request id and exactly one well-formed variant', () => {
	const request: Request = { id: 'x', entry: 'parse', text: '' }
	const diagnostic = { code: 'C', message: 'm at line 1', line: 1 }
	for (const response of [{ id: 'x', result: mapping(['a', units('d800')]), warnings: [] }, { id: 'x', error: diagnostic, warnings: [diagnostic] },
		{ id: 'x', callError: 'm', warnings: [] }, { id: 'x', exception: 'e' }])
		assert.deepEqual(validResponse(response, request), response)
	assert.throws(() => validResponse({ id: 'y', result: empty, warnings: [] }, request), /response "y" for request "x"/)
	for (const response of [{ id: 'x', result: empty, error: diagnostic, warnings: [] }, { id: 'x', result: empty },
		{ id: 'x', result: empty, warnings: [], extra: 1 }, { id: 'x', exception: 'e', warnings: [] }, { id: 'x', exception: 1 },
		{ id: 'x', error: { ...diagnostic, column: null }, warnings: [] }, { id: 'x', error: { ...diagnostic, line: 0 }, warnings: [] },
		{ id: 'x', error: { message: 'm' }, warnings: [] }, { id: 'x', error: { ...diagnostic, code: '' }, warnings: [] },
		{ id: 'x', error: { ...diagnostic, path: 1 }, warnings: [] }, { id: 'x', error: { ...diagnostic, extra: 1 }, warnings: [] },
		{ id: 'x', callError: 1, warnings: [] }, { id: 'x', result: empty, warnings: [{ code: 'C' }] }, 'x'])
		assert.throws(() => validResponse(response, request), /malformed response|not an object/, JSON.stringify(response))
	// A result is a tagged mapping, valid at every level.
	for (const [result, problem] of [[{}, /expected a tagged value/], [{ type: 'sequence', value: [] }, /not a mapping/],
		[(mapping(['a', s('x')]) as { value: unknown }).value, /expected a tagged value/], [{ a: s('x') }, /expected a tagged value/],
		[mapping(['m', mapping(['d', { type: 'instant', value: '2024-02-30T00:00:00Z' }])]), /result for "x"\.m\.d: expected a whole-second/],
		[mapping(['d', { type: 'instant', value: '0000-01-01T00:00:00Z' }]), /years 0001 to 9999/],
		[mapping(['n', { type: 'host-number', value: 'nan' }]), /unexpected host number/]] as const)
		assert.throws(() => validResponse({ id: 'x', result, warnings: [] }, request), problem, JSON.stringify(result))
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
})

test('the reference keeps a supplied integer kind inside a mapping whose members resemble markers', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'x: $(p.i)\ny: $(p)', strict: true, options: {
		partials: { p: { $type: 'mapping', value: { $type: 'label', i: { $type: 'int', value: 1 } } } },
	} }
	assert.deepEqual(runProbe(TYPESCRIPT_PROBE, [request]), [{ id: 'x', warnings: [], result: mapping(['x', { type: 'int', value: 1 }],
		['y', mapping(['$type', s('label')], ['i', { type: 'int', value: 1 }])]) }])
	// Members that resemble a marker are members, also when they hold text that is not well-formed.
	const call = (p: CorpusValue) => runProbe(TYPESCRIPT_PROBE, [{ id: 'x', entry: 'parse', text: 'x: $(p)', strict: true, options: { partials: { p } } }])
	assert.deepEqual(call({ $type: 'mapping', value: { $type: 'code-units', value: '0041' } }), [{ id: 'x', warnings: [],
		result: mapping(['x', mapping(['$type', s('code-units')], ['value', s('0041')])]) }])
	const [response] = call({ $type: 'mapping', value: { $type: 'label', x: '\ud800' } })
	assert.deepEqual('error' in response && fields(response.error), { code: 'INVALID_PARTIAL', partial: 'p', path: 'p.x' })
})

test('a failure after the public call fails the probe instead of passing as its outcome', () => {
	const cases = [
		fixture({ strict: { error: { code: 'INVALID_FLOW_SYNTAX', line: 1 } }, nonStrict: { result: { x: '[' } } },
			{ id: 'unclosed', input: 'x: [', api: 'parseCore' }),
		fixture({ both: { result: { x: 1 } } }, { id: 'one', input: 'x: 1', api: 'parseCore' }),
	]
	assert.deepEqual(runCorpus(cases, TYPESCRIPT_PROBE).failures, [])
	// The sabotaged parseCore returns an empty mapping. Reading the call again then throws the Lima error for "x: [",
	// and the result for "x: 1" disagrees with the tree; neither may count as the public call's outcome.
	const { calls, failures } = runCorpus(cases, [process.execPath, join(import.meta.dirname, 'sabotaged-probe.ts')])
	assert.equal(calls, 6)
	assert.deepEqual(failures.map(failure => /^(\w+) \(.*\): exception: \S+: (Lima: unclosed|the public result disagrees)/.exec(failure)?.slice(1)),
		[['unclosed', 'Lima: unclosed'], ['unclosed', 'the public result disagrees'], ['unclosed', 'Lima: unclosed'],
			...Array(3).fill(['one', 'the public result disagrees'])])
})

test('the reference fails when its public result disagrees with the abstract tree', () => {
	const record = (members: object) => Object.assign(Object.create(null), members)
	assert.deepEqual(typedResult('a: {}\nb: [1, 1.0]', true, undefined, {}, record({ a: record({}), b: [1, 1] })),
		mapping(['a', empty], ['b', { type: 'sequence', value: [{ type: 'int', value: 1 }, { type: 'float', value: 1 }] }]))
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
	for (const construct of ['${topic0}', '$(p', '$$', ': |', '  - a: ', '[$', '{a: $'])
		assert.ok(text.includes(construct), construct)
	const [first] = documents(5)
	assert.deepEqual(requests(first, '5/0').map(({ id }) => id),
		['5/0 parse strict', '5/0 parseCore strict', '5/0 parse non-strict', '5/0 parseCore non-strict'])
})

test('the differential compares outcomes without messages and fails on every difference or exception', () => {
	assert.deepEqual(comparable({ id: 'x', error: { code: 'C', line: 1, message: 'one' }, warnings: [{ code: 'W', message: 'two' }] }),
		{ error: { code: 'C', line: 1 }, warnings: [{ code: 'W' }] })
	const int = (value: number): Tagged => ({ type: 'int', value })
	assert.deepEqual(comparable({ id: 'x', result: mapping(['b', int(1)], ['a', int(2)]), warnings: [] }),
		comparable({ id: 'x', result: mapping(['a', int(2)], ['b', int(1)]), warnings: [] }))
	assert.notDeepEqual(comparable({ id: 'x', result: mapping(['a', int(2)]), warnings: [] }),
		comparable({ id: 'x', result: mapping(['a', { type: 'float', value: 2 }]), warnings: [] }))
	assert.deepEqual(compareProbes(TYPESCRIPT_PROBE, [3], 100).differences, [])
	const tally = compareProbes(faulty(), [3], 100)
	assert.ok(tally.differences.length > 0 && tally.requests === 400)
	assert.equal(compareProbes(faulty('exception'), [3], 10).differences.length, 40)
	// Each response is checked on its own, so the same malformed result on both sides cannot compare equal.
	assert.throws(() => compareProbes(faulty('malformed-instant'), [3], 10), /result for "3\/0 parse strict"\.m\.d: expected a whole-second/)
	assert.throws(() => compareProbes(faulty('year-zero'), [3], 10), /years 0001 to 9999/)
})
