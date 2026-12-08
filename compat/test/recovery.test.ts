import assert from 'node:assert/strict'
import { test } from 'node:test'
import { differentialDocuments } from '../../corpus/runner/src/lima-2/differential.ts'
import { decodeMapping } from '../../corpus/runner/src/lima-2/fixture.ts'
import { hostValue } from '../../corpus/runner/src/lima-2/wire.ts'
import { LimaError, parse, parseCore } from '../../js/src/index.ts'

// Lima §10. Every recovery warns. Over the documents of the cross-reader differential, with references and partials:
// a non-strict call that reports no warning returns exactly what strict mode returns, and a non-strict call that
// returns where strict mode refuses has reported at least one warning.
function everyRecoveryWarns(seed: number, count: number) {
	test(`a non-strict reading differs from strict mode only with a warning, seed ${seed}`, () => {
		const tally = { calls: 0, sameWithoutWarning: 0, recoveredWithWarning: 0, refusedInBoth: 0 }
		for (const { document, partials } of differentialDocuments(seed, count)) {
			const supplied = hostValue(decodeMapping(partials, 'partials', true)) as Record<string, unknown>
			for (const read of [
				(options: object) => parse(document, { ...options, partials: supplied }),
				(options: object) => parseCore(document, options),
			]) {
				tally.calls++
				const context = `seed ${seed}, input ${JSON.stringify(document)}`
				let warnings = 0
				let recovered: unknown
				try {
					recovered = read({ strict: false, onWarning: () => { warnings++ } })
				} catch (error) {
					if (!(error instanceof LimaError)) throw error
					// A condition that throws in both modes, or after a recovery that strict mode refuses first.
					assert.throws(() => read({}), LimaError, context)
					tally.refusedInBoth++
					continue
				}
				if (warnings === 0) {
					assert.deepStrictEqual(read({}), recovered, context)
					tally.sameWithoutWarning++
				} else {
					assert.throws(() => read({}), LimaError, context)
					tally.recoveredWithWarning++
				}
			}
		}
		console.log(`every recovery warns seed ${seed}`, JSON.stringify(tally))
		assert.ok(tally.sameWithoutWarning * 20 >= tally.calls && tally.recoveredWithWarning * 4 >= tally.calls)
	})
}

const count = Number(process.env.LIMA_RECOVERY_DOCUMENTS_PER_SEED ?? 1000)
assert.ok(Number.isSafeInteger(count) && count >= 100, 'LIMA_RECOVERY_DOCUMENTS_PER_SEED must be a safe integer of at least 100')
for (const seed of [13, 37, 61, 97]) everyRecoveryWarns(seed, count)
