import { isKeyInitialCodePoint, isKeyCharacterCodePoint } from './key-grammar.ts'

// §9.1. Offsets in the produced string and columns in the physical line both
// count code points. A failed trial cannot pass another '$' in a component.
export interface Token {
	line: number
	column: number
	token: string
	start: number
	end: number
	partial: boolean
	path: string[]
}

export function scanTokens(chars: string[], line: number, column: number, offset = 0): Token[] {
	const tokens: Token[] = []
	for (let i = 0; i < chars.length; i++) {
		if (chars[i] !== '$') continue
		const partial = chars[i + 1] === '('
		if (!partial && chars[i + 1] !== '{') continue
		let j = i + 2
		const path: string[] = []
		while (j < chars.length && isKeyInitialCodePoint(chars[j].codePointAt(0)!)) {
			const start = j++
			while (j < chars.length && (isKeyCharacterCodePoint(chars[j].codePointAt(0)!)
				|| partial && path.length === 0 && chars[j] === '/')) j++
			path.push(chars.slice(start, j).join(''))
			if (chars[j] !== '.') {
				if (chars[j] === (partial ? ')' : '}')) {
					tokens.push({ line, column: column + i, token: chars.slice(i, j + 1).join(''),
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
