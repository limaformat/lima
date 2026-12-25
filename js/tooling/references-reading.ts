// What References makes of a document (§9), for a tool that edits the text and may not change that. The value alone
// does not tell: where a partial is missing, or where two edits cancel each other, a document can evaluate to the same
// value and still hold another reference. So a reading also lists what §9.1 found in each string, by the place in the
// decoded text. The physical line and column of a token are no part of it: an edit may move them.
import { readDocument } from '../src/block.ts'
import { LimaError, type LimaDiagnostic } from '../src/errors.ts'
import { evaluate, pure } from '../src/evaluate.ts'
import { copyPartials } from '../src/partials.ts'
import { reader } from '../src/reader.ts'
import type { Token } from '../src/tokens.ts'
import { mapping, native, type Value } from '../src/value.ts'

/** A string that holds a token. */
export interface ReferencingString {
	/** The keys that lead to the string from the root, an item of a sequence by its index. */
	readonly path: readonly string[]
	/** Whether the string is one reference and nothing else, which copies its target. Any other string takes text. */
	readonly copies: boolean
	/** Each token in the order of the text: a lookup in the document or in the partials, `$$`, or an opener that is no reference. */
	readonly tokens: readonly (readonly [kind: Token['kind'], start: number, end: number])[]
}

export interface ReferencesReading {
	/** What non-strict `parse` returns. Absent where it throws: `error` is then what it throws. */
	readonly value?: Record<string, unknown>
	readonly error?: LimaError
	/** The first reference to a partial that the caller did not supply. */
	readonly missingPartial?: LimaDiagnostic
	/** Every string of the document that holds a token, in the order of the value. Empty where the document is not read. */
	readonly strings: readonly ReferencingString[]
}

function referencingStrings(root: Value): ReferencingString[] {
	const strings: ReferencingString[] = []
	const path: string[] = []
	function visit(value: Value) {
		if (value.kind === 'mapping') {
			for (const name in value.entries) {
				path.push(name)
				visit(value.entries[name])
				path.pop()
			}
		} else if (value.kind === 'array') {
			value.items.forEach((item, index) => {
				path.push(String(index))
				visit(item)
				path.pop()
			})
		} else if (value.kind === 'string' && value.tokens?.length) {
			strings.push({ path: [...path], copies: pure(value) !== undefined,
				tokens: value.tokens.map(({ kind, start, end }) => [kind, start, end] as const) })
		}
	}
	visit(root)
	return strings
}

/** Read a document as `parse(input, { strict: false, partials })` does, in one reading for the value and the tokens. */
export function readReferences(input: string, partials?: Record<string, unknown>): ReferencesReading {
	let missingPartial: LimaDiagnostic | undefined
	let strings: ReferencingString[] = []
	const ctx = reader({ strict: false, references: true, onWarning(diagnostic: LimaDiagnostic) {
		if (diagnostic.code === 'UNRESOLVED_REFERENCE' && diagnostic.token?.startsWith('$(')) missingPartial ??= diagnostic
	} })
	try {
		const supplied = partials === undefined ? mapping(ctx) : copyPartials(ctx, partials)
		const document = readDocument(input, ctx)
		strings = referencingStrings(document.root)
		const root = document.hasTokens ? evaluate(document.root, supplied, ctx) : document.root
		return { value: native(root) as Record<string, unknown>, missingPartial, strings }
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		return { error, strings }
	}
}
