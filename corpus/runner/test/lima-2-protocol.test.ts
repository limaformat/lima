import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { comparable, compareProbes, differentialDocuments, requests, TYPESCRIPT_PROBE } from '../src/lima-2/differential.ts'
import { caseCalls, checkResponse, runCorpus, runProbe, type Response } from '../src/lima-2/protocol.ts'
import { loadFixture, loadSuite } from '../src/lima-2/suite.ts'

const corpus = join(import.meta.dirname, '..', '..')
const faulty = (mode = '') => [process.execPath, join(import.meta.dirname, 'protocol-probe.ts'), mode]

const fixture = (expect: object, extra: object = {}) => loadFixture('.', {
	specVersion: '2.0', id: 'probe-case', input: 'a: 1', rules: ['2/step-1/check-the-call-contract'], expect, ...extra,
})

test('the TypeScript reference passes the whole corpus through the protocol, declining only byte strings', () => {
	const { cases } = loadSuite(corpus)
	const { calls, failures, hostOnly } = runCorpus(cases, TYPESCRIPT_PROBE)
	assert.deepEqual(failures, [])
	assert.ok(calls > cases.length * 2)
	assert.ok(hostOnly.length > 0 && hostOnly.every(call => call.includes(', bytes)')), hostOnly.join('\n'))
})

test('each mode is one request, and a raw-bytes case adds the same requests with bytes', () => {
	const c = fixture({ both: { result: { a: 1 } } }, { options: { strict: true } })
	assert.deepEqual(caseCalls(c).map(({ request }) => request.strict), [true, false, undefined])
	assert.deepEqual(caseCalls(c)[2].request, { id: 'probe-case', entry: 'parse', text: 'a: 1', options: { strict: true },
		hostOptions: undefined, inheritedMode: undefined, strict: undefined })
	const raw = { ...c, rawBytes: '613a20ff' }
	assert.deepEqual(caseCalls(raw).map(({ mode }) => mode),
		['strict', 'strict, bytes', 'non-strict', 'non-strict, bytes', 'as called', 'as called, bytes'])
	assert.equal(caseCalls(raw)[1].request.bytes, '613a20ff')
})

test('results compare by value with numeric kinds, instants by time and mappings without order', () => {
	const c = fixture({ both: { result: { a: 1, f: { $type: 'float', value: 1 }, t: { $type: 'instant', value: '0050-03-01T09:00:00Z' },
		m: { $type: 'mapping', value: { $type: 'x', z: [1] } } } } })
	const [call] = caseCalls(c)
	const respond = (result: object): string | undefined =>
		checkResponse(c, call, { id: c.id, result, warnings: [] } as Response)
	const good = { m: { $type: 'mapping', value: { z: [1], $type: 'x' } }, t: { $type: 'instant', value: '0050-03-01T09:00:00Z' },
		f: { $type: 'float', value: 1 }, a: { $type: 'int', value: 1 } }
	assert.equal(respond(good), undefined)
	assert.match(respond({ ...good, f: 1 })!, /returned/)
	assert.match(respond({ ...good, a: { $type: 'float', value: 1 } })!, /returned/)
	assert.match(respond({ ...good, t: { $type: 'instant', value: '0050-03-01T09:00:00.000Z' } })!, /malformed instant/)
	assert.match(respond({ ...good, m: { $type: 'x', z: [1] } })!, /malformed marker/)
	assert.match(respond({ ...good, m: { $type: 'x', value: 1 } })!, /unknown marker/)
	assert.match(respond({ ...good, a: 2 ** 53 })!, /safe range/)
})

test('diagnostics compare their fields and warnings their order, and messages describe their subject', () => {
	const warning = { code: 'DUPLICATE_KEY', line: 2, key: 'a' }
	const c = fixture({ strict: { error: { code: 'UNRECOGNIZED_LINE', line: 1 } },
		nonStrict: { result: {}, warnings: [warning, warning] } }, { input: 'a: 1\na: 2' })
	const [strict, nonStrict, asCalled] = caseCalls(c)
	const message = { message: 'duplicate key "a" at line 2' }
	const warnings = [{ ...warning, ...message }, { ...warning, ...message }]
	assert.equal(checkResponse(c, nonStrict, { id: c.id, result: {}, warnings }), undefined)
	assert.match(checkResponse(c, nonStrict, { id: c.id, result: {}, warnings: warnings.slice(1) })!, /^warnings/)
	assert.match(checkResponse(c, nonStrict, { id: c.id, result: {}, warnings: [{ ...warning, message: 'duplicate' }, warnings[1]] })!, /omits line 2/)
	assert.match(checkResponse(c, asCalled, { id: c.id, result: {}, warnings })!, /^warnings/)
	const error = { code: 'UNRECOGNIZED_LINE', line: 1, message: 'unrecognised line at line 1' }
	assert.equal(checkResponse(c, strict, { id: c.id, error, warnings: [] }), undefined)
	assert.match(checkResponse(c, strict, { id: c.id, error: { ...error, column: 1 }, warnings: [] })!, /^threw/)
	assert.match(checkResponse(c, strict, { id: c.id, callError: 'bad call', warnings: [] })!, /^call error/)
	assert.match(checkResponse(c, strict, { id: 'other', error, warnings: [] })!, /response for "other"/)
	assert.match(checkResponse(c, strict, { id: c.id, exception: 'boom' })!, /exception: boom/)
})

test('a probe may decline only a call whose representation is host-specific', () => {
	const ordinary = fixture({ both: { result: { a: 1 } } })
	const declined = (c: ReturnType<typeof fixture>) =>
		caseCalls(c).map(call => checkResponse(c, call, { id: c.id, hostOnly: 'reason' }))
	assert.ok(declined(ordinary).every(outcome => outcome === 'declined a call without a host-specific representation'))
	for (const extra of [{ jsOptions: 'partial-cycle' }, { inheritedMode: 'core' }, { input: '\ud800' }, { api: 'parseReferences' },
		{ options: { partials: null } }, { options: { partials: { p: { $type: 'host-number', value: 'nan' } } } }])
		assert.ok(declined(fixture({ both: { result: { a: 1 } } }, extra)).every(outcome => outcome === 'host-only'), JSON.stringify(extra))
	assert.ok(declined(fixture({ asCalled: { callError: true } }, { options: { Strict: false } })).every(outcome => outcome === 'host-only'))
})

test('a faulty probe fails the corpus, and a failing or short probe stops the run', () => {
	const { cases } = loadSuite(corpus)
	assert.ok(runCorpus(cases.slice(0, 20), faulty()).failures.length > 0)
	const request = [{ id: 'x', entry: 'parse' as const, text: '' }]
	assert.throws(() => runProbe(faulty('3'), request), /probe exited with 3/)
	assert.throws(() => runProbe(faulty('unterminated'), request), /end with a line break/)
	assert.throws(() => runProbe(faulty('silent'), request), /answered 0 of 1/)
})

test('the differential documents are reproducible and exercise references and partials', () => {
	const documents = (seed: number) => [...differentialDocuments(seed, 300)]
	assert.deepEqual(documents(5), documents(5))
	assert.notDeepEqual(documents(6), documents(5))
	const text = documents(5).map(({ document }) => document).join('\n')
	for (const construct of ['${topic0}', '$(p', '$$', ': |', '  - a: ', '[$', '{a: $'])
		assert.ok(text.includes(construct), construct)
	const [first] = documents(5)
	assert.deepEqual(requests(first, 0).map(({ entry, strict }) => `${entry} ${strict}`),
		['parse true', 'parseCore true', 'parse false', 'parseCore false'])
})

test('the differential compares outcomes without messages and reports every difference', () => {
	assert.deepEqual(comparable({ id: 'x', error: { code: 'C', line: 1, message: 'one' }, warnings: [{ code: 'W', message: 'two' }] }),
		{ error: { code: 'C', line: 1 }, warnings: [{ code: 'W' }] })
	assert.deepEqual(compareProbes(TYPESCRIPT_PROBE, [3], 100).differences, [])
	const tally = compareProbes(faulty(), [3], 100)
	assert.ok(tally.differences.length > 0 && tally.requests === 400)
})
