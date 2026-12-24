import type { Context, DiagnosticEvents } from './errors.ts'
import type { Line } from './document.ts'
import { decode, type Key } from './keys.ts'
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

/** One line of a quoted value over several lines (§5.5): its text stands from start to end in line. */
export interface QuotedLine {
	line: Line
	start: number
	end: number
	/** What joins the text to that of the line before in the value: a space, line breaks or nothing. */
	separator: string
	/** The text as the value has it, decoded by §3.1. */
	text: string
}

/** What the Core inspection hears of a reading beyond its value (inspect.ts). parseCore passes no such listener. */
export interface InspectionEvents extends DiagnosticEvents {
	/** The lines of the document, once the reader has split it. */
	lines(lines: Line[]): void
	/** A scalar as it is read: its text stands from start to end in line. */
	scalar(scalar: Scalar, line: Line, start: number, end: number): void
	/** A block scalar once its body is read: its marker stands at start in line, and the line of index next follows it. */
	blockScalar(scalar: Scalar, line: Line, start: number, next: number): void
	/** A quoted value over several lines once it is read: it stands from start in line to end in last. */
	quotedLines(scalar: Scalar, line: Line, start: number, last: Line, end: number, lines: QuotedLine[]): void
	/** A member of a mapping once its value is read: its key stands from key.start to key.end in line. */
	member(value: Value, line: Line, key: Key): void
}

export interface Reader extends Context, Nodes {
	references: boolean
	editor: EditorEvents | undefined
	inspection: InspectionEvents | undefined
}

// The state of one reading. Every listener becomes a field of its own (Context, errors.ts), and only the caller's own
// fields are taken. Speed only: the fields are written out, because a state made by an object spread reads slower.
export function reader(fields: { strict: boolean; references: boolean; onWarning?: Context['onWarning'];
	editor?: EditorEvents; inspection?: InspectionEvents }): Reader {
	return {
		nextId: 0, containerCount: 0, strict: fields.strict, references: fields.references,
		onWarning: Object.hasOwn(fields, 'onWarning') ? fields.onWarning : undefined,
		editor: Object.hasOwn(fields, 'editor') ? fields.editor : undefined,
		inspection: Object.hasOwn(fields, 'inspection') ? fields.inspection : undefined,
	}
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

// Decode one physical span between quotes. Scan only uninterrupted runs of source characters. An escape
// advances the physical and decoded offsets separately, including a doubled apostrophe in single quotes.
export function quotedText(ctx: Reader, line: Line, before: number, end: number, delimiter: string,
	tokens: Token[], offset: number): string {
	const scan = (run: string, physical: number, decoded: number) =>
		tokens.push(...scanTokens(run, line, physical, offset + decoded))
	return decode(line.text, before, end, ctx, line.number, delimiter, ctx.references ? scan : undefined)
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
