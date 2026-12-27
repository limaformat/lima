// The front matter hints and lint rules of the command and the editors.
import type { CoreInspection, FormedDiagnostic } from '../src/inspect.ts'
import { blockScalarHint } from '../src/scalars.ts'
import { caretJoinFindings } from './caret-join.ts'
import { floatSpellingFinding } from './float-spelling.ts'
import { typedKeyFindings } from './typed-key.ts'
import { compactDateOffset, type FrontMatterReader } from './yaml-fixes.ts'
import { yamlRefusedPlainFindings } from './yaml-refused-plain.ts'

// Without the u flag, i folds the ASCII letters only.
export const SKILL_FILE = /^skill\.md$/i

export function frontMatterHint({ form, hint, position }: FormedDiagnostic, text: string, reader: FrontMatterReader): string | undefined {
	if (reader === 'lima') return hint
	if (form === 'folded')
		return 'Keep the folded block or quote its folded text to preserve the value for YAML. lima check --fix writes a literal block when it preserves that value'
	if (hint === blockScalarHint)
		return 'Quote the intended text, or use | or |- under a mapping key when a literal block preserves the same value'
	if (form === 'date' && hint?.startsWith("Lima's spelling is ") && position !== 'document') {
		// Even a diagnostic for an overwritten value has its start. A timestamp can only run up to the
		// next comment, flow delimiter or line break.
		const spelling = /[^#,\]}\r\n]*/y
		spelling.lastIndex = position.offset
		if (compactDateOffset.test(spelling.exec(text)![0].trimEnd()))
			return 'Keep the compact offset or quote the original text to preserve the YAML string. A colon offset can make YAML read a timestamp'
	}
	return hint
}

/** The checker rules in report order. A float's span and spelling also give the editor its quote action. */
export function* frontMatterLintFindings(inspection: CoreInspection, text: string, reader: FrontMatterReader) {
	for (const scalar of inspection.scalars) {
		const finding = floatSpellingFinding(scalar)
		if (finding) yield { position: scalar.span.start, finding, scalar }
	}
	if (reader === 'lima') return
	for (const { position, ...finding } of yamlRefusedPlainFindings(inspection, text)) yield { position, finding }
	for (const scalar of inspection.scalars) {
		for (const { position, ...finding } of caretJoinFindings(scalar)) yield { position, finding }
	}
	for (const { position, ...finding } of typedKeyFindings(inspection, text)) yield { position, finding }
}
