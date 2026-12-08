import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { comparable, compareProbes, differentialDocuments, requests, TYPESCRIPT_PROBE } from '../src/lima-2/differential.ts'
import {
	caseCalls, checkResponse, fromWire, probeCapabilities, requirements, runCorpus, runProbe, validResponse, wireRequest,
	type Request, type Response,
} from '../src/lima-2/protocol.ts'
import { loadFixture, loadSuite } from '../src/lima-2/suite.ts'

const corpus = join(import.meta.dirname, '..', '..')
const faulty = (mode = '') => [process.execPath, join(import.meta.dirname, 'protocol-probe.ts'), mode]

const fixture = (expect: object, extra: object = {}) => loadFixture('.', {
	specVersion: '2.0', id: 'probe-case', input: 'a: 1', rules: ['2/step-1/check-the-call-contract'], expect, ...extra,
})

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

test('a call needs the features its host has to express, in partials as well as the document', () => {
	const needs = (request: Partial<Request>) => requirements({ id: 'x', entry: 'parse', text: 'a: 1', ...request }).sort()
	assert.deepEqual(needs({}), [])
	assert.deepEqual(needs({ options: { strict: false, mode: 'core', partials: { p: [1, { $type: 'int', value: 2 }] } } }), [])
	assert.deepEqual(needs({ text: '\ud800' }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { '\ud800': 1 } } }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'mapping', value: { k: ['\udc00'] } } } } }), ['lone-surrogate'])
	assert.deepEqual(needs({ options: { partials: { p: { $type: 'host-number', value: 'nan' } } } }), ['host-number:nan'])
	assert.deepEqual(needs({ options: { partials: null, strict: 'yes', onWarning: true, Strict: false } }),
		['mistyped:onWarning', 'mistyped:strict', 'null:partials', 'unknown-option'])
	assert.deepEqual(needs({ entry: 'parseCore', options: { partials: null, mode: 'core' } }), ['unknown-option'])
	assert.deepEqual(needs({ options: { mode: 'invalid', partials: [] } }), ['invalid-mode', 'mistyped:partials'])
	assert.deepEqual(needs({ text: null, bytes: undefined, hostOptions: 'null', inheritedMode: 'core', entry: 'parseReferences' }),
		['host:null', 'inherited-option', 'null-text', 'parseReferences'])
	assert.deepEqual(needs({ text: undefined, bytes: '61' }), ['bytes'])
})

test('ill-formed strings travel as code units that any JSON decoder reads intact', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'a\ud800', options: {
		partials: { '\udc00': 'b\ud83d', ok: { $type: 'mapping', value: { $type: 'k', 'k\ud800': [1] } }, n: { $type: 'int', value: 1 } },
	} }
	const wire = JSON.stringify(wireRequest(request))
	assert.ok(wire.isWellFormed() && !/\\ud[89a-f]/i.test(wire), wire)
	const decoded = JSON.parse(wire)
	assert.equal(fromWire(decoded.text), 'a\ud800')
	assert.deepEqual(fromWire(decoded.options), { partials: { $type: 'mapping', value: {
		'\udc00': 'b\ud83d', ok: { $type: 'mapping', value: { $type: 'k', 'k\ud800': [1] } }, n: { $type: 'int', value: 1 },
	} } })
	assert.deepEqual(JSON.parse(JSON.stringify(wireRequest({ id: 'y', entry: 'parse', text: 'é😀', options: { partials: { p: 'q' } } }))),
		{ id: 'y', entry: 'parse', text: 'é😀', options: { partials: { p: 'q' } } })
})

test('results compare by value: kinds of collections and numbers apart, instants by their exact spelling', () => {
	const c = fixture({ both: { result: { a: 1, f: { $type: 'float', value: 1 }, t: { $type: 'instant', value: '0050-03-01T09:00:00Z' },
		m: { $type: 'mapping', value: { $type: 'x', z: [1] } }, e: {}, s: [] } } })
	const [call] = caseCalls(c)
	const respond = (result: unknown): string | undefined =>
		checkResponse(c, call, { id: call.request.id, result, warnings: [] } as Response)
	const good = { s: [], e: {}, m: { $type: 'mapping', value: { z: [1], $type: 'x' } },
		t: { $type: 'instant', value: '0050-03-01T09:00:00Z' }, f: { $type: 'float', value: 1 }, a: { $type: 'int', value: 1 } }
	assert.equal(respond(good), undefined)
	assert.match(respond({ ...good, f: 1 })!, /returned/)
	assert.match(respond({ ...good, a: { $type: 'float', value: 1 } })!, /returned/)
	assert.match(respond({ ...good, e: [] })!, /returned/)
	assert.match(respond({ ...good, s: {} })!, /returned/)
	assert.match(respond([['a', 1]])!, /expected a mapping/)
	assert.match(respond({ ...good, m: { $type: 'mapping', value: [] } })!, /expected a mapping/)
	assert.match(respond({ ...good, t: { $type: 'instant', value: '0050-03-01T09:00:00.000Z' } })!, /malformed instant/)
	assert.match(respond({ ...good, t: { $type: 'instant', value: '2024-02-30T00:00:00Z' } })!, /malformed instant/)
	assert.match(respond({ ...good, m: { $type: 'x', z: [1] } })!, /malformed marker/)
	assert.match(respond({ ...good, m: { $type: 'x', value: 1 } })!, /unknown marker/)
	assert.match(respond({ ...good, a: 2 ** 53 })!, /safe range/)
})

test('diagnostics compare their fields and warnings their order, and messages describe their subject', () => {
	const warning = { code: 'DUPLICATE_KEY', line: 2, key: 'a' }
	const c = fixture({ strict: { error: { code: 'UNRECOGNIZED_LINE', line: 1 } },
		nonStrict: { result: {}, warnings: [warning, warning] } }, { input: 'a: 1\na: 2' })
	const [strict, , nonStrict, , asCalled] = caseCalls(c)
	const check = (call: typeof strict, response: object) => checkResponse(c, call, { id: call.request.id, ...response } as Response)
	const message = { message: 'duplicate key "a" at line 2' }
	const warnings = [{ ...warning, ...message }, { ...warning, ...message }]
	assert.equal(check(nonStrict, { result: {}, warnings }), undefined)
	assert.match(check(nonStrict, { result: {}, warnings: warnings.slice(1) })!, /^warnings/)
	assert.match(check(nonStrict, { result: {}, warnings: [{ ...warning, message: 'duplicate' }, warnings[1]] })!, /omits line 2/)
	assert.match(check(asCalled, { result: {}, warnings })!, /^warnings/)
	const error = { code: 'UNRECOGNIZED_LINE', line: 1, message: 'unrecognised line at line 1' }
	assert.equal(check(strict, { error, warnings: [] }), undefined)
	assert.match(check(strict, { error: { ...error, column: 1 }, warnings: [] })!, /^threw/)
	assert.match(check(strict, { callError: 'bad call', warnings: [] })!, /^call error/)
	assert.match(check(strict, { exception: 'boom' })!, /exception: boom/)
})

test('a response must carry its request id and exactly one well-formed variant', () => {
	const request: Request = { id: 'x', entry: 'parse', text: '' }
	const diagnostic = { code: 'C', message: 'm at line 1', line: 1 }
	for (const response of [{ id: 'x', result: {}, warnings: [] }, { id: 'x', error: diagnostic, warnings: [diagnostic] },
		{ id: 'x', callError: 'm', warnings: [] }, { id: 'x', exception: 'e' }])
		assert.deepEqual(validResponse(response, request), response)
	assert.throws(() => validResponse({ id: 'y', result: {}, warnings: [] }, request), /response "y" for request "x"/)
	for (const response of [{ id: 'x', result: {}, error: diagnostic, warnings: [] }, { id: 'x', result: {} },
		{ id: 'x', result: [], warnings: [] }, { id: 'x', result: {}, warnings: [], extra: 1 }, { id: 'x', exception: 'e', warnings: [] },
		{ id: 'x', error: { ...diagnostic, column: null }, warnings: [] }, { id: 'x', error: { message: 'm' }, warnings: [] },
		{ id: 'x', callError: 1, warnings: [] }, { id: 'x', result: {}, warnings: [{ code: 'C' }] }, 'x'])
		assert.throws(() => validResponse(response, request), /malformed response|not an object/, JSON.stringify(response))
})

test('a faulty or malformed probe fails the run, and undeclared features stop it', () => {
	const cases = loadSuite(corpus).cases.filter(c => caseCalls(c).every(({ request }) => requirements(request).every(n => n === 'bytes')))
	const run = runCorpus(cases.slice(0, 20), faulty())
	assert.ok(run.failures.length > 0)
	assert.deepEqual(run.inexpressible.map(({ feature, reason }) => [feature, reason]), [['bytes', 'this probe reads no bytes']])
	assert.ok(runCorpus(cases.slice(0, 5), faulty('exception')).failures.every(failure => /exception: raised/.test(failure)))
	assert.throws(() => runCorpus(cases.slice(0, 1), faulty('undeclared')), /declares nothing about bytes/)
	const request = [{ id: 'x', entry: 'parse' as const, text: '' }]
	assert.throws(() => runProbe(faulty('3'), request), /probe exited with 3/)
	assert.throws(() => runProbe(faulty('unterminated'), request), /end with a line break/)
	assert.throws(() => runProbe(faulty('silent'), request), /answered 0 of 1/)
	assert.throws(() => runProbe(faulty('invalid-utf8'), request), TypeError)
	assert.throws(() => runProbe(faulty('wrong-id'), request), /response "other" for request "x"/)
	assert.throws(() => probeCapabilities([process.execPath, '-e', 'process.stdout.write(\'{"id":"capabilities","capabilities":{"bytes":""}}\\n\')']),
		/malformed capabilities/)
})

test('the reference keeps a supplied integer kind inside a wrapped mapping', () => {
	const request: Request = { id: 'x', entry: 'parse', text: 'x: $(p.i)', strict: true, options: {
		partials: { p: { $type: 'mapping', value: { $type: 'label', i: { $type: 'int', value: 1 } } } },
	} }
	assert.deepEqual(runProbe(TYPESCRIPT_PROBE, [request]), [{ id: 'x', result: { x: 1 }, warnings: [] }])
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
	assert.deepEqual(comparable({ id: 'x', result: { b: 1, a: { $type: 'int', value: 2 } }, warnings: [] }),
		comparable({ id: 'x', result: { a: 2, b: { $type: 'int', value: 1 } }, warnings: [] }))
	assert.deepEqual(compareProbes(TYPESCRIPT_PROBE, [3], 100).differences, [])
	const tally = compareProbes(faulty(), [3], 100)
	assert.ok(tally.differences.length > 0 && tally.requests === 400)
	assert.equal(compareProbes(faulty('exception'), [3], 10).differences.length, 40)
})
