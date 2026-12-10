import assert from 'node:assert/strict'
import { test } from 'node:test'
import { differentialDocuments } from '../../corpus/runner/src/lima-2/differential.ts'
import { checkedInspection } from '../../js/test/inspect-parity.ts'

// The Core inspection reads as non-strict parseCore. Over the documents of the cross-reader differential: its
// diagnostics without what it adds are those of parseCore in order, its value is parseCore's, and every position of a
// diagnostic, of a key and of a scalar agrees with a reading of lines and columns that shares no code with the reader.
function inspectionReadsAsParseCore(seed: number, count: number) {
	test(`the Core inspection reads as non-strict parseCore, seed ${seed}`, () => {
		const tally = { documents: 0, values: 0, keys: 0, scalars: 0, blockScalars: 0, warnings: 0, errors: 0, hints: 0 }
		for (const { document } of differentialDocuments(seed, count)) {
			let inspection
			try {
				inspection = checkedInspection(document)
			} catch (cause) {
				throw new Error(`seed ${seed}, input ${JSON.stringify(document)}`, { cause })
			}
			tally.documents++
			if (inspection.value) tally.values++
			tally.keys += inspection.keys.length
			tally.scalars += inspection.scalars.length
			tally.blockScalars += inspection.scalars.filter(scalar => scalar.span.end.line > scalar.span.start.line).length
			for (const diagnostic of inspection.diagnostics) {
				tally[diagnostic.severity === 'error' ? 'errors' : 'warnings']++
				if (diagnostic.hint !== undefined) tally.hints++
			}
		}
		console.log(`inspection seed ${seed}`, JSON.stringify(tally))
		// The documents reach each part of the comparison.
		assert.ok(tally.values * 2 >= tally.documents && tally.scalars >= tally.documents)
		assert.ok(tally.keys >= tally.documents && tally.blockScalars >= 100)
		assert.ok(tally.warnings >= tally.documents && tally.hints * 4 >= tally.warnings && tally.errors >= 10)
	})
}

for (const seed of [13, 37, 61, 97]) inspectionReadsAsParseCore(seed, 1000)
