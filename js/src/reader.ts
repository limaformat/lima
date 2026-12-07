import type { Context } from './errors.ts'
import type { Line } from './document.ts'
import type { Key } from './keys.ts'
import { limit, STRING_LENGTH } from './limits.ts'
import { scanTokens } from './tokens.ts'
import type { Scalar } from './value.ts'

export interface EditorEvents {
	path: string[]
	physicalLine(text: string): void
	key(line: Line, key: Key, name: string): void
	comment(line: Line, start: number): void
	mark(): number
	rewind(mark: number): void
}

export interface Reader extends Context {
	references: boolean
	editor?: EditorEvents
}

// Every plain spelling, including a recovery, retains precisely this slice.
export function plain(ctx: Reader, line: Line, start: number, end: number,
	value = line.chars.slice(start, end).join('')): Scalar {
	if (end - start > STRING_LENGTH) limit('string length', STRING_LENGTH, line.number)
	if (ctx.references && value.includes('$'))
		return { kind: 'string', value, tokens: scanTokens(line.chars.slice(start, end), line.number, start + 1) }
	return { kind: 'string', value }
}
