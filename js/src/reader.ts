import type { Context, DiagnosticEvents } from './errors.ts'
import type { Line } from './document.ts'
import type { Key } from './keys.ts'
import { tooLong, limit, STRING_LENGTH } from './limits.ts'
import { scanTokens, type Token } from './tokens.ts'
import { nil, type Nodes, type Scalar, type Value } from './value.ts'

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

/** What the Core inspection hears of a reading beyond its value (inspect.ts). parseCore passes no such listener. */
export interface InspectionEvents extends DiagnosticEvents {
	/** The lines of the document, once the reader has split it. */
	lines(lines: Line[]): void
	/** A scalar as it is read: its text runs from start in line to end in last, which is line unless named. */
	scalar(scalar: Scalar, line: Line, start: number, end: number, last?: Line): void
}

export interface Reader extends Context, Nodes {
	references: boolean
	editor?: EditorEvents
	inspection?: InspectionEvents
}

// A scalar whose text stands from start to end in its line, which the inspection hears.
export function placed(ctx: Reader, line: Line, start: number, end: number, scalar: Scalar): Scalar {
	ctx.inspection?.scalar(scalar, line, start, end)
	return scalar
}

// A null that no text spells, at the offset where its text would start.
export function absent(ctx: Reader, line: Line, at: number): Scalar {
	return placed(ctx, line, at, at, nil(ctx))
}

// Every plain spelling, including a recovery, retains precisely this slice.
export function plain(ctx: Reader, line: Line, start: number, end: number,
	value = line.text.slice(start, end)): Scalar {
	if (tooLong(value, STRING_LENGTH)) limit('string length', STRING_LENGTH, line.number, value, { ctx, at: start })
	if (ctx.references && value.includes('$')) {
		const tokens = scanTokens(value, line, start)
		ctx.editor?.tokens.push(...tokens)
		return placed(ctx, line, start, end, { id: ctx.nextId++, kind: 'string', value, tokens })
	}
	return placed(ctx, line, start, end, { id: ctx.nextId++, kind: 'string', value })
}
