import type { Context } from './errors.ts'
import type { Line } from './document.ts'
import type { Key } from './keys.ts'
import { tooLong, limit, STRING_LENGTH } from './limits.ts'
import { scanTokens, type Token } from './tokens.ts'
import type { Nodes, Scalar, Value } from './value.ts'

export interface EditorEvents {
	path: string[]
	tokens: Token[]
	incomplete: boolean
	/** Emit the key before its children, then bind it to the value when read. */
	key(line: Line, key: Key, name: string): (value: Value) => void
	comment(line: Line, start: number): void
	mark(): readonly [number, number]
	rewind(mark: readonly [number, number]): void
}

export interface Reader extends Context, Nodes {
	references: boolean
	editor?: EditorEvents
}

// Every plain spelling, including a recovery, retains precisely this slice.
export function plain(ctx: Reader, line: Line, start: number, end: number,
	value = line.text.slice(start, end)): Scalar {
	if (tooLong(value, STRING_LENGTH)) limit('string length', STRING_LENGTH, line.number, value)
	if (ctx.references && value.includes('$')) {
		const tokens = scanTokens(value, line, start)
		ctx.editor?.tokens.push(...tokens)
		return { id: ctx.nextId++, kind: 'string', value, tokens }
	}
	return { id: ctx.nextId++, kind: 'string', value }
}
