import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEdits, lineStarts, mergeEdits, offsetsThroughEdits, throughEdits, type TextEdit } from '../tooling/text-edits.ts'

type Merge = typeof mergeEdits

const insertion = (at: number, replacement: string): TextEdit => ({ start: at, end: at, replacement })
const inserts = (edit: TextEdit) => edit.start === edit.end

// The reference for `mergeEdits`, written from its description alone. It keeps a list of the characters and gaps that
// the replacements have and of the gaps that the insertions share, asks for the text of an edit place by place, sorts
// the edits, and splices each into the text from its end. Fixes that overlap have no text. The sort is stable: edits
// of one place and one kind stay in the order of their fixes, and an edit that two fixes hold stands in both turns.
function plain(text: string, fixes: readonly (readonly TextEdit[])[]): string | 'overlap' {
	const edits = fixes.flat()
	const replaced: string[] = []
	const inserted: number[] = []
	for (const edit of edits) {
		if (inserts(edit)) {
			if (replaced.includes(`gap ${edit.start}`)) return 'overlap'
			inserted.push(edit.start)
		}
		for (let at = edit.start; at < edit.end; at++) {
			const places = at > edit.start ? [`gap ${at}`, `character ${at}`] : [`character ${at}`]
			if (places.some(place => replaced.includes(place)) || at > edit.start && inserted.includes(at)) return 'overlap'
			replaced.push(...places)
		}
	}
	const ordered = [...edits].sort((a, b) => a.start - b.start || Number(!inserts(a)) - Number(!inserts(b)))
	const characters = text.split('')
	for (const edit of ordered.reverse()) characters.splice(edit.start, edit.end - edit.start, edit.replacement)
	return characters.join('')
}

// Every fix of a kind that the fixer makes, at every place of a text of three characters: an insertion, a replacement,
// two insertions as a pair of braces has them, and a replacement with an insertion before or after it. `name` tells the
// edits of one fix from those of another in the result.
function fixesOf(length: number, name: string): TextEdit[][] {
	const fixes: TextEdit[][] = []
	for (let start = 0; start <= length; start++) {
		fixes.push([insertion(start, name)])
		for (let end = start; end <= length; end++) fixes.push([insertion(start, name + '{'), insertion(end, name + '}')])
		for (let end = start + 1; end <= length; end++) {
			const replacement = { start, end, replacement: name + '=' }
			fixes.push([replacement])
			for (let before = 0; before <= start; before++) fixes.push([insertion(before, name + '{'), replacement])
			for (let after = end; after <= length; after++) fixes.push([replacement, insertion(after, name + '}')])
		}
	}
	return fixes
}

// Every three such fixes in every order: whatever one edit can be to another at a boundary that they share, with a
// third that came before, between or after them, or with the first once more, the same edits in a second turn. A merge
// that throws for its fixes has seen an overlap.
function agreesWithThePlainApplier(merge: Merge): { merged: number; overlaps: number } {
	const text = 'abc'
	const seen = { merged: 0, overlaps: 0 }
	const [firsts, seconds, thirds] = ['A', 'B', 'C'].map(name => fixesOf(text.length, name))
	for (const first of firsts) for (const second of seconds) for (const third of [...thirds, first]) {
		const fixes = [first, second, third]
		const expected = plain(text, fixes)
		let actual: string
		try {
			actual = applyEdits(text, merge(fixes, text.length))
		} catch (error) {
			if (!(error instanceof Error && /do not overlap/.test(error.message))) throw error
			actual = 'overlap'
		}
		if (actual !== expected) assert.equal(actual, expected, JSON.stringify(fixes))
		seen[expected === 'overlap' ? 'overlaps' : 'merged']++
	}
	return seen
}

// `mergeEdits` with a fault in its order: two neighbours of its list change places where `misplaced` says so.
const faulty = (misplaced: (a: TextEdit, b: TextEdit) => boolean): Merge => (fixes, length) => {
	const edits = mergeEdits(fixes, length)
	for (let i = 1; i < edits.length; i++)
		if (misplaced(edits[i - 1], edits[i])) [edits[i - 1], edits[i]] = [edits[i], edits[i - 1]]
	return edits
}

test('the merge of three fixes at shared boundaries is what a plain applier sorts and splices, or an overlap for both', () => {
	const { merged, overlaps } = agreesWithThePlainApplier(mergeEdits)
	assert.ok(merged > 10_000 && overlaps > 10_000, `${merged} merged, ${overlaps} overlaps`)
	// An insertion that the first fix and the third hold stands before that of the second and after it.
	const x = insertion(0, 'X')
	const again = [[x], [insertion(0, 'Y')], [x]]
	assert.equal(plain('z', again), 'XYXz')
	assert.equal(applyEdits('z', mergeEdits(again, 1)), 'XYXz')
})

test('a fault in the merge fails the comparison with the plain applier', () => {
	// The opening brace after the replacement of the key that starts there.
	assert.throws(() => agreesWithThePlainApplier(faulty((a, b) => inserts(a) && !inserts(b) && a.start === b.start)), /in the order of the text/)
	// The closing brace before the replacement of the value that ends there.
	assert.throws(() => agreesWithThePlainApplier(faulty((a, b) => !inserts(a) && inserts(b) && a.end === b.start)), /in the order of the text/)
	// Two insertions at one place in another order than that of their fixes.
	assert.throws(() => agreesWithThePlainApplier(faulty((a, b) => inserts(a) && inserts(b) && a.start === b.start)), assert.AssertionError)
	// An overlap that the merge lets pass: the fix that came later is dropped without a word.
	assert.throws(() => agreesWithThePlainApplier((fixes, length) => {
		try {
			return mergeEdits(fixes, length)
		} catch {
			return mergeEdits(fixes.slice(0, 1), length)
		}
	}), assert.AssertionError)
	// And one that it sees where there is none: an insertion at the end of a replacement.
	assert.throws(() => agreesWithThePlainApplier((fixes, length) => {
		const edits = mergeEdits(fixes, length)
		if (edits.some((edit, i) => i > 0 && inserts(edit) && !inserts(edits[i - 1]) && edits[i - 1].end === edit.start))
			throw new Error('Expected fixes that do not overlap')
		return edits
	}), assert.AssertionError)
})

test('braces stand outside the new spellings of the key and the value whose ends they share', () => {
	const text = 'x: [a b: True]'
	const braces = [insertion(4, '{'), insertion(13, '}')]
	const key = [{ start: 4, end: 7, replacement: '"a b"' }]
	const value = [{ start: 9, end: 13, replacement: 'true' }]
	for (const fixes of [[braces, key, value], [braces, value, key], [key, braces, value], [key, value, braces], [value, braces, key],
		[value, key, braces]]) {
		assert.equal(applyEdits(text, mergeEdits(fixes, text.length)), 'x: [{"a b": true}]')
	}
	// The value that no text spells is written where the braces close, after the padding that a replacement leaves.
	const empty = mergeEdits([[insertion(4, '{'), insertion(6, ' null}')], [{ start: 4, end: 5, replacement: '"a"' }]], 7)
	assert.equal(applyEdits('x: [a:]', empty), 'x: [{"a": null}]')
})

test('fixes that overlap are a fault of their writers, and the merge throws', () => {
	const merged = (...fixes: TextEdit[][]) => applyEdits('abcdef', mergeEdits(fixes, 6))
	const overlap = /Expected fixes that do not overlap/
	const middle = [{ start: 2, end: 4, replacement: 'X' }]
	// Two replacements of one character, whichever fix came first and whatever else it holds.
	assert.throws(() => merged(middle, [insertion(0, '<'), { start: 3, end: 5, replacement: 'Y' }]), overlap)
	assert.throws(() => merged([{ start: 1, end: 3, replacement: 'Y' }], [insertion(6, '>')], middle), overlap)
	assert.throws(() => merged(middle, [{ start: 0, end: 6, replacement: 'Y' }]), overlap)
	assert.throws(() => merged(middle, [{ start: 3, end: 4, replacement: 'Y' }]), overlap)
	// The same replacement twice is two of them.
	assert.throws(() => merged(middle, middle), overlap)
	assert.throws(() => merged(middle, [{ start: 2, end: 6, replacement: 'Y' }]), overlap)
	// An insertion into replaced text, and a replacement of text with an insertion in it.
	assert.throws(() => merged(middle, [insertion(3, '|')]), overlap)
	assert.throws(() => merged([insertion(3, '|')], middle), overlap)
	// At either end of a replacement an insertion is none, whichever came first, nor is a replacement next to it.
	assert.equal(merged(middle, [insertion(2, '<')], [insertion(4, '>')]), 'ab<X>ef')
	assert.equal(merged([insertion(2, '<')], [insertion(4, '>')], middle), 'ab<X>ef')
	assert.equal(merged(middle, [{ start: 0, end: 2, replacement: 'W' }], [{ start: 4, end: 6, replacement: 'Y' }]), 'WXY')
	// Insertions share a gap, in the order of their fixes.
	assert.equal(merged([insertion(3, '1')], [insertion(3, '2'), insertion(3, '3')], [insertion(3, '4')]), 'abc1234def')
})

test('the merge reads the ends of each edit a fixed number of times, however many fixes there are', () => {
	for (const pairs of [1000, 7000]) {
		const steps = { ends: 0 }
		const counted = ({ start, end, replacement }: TextEdit): TextEdit => ({ replacement,
			get start() {
				steps.ends++
				return start
			},
			get end() {
				steps.ends++
				return end
			} })
		// For each pair its braces, the quotes of its key and the spelling of its value: four edits of three fixes.
		const item = 'a b: True, '
		const fixes = Array.from({ length: pairs }, (_, i) => item.length * i).flatMap(at => [
			[insertion(at, '{'), insertion(at + 9, '}')],
			[{ start: at, end: at + 3, replacement: '"a b"' }],
			[{ start: at + 5, end: at + 9, replacement: 'true' }],
		])
		const edits = mergeEdits(fixes.map(fix => fix.map(counted)), item.length * pairs)
		// The ends of an edit are read four times: twice to see that the fix is one, and twice to take the edit in its
		// turn. A comparison of every fix with every other reads millions of ends for the thousand pairs.
		assert.equal(steps.ends, 4 * 4 * pairs)
		assert.equal(applyEdits(item.repeat(pairs), edits), '{"a b": true}, '.repeat(pairs))
	}
})

test('any number of insertions share a gap, and any number of fixes hold no edit', () => {
	// As many as no call takes for its arguments.
	const many = 150_000
	const edits = mergeEdits(Array.from({ length: many }, (_, i) => [insertion(0, String(i))]), 1)
	assert.equal(edits.length, many)
	assert.ok(edits.every((edit, i) => edit.replacement === String(i)))
	assert.deepEqual(mergeEdits(Array.from({ length: many }, () => []), 0), [])
})

test('an offset of the text has an offset in the edited text where its character is still there', () => {
	const text = 'x: [a b: True]'
	const edits = [insertion(4, '{'), { start: 4, end: 7, replacement: '"a b"' }, { start: 9, end: 13, replacement: '' }, insertion(13, '}')]
	assert.equal(applyEdits(text, edits), 'x: [{"a b": }]')
	// The key keeps its start, behind the brace, where its quotes start, and what stands further inside it has no
	// offset. Nor has any character of the value that is gone, the first no more than the others: the closing brace
	// that stands there now is none of them.
	assert.deepEqual([...offsetsThroughEdits(edits, text.length)], [0, 1, 2, 3, 5, -1, -1, 10, 11, -1, -1, -1, -1, 13, 14])
	// Whatever the edits, an offset has none inside a replaced span and at a character that is deleted, and else the
	// one where `throughEdits` takes it. The character there is the one it was, unless it starts a replacement.
	for (const fixes of [[[insertion(0, '<<')], [insertion(3, '')], [{ start: 0, end: 3, replacement: 'A' }]], [[{ start: 1, end: 2, replacement: 'long' }],
		[insertion(2, '|'), insertion(3, '>')]], [[{ start: 0, end: 2, replacement: '' }], [insertion(2, 'c')]], [[{ start: 0, end: 2, replacement: 'AB' }]], []]) {
		const merged = mergeEdits(fixes, 3)
		const edited = applyEdits('abc', merged)
		const moved = offsetsThroughEdits(merged, 3)
		assert.equal(moved.length, 4)
		moved.forEach((to, offset) => {
			const edit = merged.find(edit => edit.start <= offset && offset < edit.end)
			assert.equal(to < 0, edit !== undefined && (edit.start < offset || edit.replacement === ''), `${JSON.stringify(merged)} at ${offset}`)
			if (to < 0) return
			assert.equal(to, throughEdits(offset, merged))
			if (!edit) assert.equal(edited.charAt(to), 'abc'.charAt(offset))
		})
	}
})

test('edits that are no fix are an error of the caller', () => {
	const expected = /in the order of the text, none inside another/
	const first = { start: 0, end: 2, replacement: '' }
	assert.throws(() => mergeEdits([[{ start: 2, end: 3, replacement: '' }, first]], 3), expected)
	assert.throws(() => mergeEdits([[first, { start: 1, end: 3, replacement: '' }]], 3), expected)
	assert.throws(() => mergeEdits([[{ start: 2, end: 1, replacement: '' }]], 3), expected)
	assert.throws(() => mergeEdits([[{ start: 2, end: 4, replacement: '' }]], 3), expected)
	assert.throws(() => applyEdits('abc', [{ start: 1, end: 3, replacement: '' }, first]), expected)
	// An offset between two code units is none: at the start alone, at the end alone, and at both.
	assert.throws(() => mergeEdits([[{ start: 0.5, end: 1, replacement: 'z' }]], 2), /at whole offsets/)
	assert.throws(() => mergeEdits([[{ start: 0, end: 1.5, replacement: 'z' }]], 2), /at whole offsets/)
	assert.throws(() => mergeEdits([[{ start: 0.5, end: 0.5, replacement: 'z' }]], 2), /at whole offsets/)
	assert.deepEqual(mergeEdits([], 0), [])
})

test('a line starts after each of the three line breaks', () => {
	assert.deepEqual(lineStarts(''), [0])
	assert.deepEqual(lineStarts('a\nb\r\nc\rd\n'), [0, 2, 5, 7, 9])
	assert.deepEqual(lineStarts('\r\r\n\n'), [0, 1, 3, 4])
})
