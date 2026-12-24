import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectCore, parse, parseCore } from '../src/index.ts'
import { applyEdits, applyFixes, FixVerification, MAX_FIX_READS, sameCoreValue, throughEdits, yamlFixes } from '../tooling/yaml-fixes.ts'

function fixed(text: string): string {
	const fixes = yamlFixes(text)
	for (const fix of fixes) {
		assert.deepStrictEqual(parseCore(applyFixes(text, [fix]), { strict: false }), parseCore(text, { strict: false }))
		assert.deepStrictEqual(yamlFixes(text, { select: other => other.span.start.offset === fix.span.start.offset }), [fix])
	}
	return applyFixes(text, fixes)
}

test('date-times retain the written offset and require an instant with whole seconds', () => {
	for (const [source, expected] of [
		['2024-01-01 10:00:00 +0100', '2024-01-01T10:00:00+01:00'],
		['2024-01-01T10:00:00-0030', '2024-01-01T10:00:00-00:30'],
		['2024-01-01 10:00:00 Z', '2024-01-01T10:00:00Z'],
		['2024-01-01 10:00:00.0Z', '2024-01-01T10:00:00Z'],
		['2023-03-10T17:00:00.000Z', '2023-03-10T17:00:00Z'],
		['2024-01-01T10:00:00. +0100', '2024-01-01T10:00:00+01:00'],
	]) assert.equal(fixed('x: [' + source + ']'), 'x: [' + expected + ']')
	for (const value of ['2024-01-01T10:00:00.125 +0100', '2024-01-01T10:00:00.0010Z', '2024-01-01T10:00:00.5Z',
		'2024-01-01 10:00:00', '2024-02-31 10:00:00 Z', '2024-01-01T10:00:00+01:00'])
		assert.deepEqual(yamlFixes('x: ' + value), [])
})

test('date interpolation keeps its source spelling, including through an alias', () => {
	const date = 'd: 2024-01-01 10:00:00 +0100'
	for (const suffix of ['s: on ${d}', 's: "on ${d}"', 'copy: ${d}\ns: on ${copy}']) {
		const source = [date, suffix, 'x: [a: b]', 'body: >-', '  two', '  lines'].join('\n')
		assert.notDeepEqual(parse(source, { strict: false }), parse(source.replace(' 10:00:00 +0100', 'T10:00:00+01:00'), { strict: false }))
		assert.equal(fixed(source), source.replace('a: b', '{a: b}').replace('>-', '|-').replace('  lines', '  ^^lines'))
	}
	// A pure reference copies the instant, and an escaped dollar is literal.
	for (const suffix of ['copy: ${d}', 's: on $${d}'])
		assert.equal(fixed(date + '\n' + suffix), 'd: 2024-01-01T10:00:00+01:00\n' + suffix)
})

test('two thousand fractional seconds are refused on the original inspection alone', () => {
	const reads: string[] = []
	const source = 'd:\n' + '  - 2024-01-01 10:00:00.5Z\n'.repeat(2000)
	assert.deepEqual(yamlFixes(source, { inspect(text) {
		reads.push(text)
		const result = inspectCore(text)
		assert.equal(result.scalars.length, 2000)
		return result
	} }), [])
	assert.deepEqual(reads, [source])
})

test('an unavailable partial withholds date edits and a hard parse failure has no reference value', () => {
	const source = 'd: 2024-01-01 00:00:00 Z\ns: $(missing)\nx: [a: b]'
	assert.equal(fixed(source), source.replace('a: b', '{a: b}'))
	assert.deepEqual(yamlFixes(source + '\nm: {x: 1}\nbad: on ${m}'), [])
})

test('a References failure on a candidate records the document that owns its diagnostic line', () => {
	const compact = '2024-01-01T10:00:00+0100'
	const source = ['k: >', '  a', '', '  b', 'd: ' + compact, 's: ' + 'x'.repeat(16384 - compact.length) + '${d}'].join('\n')
	const verification = new FixVerification()
	const fixed = applyFixes(source, yamlFixes(source, { verification }))
	assert.equal(fixed, source.replace('>', '|').replace('\n\n', '\n'))
	const blocker = verification.blockedByReferences
	assert.equal(blocker?.diagnostic.code, 'RESOURCE_LIMIT')
	assert.equal(blocker.diagnostic.line, 5)
	assert.equal(blocker.document, fixed.replace('+0100', '+01:00'))
})

test('a References error in a batch cannot name a blocked fix until the failing candidate is isolated', () => {
	const compact = '2024-01-01T10:00:00+0100'
	const source = ['d: ' + compact, 'k: [a: b]', 's: ' + 'x'.repeat(16384 - compact.length) + '${d}'].join('\n')
	const verification = new FixVerification()
	verification.remaining = 4 // Read both values for the original and the batch, stopping before either half.
	assert.deepEqual(yamlFixes(source, { verification }), [])
	assert.equal(verification.blockedByReferences, undefined)
	assert.equal(verification.unchecked, 2)
})

test('an original References error stops verification before any candidate reads', () => {
	const source = 'x: [a: b]\nm: {x: 1}\ns: on ${m}'
	const verification = new FixVerification()
	assert.deepEqual(yamlFixes(source, { verification }), [])
	assert.equal(verification.blockedByReferences?.diagnostic.code, 'INVALID_INTERPOLATION')
	assert.equal(verification.remaining, MAX_FIX_READS - 2)
})

test('a pair takes braces only around its item, and only for a recovered member without another warning', () => {
	assert.deepEqual(yamlFixes('x: [\u00a0a: 1]'), [])
	const source = 'x: [ "😀": "a, b" , a: True, 0x10: 1, wide: x\u00a0, two keys: 1, ' +
		'c: [a], bare:, empty: , decimal: 1.10, last: 2 ] # note'
	assert.equal(fixed(source), source.replace('"😀": "a, b"', '{"😀": "a, b"}')
		.replace('empty:', '{empty: null}').replace('last: 2', '{last: 2}'))
})

test('a float member can keep its numeric kind when its decimal spelling needs no warning', () => {
	const source = 'x: [zero: 0e1, half: .5, whole: 1e2, rounded: 1.0000000000000001]'
	assert.equal(fixed(source), 'x: [{zero: 0e1}, {half: .5}, {whole: 1e2}, rounded: 1.0000000000000001]')
})

test('literal output follows the folded value across mixed line breaks, paragraphs, indentation and chomping', () => {
	const source = 'items:\r\n  - x: >  \r\n\n      one\r      two\r\n\r\n      three\n        four\n      \tfive\n\nnext: 1'
	const expected = source.replace('>  ', '|  ').replace('      two\r\n\r\n', '      ^^two\r\n')
	assert.equal(fixed(source), expected)
	assert.deepEqual(parseCore(expected), parseCore(source, { strict: false }))
	assert.equal(fixed('x: >\n  a'), 'x: |-\n  a')
	assert.equal(fixed('x: >\n  a '), 'x: |-\n  a ')
	assert.equal(fixed('x: >\n   \nnext: 1'), 'x: |\n   \nnext: 1')
	assert.equal(fixed('x: >-  \n\nother: x'), 'x: |-  \n\nother: x')
})

test('a literal fix keeps line-end padding and final surplus spaces', () => {
	for (const body of ['  one \n', '  one\t\n', '  x\n   \n']) {
		const source = 'x: >\n' + body
		const edited = fixed(source)
		assert.equal(edited, 'x: |\n' + body)
		assert.deepEqual(parseCore(edited), parseCore(source, { strict: false }))
	}
})

test('a tab-only content line would warn as an empty line in the literal body', () => {
	const source = 'x: >\n  x\n  \t\n'
	assert.throws(() => parseCore(source.replace('>', '|')), /tab on an empty block scalar line/)
	assert.deepEqual(yamlFixes(source), [])
})

test('a leading blank line longer than the body indentation prevents a folded body', () => {
	const source = 'x: >\n   \n  x\n'
	assert.equal(parseCore(source, { strict: false }).x, '>')
	assert.deepEqual(yamlFixes(source), [])
})

test('read-back rejects a padded first line when the literal takes in more content', () => {
	// The tab fixes the folded indentation. The literal treats that line as empty and takes its indentation
	// from the next line, pulling it into the body. The warning count still drops by one.
	const source = 'x: >\n  \t \n \ta\n'
	const before = inspectCore(source)
	const after = inspectCore(source.replace('>', '|'))
	assert.equal(after.diagnostics.length, before.diagnostics.length - 1)
	assert.equal(before.value?.x, '\t \n')
	assert.equal(after.value?.x, ' \t \n\ta\n')
	assert.deepEqual(yamlFixes(source), [])
})

test('leading carets would change the string even in a strictly readable literal', () => {
	const source = 'a: >-\n  ^^carets\nb: [part: one]\n'
	assert.equal(parseCore(source, { strict: false }).a, '^^carets')
	assert.equal(parseCore(source.replace('>-', '|-'), { strict: false }).a, 'carets')
	assert.equal(fixed(source), source.replace('part: one', '{part: one}'))
	assert.deepEqual(yamlFixes(source, { select: f => f.span.start.line === 1 }), [])
})

test('read-back compares scalar kinds, exact instants, collection shapes and source order even for numeric keys', () => {
	for (const [left, right] of [
		['x: [1]', 'x: [1.0]'], ['x: true', 'x: "true"'], ['x: {}', 'x: []'],
		['x: 2020-01-01', 'x: "2020-01-01T00:00:00.000Z"'],
		['x: 2020-01-01', 'x: 2020-01-01T00:00:01Z'],
		['x: {2: a, 1: b}', 'x: {1: b, 2: a}'],
	]) assert.equal(sameCoreValue(inspectCore(left), inspectCore(right)), false)
})

test('only key paths distinguish reordered empty mapping members on read-back', () => {
	const members = 'x:\n  b: {}\n  a: {}'
	const reversed = 'x:\n  a: {}\n  b: {}'
	const left = inspectCore(members), right = inspectCore(reversed)
	assert.equal(JSON.stringify(left.value), '{"x":{"b":{},"a":{}}}')
	assert.deepEqual(left.value, right.value)
	assert.deepEqual(left.scalars, [])
	assert.deepEqual(right.scalars, [])
	assert.equal(sameCoreValue(left, right), false)
	// Simulate a candidate that also reordered the keys. It removes the warning but changes the document.
	const text = members + '\nitems: [k: v]'
	assert.deepEqual(yamlFixes(text, { inspection: inspectCore(text), inspect: edited =>
		inspectCore(edited.replace(members, reversed)) }), [])
})

test('fixes beside other findings need a value for the whole document', () => {
	for (const other of ['flag: True', 'key: a\nkey: b']) {
		const source = other + '\nx: [a: b]\n'
		assert.equal(fixed(source), source.replace('a: b', '{a: b}'))
	}
	assert.deepEqual(yamlFixes('x: [a: b]\ninvalid: [[b]]'), [])
})

test('a folded body cannot introduce a literal-body warning even if the value stays the same', () => {
	// The folded body ends before the unindented tab. The literal body consumes that line and warns about it.
	const source = 'x: >\n  folded\n\t\nnext: 1'
	const literal = source.replace('>', '|')
	assert.deepEqual(parseCore(literal, { strict: false }), parseCore(source, { strict: false }))
	assert.throws(() => parseCore(literal), /tab on an empty block scalar line/)
	assert.deepEqual(yamlFixes(source), [])
})

test('the verified batch fits the document byte limit even when only one pair can take braces', () => {
	const header = 'x: [a: 1, b: 2]\n#'
	const source = header.padEnd(65534, ' ')
	const edits = yamlFixes(source)
	assert.equal(edits.length, 1)
	const result = applyFixes(source, edits)
	assert.equal(result, source.replace('a: 1', '{a: 1}'))
	assert.deepEqual(yamlFixes(result), [])
	assert.deepEqual(parseCore(result, { strict: false }), parseCore(source, { strict: false }))
})

test('a selected quick fix fits by itself even when another edit would make room', () => {
	const source = 'd: 2024-01-01 10:00:00 +01:00\nk: >-\n  a\n\n\n  b\nx: [a: b]\n#'.padEnd(65536, ' ')
	assert.equal(yamlFixes(source).length, 3)
	assert.deepEqual(yamlFixes(source, { select: () => true }).map(f => f.diagnostic.code), ['INVALID_DATE', 'UNSUPPORTED_YAML'])
})

test('two thousand folded scalars holding a tab-only line need only the original read', () => {
	const source = 'items:\n' + '  - k: >\n      a\n      \t\n'.repeat(2000)
	let reads = 0
	const fixes = yamlFixes(source, { inspect(text) {
		reads++
		return inspectCore(text)
	} })
	assert.deepEqual(fixes, [])
	assert.equal(reads, 1)
})

test('two thousand folded scalars ending before a tab-only line need only the original read', () => {
	const source = 'items:\n' + '  - k: >\n      a\n\t\n'.repeat(2000)
	let reads = 0
	const fixes = yamlFixes(source, { inspect(text) {
		reads++
		const result = inspectCore(text)
		assert.equal(result.scalars.length, 2000)
		return result
	} })
	assert.deepEqual(fixes, [])
	assert.equal(reads, 1)
})

test('a selection of three thousand pairs has one read-back for all the quick fixes', () => {
	const source = 'x: [' + Array(3000).fill('k: v').join(', ') + ']'
	let reads = 0
	const fixes = yamlFixes(source, { select: () => true, inspect(text) {
		reads++
		return inspectCore(text)
	} })
	assert.equal(fixes.length, 3000)
	assert.equal(reads, 2)
	assert.deepEqual(parseCore(applyFixes(source, fixes)), parseCore(source, { strict: false }))
})

test('four lists of 500 interpolated dates share one Core and References read budget with the fixable items', () => {
	const dates = Array(500).fill('2024-01-01 10:00:00Z').join(', ')
	const lists = Array.from({ length: 4 }, (_, i) => 'd' + i + ': [' + dates + ']\ns' + i + ': on ${d' + i + '}')
	const source = ['first: [a: b]', ...lists, 'last: [p: q]'].join('\n')
	for (const select of [undefined, () => true]) {
		let coreReads = 0, referenceReads = 0
		const seen = new Set<string>()
		const fixes = yamlFixes(source, { select,
			inspect(text) { coreReads++; return inspectCore(text) },
			evaluate(text, options) { referenceReads++; seen.add(text); return parse(text, options) },
		})
		assert.ok(coreReads > 1 && referenceReads > 1)
		assert.ok(coreReads + referenceReads <= MAX_FIX_READS)
		const edited = applyFixes(source, fixes)
		assert.equal(edited, source.replace('a: b', '{a: b}'))
		assert.ok(seen.has(edited))
		assert.deepEqual(parse(edited, { strict: false }), parse(source, { strict: false }))
	}
})

test('a budget notice requires a missing read, including a References read on either side', () => {
	const source = 'x: [a: b]\nr: ${x}'
	for (const reads of [1, 2, 3, 4]) {
		const verification = new FixVerification()
		verification.remaining = reads
		const complete = reads === 4
		assert.equal(yamlFixes(source, { verification }).length, complete ? 1 : 0)
		assert.equal(verification.remaining, 0)
		assert.equal(verification.unchecked, complete ? 0 : 1)
	}
	// The last read can also finish a refusal, leaving no unverified candidates.
	const verification = new FixVerification()
	verification.remaining = 4
	assert.deepEqual(yamlFixes('d: 2024-01-01 10:00:00Z\ns: on ${d}', { verification }), [])
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 0)
})

test('exact exhaustion after a fix and a final verified refusal needs no budget notice', () => {
	const source = 'x: [a: b]\nd: 2024-01-01 10:00:00Z\ns: on ${d}'
	const verification = new FixVerification()
	verification.remaining = 8 // original, whole batch and both halves, with references evaluated each time
	assert.equal(applyFixes(source, yamlFixes(source, { verification })), source.replace('a: b', '{a: b}'))
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 0)
})

test('a date blocked by a missing partial is excluded from the unchecked count after a pair is fixed', () => {
	const source = 'd: 2024-01-01 10:00:00Z\nx: [a: b]\ns: $(missing)'
	const verification = new FixVerification()
	verification.remaining = 4
	assert.equal(applyFixes(source, yamlFixes(source, { verification })), source.replace('a: b', '{a: b}'))
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 0)
	assert.equal(verification.blockedByReferences?.diagnostic.code, 'UNRESOLVED_REFERENCE')
})

test('a refusal before an accepted edit is unchecked against the new text', () => {
	const source = ['x: [a: b]', 'k: >', '  a', ' ', '  b', 'd: 2024-01-01 10:00:00Z', 's: on ${d}', '#'].join('\n').padEnd(65536, ' ')
	const verification = new FixVerification()
	verification.remaining = 11
	const folded = applyFixes(source, yamlFixes(source, { verification }))
	assert.equal(folded, source.replace('>', '|').replace('\n \n', '\n'))
	// The pair was refused at the byte limit. The fold has now made room for it. The date was refused afterward.
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 1)
	assert.equal(applyFixes(folded, yamlFixes(folded)), folded.replace('a: b', '{a: b}'))
})

const QUOTED = /^quoted value over several lines/

test('a quoted value over several lines moves onto its opening line in its own quotes', () => {
	for (const [source, expected] of [
		["intro: 'A sentence that its author\n  wrapped by hand.'\n", "intro: 'A sentence that its author wrapped by hand.'\n"],
		['k: "one \t\n  \ttwo  \n      three"', 'k: "one two three"'],
		["k: 'it''s\n  ''here'''\n", "k: 'it''s ''here'''\n"],
		['k: "a\\tb\\\\\n  \\u0041\\"c"\n', 'k: "a\\tb\\\\ \\u0041\\"c"\n'],
		// An escaped line break joins with nothing and keeps the padding before it.
		['k: "one \\\n  two\\\n  three"\n', 'k: "one twothree"\n'],
		['k: "\n  one\n  "\n', 'k: " one "\n'],
		['k: "one\r\n  two"\r\nn: 1\r\n', 'k: "one two"\r\nn: 1\r\n'],
		['list:\n  - "one\n    two"\n  - \'three\n   four\'\n', 'list:\n  - "one two"\n  - \'three four\'\n'],
		['a:\n  - b: "one\n     two" # note\n    c: 1\n', 'a:\n  - b: "one two" # note\n    c: 1\n'],
		['k:   "one\n two" \t\nn: 1', 'k:   "one two" \t\nn: 1'],
	]) {
		assert.throws(() => parseCore(source), { code: 'INVALID_QUOTE' }, source)
		assert.equal(fixed(source), expected)
		assert.deepEqual(parseCore(expected), parseCore(source, { strict: false }), source)
	}
})

test('a multiline mapping value takes a literal body when its contents and position permit it', () => {
	for (const [source, expected] of [
		// Folding joined two lines by a space, and each empty line was one line break.
		['d: "First line\n  second line.\n\n  Second paragraph.\n\n\n  Third."\nn: 1\n',
			'd: |-\n  First line second line.\n  Second paragraph.\n\n  Third.\nn: 1\n'],
		// An escaped line break continues the line. What follows the closing quote stays: padding, a comment.
		['k: "it\\"s \\\n    one\\tline\n\n  \\u00e9"  \r\nn: 1', 'k: "it\\"s one\\tline\\n\\u00e9"  \r\nn: 1'],
		['k: "one\n\n  two" # note\n', 'k: "one\\ntwo" # note\n'],
		['a:\n  - b: "one\n\n         two"\n    c: 1\n', 'a:\n  - b: |-\n      one\n      two\n    c: 1\n'],
		['list:\n  - "one\n\n    two"\n', 'list:\n  - "one\\ntwo"\n'],
		// A mapping can use a body. In the sequence item the double quotes and backslash need escapes.
		["k: 'it''s\r\n\r\n  here'\r\n", 'k: |-\r\n  it\'s\r\n  here\r\n'],
		["list:\n  - 'it''s \"one\"\\\n\n\n    two'\n", 'list:\n  - "it\'s \\"one\\"\\\\\\n\\ntwo"\n'],
		['list:\n  - "\\u00e9\\/\\x41\\n\n    two\\\n    three"\t# note\n', 'list:\n  - "\\u00e9\\/\\x41\\n twothree"\t# note\n'],
		// The value begins or ends with line breaks, has a space after one, a carriage return, or carets at a line start.
		["k: '\n\n  one\n\n\n  two\n\n  '", 'k: |\n\n  one\n\n  two'],
		["k: 'one\n\n\n  '\n", 'k: "one\\n\\n"\n'],
		['k: "one\\n\n  two"\n', 'k: |-\n  one\n   two\n'],
		['k: "one\\r\n\n  two"\n', 'k: "one\\r\\ntwo"\n'],
		['k: "one\n\n  ^^two"\n', 'k: "one\\n^^two"\n'],
	]) {
		assert.throws(() => parseCore(source), { code: 'INVALID_QUOTE' }, source)
		assert.equal(fixed(source), expected)
		assert.deepEqual(parseCore(expected), parseCore(source, { strict: false }), source)
	}
})

test('a quoted paragraph keeps its Unicode escape and joins an escaped physical break directly', () => {
	const source = 'k: "caf\\u00e9\\\n  teria\n\n  menu" # note\ncopy: ${k}'
	const edited = fixed(source)
	assert.equal(edited, 'k: "caf\\u00e9teria\\nmenu" # note\ncopy: ${k}')
	assert.deepEqual(parseCore(edited), parseCore(source, { strict: false }))
	assert.deepEqual(parse(edited), parse(source, { strict: false }))
})

test('a fallback after an accepted fix stays ahead of later edits', () => {
	const source = 'tags: [key: value]\nintro: "First.\n\n  Second."\n  # a note\nsummary: "One.\n\n  Two."'
	assert.equal(applyFixes(source, yamlFixes(source)),
		'tags: [{key: value}]\nintro: "First.\\nSecond."\n  # a note\nsummary: |-\n  One.\n  Two.')
})

test('a refused block falls back to one verified quoted line', () => {
	for (const [source, expected] of [
		['intro: "First paragraph.\n\n  Second paragraph."\n  # a note\ntitle: Page',
			'intro: "First paragraph.\\nSecond paragraph."\n  # a note\ntitle: Page'],
		['price: "Costs $\\x7Bamount}.\n\n  Second paragraph."\ntitle: Page',
			'price: "Costs $\\x7Bamount}.\\nSecond paragraph."\ntitle: Page'],
	]) assert.equal(fixed(source), expected)
})

test('a block that would interpolate a mapping leaves no blocker once the quoted fallback succeeds', () => {
	const source = 'amount: {}\nprice: "Costs $\\x7Bamount}.\n\n  Second paragraph."'
	const verification = new FixVerification()
	const edits = yamlFixes(source, { verification })
	assert.equal(applyFixes(source, edits), source.replace('\n\n  ', '\\n'))
	assert.equal(verification.blockedByReferences, undefined)
})

test('the fallback for a refused block needs a read from the same budget', () => {
	const source = 'intro: "First paragraph.\n\n  Second paragraph."\n  # a note'
	const verification = new FixVerification()
	verification.remaining = 2 // Inspect the original and the block that takes the comment into its body.
	assert.deepEqual(yamlFixes(source, { verification }), [])
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 1)
})

test('a line break in a keyed value selects the block action', () => {
	assert.equal(fixed("k: 'one\n  two'"), "k: 'one two'")
	assert.equal(fixed("k: 'one\n\n  two'"), 'k: |-\n  one\n  two')
	for (const source of ['k: "one\n  two"', 'list:\n  - "one\n\n    two"'])
		assert.deepEqual(yamlFixes(source).map(fix => fix.title), ['Write the value on one line'])
	assert.deepEqual(yamlFixes('k: "one\n\n  two"').map(fix => fix.title), ['Use a literal block scalar'])
	for (const [source, expected] of [
		['k: "one \\n\n  two"', 'k: "one \\n two"'],
		['k: " first\n\n  two"', 'k: " first\\ntwo"'],
		['k: "x\\n\\u007Fy\n  z"', 'k: "x\\n\\u007Fy z"'],
	]) assert.equal(fixed(source), expected)
})

test('literal edits keep both readings of references, dollar escapes and escape-produced dollars', () => {
	for (const [source, expected] of [
		['x: 7\nk: "${x}\n\n  b"\n', 'x: 7\nk: |-\n  ${x}\n  b\n'],
		['x: 7\nk: "${x}\n\n  ^^b"\n', 'x: 7\nk: "${x}\\n^^b"\n'],
		['x: 7\nk: "\\u0024{x}\n\n  b"\n', 'x: 7\nk: "\\u0024{x}\\nb"\n'],
		['k: "Costs \\x245\n\n  b"\n', 'k: |-\n  Costs $5\n  b\n'],
		['k: "a $$\n\n  b"\n', 'k: |-\n  a $$\n  b\n'],
		['k: "a ${missing}\n\n  b"\n', 'k: |-\n  a ${missing}\n  b\n'],
		['other: $(absent)\nk: "a $(p)\n\n  b"\n', 'other: $(absent)\nk: |-\n  a $(p)\n  b\n'],
	]) {
		assert.equal(fixed(source), expected)
		assert.deepEqual(parseCore(expected), parseCore(source, { strict: false }))
		for (const partials of [undefined, { p: 'changed', absent: 'here' }])
			assert.deepEqual(parse(expected, { strict: false, partials }), parse(source, { strict: false, partials }))
	}
	// Doubling an escape-produced dollar preserves the References value but changes the Core value.
	const quoted = 'k: "\\x24{x}\n\n  b"'
	const block = 'k: |-\n  $${x}\n  b'
	assert.deepEqual(parse(block), parse(quoted, { strict: false }))
	assert.equal(sameCoreValue(inspectCore(block), inspectCore(quoted)), false)
})

test('read-back refuses turning quoted text into a pure reference', () => {
	const source = 'n: 2\nk: "\\\n  ${n}"'
	const quoted = 'n: 2\nk: "${n}"'
	const block = 'n: 2\nk: |-\n  ${n}'
	assert.equal(fixed(source), quoted)
	assert.equal(sameCoreValue(inspectCore(source), inspectCore(block)), true)
	// Exercise the verifier with the alternative block spelling for this single-token candidate.
	const alternative = (text: string) => text === quoted ? block : text
	assert.deepEqual(yamlFixes(source, {
		inspect: text => inspectCore(alternative(text)),
		evaluate: (text, options) => parse(alternative(text), options),
	}), [])
})

test('joining physical source spans cannot introduce a reference, a dollar escape or a complete escape', () => {
	for (const source of [
		'k: "$\\\n  {missing}"', 'k: "$\\\n  $"', 'k: "$\\\n  (missing)"', 'k: "$\\\n  {"',
		// With a paragraph break both the literal block and its one-line fallback would introduce the opener.
		'k: "$\\\n  {\n\n  end"',
		// The incomplete escape reads as text. On one line it would read as A, and a literal body drops its warning.
		'k: "\\x4\\\n  1"', 'k: "\\x4\\\n  1\n\n  end"',
	]) assert.deepEqual(yamlFixes(source), [])
})

test('a joined quote cannot exchange one malformed opener for another', () => {
	// Joining completes the reference to keep, which evaluates to its own spelling, and creates a malformed $(.
	const source = 'keep: "\\u0024{keep}"\nk: "${keep\\\n  } $\\\n  ("'
	assert.deepEqual(yamlFixes(source), [])
})

test('an escape that Lima refuses stays reported after the value is on one line', () => {
	for (const [source, expected] of [
		['k: "one\n  \\e two"\n', 'k: "one \\e two"\n'],
		['k: "a \\q b\n\n  c"', 'k: "a \\q b\\nc"'],
		['k: "a \\q $ b\n\n  c"', 'k: "a \\q $ b\\nc"'],
	]) {
		const edited = fixed(source)
		assert.equal(edited, expected)
		assert.deepEqual(inspectCore(edited).diagnostics.map(d => d.code), ['INVALID_ESCAPE'])
	}
})

test('an open quote that is no quoted value over several lines has no fix', () => {
	for (const source of [
		'k: ["one\n  two"]\n', 'k: {a: "one\n  two"}\n', '"a\n  b": 1\n',
		// YAML rejects these scalars, and the opening line is read alone.
		'k: "one\ntwo"\n', 'k: "one\n  two" three\n', 'k: "one\n  two\n',
	]) {
		const { diagnostics } = inspectCore(source)
		assert.ok(diagnostics.length > 0 && !diagnostics.some(d => QUOTED.test(d.detail)), source)
		assert.deepEqual(yamlFixes(source), [], source)
	}
})

test('a trailing comment takes only the original read and the one-line read-back', () => {
	const source = 'k: "one\n\n  two" # note'
	const verification = new FixVerification()
	assert.equal(applyFixes(source, yamlFixes(source, { verification })), 'k: "one\\ntwo" # note')
	assert.equal(MAX_FIX_READS - verification.remaining, 2)
})

test('a selection of three thousand quoted values has one read-back for all the quick fixes', () => {
	const source = 'items:\n' + '  - "a\n    b"\n  - k: "a\n\n      b"\n  - "a\n\n    b"\n'.repeat(1000)
	let reads = 0
	const fixes = yamlFixes(source, { select: () => true, inspect(text) {
		reads++
		return inspectCore(text)
	} })
	assert.equal(fixes.length, 3000)
	assert.equal(reads, 2)
	assert.deepEqual(parseCore(applyFixes(source, fixes)), parseCore(source, { strict: false }))
})

test('an offset is followed through the edits of a text, and back', () => {
	const text = 'a: "one\n  two"\nb: [k: v]\nc: 1\n'
	const edits = yamlFixes(text).flatMap(fix => fix.edits)
	const edited = applyEdits(text, edits)
	assert.equal(edited, 'a: "one two"\nb: [{k: v}]\nc: 1\n')
	const quoted = edits[0]
	for (let offset = 0; offset <= text.length; offset++) {
		const forward = throughEdits(offset, edits)
		if (quoted.start <= offset && offset < quoted.end) {
			// An offset inside a replaced span is the start of its replacement.
			assert.equal(forward, quoted.start)
		} else {
			assert.equal(edited[forward], text[offset])
			assert.equal(throughEdits(forward, edits, true), offset)
		}
	}
	// And an offset inside a replacement stood at the start of the span that it replaced.
	assert.equal(throughEdits(edited.indexOf('two'), edits, true), quoted.start)
})
