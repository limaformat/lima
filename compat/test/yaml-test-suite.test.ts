import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { NOT_RESOLVED, timestampTag } from 'js-yaml'
import { LimaError, parseCore, type LimaDiagnosticCode } from '../../js/src/index.ts'
import { comparisonValue } from '../src/reference-yaml.ts'

const suite = join(import.meta.dirname, '..', 'yaml-test-suite')
const refusal = Symbol('suite expects refusal')
const nonStringKeys = Symbol('YAML mapping has a null or collection key and requires a diagnostic')

function isMapping(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
}

function suiteCase(input: string) {
	const id = dirname(input).split(sep).join('/')
	const directory = join(suite, id)
	const source = readFileSync(join(suite, input), 'utf8')
	const json = join(directory, 'in.json')
	// An error marker decides even when in.json exists. DK95/06 has JSON from the preceding subcase.
	let yaml: unknown = nonStringKeys
	if (existsSync(join(directory, 'error'))) yaml = refusal
	else if (existsSync(json)) {
		yaml = JSON.parse(readFileSync(json, 'utf8'))
		assert.ok(isMapping(yaml), `${id}/in.json: expected a mapping`)
	}
	return { id, source, yaml }
}

function readCore(source: string, strict: boolean) {
	const warnings: LimaDiagnosticCode[] = []
	try {
		const value = parseCore(source, { strict, onWarning: ({ code }) => warnings.push(code) })
		return { value: comparisonValue(value), warnings }
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		return { error: error.code, warnings }
	}
}

// JSON loses YAML quoting. A quoted suite date read as an instant would compare equal here.
// None of the 161 cases has such a date. Apply the §11 timestamp type only opposite a Lima instant.
function suiteValue(yaml: unknown, lima: unknown): unknown {
	if (lima instanceof Date && typeof yaml === 'string') {
		const instant = timestampTag.resolve(yaml, false, timestampTag.tagName)
		return instant === NOT_RESOLVED ? yaml : instant
	}
	if (Array.isArray(yaml) && Array.isArray(lima)) return yaml.map((item, index) => suiteValue(item, lima[index]))
	if (isMapping(yaml) && isMapping(lima))
		return Object.fromEntries(Object.entries(yaml).map(([key, member]) => [key, suiteValue(member, lima[key])]))
	return yaml
}

function outcome(yaml: unknown, lima: ReturnType<typeof readCore>) {
	if (lima.error) return 'diagnosed'
	if (isDeepStrictEqual(lima.value, yaml)) return 'same value'
	if (lima.warnings.length) return 'diagnosed'
	return yaml === refusal ? 'silently accepted invalid YAML' : 'different without a diagnostic'
}

// §11, plain mapping values read as text without a diagnostic (lima-spec.md:964).
// The inputs named for 5U3A, S4GJ and X4QW isolate the value line of each suite document.
const knownDifferences = [
	{ id: 'ZCZ6', value: { a: 'b: c: d' } },
	{ id: '5U3A dash and space', source: 'key: - a\n', value: { key: '- a' } },
	{ id: 'S4GJ text after folded header', source: 'folded: > first line\n', value: { folded: '> first line' } },
	{ id: 'X4QW hash against folded header', source: 'block: ># comment\n', value: { block: '># comment' } },
	{ id: 'leading colon and space', source: 'key: : a\n', value: { key: ': a' } },
	{ id: 'leading comma', source: 'key: , a\n', value: { key: ', a' } },
	{ id: 'leading closing bracket', source: 'key: ] a\n', value: { key: '] a' } },
	{ id: 'leading closing brace', source: 'key: } a\n', value: { key: '} a' } },
	{ id: 'leading percent sign', source: 'key: % a\n', value: { key: '% a' } },
	{ id: 'text after literal header', source: 'key: | text\n', value: { key: '| text' } },
	{ id: 'hash against literal header', source: 'key: |# c\n', value: { key: '|# c' } },
]

function checkComparison(id: string, yaml: unknown, lima: ReturnType<typeof readCore>) {
	const expected = suiteValue(yaml, lima.value)
	const result = outcome(expected, lima)
	const known = knownDifferences.find(entry => entry.id === id)
	if (known) {
		assert.equal(result, 'silently accepted invalid YAML', id)
		assert.deepStrictEqual(lima.value, known.value, id)
	} else if (result === 'silently accepted invalid YAML' || result === 'different without a diagnostic')
		assert.deepStrictEqual(lima.value, expected, `${id}: ${result}`)
	return result
}

const cases = globSync('**/in.yaml', { cwd: suite }).sort().map(suiteCase)
test('every selected case has one document with a block mapping at its root and excludes malformed flow map T833', () => {
	for (const { id } of cases) {
		const events = readFileSync(join(suite, id, 'test.event'), 'utf8').split(/\r?\n/).map(line => line.split(' '))
		const documents = events.filter(([event]) => event === '+DOC')
		assert.equal(documents.length, 1, id)
		const root = events[events.indexOf(documents[0]) + 1]
		assert.equal(root?.[0], '+MAP', id)
		assert.ok(!root.includes('{}'), id)
		assert.notEqual(id, 'T833')
	}
})

test('the pinned mappings supply 102 JSON values, 45 refusals and 14 valid YAML cases requiring a Lima diagnostic', () => {
	assert.equal(cases.length, 161)
	assert.equal(cases.filter(c => c.yaml === refusal).length, 45)
	assert.deepStrictEqual(cases.filter(c => c.yaml === nonStringKeys).map(c => c.id).sort(), [
		'2JQS', '6BFJ', '6M2F', '6PBE', 'KK5P', 'LX3P', 'M2N8/01', 'M5DY', 'NHX8', 'Q9WF', 'RZP5', 'S3PD', 'SM9W/01', 'XW4D',
	])
})

for (const strict of [true, false]) {
	const mode = strict ? 'strict' : 'non-strict'
	test(`${mode} Core matches the YAML test suite or diagnoses each undocumented difference`, () => {
		const counts = {
			'same value': 0, diagnosed: 0, 'different without a diagnostic': 0,
			'silently accepted invalid YAML': 0,
		}
		for (const { id, source, yaml } of cases)
			counts[checkComparison(id, yaml, readCore(source, strict))]++
		assert.deepStrictEqual(counts, {
			'same value': strict ? 25 : 43, diagnosed: strict ? 135 : 117,
			'different without a diagnostic': 0, 'silently accepted invalid YAML': 1,
		})
	})
}

test('a silent Lima reading fails the null-or-collection-key verdict', () => {
	const reading = readCore('key: value', false)
	assert.throws(() => checkComparison('non-string key', nonStringKeys, reading), /non-string key: different without a diagnostic/)
})

test('a suite timestamp string matches the same Lima instant under the §11 schema', () => {
	const reading = readCore('date   : 2001-01-23', false) // UGM3, line 3
	assert.equal(checkComparison('UGM3 date', { date: '2001-01-23' }, reading), 'same value')
	assert.throws(() => checkComparison('earlier date', { date: '2001-01-22' }, reading), /earlier date: different without a diagnostic/)
})

test('a timestamp in a sequence compares by instant and a quoted date compares by spelling', () => {
	const reading = readCore('dates: [2001-01-23, "2001-01-23"]', true)
	const withOffset = '2001-01-22T19:00:00-05:00'
	assert.equal(checkComparison('dates', { dates: [withOffset, '2001-01-23'] }, reading), 'same value')
	assert.throws(() => checkComparison('dates', { dates: [withOffset, withOffset] }, reading), /dates: different without a diagnostic/)
})

for (const { id, source } of knownDifferences) {
	if (source === undefined) continue // ZCZ6 runs with the suite.
	test(`${id} is accepted as text without a diagnostic in both modes`, () => {
		for (const strict of [true, false]) checkComparison(id, refusal, readCore(source, strict))
	})
}

// L24T/01 supplies the literal clip reading and 96NN/01 the literal strip reading.
// The suite has no folded case at unterminated EOF. YAML 1.2.2 §8.1.1.2 supplies no LF there.
const endOfInput = [
	{ id: 'literal clip', header: '|', yaml: 'a\n', lima: 'a\n', strict: 'same value', nonStrict: 'same value' },
	{ id: 'literal strip', header: '|-', yaml: 'a', lima: 'a', strict: 'same value', nonStrict: 'same value' },
	{ id: 'folded clip', header: '>', yaml: 'a', lima: 'a', strict: 'diagnosed', nonStrict: 'same value' },
	{ id: 'folded strip', header: '>-', yaml: 'a', lima: 'a', strict: 'diagnosed', nonStrict: 'same value' },
]

for (const example of endOfInput) {
	const { id, header, yaml, lima } = example
	test(`${id} at unterminated EOF gives YAML ${JSON.stringify(yaml)} and Lima ${JSON.stringify(lima)}`, () => {
		const folded = header.startsWith('>')
		for (const strict of [true, false]) {
			const reading = readCore(`x: ${header}\n  a`, strict)
			assert.deepStrictEqual(reading, strict && folded
				? { error: 'UNSUPPORTED_YAML', warnings: [] }
				: { value: { x: lima }, warnings: folded ? ['UNSUPPORTED_YAML'] : [] })
			assert.equal(checkComparison(id, { x: yaml }, reading), strict ? example.strict : example.nonStrict)
		}
	})
}
