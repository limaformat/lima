// Documents inside the grammar that non-strict Lima and YAML share. Each is built from forms both readers take to the
// same value, so every document is compared and none is filtered: block mappings and sequences, flow collections,
// literal and folded block scalars, loose date-times, implicit pairs in flow sequences, quoted values that close on a
// later line, the scalars of YAML that non-strict Lima reads with YAML's value, plain key candidates, and wide
// whitespace wherever it is text in both languages. The same seed gives the same documents on every machine.
//
// Left out, because the languages differ there by intent: wide whitespace after a dash or as a whole line, a key
// candidate that is no plain key candidate, a pair without padding after its colon, plain text continued on the next line,
// a join marker in a literal body, and in a quoted value over several lines an escape that §3.1 refuses. Also left
// out is where js-yaml parts from YAML 1.2.2, which Lima follows: a folded `>` body whose last line ends the input
// without a line break, where js-yaml supplies a final break, and in a quoted value over several lines an empty line
// after an escaped line break, which js-yaml drops, a tab on an empty line with too few spaces, which it accepts, and
// a later line that holds only an escaped line break, which it accepts too.
import { seededRng } from '../../corpus/runner/src/seeded-rng.ts'

export interface SharedDocument {
	source: string
	/**
	 * The document for the reference reader. It differs in one place: an offset written without its colon (`+0100`),
	 * which the YAML 1.1 timestamp type reads as text and Lima as Jekyll does (§11), has the colon.
	 */
	yaml: string
	/** The warnings non-strict Lima owes for the six forms it reads as YAML does. */
	folded: number
	loose: number
	pairs: number
	quoted: number
	scalars: number
	plainKeys: number
	/** Those of the plain keys that are the first key of an object item, where the fixer leaves the choice to the author. */
	plainItemKeys: number
	/** The reports of wide whitespace Lima owes: one for each edge of a key, value or item, and for each hash after it. */
	whitespace: number
	/** Loose date-times whose offset has no colon. */
	compactOffsets: number
}

// Lima §1 wide whitespace that YAML accepts in a scalar. U+FEFF comes last: it never starts a document.
const WIDE = [' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', ' ', ' ', '﻿']
// §3 step 4.3. A YAML reader takes U+2028 and U+2029 for line breaks, so neither is at an edge of a plain key candidate.
const PLAIN_KEY_EDGES = WIDE.filter(character => character !== '\u2028' && character !== '\u2029')

const WORDS = ['red kite', 'lake', 'north-west', 'x#y', 'a:b', '樹と山', 'end.', "pilot's map", 'two  spaces']
// §6 step 6. Spellings of YAML with the value that the YAML readers agree on.
const YAML_SCALARS = ['True', 'TRUE', 'False', 'FALSE', 'Null', 'NULL', '+3', '+0', '+10', '+1.5', '+0.5', '1.', '-1.', '+1.', '0.',
	'10.', '0x10', '0x1F', '-0.', '+0.0000001', '1000000000000000000000.']
const NAMES = ['k', 'name', '山', 'k_2', 'x-y', 'a/b']
// §3 step 4. Plain key candidates, each one in a block and in a flow collection, also where a digit, a sign or a point
// comes first.
const PLAIN_KEYS = ['long name', '/docs/a', 'a.b', 'Autor+in', 'x@y', 'a#b', 'é!', '2 words', '1.2.', '-a', '.v', '+v', '0x+5']
const TYPED = ['1', '-18', '2.5', '4e-3', 'true', 'false', 'null', '~', '2032-02-29', '2032-08-03T08:45:14Z', '2032-08-03T08:45:14+02:30']
const QUOTED = ['"quoted"', '"a #b"', "'single'", "'it''s'", '"a: b, c]"', '""', '"tab\\there"', '"\\u00e9 \\"q\\""']
const BODY_LINES = ['red kite', 'over water', '# no comment', 'k: v', '- item', '"quoted" text', 'ends with spaces  ', 'tab\there', 'x']
// The text of one line of a quoted value over several lines, in the spelling of its quotes.
const QUOTED_LINES = {
	'"': ['red kite', 'over water', '# no comment', 'k: v', '- item', "pilot's map", 'tab\\there', '\\u00e9 \\"q\\"', 'ends\\\\', 'x'],
	"'": ['red kite', 'over water', '# no comment', 'k: v', '- item', "it''s", "''", 'back\\slash\\', '"q"', 'x'],
}

// A Lima instant has whole seconds. A loose date-time drops its fraction (§6 step 5), which js-yaml keeps, so a value
// of js-yaml is compared without it.
export function wholeSeconds(value: unknown): unknown {
	if (value instanceof Date) return new Date(Math.floor(value.getTime() / 1000) * 1000)
	if (Array.isArray(value)) return value.map(wholeSeconds)
	if (value !== null && typeof value === 'object')
		return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, wholeSeconds(member)]))
	return value
}

const COMPACT_OFFSET = /([0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)? ?[+-][0-9]{2})([0-9]{2})(?![0-9:])/g

export function* sharedDocuments(seed: number, count: number): Generator<SharedDocument> {
	const random = seededRng(seed ^ 0x5a4ed)
	const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
	const sometimes = (chance: number, text: string) => random() < chance ? text : ''
	const digits = (length: number) => Array.from({ length }, () => Math.floor(random() * 10)).join('')
	const two = (limit: number) => String(Math.floor(random() * limit)).padStart(2, '0')
	let folded = 0, loose = 0, pairs = 0, quoted = 0, scalars = 0, plainKeys = 0, plainItemKeys = 0, compactOffsets = 0, whitespace = 0
	// The first character of a document is never wide: js-yaml drops a leading U+FEFF, and a line of wide whitespace
	// is left out.
	let started = false
	// The last content line of the last folded clip body, which must not be the last line of the input.
	let clipContent = -1
	const wide = (among = WIDE) => pick(started ? among : among.slice(0, -1))
	// Wide whitespace where Lima reports it once (§1): at an edge of a key, a value or an item.
	const reported = (chance: number, after = '', among = WIDE) => {
		if (random() >= chance) return ''
		whitespace++
		return wide(among) + after
	}

	// §6 step 5. Valid components, with each liberty of a loose date-time on its own or together.
	function looseDateTime(): string {
		const zoneHour = Math.floor(random() * 15)
		const zoneMinute = zoneHour === 14 ? '00' : pick(['00', '00', '30', '45', '59'])
		const compact = random() < 0.4
		const zone = random() < 0.3 ? 'Z' : pick(['+', '-']) + String(zoneHour).padStart(2, '0') + (compact ? '' : ':') + zoneMinute
		let spelling: string
		do {
			spelling = `${1971 + Math.floor(random() * 120)}-${two(12).replace('00', '12')}-${two(28).replace('00', '28')}`
				+ pick(['T', ' ', ' ']) + `${two(24)}:${two(60)}:${two(60)}`
				+ sometimes(0.4, '.' + digits(Math.floor(random() * 8))) + sometimes(0.5, ' ') + zone
		// A date-time with none of the liberties is Lima's own spelling and earns no warning.
		} while (/^[0-9-]{10}T[0-9:]{8}(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(spelling))
		loose++
		if (zone !== 'Z' && compact) compactOffsets++
		return spelling
	}

	// A scalar both readers type alike. Wide whitespace at an edge makes any plain scalar text in both.
	function scalar(): string {
		const roll = random()
		if (roll < 0.2) return pick(QUOTED)
		if (roll < 0.35) return looseDateTime()
		const yamlScalar = roll >= 0.6 && roll < 0.7
		const text = roll < 0.6 ? pick(TYPED) : yamlScalar ? pick(YAML_SCALARS)
			: pick(WORDS).replace(' ', () => random() < 0.2 ? wide() : ' ')
		// A hash after wide whitespace starts no comment in either language, and that whitespace is reported. Wide
		// whitespace before such a tail is inside the text. Without a tail it is the trailing edge.
		const tail = reported(0.06, '#tail')
		const spelling = reported(0.12) + text + (tail === '' ? reported(0.12) : sometimes(0.12, wide())) + tail
		// A spelling of YAML alone has YAML's value and its warning (§6 step 6).
		if (yamlScalar && spelling === text) scalars++
		return spelling
	}

	// Padding, a comment or the line end follows a value.
	const tail = (value: string) => value + pick(['', '', '', ' ', ' # note', '\t# note'])

	// §5.5. A quoted value that closes on a later line, as the value of a member at the offset p: what follows the
	// separator or the dash on the opening line, and the lines after it. A later line of text has more than p leading
	// spaces. An empty line has any number of spaces, and padding after them where it has more than p.
	function quotedLines(p: number): string[] {
		quoted++
		const delimiter = pick(['"', '"', "'"] as const)
		const text = () => pick(QUOTED_LINES[delimiter]).replace(' ', () => random() < 0.1 ? wide() : ' ')
		const deeper = () => ' '.repeat(p + 1 + Math.floor(random() * 3))
		const lines = [delimiter + sometimes(0.85, pick(['', '', ' ']) + text())]
		const later = 1 + Math.floor(random() * 3)
		for (let i = 0; i < later; i++) {
			// In double quotes a backslash escapes the line break, and the padding before it stays.
			const escaped = delimiter === '"' && random() < 0.2
			lines[lines.length - 1] += escaped ? pick(['', ' ', '\t']) + '\\' : pick(['', '', '', ' ', '  ', '\t'])
			for (let j = 0; !escaped && j < pick([0, 0, 0, 1, 2]); j++)
				lines.push(random() < 0.5 ? '' : random() < 0.5 ? ' '.repeat(Math.floor(random() * (p + 4))) : deeper() + pick([' ', '\t']))
			// The last line may hold the closing quote alone.
			lines.push(deeper() + sometimes(0.2, '\t') + (i === later - 1 && random() < 0.2 ? '' : text()))
		}
		lines[lines.length - 1] = tail(lines[lines.length - 1] + delimiter)
		return lines
	}

	// Unique names keep duplicate keys, which YAML refuses, out of every mapping. A later member of an object item
	// starts at its key, so that it stands under the first.
	function key(index: number, leadingEdge = true): string {
		const roll = random()
		const plain = roll >= 0.8
		const name = pick(plain ? PLAIN_KEYS : NAMES) + index
		if (roll < 0.15) return `"${name} q"`
		if (roll < 0.2) return `'${name}''s'`
		const edges = plain ? PLAIN_KEY_EDGES : WIDE
		const spelling = (leadingEdge ? reported(0.08, pick(['', '', ' ']), edges) : '') + name + reported(0.08, '', edges)
		// A plain key candidate warns as one (§3 step 4). With wide whitespace at an edge it has the report of that
		// edge alone (§3 step 3).
		if (plain && spelling === name) plainKeys++
		return spelling
	}

	function flow(): string {
		const gap = () => pick(['', '', ' '])
		if (random() < 0.5) {
			const members = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, i) => gap() + key(i) + ': ' + scalar() + gap())
			return '{' + members.join(',') + '}'
		}
		const items = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, i) => {
			const roll = random()
			if (roll < 0.3) {
				pairs++
				return gap() + key(i) + ': ' + (random() < 0.7 ? scalar() : '') + gap()
			}
			if (roll < 0.4) return gap() + '{' + key(i) + ': ' + scalar() + '}' + gap()
			return gap() + scalar() + gap()
		})
		return '[' + items.join(',') + ']'
	}

	// §5.3. The first line fixes the indentation. Later lines may be empty, more indented or only surplus spaces.
	// Returns the index of the last line with content.
	function body(indent: string, isFolded: boolean, lines: string[]): number {
		const margin = indent + pick([' ', '  ', '    '])
		for (let i = 0; i < Math.floor(random() * 3); i++) lines.push(pick(['', '', margin.slice(1)]))
		const text = () => pick(isFolded ? [...BODY_LINES, '^^caret'] : BODY_LINES).replace(' ', () => random() < 0.1 ? wide() : ' ')
		lines.push(margin + text())
		let lastContent = lines.length - 1
		for (let i = 0; i < Math.floor(random() * 5); i++) {
			const roll = random()
			if (roll < 0.2) {
				lines.push(pick(['', '', margin.slice(1), margin]))
				continue
			}
			lines.push(roll < 0.4 ? margin + pick([' ', '  ', '\t']) + text()
				: roll < 0.45 ? margin + pick([' ', '  '])
				: roll < 0.5 ? margin + wide() + text()
				: margin + text())
			lastContent = lines.length - 1
		}
		for (let i = 0; i < Math.floor(random() * 3); i++) lines.push(pick(['', margin.slice(1)]))
		return lastContent
	}

	function block(indent: string, depth: number, lines: string[]) {
		for (let i = 0; i < 1 + Math.floor(random() * 3); i++) {
			const name = indent + key(i)
			started = true
			const roll = random()
			if (depth > 0 && roll < 0.15) {
				lines.push(name + ':' + pick(['', '', ' # note']))
				block(indent + '  ', depth - 1, lines)
			} else if (depth > 0 && roll < 0.3) {
				lines.push(name + ':')
				for (let j = 0; j < 1 + Math.floor(random() * 3); j++) {
					const dash = indent + '  - '
					const kind = random()
					// The members of an object item stand at the offset of its first key, and an item at that of its dash.
					const member = () => random() < 0.15 ? quotedLines(indent.length + 4) : [tail(scalar())]
					if (kind < 0.25) {
						const [first, ...rest] = member()
						const before = plainKeys
						lines.push(dash + key(0) + ': ' + first, ...rest)
						plainItemKeys += plainKeys - before
						const [second, ...others] = member()
						lines.push(indent + '    ' + key(1, false) + ': ' + second, ...others)
					} else if (kind < 0.35) lines.push(dash + reported(0.3) + pick(WORDS))
					else if (kind < 0.5) {
						const [first, ...rest] = quotedLines(indent.length + 2)
						lines.push(dash + first, ...rest)
					} else lines.push(dash + tail(scalar()))
				}
			} else if (roll < 0.5) {
				const isFolded = random() < 0.6
				if (isFolded) folded++
				const chomping = pick(['', '-'])
				lines.push(name + ': ' + (isFolded ? '>' : '|') + chomping + pick(['', '', ' ']))
				const lastContent = body(indent, isFolded, lines)
				if (isFolded && chomping === '') clipContent = lastContent
			} else if (roll < 0.6) {
				const [first, ...rest] = quotedLines(indent.length)
				lines.push(name + ': ' + first, ...rest)
			} else {
				lines.push(name + ': ' + tail(random() < 0.35 ? flow() : scalar()))
			}
		}
	}

	for (let n = 0; n < count; n++) {
		folded = loose = pairs = quoted = scalars = plainKeys = plainItemKeys = compactOffsets = whitespace = 0
		started = false
		clipContent = -1
		const lines: string[] = []
		block('', 2, lines)
		const newline = pick(['\n', '\n', '\r\n'])
		const ending = pick(['', newline])
		const source = lines.join(newline) + (clipContent === lines.length - 1 ? newline : ending)
		yield { source, yaml: source.replace(COMPACT_OFFSET, '$1:$2'), folded, loose, pairs, quoted, scalars, plainKeys,
			plainItemKeys, compactOffsets, whitespace }
	}
}
