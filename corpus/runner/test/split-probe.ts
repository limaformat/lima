// The TypeScript probe with one fault of its split (front matter fences companion), selected by the argument.
//
// Faults of the fence lines and the line breaks, each a splitter of its own that differs in one rule from the one of
// 'no-fault', which splits as the companion says: 'dots-close' takes a line ... after the opener for a closer,
// 'short-fences' takes one to three hyphens for a fence, 'hyphens-apart' takes three hyphens with spaces and tabs
// between them, 'any-third-character' takes two hyphens and any character that is no padding, 'spaces-pad-no-closer'
// takes no closer that only spaces pad, 'padding-up-to-three' takes at most three characters of padding,
// 'tagged-opener' opens on hyphens with a tag such as ---lima, 'form-feed-pads' takes a form feed and a vertical tab
// for padding, 'other-markers' takes *** and +++ for fences, and 'indented-fence-closes-in-block-scalar' closes on an
// indented --- after a line that ends as the header of a block scalar does. 'more-line-breaks' ends a line at U+0085
// and U+2029 too, 'lone-cr-only-without-line-feed' ends a line at a lone CR only in a file that holds no LF, and
// 'drops-unterminated-last-line' takes the text after the last line break for no line. 'normalizes' splits the file
// in Normalization Form C.
//
// Faults of the result, each the binding's split with one change: 'column-one-after-byte-order-mark' puts the finding
// of an unclosed block at column 1 whatever stands before the opener, 'no-line-break-before-closer' leaves the last
// line break of the document out of it, 'empty-document' returns no text for the document,
// 'document-start-line-one' names line 1 as the document start line and 'no-document-start-line' names none,
// 'document-start-zero' gives the start of the input as the start of the document, 'boundaries-before-line-feed'
// moves each boundary after a CRLF back between the two, 'body-start-beyond-input' gives a body at the end of the
// input one unit more, 'document-end-inside-character' ends a document that holds a supplementary character between
// its two code units, and 'ill-formed-raises' raises for a file that is not well-formed.
//
// Faults of the native result, which the wire would not show: 'finding-line-as-text' and 'finding-column-as-text'
// give the line or the column of a finding as text, 'finding-without-hint' gives a finding no hint and
// 'finding-with-empty-hint' an empty one, 'malformed-with-document' gives a malformed result an empty document and
// the file as its body, 'none-with-offsets' gives a result without front matter the three offsets,
// 'document-end-as-text' gives an offset as text, and 'boxed-body', 'boxed-document' and 'boxed-finding-id' give that
// text as a String object, which JSON writes as the text it wraps.
//
// Two probes declare otherwise than the TypeScript probe. 'declines-lone-surrogates' declares that it reads no text
// that is not well-formed, and raises for such a file as 'ill-formed-raises' does. 'echoes-readings' declares that it
// reads bytes, splits as 'no-line-break-before-closer' does, and answers every call of the reader with an exception
// that holds the request as it read it.
import { readFileSync } from 'node:fs'
import { answer, entries, type Answer, type Entries } from '../src/lima-2/typescript-probe.ts'

// A fault can return what the binding's type does not allow, so a splitter here returns anything.
type Splitter = (input: string) => unknown
type Result = ReturnType<Entries['splitFrontMatter']>
type Present = Extract<Result, { kind: 'present' }>

const FENCE = /^---[ \t]*$/
const INDENTED_FENCE = /^[ \t]+---[ \t]*$/

// What a splitter takes for a fence line, or for an opener and a closer apart, and for a line break in a file. A fault
// can also close on a line for the line before it, or take the text after the last line break for no line.
interface Rules {
	fence?: RegExp
	opener?: RegExp
	closer?: RegExp
	lineBreak?: (input: string) => RegExp
	closesAfter?: (line: string, before: string) => boolean
	lastLineNeedsLineBreak?: boolean
}

// A splitter by its rules. Without one that differs, it splits as the companion says.
function splitter({ fence = FENCE, opener = fence, closer = fence, lineBreak = () => /\r\n|\r|\n/g, closesAfter = () => false, lastLineNeedsLineBreak = false }: Rules = {}): Splitter {
	return input => {
		const breaks = [...input.matchAll(lineBreak(input))]
		const starts = [0, ...breaks.map(found => found.index + found[0].length)]
		const lines = lastLineNeedsLineBreak ? breaks.length : starts.length
		const line = (n: number) => input.slice(starts[n], breaks[n]?.index ?? input.length)
		const byteOrderMark = input.startsWith('\uFEFF') ? 1 : 0
		if (lines === 0 || !opener.test(line(0).slice(byteOrderMark))) return { kind: 'none', body: input }
		for (let n = 1; n < lines; n++) if (closer.test(line(n)) || closesAfter(line(n), line(n - 1))) {
			const bodyStart = starts[n + 1] ?? input.length
			return { kind: 'present', document: input.slice(starts[1], starts[n]), body: input.slice(bodyStart),
				documentStartLine: 2, documentStart: starts[1], documentEnd: starts[n], bodyStart }
		}
		return { kind: 'malformed', finding: { id: 'frontmatter/unclosed', line: 1, column: byteOrderMark + 1, hint: 'Close the front matter with a line ---' } }
	}
}

// The binding's split with a change to a result of one kind.
const changed = <Kind extends Result['kind']>(kind: Kind, change: (read: Extract<Result, { kind: Kind }>, input: string) => object): Splitter => input => {
	const read = entries.splitFrontMatter(input)
	return read.kind === kind ? { ...read, ...change(read as Extract<Result, { kind: Kind }>, input) } : read
}
const present = (change: (read: Present, input: string) => Partial<Record<keyof Present, unknown>>) => changed('present', change)
const finding = (change: (read: Extract<Result, { kind: 'malformed' }>['finding']) => object) =>
	changed('malformed', read => ({ finding: change(read.finding) }))

const withoutLastLineBreak = present(read => {
	const document = read.document.replace(/(?:\r\n|\r|\n)$/, '')
	return { document, documentEnd: read.documentStart + document.length }
})
const wellFormedOnly: Splitter = input => {
	if (!input.isWellFormed()) throw new Error('the file is not well-formed')
	return entries.splitFrontMatter(input)
}
const beforeLineFeed = (input: string, offset: number) => input[offset - 2] === '\r' && input[offset - 1] === '\n' ? offset - 1 : offset

const splitters: Record<string, Splitter> = {
	'no-fault': splitter(),
	'dots-close': splitter({ closer: /^(?:---|\.\.\.)[ \t]*$/ }),
	'short-fences': splitter({ fence: /^-{1,3}[ \t]*$/ }),
	'hyphens-apart': splitter({ fence: /^-(?:[ \t]*-){2}[ \t]*$/ }),
	'any-third-character': splitter({ fence: /^--[^ \t][ \t]*$/ }),
	'spaces-pad-no-closer': splitter({ closer: /^---(?! +$)[ \t]*$/ }),
	'padding-up-to-three': splitter({ fence: /^---[ \t]{0,3}$/ }),
	'tagged-opener': splitter({ opener: /^---[a-z]*[ \t]*$/ }),
	'form-feed-pads': splitter({ fence: /^---[ \t\f\v]*$/ }),
	'other-markers': splitter({ fence: /^(?:---|\*\*\*|\+\+\+)[ \t]*$/ }),
	'indented-fence-closes-in-block-scalar': splitter({ closesAfter: (line, before) => INDENTED_FENCE.test(line) && /[>|]$/.test(before) }),
	'more-line-breaks': splitter({ lineBreak: () => /\r\n|[\r\n\u0085\u2029]/g }),
	'lone-cr-only-without-line-feed': splitter({ lineBreak: input => input.includes('\n') ? /\r\n|\n/g : /\r/g }),
	'drops-unterminated-last-line': splitter({ lastLineNeedsLineBreak: true }),
	normalizes: input => entries.splitFrontMatter(input.normalize('NFC')),
	'column-one-after-byte-order-mark': finding(read => ({ ...read, column: 1 })),
	'no-line-break-before-closer': withoutLastLineBreak,
	'empty-document': present(() => ({ document: '' })),
	'document-start-line-one': present(() => ({ documentStartLine: 1 })),
	'no-document-start-line': present(() => ({ documentStartLine: undefined })),
	'document-start-zero': present(() => ({ documentStart: 0 })),
	'boundaries-before-line-feed': present((read, input) => ({ documentStart: beforeLineFeed(input, read.documentStart),
		documentEnd: beforeLineFeed(input, read.documentEnd), bodyStart: beforeLineFeed(input, read.bodyStart) })),
	'body-start-beyond-input': present((read, input) => read.bodyStart === input.length ? { bodyStart: input.length + 1 } : {}),
	'document-end-inside-character': present(read => {
		const character = /[\ud800-\udbff][\udc00-\udfff]/.exec(read.document)
		return character ? { documentEnd: read.documentStart + character.index + 1 } : {}
	}),
	'ill-formed-raises': wellFormedOnly,
	'finding-line-as-text': finding(read => ({ ...read, line: String(read.line) })),
	'finding-column-as-text': finding(read => ({ ...read, column: String(read.column) })),
	'finding-without-hint': finding(({ hint: _, ...read }) => read),
	'finding-with-empty-hint': finding(read => ({ ...read, hint: '' })),
	'malformed-with-document': changed('malformed', (_, input) => ({ document: '', body: input })),
	'none-with-offsets': changed('none', () => ({ documentStart: 0, documentEnd: 0, bodyStart: 0 })),
	'document-end-as-text': present(read => ({ documentEnd: String(read.documentEnd) })),
	'boxed-body'(input) {
		const read = entries.splitFrontMatter(input)
		return read.kind === 'malformed' ? read : { ...read, body: new String(read.body) }
	},
	'boxed-document': present(read => ({ document: new String(read.document) })),
	'boxed-finding-id': finding(read => ({ ...read, id: new String(read.id) })),
	'declines-lone-surrogates': wellFormedOnly,
	'echoes-readings': withoutLastLineBreak,
}
/** The modes whose probe is at fault, which a run of the suite or a differential run must reject. */
export const FAULTS = Object.keys(splitters).filter(mode => mode !== 'no-fault' && mode !== 'declines-lone-surrogates')

// What a probe declares otherwise than the TypeScript probe.
const declared: Record<string, Record<string, true | string>> = {
	'declines-lone-surrogates': { 'lone-surrogate': 'this probe reads well-formed text only' },
	'echoes-readings': { bytes: true },
}

if (import.meta.main) {
	const mode = process.argv[2]
	if (!Object.hasOwn(splitters, mode)) throw new Error(`Expected one of ${Object.keys(splitters).join(', ')}`)
	const probe: Entries = { ...entries, splitFrontMatter: splitters[mode] as Entries['splitFrontMatter'] }
	const respond = (request: Record<string, unknown>): Answer => {
		const response = answer(request, probe)
		if (request.capabilities === true) return { ...response, capabilities: { ...response.capabilities as object, ...declared[mode] } }
		if (mode !== 'echoes-readings' || request.entry === 'splitFrontMatter') return response
		return { id: request.id as string, exception: JSON.stringify(request) }
	}
	const requests = readFileSync(0, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line))
	process.stdout.write(requests.map(request => JSON.stringify(respond(request)) + '\n').join(''))
}
