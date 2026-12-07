import { lookAhead, nextCodePoint } from './chars.ts'
import type { Line } from './document.ts'
import { isKeyInitialCodePoint, isKeyCharacterCodePoint } from './key-grammar.ts'

// §9.1. Keep slice boundaries in the produced string and the physical line.
// Only the selected diagnostic needs its physical offset converted to a column.
export interface Token {
	line: Line
	physical: number
	token: string
	start: number
	end: number
	kind: 'document' | 'partial' | 'escape' | 'invalid'
	path: string[]
}

export function scanTokens(text: string, line: Line, physical: number, offset = 0): Token[] {
	const tokens: Token[] = []
	for (let i = text.indexOf('$'); i >= 0; i = text.indexOf('$', i + 1)) {
		const opener = lookAhead(text, i + 1)
		const partial = opener === '('
		if (opener !== '$' && !partial && opener !== '{') continue
		let j = i + 2
		const path: string[] = []
		let kind: Token['kind'] = opener === '$' ? 'escape' : 'invalid'
		let end = j
		while (kind !== 'escape' && j < text.length && isKeyInitialCodePoint(text.codePointAt(j)!)) {
			const start = j
			j = nextCodePoint(text, j)
			while (j < text.length && (isKeyCharacterCodePoint(text.codePointAt(j)!)
				|| partial && path.length === 0 && text[j] === '/')) j = nextCodePoint(text, j)
			path.push(text.slice(start, j))
			const delimiter = lookAhead(text, j)
			if (delimiter !== '.') {
				if (delimiter === (partial ? ')' : '}')) {
					kind = partial ? 'partial' : 'document'
					end = j + 1
				}
				break
			}
			j++
		}
		tokens.push({ line, physical: physical + i, token: text.slice(i, end),
			start: offset + i, end: offset + end, kind, path })
		i = end - 1
	}
	return tokens
}
