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
			MATCH: 15,
			DIVERGE: 1,
			LIMA_ONLY_FAILS: 0,
			YAML_ONLY_FAILS: 0,
			BOTH_FAIL: 0,
		})
		// The one difference is intended (Lima §11): non-strict Lima reads Jekyll's date with an offset that has no
		// colon as the instant Jekyll publishes. js-yaml's timestamp type reads that spelling as text.
		assert.deepStrictEqual(reports.filter(report => report.classification === 'DIVERGE').map(({ file, diffs }) => [file, diffs]),
			[['01-jekyll-minimal.yaml', ['$.date: expected "2023-11-04 09:00:00 -0500", got Date(2023-11-04T14:00:00.000Z)']]])
	})
})
