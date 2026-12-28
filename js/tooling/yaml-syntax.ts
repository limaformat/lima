import { codePointCount, DOCUMENT_BYTES } from '../src/limits.ts'
import { lineStarts } from './text-edits.ts'
import { isAlias, isCollection, isNode, isPair, parseDocument, YAMLParseError, type Document } from './yaml-browser.mjs'
import type { FrontMatterReader } from './yaml-fixes.ts'

/** Parser errors followed by unresolved aliases, with 1-based positions within the front matter. */
export function yamlSyntaxFindings(text: string, reader: FrontMatterReader) {
	if (reader === 'lima' || Buffer.byteLength(text) > DOCUMENT_BYTES) return []
	// The parser recognizes LF and CRLF. Replacing a bare CR keeps every offset in the source text.
	const document = parseDocument(text.replace(/\r(?!\n)/g, '\n'), { version: '1.2', prettyErrors: false })
	const errors = document.errors.concat(unresolvedAliasErrors(document))
	if (!errors.length) return []
	const findings = errors.map(({ message }) => ({ ruleId: 'yaml/syntax', severity: 'error' as const, message, line: 1, column: 1 }))
	const sites = errors.map(({ pos: [offset] }, index) => ({ index, offset })).sort((a, b) => a.offset - b.offset)
	const starts = lineStarts(text)
	let line = 0, counted = 0, column = 1
	// Offsets are UTF-16. Count each line's code points as far as the errors on that line, once.
	for (const { index, offset } of sites) {
		while (line + 1 < starts.length && starts[line + 1] <= offset) {
			counted = starts[++line]
			column = 1
		}
		column += codePointCount(text.slice(counted, offset))
		counted = offset
		findings[index].line = line + 1
		findings[index].column = column
	}
	return findings
}

/** Walk a parsed document in source order without copying an ancestry path at each depth. */
export function unresolvedAliasErrors(document: Document): YAMLParseError[] {
	const anchors = new Set<string>()
	const errors: YAMLParseError[] = []
	const pending: unknown[] = [document.contents]
	while (pending.length) {
		const node = pending.pop()
		if (isPair(node)) {
			pending.push(node.value, node.key)
			continue
		}
		if (!isNode(node)) continue
		if (isAlias(node)) {
			// The parser already reports an alias with an empty name.
			if (node.source && !anchors.has(node.source)) {
				const [start, end] = node.range!
				errors.push(new YAMLParseError([start, end], 'BAD_ALIAS',
					`Unresolved alias (the anchor must be set before the alias): ${node.source}`))
			}
			continue
		}
		if (node.anchor) anchors.add(node.anchor)
		if (isCollection(node)) {
			// The stack reverses each batch, so visit the collection before its items and the first item next.
			for (let index = node.items.length - 1; index >= 0; index--) pending.push(node.items[index])
		}
	}
	return errors
}
