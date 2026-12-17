// Unified diff records are LF-delimited, including for CRLF files (the CR belongs to the line).
import { isAbsolute } from 'node:path'
import { applyEdits, type TextEdit } from '../../js/tooling/yaml-fixes.ts'
import type { FrontMatterEdit } from './check.ts'
import { withSlashes } from './files.ts'

const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const record = (prefix: string, line: string) => prefix + line + (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n')

// Git's quoted path form takes C escapes, including three octal digits for a control byte.
function label(path: string): string {
	if (!/["\\\x00-\x1f\x7f]/.test(path)) return path
	return '"' + path.replace(/["\\\x00-\x1f\x7f]/g, c =>
		c === '"' || c === '\\' ? '\\' + c : '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')) + '"'
}

// A marker replacement, a line join, a date spelling and braces stay on one line, and its line stays where it is. An
// edit that spans lines replaces them: by nothing where blank lines go, by one line where a quoted value moves onto
// its opening line, and by the lines of a literal block scalar. A line survives a pass when no edit replaces its line
// end, and it then stands as many lines further down as the edits before it added. Track the original line ends and
// that count through each pass, whose edits have offsets in the document as the pass found it.
function survivingLines(before: string[], start: number, document: string, passes: TextEdit[][]) {
	const lineEnds = (text: string) => text.split('\n').length - 1
	let offset = -start // Edits are relative to the front matter, lines start at the opening fence.
	let lines = before.map((text, index) => {
		offset += text.length
		return { index, fresh: index, end: offset - 1 }
	})
	for (const edits of passes) {
		let i = 0, shift = 0, added = 0
		lines = lines.filter(line => {
			while (i < edits.length && edits[i].end <= line.end) {
				const edit = edits[i++]
				shift += edit.replacement.length - (edit.end - edit.start)
				added += lineEnds(edit.replacement) - lineEnds(document.slice(edit.start, edit.end))
			}
			if (i < edits.length && edits[i].start <= line.end) return false
			line.end += shift
			line.fresh += added
			return true
		})
		document = applyEdits(document, edits)
	}
	return lines
}

export function unifiedDiff(path: string, source: string, edit: FrontMatterEdit): string {
	// Complete the last LF-delimited record, including at EOF or in a CR-only file.
	const lf = source.indexOf('\n', edit.end)
	const tail = source.slice(edit.end, lf === -1 ? source.length : lf + 1)
	const before = linesOf(source.slice(0, edit.end) + tail)
	const after = linesOf(source.slice(0, edit.start) + edit.document + tail)
	const name = withSlashes(path)
	const outside = isAbsolute(path) || name.startsWith('../')
	const separator = name.includes(' ') ? '\t' : ''
	const oldPath = label(outside ? name : 'a/' + name), newPath = label(outside ? name : 'b/' + name)
	const out = [`--- ${oldPath}${separator}\n+++ ${newPath}${separator}\n`]

	// The line that ends the front matter is outside every edit, so it survives as the last line of both texts.
	const lines = survivingLines(before, edit.start, source.slice(edit.start, edit.end), edit.passes)
	if (lines.at(-1)?.fresh !== after.length - 1) throw new Error('Expected YAML edits to account for every physical line break')
	const changes: { old: number; nextOld: number; fresh: number; nextFresh: number }[] = []
	let old = 0, fresh = 0
	for (const { index: i, fresh: j } of lines) {
		if (before[i] !== after[j]) continue
		if (old !== i || fresh !== j) changes.push({ old, nextOld: i, fresh, nextFresh: j })
		old = i + 1
		fresh = j + 1
	}
	if (old < before.length || fresh < after.length) changes.push({ old, nextOld: before.length, fresh, nextFresh: after.length })

	for (let i = 0; i < changes.length;) {
		const first = changes[i]
		const context = Math.min(3, first.old)
		const start = first.old - context, newStart = first.fresh - context
		let at = start
		const body: string[] = []
		let last
		do {
			last = changes[i++]
			for (; at < last.old; at++) body.push(record(' ', before[at]))
			for (; at < last.nextOld; at++) body.push(record('-', before[at]))
			for (let j = last.fresh; j < last.nextFresh; j++) body.push(record('+', after[j]))
		} while (i < changes.length && changes[i].old - at <= 6)
		const trailing = Math.min(3, before.length - at)
		for (let j = 0; j < trailing; j++) body.push(record(' ', before[at + j]))
		out.push(`@@ -${start + 1},${at + trailing - start} +${newStart + 1},${last.nextFresh + trailing - newStart} @@\n`, body.join(''))
	}
	return out.join('')
}
