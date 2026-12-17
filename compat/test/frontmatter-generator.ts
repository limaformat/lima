import { seededRng } from '../../corpus/runner/src/seeded-rng.ts'

const scalars = [
	'null', '~', 'true', 'false', 'True', 'NULL', '09', '-18', '0o13', '0x1c', '+12',
	'-0.0', '3.75', '.5', '12.', '4e-3', '.inf', '-.Inf', '.NaN', 'yes', 'off',
	'2032-02-29', '2031-02-29', '2032-08-03T08:45:14Z', '2032-08-03T08:45+02:30',
	'?\u00a0 b', '2032-08-03 08:45:14 -0230', '2032-08-03T08:45:14.25Z', 'west#ridge', 'left:right',
	"pilot's map", '樹と山', '"chapter: 樹 #4"', "'it''s quiet'", '"a \\"quote\\""',
]

const wideSpaces = ['\u00a0', '\u2009', '\u202f', '\u3000', '\ufeff']
const typedKeys = ['01', '0x1F', '1e3', '3.50', 'True', 'NULL', '2032-02-29', '2032', 'true', 'null']

export interface FrontmatterDocument {
	source: string
	usesLineJoin?: boolean
}

export function* generatedDocuments(seed: number, count: number): Generator<FrontmatterDocument> {
	const random = seededRng(seed)
	const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
	let usesLineJoin = false

	function inline(depth: number): string {
		if (depth === 0 || random() < 0.6) {
			const scalar = pick(scalars)
			if (random() < 0.75) return scalar
			switch (pick(['leading', 'trailing', 'hash', 'indicator'])) {
				case 'leading': return pick(wideSpaces) + scalar
				case 'trailing': return scalar + pick(wideSpaces)
				case 'hash': return scalar + pick(wideSpaces) + '#note'
				default: return pick(['?', '? label', '|', '|-'])
			}
		}
		const left = inline(depth - 1), right = inline(depth - 1)
		switch (pick(['sequence', 'mapping', 'pair'])) {
			case 'sequence': return `[${left}, ${right}]`
			case 'pair': return `[${left}, ${pick(['field: ' + right, 'field:', '? ' + right])}]`
			default: return `{${pick(['left', 'port/left', ...typedKeys])}: ${left}, right: ${right}}`
		}
	}

	function fields(indent: string, depth: number): string[] {
		const lines: string[] = []
		const width = pick([1, 2, 3])
		for (let i = 0; i < width; i++) {
			const key = random() < 0.8 ? pick([`topic${i}`, `山${i}`, `deck/${i}`, `"section / ${i}"`])
				: pick([pick(typedKeys), 'field' + pick(wideSpaces), '? field'])
			const field = indent + key + ':'
			if (random() < 0.25) lines.push(indent + '# detail')
			switch (depth === 0 ? 'inline' : pick(['inline', 'mapping', 'sequence', 'literal'])) {
				case 'inline':
					lines.push(field + ' ' + inline(depth) + pick(['', ' # detail']))
					break
				case 'mapping':
					lines.push(field, ...fields(indent + '  ', depth - 1))
					break
				case 'sequence':
					lines.push(field, indent + '  -' + pick([' ', ' ', pick(wideSpaces)]) + inline(1), indent + '  - ' + inline(1))
					break
				case 'literal': {
					lines.push(field + pick([' |', ' |-']))
					if (random() < 0.2) lines.push(indent + pick([' \t', '    ']))
					for (const text of [pick(['ridge', '葉 #', 'stone:']), pick(['^^more', 'end', ''])]) {
						if (text.startsWith('^^')) usesLineJoin = true
						lines.push(indent + '  ' + text + pick(['', '  ', '\t ', ' \t']))
					}
					const suffix = pick(['', '\t# detail', ' # detail', ' field: value', ' continuation', ' \t'])
					if (suffix) lines.push(indent + suffix)
					break
				}
			}
		}
		return lines
	}

	for (let i = 0; i < count; i++) {
		const newline = pick(['\n', '\r\n', '\r'])
		usesLineJoin = false
		const source = fields('', pick([0, 1, 2])).join(newline) + pick(['', newline])
		yield { source, usesLineJoin }
	}
}
