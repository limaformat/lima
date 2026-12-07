import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { CORE_SCHEMA, load, timestampTag, YAMLException } from 'js-yaml'
import { LimaError, parseCore } from '../../js/src/index.ts'
import { generatedDocuments, type FrontmatterDocument } from './frontmatter-generator.ts'

const schema = CORE_SCHEMA.withTags(timestampTag)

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
	'slash in a key': ['deck/level: 4'],
	'exclamation in a key': ['launch!: now'],
	'space in a key': ['deck level: upper'],
	'multiline flow': ['colors: [red,\n  blue]', 'legend: {red: warm,\n  blue: cool}'],
	'continued plain text': ['title: quiet\n  lake'],
	'duplicate keys': ['side: east\nside: west'],
	'empty document': [''],
}

function jsonValue(value: unknown): unknown {
	if (value instanceof Date) return value.getTime()
	if (Array.isArray(value)) return value.map(jsonValue)
	if (value !== null && typeof value === 'object')
		return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, jsonValue(member)]))
	return value === 0 ? 0 : value
}

function compareDocuments(label: string, inputs: Iterable<FrontmatterDocument>) {
	test('strict Core against YAML, ' + label, () => {
		const limaErrors: Record<string, number> = {}
		let same = 0, referenceErrors = 0, lineJoinAdditions = 0, differences = 0, index = 0
		let first: { index: number; source: string; actual: unknown; expected: unknown } | undefined
		for (const { source, usesLineJoin } of inputs) {
			index++
			if (usesLineJoin) {
				lineJoinAdditions++
				continue
			}
			let yaml: unknown, lima: unknown
			try {
				yaml = load(source, { schema })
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
			const actual = jsonValue(lima), expected = jsonValue(yaml)
			if (isDeepStrictEqual(actual, expected)) same++
			else {
				differences++
				first ??= { index, source, actual, expected }
			}
		}
		console.log(label, JSON.stringify({ same, limaErrors, referenceErrors, lineJoinAdditions, differences }))
		if (first) assert.deepStrictEqual(first.actual, first.expected,
			`${label}, document ${first.index}, input ${JSON.stringify(first.source)}`)
	})
}

for (const [label, inputs] of Object.entries(examples)) compareDocuments(label, inputs.map(source => ({ source })))
compareDocuments('literal continuation', [
	{ source: 'caption: |\n  red\n  ^^blue\n', usesLineJoin: true },
	{ source: 'caption: |-\n  red\n  ^^blue\n', usesLineJoin: true },
])
for (const seed of [13, 37, 61, 97]) compareDocuments('generated seed ' + seed, generatedDocuments(seed, 768))
