// Documents inside the grammar that non-strict Lima and YAML share. Each is built from forms both readers take to the
// same value, so every document is compared and none is filtered: block mappings and sequences, flow collections,
// literal and folded block scalars, loose date-times, implicit pairs in flow sequences, and wide whitespace wherever
// it is text in both languages. The same seed gives the same documents on every machine.
//
// Left out, because the languages differ there by intent: wide whitespace after a dash or as a whole line, a key
// candidate outside Lima's key grammar, text continued on the next line, and a join marker in a literal body.
import { seededRng } from '../../corpus/runner/src/differential.ts'

export interface SharedDocument {
	source: string
	/**
	 * The document for the reference reader. It differs in one place: an offset written without its colon (`+0100`),
	 * which the YAML 1.1 timestamp type reads as text and Lima as Jekyll does (§11), has the colon.
	 */
	yaml: string
	/** The warnings non-strict Lima owes for the three forms it reads as YAML does. */
	folded: number
	loose: number
	pairs: number
	/** Loose date-times whose offset has no colon. */
	compactOffsets: number
}

// Lima §1 wide whitespace that YAML accepts in a scalar. U+FEFF comes last: it never starts a document.
const WIDE = [' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', ' ', ' ', '﻿']

const WORDS = ['red kite', 'lake', 'north-west', 'x#y', 'a:b', '樹と山', 'end.', "pilot's map", 'two  spaces']
const TYPED = ['1', '-18', '2.5', '4e-3', 'true', 'false', 'null', '~', '2032-02-29', '2032-08-03T08:45:14Z', '2032-08-03T08:45:14+02:30']
const QUOTED = ['"quoted"', '"a #b"', "'single'", "'it''s'", '"a: b, c]"', '""', '"tab\\there"', '"\\u00e9 \\"q\\""']
const BODY_LINES = ['red kite', 'over water', '# no comment', 'k: v', '- item', '"quoted" text', 'ends with spaces  ', 'tab\there', 'x']

const COMPACT_OFFSET = /([0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)? ?[+-][0-9]{2})([0-9]{2})(?![0-9:])/g

export function* sharedDocuments(seed: number, count: number): Generator<SharedDocument> {
	const random = seededRng(seed ^ 0x5a4ed)
	const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
	const sometimes = (chance: number, text: string) => random() < chance ? text : ''
	const digits = (length: number) => Array.from({ length }, () => Math.floor(random() * 10)).join('')
	const two = (limit: number) => String(Math.floor(random() * limit)).padStart(2, '0')
	let folded = 0, loose = 0, pairs = 0, compactOffsets = 0
	// The first character of a document is never wide: js-yaml drops a leading U+FEFF, and a line of wide whitespace
	// is left out.
	let started = false
	const wide = () => pick(started ? WIDE : WIDE.slice(0, -1))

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
		const text = roll < 0.6 ? pick(TYPED) : pick(WORDS).replace(' ', () => random() < 0.2 ? wide() : ' ')
		// A hash after wide whitespace starts no comment in either language.
		return sometimes(0.12, wide()) + text + sometimes(0.12, wide()) + sometimes(0.06, wide() + '#tail')
	}

	// Padding, a comment or the line end follows a value.
	const tail = (value: string) => value + pick(['', '', '', ' ', ' # note', '\t# note'])

	// Unique names keep duplicate keys, which YAML refuses, out of every mapping.
	function key(index: number): string {
		const name = pick(['k', 'name', '山', 'k_2', 'x-y']) + index
		const roll = random()
		if (roll < 0.15) return `"${name} q"`
		if (roll < 0.2) return `'${name}''s'`
		return sometimes(0.08, wide() + sometimes(0.3, ' ')) + name + sometimes(0.08, wide())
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
				return gap() + key(i) + (random() < 0.7 ? ': ' + scalar() : pick([':', ': '])) + gap()
			}
			if (roll < 0.4) return gap() + '{' + key(i) + ': ' + scalar() + '}' + gap()
			return gap() + scalar() + gap()
		})
		return '[' + items.join(',') + ']'
	}

	// §5.3. The first line fixes the indentation. Later lines may be empty, more indented or only surplus spaces.
	function body(indent: string, isFolded: boolean, lines: string[]) {
		const margin = indent + pick([' ', '  ', '    '])
		for (let i = 0; i < Math.floor(random() * 3); i++) lines.push(pick(['', '', margin.slice(1)]))
		const text = () => pick(isFolded ? [...BODY_LINES, '^^caret'] : BODY_LINES).replace(' ', () => random() < 0.1 ? wide() : ' ')
		lines.push(margin + text())
		for (let i = 0; i < Math.floor(random() * 5); i++) {
			const roll = random()
			lines.push(roll < 0.2 ? pick(['', '', margin.slice(1), margin])
				: roll < 0.4 ? margin + pick([' ', '  ', '\t']) + text()
				: roll < 0.45 ? margin + pick([' ', '  '])
				: roll < 0.5 ? margin + wide() + text()
				: margin + text())
		}
		for (let i = 0; i < Math.floor(random() * 3); i++) lines.push(pick(['', margin.slice(1)]))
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
					if (kind < 0.25) lines.push(dash + key(0) + ': ' + tail(scalar()), indent + '    ' + key(1).trimStart() + ': ' + tail(scalar()))
					else if (kind < 0.35) lines.push(dash + sometimes(0.3, wide()) + pick(WORDS))
					else lines.push(dash + tail(scalar()))
				}
			} else if (roll < 0.5) {
				const isFolded = random() < 0.6
				if (isFolded) folded++
				lines.push(name + ': ' + (isFolded ? '>' : '|') + pick(['', '-']) + pick(['', '', ' ']))
				body(indent, isFolded, lines)
			} else {
				lines.push(name + ': ' + tail(random() < 0.35 ? flow() : scalar()))
			}
		}
	}

	for (let n = 0; n < count; n++) {
		folded = loose = pairs = compactOffsets = 0
		started = false
		const lines: string[] = []
		block('', 2, lines)
		const source = lines.join(pick(['\n', '\n', '\r\n'])) + pick(['', '\n'])
		yield { source, yaml: source.replace(COMPACT_OFFSET, '$1:$2'), folded, loose, pairs, compactOffsets }
	}
}
