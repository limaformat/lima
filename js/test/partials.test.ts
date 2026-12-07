import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { parse } from '../src/index.ts'

test('a shorter partial-name prefix sorts first', () => {
	for (const partials of [{ aa: NaN, a: NaN }, { a: NaN, aa: NaN }])
		assert.throws(() => parse('', { partials }), { code: 'INVALID_PARTIAL', partial: 'a', path: 'a' })
})

test('pure copies of instants and mappings are independent at the binding boundary', () => {
	const instant = new Date('2000-01-01T00:00:00.900Z')
	const doc = parse<{ x: { time: Date }; y: { time: Date } }>('x: $(p)\ny: ${x}', { partials: { p: { time: instant } } })
	assert.notEqual(doc.x, doc.y)
	doc.y.time.setTime(0)
	assert.equal(doc.x.time.toISOString(), '2000-01-01T00:00:00.000Z')
	assert.equal(instant.getUTCMilliseconds(), 900)
})

test('instant validation uses the Date value across realms', () => {
	const p = runInNewContext('new Date(-1)')
	const value = parse<{ x: Date }>('x: $(p)', { partials: { p } })
	assert.equal(value.x.toISOString(), '1969-12-31T23:59:59.000Z')
	assert.throws(() => parse('', { partials: { p: Object.create(Date.prototype) } }),
		{ code: 'INVALID_PARTIAL', partial: 'p', path: 'p' })
})

test('options, partial sets, arrays and ordinary mappings work across realms', () => {
	const options = runInNewContext('({ partials: { p: [{ text: "ok" }] } })')
	const { x } = parse('x: $(p)', options)
	assert.deepEqual(x, [Object.assign(Object.create(null), { text: 'ok' })])
	assert.throws(() => parse('', runInNewContext('new (class Options {})()')), TypeError)
	assert.throws(() => parse('', { partials: { p: runInNewContext('new Map()') } }), { code: 'INVALID_PARTIAL' })
	const proto = Object.create(null)
	const data = Object.assign(Object.create(proto), { text: 'ok' })
	assert.equal(parse('x: $(p.text)', { partials: { p: data } }).x, 'ok')
})

test('a date keeps its instant value with a replaced prototype or custom tag', () => {
	const date = runInNewContext('Object.setPrototypeOf(new Date(-1), null)')
	const tag = { get() { throw new Error('tag getter invoked') } }
	Object.defineProperty(date, Symbol.toStringTag, tag)
	const p = Object.defineProperty({ date }, Symbol.toStringTag, tag)
	const { x } = parse<{ x: Date }>('x: $(p.date)', { partials: { p } })
	assert.equal(x.toISOString(), '1969-12-31T23:59:59.000Z')
	assert.throws(() => parse('', date), TypeError)
})
