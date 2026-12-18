// Documents that combine whitespace other than space and tab with every place where it could change a reading:
// comments, quotes, flow closers both matched and mismatched, keys and separators, sequence items, block scalars
// and line starts, and that leave a quote open for the lines after it. Most of each document is ordinary, so readers
// accept many of them. The same seed gives the same documents on every machine.
import { seededRng } from '../../corpus/runner/src/seeded-rng.ts'

// Lima §1 whitespace other than space, tab and the line breaks. YAML refuses the two controls, so they come rarely.
const WIDE = ['\u00a0', '\u1680', '\u2000', '\u2005', '\u2009', '\u200a', '\u202f', '\u205f', '\u3000', '\ufeff', '\u2028', '\u2029']
const CONTROLS = ['\u000b', '\u000c']

export function* combinedDocuments(seed: number, count: number): Generator<string> {
	const random = seededRng(seed ^ 0xc0b1)
	const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
	const sometimes = (chance: number, text: string) => random() < chance ? text : ''
	const wide = () => random() < 0.05 ? pick(CONTROLS) : pick(WIDE)
	// A gap where padding is usual: mostly padding, sometimes wide whitespace beside or instead of it.
	const gap = () => pick([' ', ' ', ' ', '\t', '', wide(), ' ' + wide(), wide() + ' ', wide() + wide()])
	const edge = (text: string) => sometimes(0.15, wide()) + text + sometimes(0.15, wide())

	const comment = () => pick(['', '', '', ' # note', '\t# note', wide() + '# note', ' ' + wide() + '# note',
		wide() + ' # note', '#tight', ' # a: b', wide() + '#: c'])
	// After a bare key a comment led by wide whitespace removes the separator, so it comes rarely there.
	const bareComment = () => random() < 0.05 ? comment() : pick(['', '', ' # note', '\t# note', ' # a: b', ' ' + wide() + '# note'])
	const plain = () => pick(['text', 'two words', '1', '2.5', 'true', 'null', 'x#y', 'a:b', '2024-03-01', '樹', 'end.'])
	const quoted = () => pick(['"quoted"', '"a #b"', "'single'", "'it''s'", '"a: b"', '""'])
	const scalar = () => edge(random() < 0.3 ? quoted() : plain())

	function flow(depth: number): string {
		const sequence = random() < 0.5
		const items = Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
			const value = depth > 0 && random() < 0.2 ? flow(depth - 1) : scalar()
			return sometimes(0.3, gap()) + (sequence ? value : edge(pick(['k', 'm', '"q"'])) + ':' + gap() + value)
				+ sometimes(0.3, gap())
		})
		const closer = random() < 0.85 ? (sequence ? ']' : '}') : pick([']', '}', ''])
		return (sequence ? '[' : '{') + items.join(',') + closer
	}

	const value = () => random() < 0.3 ? flow(1) : scalar()

	// A value that opens a quote and leaves it to the lines after it (§5.5), under a member indented by indent: what
	// follows the separator or the dash, and those lines. They are indented enough or not, empty, or led by a tab or
	// wide whitespace, they end in padding, a backslash or wide whitespace, and the last closes the quote or does not,
	// with or without text after it.
	function openQuote(indent: string): string[] {
		const delimiter = pick(['"', '"', "'"])
		const text = () => pick(['two words', 'x#y', 'a: b', '- item', '# note', "it''s", '\\"q\\"', '\\e', '${k}', 'back\\\\', '樹', ''])
		const ending = () => pick(['', '', '', ' ', '\t', '\\', ' \\', '\\ ', wide()])
		const lead = () => pick([indent + ' ', indent + '  ', indent + '  ', indent + '    ', indent, indent.slice(1), '\t', indent + ' \t',
			indent + wide(), indent + ' ' + wide()])
		const lines = [delimiter + text() + ending()]
		for (let i = 0; i < Math.floor(random() * 3); i++) lines.push(random() < 0.25 ? pick(['', ' ', indent + '  ', '\t', indent + ' \t']) : lead() + text() + ending())
		lines.push(lead() + text() + pick([delimiter, delimiter, delimiter, delimiter, '', delimiter + delimiter])
			+ pick(['', '', '', ' ', comment(), ' text', wide()]))
		return lines
	}
	const keyNames = ['k', 'name', 'k2', '山', '"quoted key"', "'single key'", '"k"']
	const key = () => edge(pick(keyNames))
	// A separator, rarely spoiled by wide whitespace right after the colon.
	const separator = () => random() < 0.05 ? ':' + wide() : pick([': ', ': ', ': ', ':\t', ': ' + wide(), wide() + ': ', ' : '])

	function block(indent: string, depth: number, lines: string[], used: Set<string>) {
		for (let i = 0; i < 1 + Math.floor(random() * 2); i++) {
			// Duplicate keys only add a warning of their own. The suffix goes inside the quotes and the wide edges: wide
			// whitespace inside a name is, like a space, outside the key grammar, which YAML does not have.
			let spelling = pick(keyNames)
			while (used.has(spelling)) spelling = spelling.replace(/["']?$/, '2$&')
			used.add(spelling)
			const name = edge(spelling)
			const roll = random()
			if (random() < 0.05) lines.push(indent + pick(['', wide(), ' ' + wide(), wide() + '# note', '# note', '  ']))
			if (depth > 0 && roll < 0.25) {
				lines.push(indent + name + ':' + bareComment())
				block(indent + '  ', depth - 1, lines, new Set())
			} else if (depth > 0 && roll < 0.5) {
				lines.push(indent + name + ':' + bareComment())
				for (let j = 0; j < 1 + Math.floor(random() * 3); j++) {
					const dash = indent + '  -' + pick([' ', ' ', ' ', '', wide(), ' ' + wide()])
					if (random() < 0.1) {
						const [first, ...rest] = openQuote(indent + pick(['  ', '    ']))
						lines.push(dash + sometimes(0.3, key() + separator()) + first, ...rest)
					} else lines.push(dash + (random() < 0.3 ? key() + separator() + value() : value()) + comment())
				}
			} else if (roll < 0.65) {
				lines.push(indent + name + ':' + pick([' ', ' ']) + pick(['|', '|-']) + pick(['', '', '', gap(), wide() + '# note']))
				for (let j = 0; j < 1 + Math.floor(random() * 3); j++)
					lines.push(pick([indent + '  ' + edge(plain()), indent + '  ' + wide(), '']))
			} else if (roll < 0.75) {
				const [first, ...rest] = openQuote(indent)
				lines.push(indent + name + separator() + first, ...rest)
			} else {
				lines.push(indent + name + separator() + value() + pick(['', gap()]) + comment())
			}
		}
	}

	for (let n = 0; n < count; n++) {
		const lines: string[] = []
		block('', 2, lines, new Set())
		yield lines.join(pick(['\n', '\n', '\r\n'])) + pick(['', '\n'])
	}
}
