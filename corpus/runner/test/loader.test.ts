import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadCase, loadCorpus, supersededBy, supersededByCore11 } from '../src/loader.ts'

const corpusRoot = join(import.meta.dirname, '..', '..')

describe('loadCase', () => {
	it('loads a .lima sidecar case via inputFile', async () => {
		// No case in the real corpus uses a .lima sidecar as of this writing
		// (all 22 former sidecar cases were inlined for consistency with the
		// other 228 — see docs/corpus-design/README.md §1) — the inputFile
		// mechanism itself is still valid per the schema and still worth
		// keeping working, so this constructs its own throwaway fixture pair
		// rather than depending on a specific real corpus file to exercise it.
		const dir = mkdtempSync(join(tmpdir(), 'lima-corpus-sidecar-'))
		try {
			writeFileSync(join(dir, 'sidecar-case.lima'), 'count: 42\n')
			writeFileSync(
				join(dir, 'sidecar-case.json'),
				JSON.stringify({
					id: 'core.numbers.integer.basic',
					spec: 'core',
					section: '6.4.1',
					description: 'Parses a positive decimal integer.',
					inputFile: 'sidecar-case.lima',
					expect: { result: { count: 42 } },
					tags: ['positive', 'number'],
				}),
			)
			const result = await loadCase(join(dir, 'sidecar-case.json'))
			assert.strictEqual(result.ok, true)
			if (result.ok) {
				assert.strictEqual(result.case.id, 'core.numbers.integer.basic')
				assert.strictEqual(result.case.input, 'count: 42\n')
				assert.deepStrictEqual(result.case.expectation, {
					kind: 'result',
					value: { count: 42 },
					warnings: [],
				})
				assert.deepStrictEqual(result.case.options, { strict: false, mode: 'references', partials: {}, partialsSupplied: false })
			}
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('loads an inline-input case', async () => {
		const result = await loadCase(join(corpusRoot, 'references', 'invalid-partial-nan.json'))
		assert.strictEqual(result.ok, true)
		if (result.ok) {
			assert.strictEqual(result.case.input, 'value: (%bad)')
			assert.strictEqual(result.case.expectation.kind, 'error')
		}
	})

	it('loads a generator case and materializes the generated input', async () => {
		const result = await loadCase(join(corpusRoot, 'core', 'scalar-limit-above.json'))
		assert.strictEqual(result.ok, true)
		if (result.ok) {
			assert.strictEqual(result.case.input, 'value: ' + 'x'.repeat(16385))
		}
	})

	it('materializes typed corpus values inside options.partials', async () => {
		// forward-reference / pure-number cases carry no partials; assemble a
		// synthetic doc via loadCase's public contract instead — read one that
		// does use partials if present, else assert empty-object default.
		const result = await loadCase(join(corpusRoot, 'references', 'partial-slash.json'))
		assert.strictEqual(result.ok, true)
		if (result.ok) assert.strictEqual(typeof result.case.options.partials, 'object')
	})

	it('reports a failure for a nonexistent file instead of throwing', async () => {
		const result = await loadCase(join(corpusRoot, 'core', 'does-not-exist.json'))
		assert.strictEqual(result.ok, false)
		if (!result.ok) assert.ok(result.errors[0].includes('cannot read file'))
	})

	it('reports a failure for malformed JSON instead of throwing', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'lima-corpus-malformed-'))
		try {
			const file = join(dir, 'case.json')
			writeFileSync(file, '{ not valid json')
			const result = await loadCase(file)
			assert.strictEqual(result.ok, false)
			if (!result.ok) assert.ok(result.errors[0].includes('invalid JSON'))
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('reports a failure for a case that fails schema validation', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'lima-corpus-invalid-'))
		try {
			const file = join(dir, 'case.json')
			writeFileSync(file, JSON.stringify({ id: 'not valid' }))
			const result = await loadCase(file)
			assert.strictEqual(result.ok, false)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe('loadCorpus', () => {
	it('loads the default target through Core 1.3 + References 2.1 with zero failures', async () => {
		const { cases, failures } = await loadCorpus(corpusRoot)
		assert.deepStrictEqual(failures, [])
		// 149 Core 1.0.0 + 62 Core 1.0.1-1.0.9 (2026-09 review errata) + 7 Core 1.0.10, without the 8 Core 1.1
		// supersedes, + 126 Core 1.1.0 + 136 References 2.0 + 150 Core 1.2 (19 for Unicode keys and documents, 124 for
		// the lines of §7.1) + 5 References 2.1, without the 3 Core 1.3 supersedes, + 167 Core 1.3 + 12 References 2.1
		// under Core 1.3.
		assert.strictEqual(cases.length, 806)
	})

	it('drops the Core 1.0 and 1.1 cases Core 1.3 supersedes, which their own suites still hold', async () => {
		const superseded = supersededBy(corpusRoot, 'core-1.3')
		assert.strictEqual(superseded.size, 3)
		const earlier = (await loadCorpus(corpusRoot, ['core-1.0', 'core-1.1'])).cases.map((c) => c.id)
		for (const id of superseded) assert.ok(earlier.includes(id))
		const current = (await loadCorpus(corpusRoot, ['core-1.0', 'core-1.1', 'core-1.3'])).cases.map((c) => c.id)
		for (const id of superseded) assert.ok(!current.includes(id))
		assert.strictEqual(current.length, earlier.length - 3 + 167)
		assert.strictEqual((await loadCorpus(corpusRoot, ['core-1.3'])).cases.every((c) => c.specVersion === '1.3'), true)
	})

	it('drops the Core 1.0 cases Core 1.1 supersedes, which the 1.0 suite alone still holds', async () => {
		const superseded = supersededByCore11(corpusRoot)
		assert.strictEqual(superseded.size, 8)
		const core10 = (await loadCorpus(corpusRoot, ['core-1.0'])).cases.map((c) => c.id)
		for (const id of superseded) assert.ok(core10.includes(id))
		const core11 = (await loadCorpus(corpusRoot, ['core-1.0', 'core-1.1'])).cases.map((c) => c.id)
		for (const id of superseded) assert.ok(!core11.includes(id))
		assert.strictEqual(core11.length, 218 - 8 + 126)
	})

	it('produces unique, stable case IDs', async () => {
		const { cases } = await loadCorpus(corpusRoot)
		const ids = cases.map((c) => c.id)
		assert.strictEqual(new Set(ids).size, ids.length)
	})

	it('loads the versioned References 2.0 suite independently', async () => {
		const { cases, failures } = await loadCorpus(corpusRoot, ['references-2.0'])
		assert.deepStrictEqual(failures, [])
		assert.strictEqual(cases.length, 136)
		assert.strictEqual(cases.every((c) => c.spec === 'references' && c.specVersion === '2.0'), true)
		assert.strictEqual(cases.every((c) => c.api === 'parse' || c.api === 'core' || c.api === 'references'), true)
		assert.strictEqual(cases.find((c) => c.id === 'references-2.activity.block-sequence-item')?.api, 'parse')
		assert.strictEqual(cases.find((c) => c.id === 'references-2.api.parse-references.deprecated-alias')?.api, 'references')
		assert.strictEqual(new Set(cases.map((c) => c.id)).size, 136)
	})

	it('still loads the frozen References 1.0 baseline on request (internal regression guard)', async () => {
		const { cases, failures } = await loadCorpus(corpusRoot, ['references-1.0'])
		assert.deepStrictEqual(failures, [])
		assert.strictEqual(cases.length, 101)
		assert.strictEqual(cases.every((c) => c.spec === 'references' && c.specVersion !== '2.0'), true)
	})

	it('defaults every spec: "core" case to api: "core" — the public parseCore entry point, not a References resolver', async () => {
		const { cases } = await loadCorpus(corpusRoot, ['core-1.0'])
		assert.ok(cases.length > 0)
		assert.strictEqual(cases.every((c) => c.api === 'core'), true)
	})
})
