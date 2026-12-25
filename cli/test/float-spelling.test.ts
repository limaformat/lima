import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { findingsOf, inTree, lima, page } from './run.ts'

// A spelling with the number it reads as, where a number does not keep the spelling: a fractional part that ends in
// 0, or a decimal that binary64 does not hold. The other spellings are another notation of the decimal that the
// number has, and are fine.
const spellings: [spelling: string, read?: string][] = [
	['1.0', '1'], ['1.10', '1.1'], ['2.50', '2.5'], ['1.20e3', '1200'], ['1.0000000000000001', '1'],
	['0.5'], ['0.1'], ['.5'], ['1e03'],
	['-2.50', '-2.5'], ['0.0', '0'], ['.50', '0.5'], ['100.0e-2', '1'], ['1.50E+30', '1.5e30'],
	['123456789012345678.5', '123456789012345680'], ['0.1000000000000000055511151231257827', '0.1'],
	['-0.25'], ['1e21'], ['1.5e-7'], ['0.000001'], ['100e-2'], ['1E3'], ['0.30000000000000004'], ['-0e0'], ['5e-324'],
]

// A float in each place of a value, as the lines of a member with a key of three characters, and where the float
// stands in them: the row after the first line, and the column.
const places: [name: string, member: (key: string, spelling: string) => string[], row: number, column: number][] = [
	['a block mapping', (key, spelling) => [`${key}: ${spelling}`], 0, 6],
	['a flow sequence', (key, spelling) => [`${key}: [a, ${spelling}, b]`], 0, 10],
	['a sequence item', (key, spelling) => [`${key}:`, `  - ${spelling}`], 1, 5],
	['a flow mapping', (key, spelling) => [`${key}: {k: ${spelling}}`], 0, 10],
]

const floatFindings = (lines: string[]) => inTree({ 'a.md': page(...lines) }, root => {
	const run = lima(root, 'check', '--format', 'json')
	assert.deepStrictEqual([run.status, run.stderr], [0, ''])
	return findingsOf(run).filter(finding => finding.ruleId === 'lint/float-spelling')
})

describe('lint/float-spelling', () => {
	for (const [name, member, row, column] of places) {
		test(`warns once, at its start, of each float in ${name} whose spelling a number does not keep, and of no other`, () => {
			const members = spellings.map(([spelling], index) => member(`k${String(index).padStart(2, '0')}`, spelling))
			const expected = spellings.flatMap(([spelling, read], index) => read === undefined ? [] : [{
				// The front matter starts at line 2 of the file, and every member has as many lines as the first.
				file: 'a.md', line: 2 + index * members[0].length + row, column, severity: 'warning', ruleId: 'lint/float-spelling',
				message: `${spelling} reads as the number ${read}`, hint: `Quote the value if its spelling matters: "${spelling}"`,
			}])
			assert.deepStrictEqual(floatFindings(members.flat()), expected)
		})
	}

	// An independent reference for the comparison of decimals, which shares no code with the rule: a decimal as a
	// fraction of whole numbers, compared by cross multiplication. The spellings come from a fixed sequence of numbers.
	test('agrees with a reference that compares the decimals as exact fractions, on generated spellings', () => {
		const exact = (spelling: string): [numerator: bigint, power: number] => {
			const [mantissa, exponent = '0'] = spelling.toLowerCase().split('e')
			const [whole, fraction = ''] = mantissa.replace('-', '').split('.')
			return [BigInt(whole + fraction), Number(exponent) - fraction.length]
		}
		const sameNumber = (a: string, b: string) => {
			const [[n, p], [m, q]] = [exact(a), exact(b)]
			return n * 10n ** BigInt(p - Math.min(p, q)) === m * 10n ** BigInt(q - Math.min(p, q))
		}
		const warns = (spelling: string) => /\.[0-9]*0(?:e|$)/i.test(spelling) || !sameNumber(spelling, String(Number(spelling)))

		let state = 2026
		const below = (bound: number) => (state = (state * 48271) % 2147483647) % bound
		const digits = (count: number) => Array.from({ length: count }, () => '0123456789'[below(10)]).join('')
		const spelling = () => {
			const whole = ['', '0', String(1 + below(9)) + digits(below(19))][below(3)]
			const fraction = whole === '' || below(4) ? '.' + digits(1 + below(18)) : ''
			const exponent = fraction === '' || below(3) === 0 ? 'eE'[below(2)] + ['', '+', '-'][below(3)] + digits(1 + below(2)) : ''
			return ['', '-'][below(2)] + whole + fraction + exponent
		}
		const rows = Array.from({ length: 100 }, () => Array.from({ length: 8 }, spelling))
		const expected = rows.flatMap((row, index) => {
			let column = 'k00: ['.length + 1
			return row.flatMap(item => {
				const place = { line: 2 + index, column }
				column += item.length + ', '.length
				return warns(item) ? [place] : []
			})
		})
		assert.ok(expected.length > 100 && expected.length < 700, 'the spellings are of both kinds')
		const found = floatFindings(rows.map((row, index) => `k${String(index).padStart(2, '0')}: [${row.join(', ')}]`))
		assert.deepStrictEqual(found.map(({ line, column }) => ({ line, column })), expected)
	})

	test('reads values only: no quoted string, key, comment, block text, integer, or number that Core keeps as text', () => {
		assert.deepStrictEqual(floatFindings([
			'double: "1.10"',
			"single: '1.10'",
			'1.10: key',
			'"2.50": quoted key',
			'comment: x # 1.10',
			'# 1.10',
			'literal: |',
			'  1.10',
			'text: version 1.10',
			'list: ["1.0", \'2.50\']',
			'integer: 10',
			'overflow: 1.0e999',
			'yaml: 1.e3',
		]), [])
	})

	// §6 step 6. Core reads a float of YAML with a plus sign, or with a point and no digit after it, and the rule
	// reads its spelling as any other: the digits after the point are what a number does not keep.
	test('reads the floats of YAML that Core converts by the same rule', () => {
		const lines = ['a: +1.5', 'b: 1.', 'c: -1.', 'd: +10.', 'e: +1.50', 'f: +1.0', 'g: +0.10', 'h: +3', 'i: 0x10']
		assert.deepStrictEqual(floatFindings(lines).map(({ line, column, message, hint }) => [line, column, message, hint]), [
			[6, 4, '+1.50 reads as the number 1.5', 'Quote the value if its spelling matters: "+1.50"'],
			[7, 4, '+1.0 reads as the number 1', 'Quote the value if its spelling matters: "+1.0"'],
			[8, 4, '+0.10 reads as the number 0.1', 'Quote the value if its spelling matters: "+0.10"'],
		])
	})
})
