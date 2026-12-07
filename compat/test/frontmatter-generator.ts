import { seededRng } from '../../corpus/runner/src/differential.ts'

const scalars = [
	'null', '~', 'true', 'false', 'True', 'NULL', '09', '-18', '0o13', '0x1c', '+12',
	'-0.0', '3.75', '.5', '12.', '4e-3', '.inf', '-.Inf', '.NaN', 'yes', 'off',
	'2032-02-29', '2031-02-29', '2032-08-03T08:45:14Z', '2032-08-03T08:45+02:30',
	'2032-08-03 08:45:14 -0230', '2032-08-03T08:45:14.25Z', 'west#ridge', 'left:right',
	"pilot's map", '樹と山', '"chapter: 樹 #4"', "'it''s quiet'", '"a \\"quote\\""',
]

export interface FrontmatterDocument {
	source: string
	usesLineJoin?: boolean
}

export function* generatedDocuments(seed: number, count: number): Generator<FrontmatterDocument> {
	const random = seededRng(seed)
	const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
	let usesLineJoin = false

	function inline(depth: number): string {
		if (depth === 0 || random() < 0.6) return pick(scalars)
		const left = inline(depth - 1), right = inline(depth - 1)
		return random() < 0.5 ? `[${left}, ${right}]` : `{left: ${left}, right: ${right}}`
	}

	function fields(indent: string, depth: number): string[] {
		const lines: string[] = []
		const width = pick([1, 2, 3])
		for (let i = 0; i < width; i++) {
			const key = pick([`topic${i}`, `山${i}`, `"section / ${i}"`])
			const field = indent + key + ':'
			if (random() < 0.25) lines.push(indent + '# detail')
			switch (depth === 0 ? 'inline' : pick(['inline', 'mapping', 'sequence', 'literal'])) {
				case 'inline':
					lines.push(field + ' ' + inline(2) + pick(['', ' # detail']))
					break
				case 'mapping':
					lines.push(field, ...fields(indent + '  ', depth - 1))
					break
				case 'sequence':
					lines.push(field, indent + '  - ' + inline(1), indent + '  - ' + inline(1))
					break
				case 'literal':
					lines.push(field + pick([' |', ' |-']))
					for (const text of [pick(['ridge', '葉 #', 'stone:']), pick(['^^more', 'end', ''])]) {
						if (text.startsWith('^^')) usesLineJoin = true
						lines.push(indent + '  ' + text + pick(['', '  ', '\t ', ' \t']))
					}
					break
			}
		}
		return lines
	}

	for (let i = 0; i < count; i++) {
		const newline = pick(['\n', '\r\n', '\r'])
		usesLineJoin = false
		const source = fields('', 2).join(newline) + pick(['', newline])
		yield { source, usesLineJoin }
	}
}
