// lint/yaml-refused-plain: a plain block value or item that Lima keeps as text and YAML 1.2.2 refuses under
// productions [126], [130] or [162]. The inspection supplies the scalar extent and the reader's own diagnostics.
import { padding, skipPadding, trimPadding } from '../src/chars.ts'
import { quotePreview } from '../src/errors.ts'
import type { CoreInspection } from '../src/inspect.ts'
import { quote, separator, yamlIndicators } from '../src/keys.ts'

// [162]. Only these headers can reach the lint without a diagnostic. An empty literal can retain header padding.
const literalHeader = /^\|-?[ \t]*$/
// [1]. The reader has already split physical lines and checked for lone surrogates.
const nonPrintable = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f\ufffe\uffff]/

function refused(spelling: string): boolean {
	const first = spelling[0]
	if (first === '|') return !literalHeader.test(spelling)
	// [126]. A dash can start plain text before a non-padding character, as can a question mark or colon.
	// The reader diagnoses a separated question mark. The colon test below applies at every position.
	if (first === '-') {
		if (spelling.length === 1 || padding(spelling, 1)) return true
	} else if (first !== '?' && first !== ':' && yamlIndicators.includes(first)) return true
	// [130]. scanInline already ends a plain scalar before a separated hash. A colon needs a non-padding
	// character after it. Reuse the key separator test for padding and check the end of the scalar as well.
	if (spelling.endsWith(':')) return true
	for (let colon = spelling.indexOf(':'); colon >= 0; colon = spelling.indexOf(':', colon + 1))
		if (separator(spelling, colon)) return true
	return false
}

/** A plain block value or item whose spelling YAML refuses. */
export function* yamlRefusedPlainFindings({ diagnostics, scalars }: CoreInspection, text: string) {
	const lastDiagnostic = new Map<number, number>()
	// A key's diagnostic may precede a second diagnostic on its value. Keep the rightmost diagnostic on the line.
	for (const { position } of diagnostics) {
		if (position !== 'document' && position.offset > (lastDiagnostic.get(position.line) ?? -1))
			lastDiagnostic.set(position.line, position.offset)
	}
	// A quiet block key already has a valid plain or quoted spelling. blockKey takes the first separated
	// colon, so an input like `a: b: x` has the key `a` and a refused plain value `b: x`.
	for (const { spelling, span: { start, end } } of scalars) {
		if (start.line !== end.line || quote(spelling[0])) continue
		// A flow member ends before a comma or closing delimiter. A block value ends before a comment or line break.
		const after = text[skipPadding(text, end.offset, text.length)]
		if (after !== undefined && after !== '#' && after !== '\r' && after !== '\n') continue
		// A diagnostic can be at the item's dash rather than inside the value. A diagnostic on the key is earlier.
		const diagnostic = lastDiagnostic.get(start.line)
		if (diagnostic !== undefined && diagnostic >= trimPadding(text, 0, start.offset) - 1) continue
		const hasNonPrintable = nonPrintable.test(spelling)
		if (!hasNonPrintable && !refused(spelling)) continue
		yield {
			position: start,
			severity: 'warning' as const,
			ruleId: 'lint/yaml-refused-plain',
			message: `YAML refuses the plain value ${quotePreview(spelling)}`,
			hint: hasNonPrintable ? 'Double-quote the value and escape the non-printable characters'
				: 'Quote the value so Lima and YAML both read it as text',
		}
	}
}
