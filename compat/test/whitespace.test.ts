import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LimaError, parseCore } from '../../js/src/index.ts'
import { comparisonValue, readReferenceYaml, YAMLException } from '../src/reference-yaml.ts'
import { combinedDocuments } from './combining-generator.ts'

// §1 wide whitespace: whitespace other than space, tab and the line breaks.
const WIDE = /[\u000b\u000c\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g
// This binding's message for a report of wide whitespace.
const WHITESPACE_REPORT = /^Lima: U\+[0-9A-F]{4,6} in structural whitespace/

// Non-strict Lima reads wide whitespace as YAML does (§1), so where js-yaml accepts a document that Lima reads with
// whitespace reports only, their values agree. Some Lima recoveries report nothing, such as a skipped line with a
// malformed key or the whole-string fallback of a flow mapping member without a separator. Apart from its reports and
// key recognition wide whitespace is inert text, so a document counts only if strict Lima accepts it with each wide
// character replaced by a letter. The generator keeps wide whitespace out of the inside of names, where a letter would
// be valid and wide whitespace, like a space, is not. js-yaml drops a leading U+FEFF as a byte order mark, which Lima
// keeps as text (§2), so such documents are left out.
function compareWhitespace(seed: number, count: number, minimumCompared: number) {
	test(`non-strict Core against YAML with wide whitespace, seed ${seed}`, () => {
		const tally = { documents: 0, leadingByteOrderMark: 0, otherRecovery: 0, yamlRefuses: 0, compared: 0 }
		const refusals: Record<string, number> = {}
		for (const source of combinedDocuments(seed, count)) {
			tally.documents++
			if (source.startsWith('\ufeff')) {
				tally.leadingByteOrderMark++
				continue
			}
			const reports: string[] = []
			let lima: unknown
			try {
				parseCore(source.replace(WIDE, 'w'))
				lima = parseCore(source, { strict: false, onWarning: ({ message }) => reports.push(message) })
			} catch (error) {
				if (!(error instanceof LimaError)) throw error
				tally.otherRecovery++
				continue
			}
			if (!reports.every(message => WHITESPACE_REPORT.test(message))) {
				tally.otherRecovery++
				continue
			}
			let yaml: unknown
			try {
				yaml = readReferenceYaml(source)
			} catch (error) {
				if (!(error instanceof YAMLException)) throw error
				tally.yamlRefuses++
				refusals[error.reason] = (refusals[error.reason] ?? 0) + 1
				continue
			}
			tally.compared++
			// js-yaml reads an empty document as null, Lima as an empty mapping.
			assert.deepStrictEqual(comparisonValue(lima), comparisonValue(yaml ?? {}), `seed ${seed}, input ${JSON.stringify(source)}`)
		}
		console.log(`wide whitespace seed ${seed}`, JSON.stringify({ ...tally, refusals }))
		assert.ok(tally.compared >= minimumCompared, `seed ${seed} needs ${minimumCompared} comparisons`)
	})
}

const gateCount = 2500
const count = Number(process.env.LIMA_WHITESPACE_DOCUMENTS_PER_SEED ?? gateCount)
assert.ok(Number.isSafeInteger(count) && count > 0, 'LIMA_WHITESPACE_DOCUMENTS_PER_SEED must be a positive safe integer')
for (const seed of [13, 37, 61, 97]) compareWhitespace(seed, count, count >= gateCount ? 300 : 0)
