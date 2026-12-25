// Text edits against one original text. A fix is a list of edits, taken whole. The fixes of a patch are made by the
// writers of this package, each of which writes its own text, so they are composed as TypeScript's language service
// composes the text changes that it makes itself: put in the order of the text, where an overlap is a fault and no
// case to decide. That list is what is read back, written, shown as a diff and followed for the place of a line.

export interface TextEdit {
	/** Offsets in UTF-16 code units of the original text. An edit whose start is its end inserts. */
	readonly start: number
	readonly end: number
	readonly replacement: string
}

/** The text with the edits made. The edits are in the order of the text, none inside another, as `mergeEdits` gives them. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
	const parts: string[] = []
	let copied = 0
	for (const edit of edits) {
		if (edit.start < copied) throw new Error('Expected edits in the order of the text, none inside another')
		parts.push(text.slice(copied, edit.start), edit.replacement)
		copied = edit.end
	}
	return parts.join('') + text.slice(copied)
}

/**
 * The edits of several fixes as one list in the order of the text.
 *
 * The edits are ordered by their start. Of those with one start the insertions come first, in the order of their
 * fixes, and the replacement last: an opening brace stands before the quotes of a key that starts there. A
 * replacement starts before an insertion at its end, so a closing brace stands after the new spelling of a value
 * that ends there.
 *
 * The edits of one fix are in the order of the text, none inside another, at whole offsets, and no fix touches the
 * text of another: a replacement has its characters and the gaps between them to itself, and leaves the gaps at its
 * two ends to insertions, which share a gap. Anything else is a fault of the writer that made the fix, and the call
 * throws. The work is one step for each fix, each edit and each offset of the text. No edit is compared with another,
 * and nothing is sorted.
 */
export function mergeEdits(fixes: readonly (readonly TextEdit[])[], length: number): TextEdit[] {
	// The edits by their start.
	const inserted: TextEdit[][] = []
	const replaced: TextEdit[][] = []
	for (const edits of fixes) {
		let copied = 0
		for (const edit of edits) {
			const { start, end } = edit
			if (!(Number.isInteger(start) && Number.isInteger(end) && copied <= start && start <= end && end <= length))
				throw new Error('Expected the edits of a fix in the order of the text, none inside another, at whole offsets')
			copied = end
			;((start === end ? inserted : replaced)[start] ??= []).push(edit)
		}
	}
	const merged: TextEdit[] = []
	let copied = 0
	const take = (edits?: TextEdit[]) => {
		if (edits) for (const edit of edits) {
			if (edit.start < copied) throw new Error('Expected fixes that do not overlap: each writer changes its own text')
			merged.push(edit)
			copied = edit.end
		}
	}
	for (let offset = 0; offset <= length; offset++) {
		take(inserted[offset])
		take(replaced[offset])
	}
	return merged
}

/**
 * Where an offset of a text stands once the edits are made in it, or with `back` where an offset of the edited text
 * stood before them. An offset inside a replaced span or inside its replacement is the start of the other.
 */
export function throughEdits(offset: number, edits: readonly TextEdit[], back = false): number {
	let delta = 0
	for (const edit of edits) {
		const start = back ? edit.start + delta : edit.start
		if (offset < start) break
		if (offset < (back ? start + edit.replacement.length : edit.end)) return back ? edit.start : start + delta
		delta += edit.replacement.length - (edit.end - edit.start)
	}
	return back ? offset - delta : offset + delta
}

/**
 * Where every offset of a text stands once the edits are made in it: its offset in the edited text, or -1 where it has
 * none. A character that no edit touches has one, and so has the first character of a span with a replacement that is
 * not empty: the start of that replacement. A deleted character, the first of its span included, and what stands
 * further inside a replaced span have none. One step for each offset of the text and each edit.
 */
export function offsetsThroughEdits(edits: readonly TextEdit[], length: number): Int32Array {
	const moved = new Int32Array(length + 1)
	let offset = 0
	let delta = 0
	// The text that no edit touches, up to an offset.
	const copy = (to: number) => {
		for (; offset < to; offset++) moved[offset] = offset + delta
	}
	for (const { start, end, replacement } of edits) {
		copy(start)
		moved.fill(-1, start, end)
		if (start < end && replacement) moved[start] = start + delta
		offset = end
		delta += replacement.length - (end - start)
	}
	copy(length + 1)
	return moved
}

/** The offset at which each line of a text starts. */
export function lineStarts(text: string): number[] {
	return [0, ...Array.from(text.matchAll(/\r\n|\r|\n/g), ({ 0: lineBreak, index }) => index + lineBreak.length)]
}
