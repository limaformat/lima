import { float, int, ordered, type FixtureValue } from './fixture.ts'
import { loadWriterCase, writerMaxima, type WriterCase } from './writer-fixture.ts'

const line = (text: string) => text + '\n'
const quoted = (text: string) => `"${text}"`

// Goldens for pairs are given as text tokens or as literal body lines. The generator only places them in blocks.
const plainNeighbors = [
	['_start', '_start'], ['3D', '"3D"'], ['É', 'É'], ['Ⅷ', 'Ⅷ'], ['𐐀', '𐐀'], ['\u0301e', '"\u0301e"'],
	['a:b', 'a:b'], ['a: b', '"a: b"'], ['a:', '"a:"'], ['a:\u3000b', 'a:\u3000b'],
	['a#b', 'a#b'], ['a #b', '"a #b"'], ['a\u3000#b', '"a\u3000#b"'], ['a\u3000b', 'a\u3000b'],
	['a', 'a'], [' a', '" a"'], ['a ', '"a "'], ['a\u1680', '"a\u1680"'], ['\u2000a', '"\u2000a"'],
	['nO', 'nO'], ['No', '"No"'], ['zero', 'zero'], ['0', '"0"'], ['NaN', 'NaN'], ['.NaN', '".NaN"'],
	['a [b]', 'a [b]'], ['[b]', '"[b]"'], ['a·b', 'a·b'], ['$x', '$x'], ['${b}', '${b}'], ['$$', '$$'],
	['', '""'], ['a"b', 'a"b'], ['a\\b', 'a\\b'], ['a%!', 'a%!'], ['? x', '"? x"'], ['---', '"---"'],
] as const

const keyNeighbors = [
	['a:b', 'a:b'], ['a:', '"a:"'], ['a:b:c', 'a:b:c'], ['a-b*c·d', 'a-b*c·d'], ['a.b', '"a.b"'],
	['a b', '"a b"'], ['a/b', 'a/b'], ['/a', '"/a"'], ['Ⅷ', 'Ⅷ'], ['111', '"111"'], ['e\u0301', 'e\u0301'], ['é', 'é'],
	['\u0301e', '"\u0301e"'], ['𐐀', '𐐀'], ['𐐀😀', '"𐐀😀"'], ['$x', '"$x"'], ['__proto__', '__proto__'],
] as const

const literalNeighbors = [
	['a\nb', '|-', ['a', 'b']], ['a\nb\n', '|', ['a', 'b']], ['a\n', '|', ['a']],
	['\na\n\n  b\n# last', '|-', ['', 'a', '', '  b', '# last']], ['# first\n\u3000\n---', '|-', ['# first', '\u3000', '---']],
	['a\n  ^^b', '|-', ['a', '  ^^b']], ['a\n^^b', '"a\\n^^b"'], ['^^a\nb', '"^^a\\nb"'],
	[' a\nb', '" a\\nb"'], ['\n a\nb', '"\\n a\\nb"'], ['a \nb', '"a \\nb"'], ['a\nb ', '"a\\nb "'],
	['a\n \nb', '"a\\n \\nb"'], ['a\n\n', '"a\\n\\n"'], ['\n', '"\\n"'], ['a\r\nb', '"a\\r\\nb"'],
	['a\n\tb', '"a\\n\\tb"'], ['a\n\u00a0b', '"a\\n\\u00A0b"'], ['a\n\u2028b', '"a\\n\\u2028b"'],
] as const

// The neighbors of each required escape range, with all the short spellings and representatives inside ranges.
const literalCodePoints = [0x20, 0x21, 0x23, 0x27, 0x2f, 0x5b, 0x5d, 0x7e, 0xa1, 0x2027, 0x202a,
	0xfefe, 0xff00, 0xfffd, 0x10000, 0x1f600, 0x10ffff]
const hexEscapes = [0x00, 0x01, 0x07, 0x0b, 0x0e, 0x1e, 0x1f, 0x7f, 0x80, 0x85, 0x9f, 0xa0,
	0x2028, 0x2029, 0xfeff, 0xfffe, 0xffff]
const shortEscapes = [['"', '\\"'], ['\\', '\\\\'], ['\b', '\\b'], ['\t', '\\t'], ['\n', '\\n'], ['\f', '\\f'], ['\r', '\\r']]

function binary64Samples(): number[] {
	const bits = new DataView(new ArrayBuffer(8))
	let state = 0x1273_1234_5678_a9bcn
	return Array.from({ length: 4096 }, () => {
		state = BigInt.asUintN(64, state ^ state << 13n)
		state ^= state >> 7n
		state = BigInt.asUintN(64, state ^ state << 17n)
		bits.setBigUint64(0, state)
		return bits.getFloat64(0)
	}).filter(Number.isFinite)
}

const floatSpelling = (sample: number) => /[.e]/.test(String(sample)) ? String(sample) : `${sample}.0`

export function generatedWriterCases(): WriterCase[] {
	const cases: WriterCase[] = []
	const add = (name: string, rules: string[], writer: unknown) => cases.push(loadWriterCase({
		id: `generated-write-${name}`, specVersion: '2.4', rules, writer,
	}))
	const success = (name: string, rule: string, value: FixtureValue, text: string) =>
		add(name, [rule], { args: [value], expect: { text } })
	const inline = (name: string, rule: string, value: string, spelling: string) => success(name, rule,
		{ v: value, list: [value, { head: value, tail: value }] },
		`v: ${spelling}\nlist:\n  - ${spelling}\n  - head: ${spelling}\n    tail: ${spelling}\n`)
	for (const [i, [value, spelling]] of plainNeighbors.entries())
		inline(`plain-${i}`, '13/step-5.9/write-a-string-value', value, spelling)
	for (const [i, [key, spelling]] of keyNeighbors.entries())
		success(`key-${i}`, '13/step-5.8/write-a-key-plain', ordered([[key, null]]), `${spelling}: null\n`)
	const escapes: readonly (readonly string[])[] = [
		...literalCodePoints.map(point => [String.fromCodePoint(point), String.fromCodePoint(point)]),
		...hexEscapes.map(point => [String.fromCodePoint(point), '\\u' + point.toString(16).toUpperCase().padStart(4, '0')]),
		...shortEscapes,
	]
	for (const [i, [character, token]] of escapes.entries()) {
		// A leading indicator forces quotes. The space before a candidate LF also makes it ineligible for a literal.
		const value = `! ${character}x`
		const spelling = quoted(`! ${token}x`)
		inline(`escape-${i}`, '13/step-5.10/enclose-quoted-text-in', value, spelling)
		success(`escape-key-${i}`, '13/step-5.10/enclose-quoted-text-in', ordered([[value, null]]), `${spelling}: null\n`)
	}
	for (const [i, [value, header, body]] of literalNeighbors.entries()) {
		const place = (indent: string) => body?.map(s => line(s ? indent + s : '')).join('') ?? ''
		success(`literal-${i}`, '13/step-6.1/admit-a-literal-only', { v: value, list: [{ head: value, tail: value }] },
			`v: ${header}\n${place('  ')}list:\n  - head: ${header}\n${place('      ')}    tail: ${header}\n${place('      ')}`)
	}
	const floatNeighbors: [string, string][] = [
		['9.999999999999997e-7', '9.999999999999997e-7'], ['1e-6', '0.000001'], ['1.0000000000000002e-6', '0.0000010000000000000002'],
		['999999999999999900000.0', '999999999999999900000.0'], ['1e21', '1e21'], ['1.0000000000000001e21', '1.0000000000000001e21'],
		['9007199254740990.0', '9007199254740990.0'], ['9007199254740991.0', '9007199254740991.0'],
		['9007199254740992.0', '9007199254740992.0'], ['9007199254740994.0', '9007199254740994.0'],
		['5e-324', '5e-324'], ['1e-323', '1e-323'], ['1.7976931348623155e308', '1.7976931348623155e308'],
		['1.7976931348623157e308', '1.7976931348623157e308'], ['1000000000000000.25', '1000000000000000.2'],
	]
	const floatSeries = (name: string, values: [string, string][]) => success(name, '13/step-4.3/spell-a-float-using',
		{ v: values.map(([input]) => float(input)) }, `v:\n${values.map(([, output]) => `  - ${output}\n`).join('')}`)
	floatSeries('float-neighbors', floatNeighbors.flatMap(([input, output]) => [[input, output], [`-${input}`, `-${output}`]]))
	const samples = binary64Samples()
	for (let start = 0; start < samples.length; start += 32) {
		floatSeries(`binary64-${start}`, samples.slice(start, start + 32).map(sample => {
			const spelling = floatSpelling(sample)
			return [spelling, spelling.replace('e+', 'e')]
		}))
	}
	const windows = ['0004-02-29', '0050-03-01', '1900-03-01', '2000-02-29', '2024-01-01', '9999-12-31']
	for (const [index, day] of windows.entries()) {
		const midnight = new Date(`${day}T00:00:00Z`).getTime()
		const seconds = [-1000, 0, 1000].map(offset => new Date(midnight + offset).toISOString().replace('.000Z', 'Z'))
		success(`midnight-${index}`, '13/step-4.5/spell-an-instant-at', { v: seconds.map(value => ({ $type: 'instant', value })) },
			`v:\n  - ${seconds[0]}\n  - ${day}\n  - ${seconds[2]}\n`)
	}
	for (const [bound, rule] of [
		['root entries', '1.2/count-the-root-entries'], ['depth', '2.3/refuse-excess-container-depth'],
		['key length', '2.16/limit-keys-and-string'], ['string length', '2.16/limit-keys-and-string'],
		['UTF-8 bytes', '2.29/charge-each-physical-line'],
	] as const) {
		add(`${bound.toLowerCase().replaceAll(' ', '-')}-below`, [`13/step-${rule}`], {
			generator: { name: 'writer-boundary', parameters: { bound, offset: '-1' } }, expect: { generatedText: true },
		})
	}
	const multibyte = '𐐀'.repeat((writerMaxima['UTF-8 bytes'] - 4) / 4)
	for (const [name, value] of [['below', multibyte.slice(2) + '漢'], ['at', multibyte]])
		success(`multibyte-${name}`, '13/step-2.29/charge-each-physical-line', { v: value }, `v: ${value}\n`)
	add('multibyte-above', ['13/step-2.29/charge-each-physical-line'], {
		args: [ordered([['v', multibyte + 'a'], ['later', [[null]]]])], expect: { error: { code: 'RESOURCE_LIMIT', path: [] } },
	})
	add('multibyte-above-on-final-line', ['13/step-2.29/charge-each-physical-line'], {
		args: [{ v: multibyte + 'a' }], expect: { error: { code: 'RESOURCE_LIMIT', path: [] } },
	})
	add('overflow-on-parent-header', ['13/step-2.31/emit-a-child-block'], {
		args: [ordered([['v', multibyte], ['later', { bad: { $type: 'host-number', value: 'nan' } }]])],
		expect: { error: { code: 'RESOURCE_LIMIT', path: [] } },
	})
	add('overflow-on-sequence-header', ['13/step-2.31/emit-a-child-block'], {
		args: [ordered([['v', multibyte], ['s', [{ $type: 'host-number', value: 'nan' }]]])],
		expect: { error: { code: 'RESOURCE_LIMIT', path: [] } },
	})
	// Leave eight bytes for the literal header so the first body line exceeds the limit.
	add('overflow-on-literal-body', ['13/step-2.29/charge-each-physical-line', '13/step-2.32/report-resource-limit-at'], {
		args: [ordered([['v', multibyte.slice(0, -4)], ['tail', 'a\n']])],
		expect: { error: { code: 'RESOURCE_LIMIT', path: [] } },
	})
	add('invalid-value-before-emission', ['13/step-2.30/validate-the-current-key'], {
		args: [ordered([['v', multibyte], ['later', '\udfff']])], expect: { error: { code: 'INVALID_VALUE', path: ['later'] } },
	})
	add('nonfinite-value-before-emission', ['13/step-2.30/validate-the-current-key'], {
		args: [ordered([['v', multibyte], ['later', { $type: 'host-number', value: 'nan' }]])],
		expect: { error: { code: 'INVALID_VALUE', path: ['later'] } },
	})
	add('first-depth-first-failure', ['13/step-1.9/report-the-first-failure'], {
		args: [ordered([['z', { inner: [[null]] }], ['a', [[null]]]])],
		expect: { error: { code: 'INVALID_VALUE', path: ['z', 'inner', int('0')] } },
	})
	add('second-item-path', ['13/step-1.10/give-a-writer-error', '13/step-2.28/report-scalar-failures-at'], {
		args: [{ s: [int('1'), { $type: 'host-number', value: 'nan' }] }],
		expect: { error: { code: 'INVALID_VALUE', path: ['s', int('1')] } },
	})
	const nest = (levels: number, leaf: FixtureValue) =>
		Array.from({ length: levels }).reduce<FixtureValue>(child => ({ k: child }), leaf)
	const depth = writerMaxima.depth
	const mappingLines = Array.from({ length: depth }, (_, i) => `${'  '.repeat(i)}${i === 0 ? 'v' : 'k'}:`).join('\n')
	success('mapping-at-depth-after-sequence', '13/step-2.3/refuse-excess-container-depth',
		ordered([['s', [int('1')]], ['v', nest(depth - 1, {})]]), `s:\n  - 1\n${mappingLines} {}\n`)
	success('sequence-at-depth', '13/step-2.3/refuse-excess-container-depth',
		{ v: nest(depth - 1, [int('1')]) }, `${mappingLines}\n${'  '.repeat(depth)}- 1\n`)
	for (const [name, items] of [['empty', []], ['nonempty', [int('1')]]] as const)
		add(`depth-above-${name}-sequence`, ['13/step-2.3/refuse-excess-container-depth'], {
			args: [{ v: nest(depth, [...items]) }],
			expect: { error: { code: 'RESOURCE_LIMIT', path: ['v', ...Array<string>(depth).fill('k')] } },
		})

	return cases
}
