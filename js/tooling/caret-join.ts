// lint/caret-join: Lima §5.3 treats leading ^^ in a dedented literal body line as a join. YAML reads it as text.
import type { InspectedScalar } from '../src/inspect.ts'
import { lineStarts } from './text-edits.ts'

/** The lines of a literal body whose leading carets Lima interprets as a join. */
export function* caretJoinFindings({ spelling, span: { start } }: InspectedScalar) {
	if (!/^\|-?[ \t]*[\r\n]/.test(spelling)) return
	// The span already gives the body extent. Under Lima §5.3 step 1 its first nonempty line sets the margin.
	const starts = lineStarts(spelling)
	let margin: number | undefined
	for (let index = 1; index < starts.length; index++) {
		const offset = starts[index]
		const line = spelling.slice(offset, starts[index + 1])
		if (/^[ \t\r\n]*$/.test(line)) continue
		margin ??= line.search(/[^ ]/)
		if (!line.startsWith('^^', margin)) continue
		yield {
			position: { line: start.line + index, column: margin + 1, offset: start.offset + offset + margin },
			severity: 'warning' as const,
			ruleId: 'lint/caret-join',
			message: 'Lima uses ^^ to join lines in a literal block. YAML keeps the carets and the line break',
			hint: 'Use a quoted value if Lima and YAML need to read the same text',
		}
	}
}
