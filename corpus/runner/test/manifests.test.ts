import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	BASELINE_DIGESTS,
	baselineFingerprint,
	regenerateManifest,
	verifyFrozenManifest,
	type SuiteManifest,
} from '../src/manifests.ts'

const corpusRoot = join(import.meta.dirname, '..', '..')
const suites = ['core-1.0', 'core-1.1', 'core-1.3', 'references-1.0'] as const
const loadManifest = (name: string): SuiteManifest =>
	JSON.parse(readFileSync(join(corpusRoot, 'manifests', `${name}.json`), 'utf8'))

describe('frozen Lima corpus manifests', () => {
	it('core-1.1 supersedes only Core 1.0 cases, which keep their place in the frozen 1.0 baseline', () => {
		const core10 = new Set(loadManifest('core-1.0').cases.map((c) => c.id))
		const { supersedes } = loadManifest('core-1.1')
		assert.strictEqual(supersedes?.length, 8)
		for (const id of supersedes ?? []) assert.strictEqual(core10.has(id), true)
	})

	it('regenerating core-1.1 keeps what it supersedes', async () => {
		const prior = loadManifest('core-1.1')
		const next = await regenerateManifest(corpusRoot, prior, prior.specVersion)
		assert.deepStrictEqual(next.supersedes, prior.supersedes)
	})

	it('core-1.3 supersedes only cases of core-1.0 and core-1.1, which keep their place in their baselines', () => {
		const earlier = new Set(['core-1.0', 'core-1.1'].flatMap((name) => loadManifest(name).cases.map((c) => c.id)))
		const { supersedes } = loadManifest('core-1.3')
		assert.deepStrictEqual(supersedes, [
			'core.block-scalar.chomping-indicator.strict',
			'core.block-scalar.folded-marker.strict',
			'core.comments.whitespace-boundary.nel-is-content',
		])
		for (const id of supersedes ?? []) assert.strictEqual(earlier.has(id), true)
	})

	for (const name of suites) {
		it(`${name} files, IDs, and contents are unchanged`, async () => {
			assert.deepStrictEqual(await verifyFrozenManifest(corpusRoot, loadManifest(name)), [])
		})

		it(`${name} baseline fingerprint matches the pinned digest`, () => {
			const manifest = loadManifest(name)
			assert.strictEqual(baselineFingerprint(manifest.cases, manifest.baselineVersion), BASELINE_DIGESTS[name])
		})
	}
})

describe('regenerateManifest — the baseline is add-only', () => {
	it('is a no-op over baseline entries on the honest tree', async () => {
		for (const name of suites) {
			const prior = loadManifest(name)
			const next = await regenerateManifest(corpusRoot, prior, prior.specVersion)
			const baselineOf = (m: SuiteManifest) =>
				m.cases.filter((c) => c.since === m.baselineVersion)
			assert.deepStrictEqual(baselineOf(next), baselineOf(prior))
			assert.strictEqual(next.baselineCaseCount, prior.baselineCaseCount)
		}
	})

	it('throws instead of absorbing an edited baseline case file', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'lima-manifest-freeze-'))
		try {
			cpSync(join(corpusRoot, 'core'), join(dir, 'core'), { recursive: true })
			cpSync(join(corpusRoot, 'references'), join(dir, 'references'), { recursive: true })

			const prior = loadManifest('core-1.0')
			const victim = prior.cases.find((c) => c.since === prior.baselineVersion)!
			const victimPath = join(dir, victim.path)
			const doc = JSON.parse(readFileSync(victimPath, 'utf8'))
			doc.description = `${doc.description ?? ''} (tampered)`
			writeFileSync(victimPath, JSON.stringify(doc, null, 2) + '\n')

			await assert.rejects(regenerateManifest(dir, prior, '1.0.5'),
				{ message: /baseline case changed on disk/ },
			)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('throws when the prior manifest itself carries a tampered baseline', async () => {
		const prior = loadManifest('core-1.0')
		const tampered: SuiteManifest = {
			...prior,
			cases: prior.cases.map((c, i) =>
				i === 0 ? { ...c, sha256: 'deadbeef'.repeat(8) } : c,
			),
		}
		await assert.rejects(regenerateManifest(corpusRoot, tampered, '1.0.5'),
			{ message: /baseline case changed on disk|baseline fingerprint/ },
		)
	})
})

describe('verifyFrozenManifest — pinned baseline digest', () => {
	it('reports a fingerprint mismatch for a doctored baseline entry', async () => {
		const prior = loadManifest('core-1.0')
		const doctored: SuiteManifest = {
			...prior,
			cases: prior.cases.map((c) =>
				c.since === prior.baselineVersion && c.path === prior.cases[0]!.path
					? { ...c, sha256: '0'.repeat(64) }
					: c,
			),
		}
		const errors = await verifyFrozenManifest(corpusRoot, doctored)
		assert.strictEqual(errors.some((e) => /baseline fingerprint .* does not match the pinned digest/.test(e)), true)
	})
})
