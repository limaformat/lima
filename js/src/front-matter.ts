// Front matter fences (docs/front-matter-fences.md): split a Markdown file at its front matter fences. Lima reads the
// text between them, and this companion says where they stand. The sections and steps below are the companion's.
import { argumentError } from './api.ts'

/** The finding of an opening fence that no fence closes (§2 step 5). */
export interface FrontMatterFinding {
	readonly id: 'frontmatter/unclosed'
	/** One-based line of the first hyphen of the opening fence. */
	readonly line: number
	/** One-based column of that hyphen in Unicode code points: 2 after a byte order mark. */
	readonly column: number
	readonly hint: string
}

/**
 * The parts of a Markdown file (§3). Offsets count UTF-16 code units from the start of the input, ends exclusive.
 * `none` is a file without front matter, and `malformed` one whose front matter does not close.
 */
export type FrontMatterSplit =
	| { readonly kind: 'none'; readonly body: string }
	| {
		readonly kind: 'present'
		readonly document: string
		readonly body: string
		/** One-based line of the input on which the document starts. */
		readonly documentStartLine: number
		readonly documentStart: number
		readonly documentEnd: number
		readonly bodyStart: number
	}
	| { readonly kind: 'malformed'; readonly finding: FrontMatterFinding }

// §2 step 2: three hyphens and padding, the whole of a line without its line break.
const FENCE = /^---[ \t]*$/

const HINT = 'Close the front matter with a line ---, or write a thematic break at the start of the Markdown as ***'

/**
 * Split a Markdown file at its front matter fences, in one pass over its physical lines (§2). A document at line
 * `line` and column `column` lies in the input at line `documentStartLine + line - 1` and the same column (§4).
 */
export function splitFrontMatter(input: string): FrontMatterSplit {
	if (typeof input !== 'string') throw argumentError('input must be a string')
	// Step 1: a line ends at CRLF, CR, LF or the end of the input.
	const line = /([^\r\n]*)(?:\r\n|\r|\n|$)/y
	const opener = line.exec(input)![1]
	const byteOrderMark = opener.startsWith('\uFEFF') ? 1 : 0
	if (!FENCE.test(opener.slice(byteOrderMark))) return { kind: 'none', body: input }
	const documentStart = line.lastIndex
	// Step 3: the first fence line after the opener closes, also the line right after it.
	for (let start = documentStart; start < input.length; start = line.lastIndex) {
		if (FENCE.test(line.exec(input)![1])) {
			const bodyStart = line.lastIndex
			return {
				kind: 'present',
				document: input.slice(documentStart, start),
				body: input.slice(bodyStart),
				// The opener is line 1.
				documentStartLine: 2,
				documentStart,
				documentEnd: start,
				bodyStart,
			}
		}
	}
	return { kind: 'malformed', finding: { id: 'frontmatter/unclosed', line: 1, column: byteOrderMark + 1, hint: HINT } }
}
