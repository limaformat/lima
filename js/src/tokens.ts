import { next } from './chars.ts'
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
	partial: boolean
	path: string[]
}

export function scanTokens(text: string, line: Line, physical: number, offset = 0): Token[] {
	const tokens: Token[] = []
	for (let i = text.indexOf('$'); i >= 0; i = text.indexOf('$', i + 1)) {
		const partial = text[i + 1] === '('
		if (!partial && text[i + 1] !== '{') continue
		let j = i + 2
		const path: string[] = []
		while (j < text.length && isKeyInitialCodePoint(text.codePointAt(j)!)) {
			const start = j
			j = next(text, j)
			while (j < text.length && (isKeyCharacterCodePoint(text.codePointAt(j)!)
				|| partial && path.length === 0 && text[j] === '/')) j = next(text, j)
			path.push(text.slice(start, j))
			if (text[j] !== '.') {
				if (text[j] === (partial ? ')' : '}')) {
					tokens.push({ line, physical: physical + i, token: text.slice(i, j + 1),
						start: offset + i, end: offset + j + 1, partial, path })
					i = j
				}
				break
			}
			j++
		}
	}
	return tokens
}
