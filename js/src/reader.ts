import type { Context } from './errors.ts'
import type { Line } from './document.ts'
import type { Key } from './keys.ts'
import { tooLong, limit, STRING_LENGTH } from './limits.ts'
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
	value = line.text.slice(start, end)): Scalar {
	if (tooLong(value, STRING_LENGTH)) limit('string length', STRING_LENGTH, line.number)
	if (ctx.references && value.includes('$'))
		return { kind: 'string', value, tokens: scanTokens(value, line, start) }
	return { kind: 'string', value }
}
