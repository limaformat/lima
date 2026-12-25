import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LimaError, parseCore } from '../../js/src/index.ts'
import { comparisonValue, readReferenceYaml, YAMLException } from '../src/reference-yaml.ts'
import { sharedDocuments, wholeSeconds } from './shared-generator.ts'

// This binding's message for a report of wide whitespace.
const WHITESPACE_REPORT = /^Lima: U\+[0-9A-F]{4,6} in structural whitespace/

// The shared grammar by construction: every generated document is read by non-strict Lima with exactly the warnings
// its forms and its wide whitespace owe, js-yaml accepts it, and the values agree. No document is left out of the
// comparison, and value equality is claimed for this grammar only.
function compareShared(seed: number, count: number) {
	test(`non-strict Core against YAML inside the shared grammar, seed ${seed}`, () => {
		const tally = { documents: 0, strictAccepts: 0, wide: 0, folded: 0, loose: 0, compactOffsets: 0, pairs: 0, quoted: 0, scalars: 0,
			plainKeys: 0 }
		for (const document of sharedDocuments(seed, count)) {
			const { source } = document
			const context = `seed ${seed}, input ${JSON.stringify(source)}`
			tally.documents++
			const forms: Record<string, number> = { UNSUPPORTED_YAML: 0, INVALID_DATE: 0, INVALID_FLOW_SYNTAX: 0, INVALID_QUOTE: 0 }
			let reports = 0
			const lima = parseCore(source, { strict: false, onWarning({ code, message }) {
				if (WHITESPACE_REPORT.test(message)) reports++
				else forms[code] = (forms[code] ?? 0) + 1
			} })
			assert.deepStrictEqual(forms, { UNSUPPORTED_YAML: document.folded + document.scalars + document.plainKeys,
				INVALID_DATE: document.loose, INVALID_FLOW_SYNTAX: document.pairs, INVALID_QUOTE: document.quoted }, context)
			assert.equal(reports, document.whitespace, context)
			// Strict mode returns the same value when nothing was reported, and refuses otherwise.
			const { folded, loose, pairs, quoted, scalars, plainKeys } = document
			if (reports + folded + loose + pairs + quoted + scalars + plainKeys === 0) {
				assert.deepStrictEqual(parseCore(source), lima, context)
				tally.strictAccepts++
			} else assert.throws(() => parseCore(source), LimaError, context)
			let yaml: unknown
			try {
				yaml = readReferenceYaml(document.yaml)
			} catch (error) {
				if (!(error instanceof YAMLException)) throw error
				assert.fail(`js-yaml refuses a document of the shared grammar (${error.reason}), ${context}`)
			}
			assert.deepStrictEqual(comparisonValue(lima), wholeSeconds(comparisonValue(yaml)), context)
			if (reports) tally.wide++
			for (const form of ['folded', 'loose', 'compactOffsets', 'pairs', 'quoted', 'scalars', 'plainKeys'] as const)
				if (document[form]) tally[form]++
		}
		console.log(`shared grammar seed ${seed}`, JSON.stringify(tally))
		// Each form occurs often enough to mean something.
		for (const form of ['strictAccepts', 'wide', 'folded', 'loose', 'compactOffsets', 'pairs', 'quoted', 'scalars', 'plainKeys'] as const)
			assert.ok(tally[form] * 20 >= count, `seed ${seed} has only ${tally[form]} documents with ${form}`)
	})
}

const count = Number(process.env.LIMA_SHARED_DOCUMENTS_PER_SEED ?? 2500)
assert.ok(Number.isSafeInteger(count) && count >= 100, 'LIMA_SHARED_DOCUMENTS_PER_SEED must be a safe integer of at least 100')
for (const seed of [13, 37, 61, 97]) compareShared(seed, count)

// Where non-strict Lima and js-yaml still part. Each difference comes with a Lima warning. All but the last four are
// Lima's intent, and a change on either side of such a row is a change to §11 of the specification. In the last four
// rows Lima follows YAML 1.2.2 and js-yaml does not.
const instant = (text: string) => new Date(text)
const differences: [label: string, source: string, lima: unknown, warnings: string[], yaml: unknown][] = [
	['wide whitespace after a dash begins no item', 'tags:\n  -\u00a0east',
		{ tags: null }, ['UNSUPPORTED_YAML', 'INVALID_INDENTATION'], { tags: '-\u00a0east' }],
	['wide whitespace before a dash belongs to a refused key candidate', '\u00a0-1: 2',
		{}, ['UNSUPPORTED_YAML', 'UNRECOGNIZED_LINE'], { '\u00a0-1': 2 }],
	['a flow mapping item without a separator', 'x: {a\u00a0}',
		{ x: '{a\u00a0}' }, ['UNSUPPORTED_YAML', 'INVALID_FLOW_SYNTAX'], { x: { 'a\u00a0': null } }],
	['an offset without its colon is read as Jekyll reads it', 'date: 2024-01-01 10:00:00 +0100',
		{ date: instant('2024-01-01T09:00:00Z') }, ['INVALID_DATE'], { date: '2024-01-01 10:00:00 +0100' }],
	['fractional seconds are truncated', 'at: 2024-01-01 10:00:00.75Z',
		{ at: instant('2024-01-01T10:00:00Z') }, ['INVALID_DATE'], { at: instant('2024-01-01T10:00:00.750Z') }],
	['a date-time without a zone stays text', 'at: 2024-01-01 10:00:00',
		{ at: '2024-01-01 10:00:00' }, ['INVALID_DATE'], { at: instant('2024-01-01T10:00:00Z') }],
	['an offset beyond 14:00 stays text', 'at: 2024-01-01 10:00:00 +15:00',
		{ at: '2024-01-01 10:00:00 +15:00' }, ['INVALID_DATE'], { at: instant('2023-12-31T19:00:00Z') }],
	['short fields stay text', 'at: 2024-1-1 9:00:00 +1',
		{ at: '2024-1-1 9:00:00 +1' }, ['INVALID_DATE'], { at: instant('2024-01-01T08:00:00Z') }],
	['an implicit pair with a key that is no plain key candidate stays text', 'x: [-1: 1]',
		{ x: ['-1: 1'] }, ['INVALID_FLOW_SYNTAX'], { x: [{ '-1': 1 }] }],
	['a key that another YAML reader takes for a number is no plain key candidate', '-1: 1\n1_0.5: 2\nk: v',
		{ k: 'v' }, ['UNRECOGNIZED_LINE', 'UNRECOGNIZED_LINE'], { '-1': 1, '1_0.5': 2, k: 'v' }],
	['a key with a character that another YAML reader takes for a line break is no plain key candidate', 'a\u0085b: 1\nk: v',
		{ k: 'v' }, ['UNRECOGNIZED_LINE'], { 'a\u0085b': 1, k: 'v' }],
	['a spelling of YAML outside the shared ones stays text', 'x: [007, +.5, 1.e3, 0o17]',
		{ x: ['007', '+.5', '1.e3', '0o17'] }, ['UNSUPPORTED_YAML', 'UNSUPPORTED_YAML', 'UNSUPPORTED_YAML', 'UNSUPPORTED_YAML'],
		{ x: [7, 0.5, 1000, 15] }],
	['an implicit pair with a collection as its value stays text', 'x: [a: [1, 2]]',
		{ x: ['a: [1, 2]'] }, ['INVALID_FLOW_SYNTAX'], { x: [{ a: [1, 2] }] }],
	['a folded header with a comment is text and its body is skipped', 'k: > # note\n  text',
		{ k: '>' }, ['UNSUPPORTED_YAML', 'INVALID_INDENTATION'], { k: 'text\n' }],
	['a folded header as a sequence item is text', 's:\n  - >\n    text',
		{ s: ['>'] }, ['UNSUPPORTED_YAML', 'INVALID_INDENTATION'], { s: ['text\n'] }],
	['a pair needs padding after its colon', 'x: [a:]',
		{ x: ['a:'] }, ['INVALID_FLOW_SYNTAX'], { x: [{ a: null }] }],
	['a value right after a quoted key is text', 'x: ["a":1]',
		{ x: ['"a":1'] }, ['INVALID_QUOTE'], { x: [{ a: 1 }] }],
	['a typed key of a pair keeps its spelling', 'x: [a: True, 0x10: 1]',
		{ x: [{ a: true }, { '0x10': 1 }] }, ['INVALID_FLOW_SYNTAX', 'UNSUPPORTED_YAML', 'INVALID_FLOW_SYNTAX', 'UNSUPPORTED_YAML'], { x: [{ a: true }, { 16: 1 }] }],
	['a join marker in a literal body, read with a whitespace warning only', 'k\u00a0: |-\n  one\n  ^^two\n',
		{ 'k\u00a0': 'one two' }, ['UNSUPPORTED_YAML'], { 'k\u00a0': 'one\n^^two' }],
	['a quote inside a flow collection stays on its line', 'k: ["one\n  two"]',
		{ k: '["one' }, ['INVALID_FLOW_SYNTAX', 'INVALID_INDENTATION'], { k: ['one two'] }],
	['a quoted value over several lines keeps the escapes of one line', 'k: "one\n  \\e two"',
		{ k: 'one \\e two' }, ['INVALID_QUOTE', 'INVALID_ESCAPE'], { k: 'one \u001b two' }],
	['js-yaml supplies a line break after a folded body at the end of input, which YAML 1.2.2 does not', 'x: >\n  a',
		{ x: 'a' }, ['UNSUPPORTED_YAML'], { x: 'a\n' }],
	['js-yaml drops an empty line after an escaped line break, which YAML 1.2.2 reads as a line feed', 'k: "a\\\n\n  b"',
		{ k: 'a\nb' }, ['INVALID_QUOTE'], { k: 'ab' }],
	['js-yaml takes a tab on an empty line with too few spaces, where YAML 1.2.2 rejects the scalar', 'a:\n  b: "one\n \t\n   two"',
		{ a: { b: '"one' } }, ['INVALID_QUOTE', 'INVALID_INDENTATION'], { a: { b: 'one\ntwo' } }],
	['js-yaml takes a later line that holds only an escaped line break, where YAML 1.2.2 rejects the scalar', 'k: "a\n  \\\n  b"',
		{ k: '"a' }, ['INVALID_QUOTE', 'INVALID_INDENTATION', 'INVALID_INDENTATION'], { k: 'a b' }],
]

for (const [label, source, lima, warnings, yaml] of differences) {
	test(`non-strict Core and js-yaml part: ${label}`, () => {
		const codes: string[] = []
		assert.deepStrictEqual(comparisonValue(parseCore(source, { strict: false, onWarning: ({ code }) => codes.push(code) })), lima)
		assert.deepStrictEqual(codes, warnings)
		assert.throws(() => parseCore(source), LimaError)
		assert.deepStrictEqual(comparisonValue(readReferenceYaml(source)), yaml)
	})
}
