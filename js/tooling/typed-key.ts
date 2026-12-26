// lint/typed-key: the YAML 1.2.2 core schema (§10.3.2) gives some unquoted keys a type that Lima keeps as text.
import { quotePreview } from '../src/errors.ts'
import type { CoreInspection } from '../src/inspect.ts'
import { keyRequiresQuotes } from '../src/scalars.ts'

/** A key that Lima reads silently as text and the YAML 1.2 core schema gives another type. */
export function* typedKeyFindings({ keys }: CoreInspection, text: string) {
	for (const { span: { start, end } } of keys) {
		const spelling = text.slice(start.offset, end.offset)
		// Lima §3 and §6 diagnose the other core-schema spellings. The key grammar also checks canonical decimal
		// form and range. A duplicate or implicit pair can have a diagnostic at the key with a valid spelling.
		const type = /^[0-9]+$/.test(spelling) && !keyRequiresQuotes(spelling) ? 'an integer'
			: spelling === 'true' || spelling === 'false' ? 'a boolean'
			: spelling === 'null' ? 'null' : undefined
		if (type === undefined) continue
		yield {
			position: start,
			severity: 'warning' as const,
			ruleId: 'lint/typed-key',
			message: `YAML reads the key ${quotePreview(spelling)} as ${type}`,
			hint: 'Quote the key to keep it as text in typed mappings under the YAML 1.2 core schema. JavaScript objects use string keys',
		}
	}
}
