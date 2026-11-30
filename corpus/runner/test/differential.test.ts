import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
	canonical, disagreements, generateDocument, probeOutcomes, seededRng, shrink, typescriptOutcomes,
} from '../src/differential.ts'

const documents = (seed: number, n: number): string[] => {
	const rng = seededRng(seed)
	return Array.from({ length: n }, () => generateDocument(rng))
}

// Probes that answer as TypeScript does, its numbers as integers or as floats, except that they
// crash on "boom" and read "odd" as an empty mapping: the comparison, the crash isolation and the shrinking are tested
// without the Rust and Go builds.
const probe = (numberKind: 'int' | 'float') =>
	[process.execPath, join(import.meta.dirname, 'differential-probe.ts'), numberKind] as const
const fake = probe('int')
const floats = probe('float')

describe('generateDocument', () => {
	it('gives the same documents for the same seed, and others for another', () => {
		assert.deepStrictEqual(documents(7, 200), documents(7, 200))
		assert.notDeepStrictEqual(documents(8, 200), documents(7, 200))
	})

	it('writes the constructs the comparison is for', () => {
		const all = documents(1, 2000).join('\n')
		for (const construct of [
			'\n- ', ': |', '\t', '\r\n', '[', '{', '2026-10-28', '# ', '---', '\n \u00a0', '\n\u00a0',
			// Core 1.3
			':\t', ': # c\n', 'x#y', '{k: }', '[!x]', '>2-',
		]) {
			assert.ok(all.includes(construct))
		}
		// a compact sequence: an item at the column of the bare key before it
		assert.strictEqual(/(^|\n)( *)[^ \n-][^\n]*:\n\2- /.test(all), true)
	})

	it('reaches every resource limit (§9), below, at and above it', () => {
		const errors = new Set(documents(1, 20_000).filter((d) => d.length > 1000)
			.map((d) => typescriptOutcomes(d)[0]!).map((o) => 'error' in o ? o.error : 'ok'))
		assert.deepStrictEqual(errors, new Set(['ok', 'RESOURCE_LIMIT']))
	})
})

describe('typescriptOutcomes', () => {
	it('writes both modes in the probes\' form: a date as $date, warnings by line, errors by code and line', () => {
		assert.deepStrictEqual(typescriptOutcomes('d: 2026-10-28\nd: 1\n'), [
			{ value: { $map: { d: { $number: 1 } } }, warnings: [2] },
			{ error: 'DUPLICATE_KEY', line: 2 },
		])
		assert.deepStrictEqual(typescriptOutcomes('d: 2026-10-28T14:30:00+02:00\n')[0], { value: { $map: { d: { $date: '2026-10-28T12:30:00Z' } } }, warnings: [] })
	})

	it('reads no key of a mapping as a tag, so a key named "$int" hides no difference', () => {
		const outcome = (x: number) => ({ value: { $map: { $int: { $int: '1' }, x: { $int: String(x) } } }, warnings: [] })
		assert.notStrictEqual(canonical(outcome(2)), canonical(outcome(3)))
		const [nonStrict] = typescriptOutcomes('"$int": 1\nx: 2\n')
		assert.ok(canonical(nonStrict!).includes('"x"'))
	})

	it('keeps a date apart from a mapping that looks like one', () => {
		const date = typescriptOutcomes('a: 2026-10-28\n')[0]!
		const mapping = typescriptOutcomes('a:\n  "$date": "2026-10-28T00:00:00Z"\n')[0]!
		assert.notStrictEqual(canonical(date), canonical(mapping))
	})

	it('compares mappings regardless of member order, and numbers by value unless typed', () => {
		const ab = { value: { $map: { a: { $int: '1' }, b: { $float: 2 } } }, warnings: [] }
		const ba = { value: { $map: { b: { $float: 2 }, a: { $int: '1' } } }, warnings: [] }
		assert.strictEqual(canonical(ab, true), canonical(ba, true))
		const floats = { value: { $map: { a: { $float: 1 }, b: { $float: 2 } } }, warnings: [] }
		assert.strictEqual(canonical(ab), canonical(floats))
		assert.notStrictEqual(canonical(ab, true), canonical(floats, true))
		assert.notStrictEqual(canonical({ value: { $float: -0 }, warnings: [] }, true), canonical({ value: { $float: 0 }, warnings: [] }, true))
	})
})

describe('probes', () => {
	const probes = { rust: fake, go: fake }

	it('pins a crash to its document and reads its first diagnostic with CRLF', () => {
		const outcomes = probeOutcomes(fake, ['a: 1\n', 'boom: 1\n', 'b: 2\n'])
		assert.strictEqual(outcomes.length, 6)
		const same = (probed: typeof outcomes, document: string) =>
			assert.deepStrictEqual(probed.map((o) => canonical(o)), typescriptOutcomes(document).map((o) => canonical(o)))
		same(outcomes.slice(0, 2), 'a: 1\n')
		assert.deepStrictEqual(outcomes.slice(2, 4), [{ crash: 'probe failed' }, { crash: 'probe failed' }])
		same(outcomes.slice(4), 'b: 2\n')
	})

	it('reports the documents the implementations disagree on, shrunk to the lines that matter', () => {
		const found = disagreements(['a: 1\n', 'odd: 1\n', 'boom: 1\n'], probes)
		assert.deepStrictEqual(found.map((d) => d.document), ['odd: 1\n', 'boom: 1\n'])
		assert.deepStrictEqual(found[0]!.faults, [{ mode: 0, odd: 'ts' }, { mode: 1, odd: 'ts' }])
		assert.strictEqual(shrink('a: 1\nb: 2\nodd: 3\nc: 4', found[0]!.faults[0]!, probes), 'odd: 3')
	})

	it('reports Rust and Go disagreeing on whether a number is an integer or a float', () => {
		const found = disagreements(['a: 1\n', 'b: x\n'], { rust: fake, go: floats })
		assert.deepStrictEqual(found, [{ document: 'a: 1\n', faults: [{ mode: 0, odd: 'type' }, { mode: 1, odd: 'type' }] }])
	})

	it('shrinks to the input of the fault found, not to another one', () => {
		// the number-type fault of `n: 1` and the TypeScript one of `odd` are independent; dropping the first line
		// would leave the other fault, which is no shrink of this one
		const faults = disagreements(['odd: 1\nn: 1'], { rust: fake, go: floats })[0]!.faults
		assert.deepStrictEqual(faults[0], { mode: 0, odd: 'ts' })
		assert.strictEqual(shrink('odd: 1\nn: 1', faults[0]!, { rust: fake, go: floats }), 'odd: 1')
	})
})
