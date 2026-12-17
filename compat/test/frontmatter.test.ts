import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { comparisonValue, readReferenceYaml, YAMLException } from '../src/reference-yaml.ts'
import { LimaError, parseCore } from '../../js/src/index.ts'
import { generatedDocuments, type FrontmatterDocument } from './frontmatter-generator.ts'

const examples = {
	'calendar dates': ['revised: 2036-02-29', 'revised: 2035-02-29'],
	'zoned ISO instants': ['at: 2030-07-12T06:42:18Z', 'at: 2030-07-12T06:42:18+05:30', 'at: 2030-07-12T06:42Z'],
	'space-separated timestamps': ['issued: 2028-04-09 07:15:23 -0430'],
	'folded clip': ['caption: >\n  red kite\n  over water\n'],
	'folded strip': ['caption: >-\n  red kite\n  over water'],
	'literal clip': ['caption: |\n  red  \n    \n  blue\t \n'],
	'literal strip': ['caption: |-\n  red  \n  blue\t  '],
	'literal carets': ['title: "^^red"', 'caption: |-\n  red\n    ^^blue\n'],
	'capitalized booleans': ['ready: True'],
	'leading zero integers': ['edition: 09'],
	'multiline quotes': ['title: "red\n  kite"', "title: 'quiet\n  lake'"],
	'exclamation in a key': ['launch!: now'],
	'space in a key': ['deck level: upper'],
	'multiline flow': ['colors: [red,\n  blue]', 'legend: {red: warm,\n  blue: cool}'],
	'continued plain text': ['title: quiet\n  lake'],
	'duplicate keys': ['side: east\nside: west'],
	'empty document': [''],
}

function compareDocuments(label: string, inputs: Iterable<FrontmatterDocument>, minimumAccepted = 0) {
	test('strict Core against YAML, ' + label, () => {
		const limaErrors: Record<string, number> = {}
		let same = 0, referenceErrors = 0, lineJoinAdditions = 0, index = 0
		for (const { source, usesLineJoin } of inputs) {
			index++
			let yaml: unknown, lima: unknown
			try {
				yaml = readReferenceYaml(source)
			} catch (error) {
				if (!(error instanceof YAMLException)) throw error
				referenceErrors++
				continue
			}
			try {
				lima = parseCore(source, { strict: true })
			} catch (error) {
				if (!(error instanceof LimaError)) throw error
				limaErrors[error.code] = (limaErrors[error.code] ?? 0) + 1
				continue
			}
			const actual = comparisonValue(lima), expected = comparisonValue(yaml)
			const context = `${label}, document ${index}, input ${JSON.stringify(source)}`
			if (usesLineJoin) {
				// Replace the generator's continuation markers with two literal characters.
				// Both readers accepted the original, so both must also read this version.
				const literal = source.replace(/^( *)\^\^/gm, '$1xx')
				assert.notEqual(literal, source, context)
				assert.deepStrictEqual(comparisonValue(parseCore(literal)), comparisonValue(readReferenceYaml(literal)), context)
				if (!isDeepStrictEqual(actual, expected)) {
					lineJoinAdditions++
					continue
				}
			}
			assert.deepStrictEqual(actual, expected, context)
			same++
		}
		console.log(label, JSON.stringify({ same, limaErrors, referenceErrors, lineJoinAdditions }))
		assert.ok(same + lineJoinAdditions >= minimumAccepted, `${label} needs ${minimumAccepted} comparisons`)
	})
}

for (const [label, inputs] of Object.entries(examples)) compareDocuments(label, inputs.map(source => ({ source })))
// A slash in an unquoted key reads as YAML reads it (§3), so both readers accept each of these and they are compared.
const slashKeys = ['deck/level: 4', 'Autor/-in: x', 'crew:\n  deck/level: 4', 'crew:\n  - deck/level: 4',
	'crew: {deck/level: 4}', 'deck/level:c: 4', '2032/02/29: sail', 'http://localhost:', 'log:\n  - http://harbour/a: b',
	'home: http://harbour/a']
compareDocuments('slash in a key', slashKeys.map(source => ({ source })), slashKeys.length)
compareDocuments('literal continuation', [
	{ source: 'caption: |\n  red\n  ^^blue\n', usesLineJoin: true },
	{ source: 'caption: |-\n  red\n  ^^blue\n', usesLineJoin: true },
])
const gateCount = 8192
const count = Number(process.env.LIMA_YAML_DOCUMENTS_PER_SEED ?? gateCount)
assert.ok(Number.isSafeInteger(count) && count > 0, 'LIMA_YAML_DOCUMENTS_PER_SEED must be a positive safe integer')
for (const seed of [13, 37, 61, 97])
	compareDocuments('generated seed ' + seed, generatedDocuments(seed, count), count >= gateCount ? 750 : 0)
