// §3 step 4.5. A plain key candidate starts as no number and no date does. The spellings here are built from what
// the number and date syntax of YAML readers is made of, and each is read as the key of an entry by non-strict
// Lima and by the YAML readers at hand: the `yaml` that the checker bundles, as YAML 1.1 and as the core schema with
// timestamps, and js-yaml with its YAML 1.1 schema and with the reference schema of §11.
//
// A name and a typed scalar candidate are keys by §3 step 3, also where a reader types them (`1_000`, `0x10`), and
// are no subject of this test: it asks only what the test of a plain key candidate admits.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { YAML11_SCHEMA, type Schema } from 'js-yaml'
import { parse } from '../../js/src/index.ts'
import { isMap, isScalar, parseDocument, type DocumentOptions, type ParseOptions, type SchemaOptions } from '../../js/tooling/yaml-browser.mjs'
import { comparisonValue, eventsToAst, parseEvents, referenceYamlSchema, YAMLException } from '../src/reference-yaml.ts'

const entry = (spelling: string) => `${spelling}: 1\n`

// What a reader makes of the key of the entry: the string of the spelling, a key that is no such string, or nothing,
// where it rejects the document. A rejected spelling is no key for the reader, and is not counted as a typed one.
type Reading = 'string' | 'typed' | 'rejected'

// A document that a reader takes is the one entry.
function unexpected(spelling: string): never {
	throw new Error(`${JSON.stringify(spelling)} is read without an error, and not as one entry`)
}

function yamlReading(spelling: string, options: ParseOptions & DocumentOptions & SchemaOptions): Reading {
	const document = parseDocument(entry(spelling), options)
	const { contents } = document
	if (document.errors.length) return 'rejected'
	if (!isMap(contents) || contents.items.length !== 1) unexpected(spelling)
	const { key } = contents.items[0]!
	return isScalar(key) && key.value === spelling ? 'string' : 'typed'
}

// The same for js-yaml. Its object has string keys whatever it read, so the tag of the key node decides.
function jsYamlReading(spelling: string, schema: Schema): Reading {
	const source = entry(spelling)
	let contents
	try {
		contents = eventsToAst(parseEvents(source, {}), { source, schema })[0]?.contents
	} catch (error) {
		if (error instanceof YAMLException) return 'rejected'
		throw error
	}
	if (contents?.kind !== 'mapping' || contents.items.length !== 1) unexpected(spelling)
	const { key } = contents.items[0]!
	return key.kind === 'scalar' && key.tag === 'tag:yaml.org,2002:str' && key.value === spelling ? 'string' : 'typed'
}

const YAML_1_1 = 'yaml, version 1.1'
const readers: [name: string, reading: (spelling: string) => Reading][] = [
	[YAML_1_1, spelling => yamlReading(spelling, { version: '1.1' })],
	['yaml, core schema with timestamps', spelling => yamlReading(spelling, { schema: 'core', customTags: ['timestamp'] })],
	['js-yaml, YAML 1.1 schema', spelling => jsYamlReading(spelling, YAML11_SCHEMA)],
	['js-yaml, core schema with timestamps', spelling => jsYamlReading(spelling, referenceYamlSchema)],
]

// This binding's message for a key that passed the test of a plain key candidate.
const PLAIN_KEY_REPORT = /^Lima: plain YAML key: /

// What non-strict Lima reads from the entry, and what it reports.
function read(spelling: string) {
	const warnings: { code: string, message: string }[] = []
	const value = comparisonValue(parse(entry(spelling), { strict: false, onWarning: warning => warnings.push(warning) }))
	return { value, codes: warnings.map(({ code }) => code), plain: warnings.some(({ message }) => PLAIN_KEY_REPORT.test(message)) }
}

// Whether the spelling is the key of the entry because it is a plain key candidate.
function isPlainKey(spelling: string): boolean {
	const { value, plain } = read(spelling)
	if (plain) assert.deepStrictEqual(value, { [spelling]: 1 }, spelling)
	return plain
}

// Whether the entry is skipped as a line with a malformed key.
function isSkipped(spelling: string): boolean {
	const { value, codes } = read(spelling)
	return Object.keys(value as object).length === 0 && codes.length === 1 && codes[0] === 'UNRECOGNIZED_LINE'
}

// Every spelling that takes one part from each list, in the order of the lists.
const joined = (...lists: string[][]): string[] =>
	lists.reduce((starts, parts) => starts.flatMap(start => parts.map(part => start + part)), [''])

const SIGNS = ['', '+', '-']

// A decimal number: one sign, two or none, digits or none at all, also with an underscore or a comma between or
// before them, a point and a fraction, and an exponent.
const decimals = joined([...SIGNS, '+-', '++', '--', '-+'], ['', '0', '7', '12', '007', '1_000', '1,000', '12,5', '_1', ',5', '1_'],
	['', '.', '.5', '.5_0', '._5'], ['', 'e5', 'E5', 'e+5', 'e-5'])
// A number after a base prefix in either case: digits of the base or outside it, none, an underscore, or a sign.
const based = joined(SIGNS, ['0b', '0B', '0o', '0O', '0x', '0X'], ['', '1', '17', '8', 'ff', 'FF', 'G', '1_0', '_', '+1', '-7'])
// A number in base sixty: its groups after colons, also beyond 59, and a fraction.
const sixties = joined(SIGNS, ['0', '1', '01', '12', '1_0', '190'], [':30', ':5', ':60', ':05:59', ':3_0'], ['', '.', '.5', '.5_0'])
// A date with fields of one and of two digits, also on a day that no calendar has, and after a minus.
const days = joined(['', '-'], ['2000-'], ['1', '02'], ['-'], ['2', '02', '30'])
// A date before a clock, after T, t or spaces: seconds or none, a fraction, and a zone with and without a space.
const dateTimes = joined(days, ['T', 't', ' ', '  '], ['2:3:4', '2:03:04', '02:03:04', '2:3'], ['', '.5', ',5', '.'],
	['', 'Z', ' Z', '+1', ' +1', '+01:00', ' -01:00', '-0100', ' +053'])

// Signs alone are no spelling of a number.
const spellings = new Set([...decimals, ...based, ...sixties, ...days, ...dateTimes].filter(spelling => !/^[+-]*$/.test(spelling)))

// Open, and not this test's to decide: an exponent that has no digit and no point before it, as in `-e5` and `e+5`.
// `yaml` reads it as a number under version 1.1, and the test of the start admits it where it is no name: it starts
// with `e`, also after a sign. Each such spelling is pinned as it is read now, so that a change on either side shows
// here.
const BARE_EXPONENT = /^[+-]?[eE][+-]?[0-9]+$/

test('no number or date spelling that a YAML reader types is a plain key candidate', () => {
	const typed = new Map(readers.map(([name]) => [name, 0]))
	const rejected = new Map(typed)
	let refused = 0
	const open: string[] = []
	for (const spelling of spellings) {
		const readings = readers.map(([name, reading]) => [name, reading(spelling)] as const)
		const readersWith = (kind: Reading) => readings.filter(([, reading]) => reading === kind).map(([name]) => name)
		const typing = readersWith('typed')
		const rejecting = readersWith('rejected')
		for (const name of typing) typed.set(name, typed.get(name)! + 1)
		for (const name of rejecting) rejected.set(name, rejected.get(name)! + 1)
		// What a reader rejects is no key for it, and none for Lima: a plain key candidate is a plain scalar of YAML.
		if (rejecting.length)
			assert.ok(!isPlainKey(spelling), `${JSON.stringify(spelling)} is a plain key candidate, and ${rejecting.join(' and ')} rejects it`)
		if (!typing.length) continue
		if (BARE_EXPONENT.test(spelling)) {
			assert.deepStrictEqual(typing, [YAML_1_1], spelling)
			if (isPlainKey(spelling)) open.push(spelling)
			continue
		}
		assert.ok(!isPlainKey(spelling), `${JSON.stringify(spelling)} is a plain key candidate, and no string for ${typing.join(' and ')}`)
		if (isSkipped(spelling)) refused++
	}
	console.log('number and date spellings', JSON.stringify({
		spellings: spellings.size, refused, open, typed: Object.fromEntries(typed), rejected: Object.fromEntries(rejected),
	}))
	// The comparison means something: each reader types some of the spellings, and the test of the start refuses many.
	for (const [name, count] of typed) assert.ok(count >= 20, `${name} types only ${count} spellings`)
	assert.ok(refused >= 500, `only ${refused} typed spellings are refused`)
	assert.deepStrictEqual(open, ['e+5', '+e5', '+E5', '+e+5', '+e-5', '-e5', '-E5', '-e+5', '-e-5'])
})

// The spellings that the test of the start was made for: each is among the generated ones, the reader named returns
// a key that is no string, and Lima skips the line.
for (const [spelling, name] of [
	['-01:30', YAML_1_1], ['+0:30', YAML_1_1], ['.', YAML_1_1], ['-.', YAML_1_1], ['.e5', YAML_1_1],
	['2000-1-2 2:3:4 Z', 'yaml, core schema with timestamps'], ['2000-02-30 2:3:4', 'yaml, core schema with timestamps'],
] as const) {
	test(`${JSON.stringify(spelling)} is a number or a date for ${name}, and no key`, () => {
		assert.ok(spellings.has(spelling))
		const [, reading] = readers.find(reader => reader[0] === name)!
		assert.equal(reading(spelling), 'typed')
		assert.ok(isSkipped(spelling))
	})
}

// Spellings that none of the readers at hand types and other readers do: a comma in an integer, also before its
// first digit, a minus before the year and a zone of three digits for the YAML readers of Ruby, by their source, and
// a second sign for readers of Go and of Rust. Each is among the generated ones, and no key.
test('a comma in a number, a second sign, a minus before a year and a zone of three digits start no key', () => {
	for (const spelling of ['1,000', '12,5', '-,5', '+,5', '+-7', '++7', '-2000-1-2 2:03:04', '2000-1-2 2:03:04 +053']) {
		assert.ok(spellings.has(spelling), spelling)
		assert.ok(isSkipped(spelling), spelling)
	}
})

test('a key that starts as no number does stays a plain key candidate, and a string for every reader', () => {
	for (const spelling of ['long name', 'seo.title', '/docs/a/', '-a1', '+version2']) {
		assert.deepStrictEqual(read(spelling), { value: { [spelling]: 1 }, codes: ['UNSUPPORTED_YAML'], plain: true }, spelling)
		for (const [name, reading] of readers) assert.equal(reading(spelling), 'string', `${JSON.stringify(spelling)} for ${name}`)
	}
})
