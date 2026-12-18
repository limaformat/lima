// Unified diff records are LF-delimited, including for CRLF files (the CR belongs to the line).
import { isAbsolute } from 'node:path'
import type { TextEdit } from '../../js/tooling/yaml-fixes.ts'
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

// A marker replacement, a line join, a date spelling and braces all stay on one line. An edit that spans lines
// removes line ends and adds none: it deletes blank lines, or moves a quoted value onto its opening line. Track the
// original line ends through each pass using those edit offsets.
function survivingLines(before: string[], start: number, passes: TextEdit[][]) {
	let offset = -start // Edits are relative to the front matter, lines start at the opening fence.
	let lines = before.map((text, index) => {
		offset += text.length
		return { index, end: offset - 1 }
	})
	for (const edits of passes) {
		let i = 0, shift = 0
		lines = lines.filter(line => {
			while (i < edits.length && edits[i].end <= line.end) {
				const edit = edits[i++]
				shift += edit.replacement.length - (edit.end - edit.start)
			}
			if (i < edits.length && edits[i].start <= line.end) return false
			line.end += shift
			return true
		})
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

	const lines = survivingLines(before, edit.start, edit.passes)
	if (lines.length !== after.length) throw new Error('Expected YAML edits to preserve or remove physical line breaks')
	const changes: { old: number; nextOld: number; fresh: number; nextFresh: number }[] = []
	let old = 0, fresh = 0
	for (const [j, { index: i }] of lines.entries()) {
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
