import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { runCompat, countByClassification } from '../src/run.ts'

const fixturesDir = join(import.meta.dirname, '..', '..', 'fixtures', 'frontmatter-samples')

describe('yaml-compat', () => {
	it('loads every fixture without a load-time error', () => {
		const reports = runCompat(fixturesDir)
		assert.ok(reports.length > 0)
	})

	it('matches the known MATCH/DIVERGE baseline for the current fixture set', () => {
		const reports = runCompat(fixturesDir)
		const counts = countByClassification(reports)
		assert.deepStrictEqual(counts, {
			MATCH: 16,
			DIVERGE: 0,
			LIMA_ONLY_FAILS: 0,
			YAML_ONLY_FAILS: 0,
			BOTH_FAIL: 0,
		})
	})
})
