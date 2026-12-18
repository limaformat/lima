import { parse, stringifyCore, type ParseOptions } from '../index.ts'

/**
 * The engine shape of gray-matter's `engines` option, which `matter()`, `matter.stringify` and `file.stringify` call.
 * `parse` takes the text as gray-matter passes it, from the rest of the opening fence line on.
 */
export type LimaEngine = {
	parse(block: string): Record<string, unknown>
	stringify(data: object): string
}

/**
 * An engine for gray-matter (https://github.com/jonschlinkert/gray-matter) that reads front matter with `parse` and
 * these options and writes it with `stringifyCore`. It reads Core unless `mode` is `'references'`, so that a read and
 * a write keep `${…}`, `$(…)` and `$$` as written (§13).
 */
export function limaEngine(options?: ParseOptions | null): LimaEngine {
	// parse checks the options as given, and an empty document reads as {}: a wrong option throws here, before a file.
	parse('', options)
	// The options as parse reads them, its own enumerable data properties, with the engine's mode filled in. parse then
	// refuses partials for Core.
	const given: ParseOptions = { ...options }
	const parseOptions: ParseOptions = { ...given, mode: given.mode ?? 'core' }
	parse('', parseOptions)
	return {
		// gray-matter passes its own options as a second argument, which Lima does not read.
		parse: block => parse(documentOf(block), parseOptions),
		stringify(data) {
			// gray-matter types the data as any object, and stringifyCore refuses one that is no mapping.
			const text = stringifyCore(data as Record<string, unknown>)
			// gray-matter writes no front matter for '{}', which js-yaml writes for empty data (lib/stringify.js).
			if (text === '') return '{}'
			// gray-matter trims the text it writes (lib/stringify.js). Canonical Core starts with a key and ends with LF,
			// and only the last line of a | body can end with whitespace before it, wide whitespace such as U+3000.
			if (text.trimEnd().length < text.length - 1) {
				const cp = text.charCodeAt(text.length - 2).toString(16).toUpperCase().padStart(4, '0')
				throw new Error(`Lima: gray-matter would trim U+${cp} at the end of the front matter`)
			}
			return text
		},
	}
}

// gray-matter passes the rest of the opening fence line and the lines after it, up to the LF of its closing '\n---'
// (index.js, parseMatter). Lima reads the lines after the fence with that LF, as splitFrontMatter gives them: line 1
// is the first line after the opening fence. A file of one line has no LF, and Lima reads what gray-matter took of it.
function documentOf(block: string): string {
	return block.slice(block.indexOf('\n') + 1) + '\n'
}
