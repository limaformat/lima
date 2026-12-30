import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectCore, LimaError, parse, parseCore, type SourcePosition } from '../src/index.ts'
import { inspectForms, type FormedInspection } from '../src/inspect.ts'
import { readReferences } from '../tooling/references-reading.ts'
import { applyEdits, throughEdits } from '../tooling/text-edits.ts'
import { fixKeepsValue, FixVerification, MAX_FIX_READS, quotedWriters, sameCoreValue, separateYamlFixes, yamlFixes, type YamlFix } from '../tooling/yaml-fixes.ts'

const readerCases = [
	['folded', 'k: >\n  red\n  kite\n', false],
	['folded', 'k: >\n  red kite\n', true],
	['date', 'k: 2026-01-01 10:00:00 +0800 # note', false],
	['date', 'k: 2026-01-01 10:00:00 -0530', false],
	['date', 'k: 2026-01-01 10:00:00 +08:00', true],
	['quoted', 'k: "red\n  kite"', true],
	['quoted', 'k: "red\n\n  kite"', true],
	['pair', 'k: [a: b]', true],
	['scalar', 'k: 1.', true],
	['key', 'a b: x', true],
] as const

for (const [form, source, keepsYaml] of readerCases) {
	test(`reader admission for ${form} in ${JSON.stringify(source)}`, () => {
		const [fix, ...others] = yamlFixes(source).fixes
		assert.equal(fix.diagnostic.form, form)
		assert.deepEqual(others, [])
		assert.equal(fixKeepsValue(fix, source, 'lima'), true)
		assert.equal(fixKeepsValue(fix, source, 'yaml'), keepsYaml)
	})
}

test('counts only reader-admitted candidates before and after the last read', () => {
	const source = 'd: 2026-01-01 10:00:00 +0800\nk: >\n  red\n  kite\nflag: True\n'
	for (const [reader, pending] of [['yaml', 1], ['lima', 3]] as const) {
		const select = (fix: YamlFix, text: string) => fixKeepsValue(fix, text, reader)
		const verification = new FixVerification()
		verification.remaining = 1
		assert.deepEqual(yamlFixes(source, { select, verification }).fixes, [])
		assert.equal(verification.unchecked, pending)
		verification.remaining = 2
		assert.equal(yamlFixes(source, { select, verification }).fixes.length, pending)
		assert.equal(verification.remaining, 0)
		assert.equal(verification.unchecked, 0)
	}
})

// What a document reads as: the Core value with its kinds and the order of its keys, and what References makes of it
// with the partials given.
function reading(text: string, partials?: Record<string, unknown>) {
	const { value, keys, scalars } = inspectCore(text)
	let references: unknown
	try {
		references = parse(text, { strict: false, partials })
	} catch (error) {
		if (!(error instanceof LimaError)) throw error
		references = error.code
	}
	return { value, keys: keys.map(key => key.path), kinds: scalars.map(scalar => [scalar.path, scalar.kind]), references }
}

// The text with the patch of all its fixes. Each fix that is offered by itself is made by itself here, in a copy of
// the text, and keeps the reading there: with no partial, and with one for every name that a test uses.
function fixed(text: string): string {
	for (const fix of separateYamlFixes(text)) {
		const alone = applyEdits(text, fix.edits)
		for (const partials of [undefined, { p: 'supplied', absent: 'here', missing: 'found', unknown: 'known' }])
			assert.deepStrictEqual(reading(alone, partials), reading(text, partials), `${fix.title} alone in ${JSON.stringify(text)}`)
	}
	return yamlFixes(text).text
}

// The inspection with a counter at every place in it: each offset that is read is one step. A scan that compares
// the place of every fix with the place of every pair reads them once for each of the two.
function counted(inspection: FormedInspection, steps: { places: number }): FormedInspection {
	const place = (position: SourcePosition): SourcePosition => ({ ...position, get offset() {
		steps.places++
		return position.offset
	} })
	const span = <T extends { span: { start: SourcePosition; end: SourcePosition } }>(node: T): T =>
		({ ...node, span: { start: place(node.span.start), end: place(node.span.end) } })
	return { ...inspection, keys: inspection.keys.map(span), scalars: inspection.scalars.map(span),
		diagnostics: inspection.diagnostics.map(diagnostic => diagnostic.position === 'document' ? diagnostic
			: { ...diagnostic, position: place(diagnostic.position) }) }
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
		assert.deepEqual(yamlFixes('x: ' + value).fixes, [])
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
		const result = inspectForms(text)
		assert.equal(result.scalars.length, 2000)
		return result
	} }).fixes, [])
	assert.deepEqual(reads, [source])
})

test('an unavailable partial withholds date edits and a hard parse failure has no reference value', () => {
	const source = 'd: 2024-01-01 00:00:00 Z\ns: $(missing)\nx: [a: b]'
	assert.equal(fixed(source), source.replace('a: b', '{a: b}'))
	assert.deepEqual(yamlFixes(source + '\nm: {x: 1}\nbad: on ${m}').fixes, [])
})

test('an unavailable partial withholds the edit of a boolean or a number that a reference could insert', () => {
	// A reference to a value that holds a missing partial stays text, so no read-back shows what the edit changes.
	const source = 'v: [True, $(p)]\nshow: got ${v}'
	const supplied = { strict: false, partials: { p: 'x' } }
	assert.equal(parse<{ show: string }>(source, supplied).show, 'got True, x')
	assert.equal(parse<{ show: string }>(source.replace('True', 'true'), supplied).show, 'got true, x')
	const verification = new FixVerification()
	assert.deepEqual(yamlFixes(source, { verification }).fixes, [])
	const { diagnostic, dateOnly } = verification.blockedByReferences!
	assert.deepEqual([diagnostic.code, diagnostic.token, dateOnly], ['UNRESOLVED_REFERENCE', '$(p)', false])
	for (const spelling of ['FALSE', '+3', '0x10', '1.']) assert.deepEqual(yamlFixes(`v: ${spelling}\ns: $(p)`).fixes, [], spelling)
	// With the partial supplied the read-back sees the text change and refuses the edit, without a blocker.
	const withPartial = new FixVerification()
	assert.deepEqual(yamlFixes(source, { verification: withPartial, references: text => readReferences(text, { p: 'x' }) }).fixes, [])
	assert.equal(withPartial.blockedByReferences, undefined)
	// The blocker is one of dates alone where no boolean or number is withheld with them, whatever else is fixed.
	const dates = 'd: 2024-01-01 00:00:00 Z\ns: $(p)\nx: [a: b]'
	const dated = new FixVerification()
	assert.equal(yamlFixes(dates, { verification: dated }).text, dates.replace('a: b', '{a: b}'))
	assert.equal(dated.blockedByReferences!.dateOnly, true)
	const mixed = new FixVerification()
	assert.equal(yamlFixes(dates + '\nf: True', { verification: mixed }).text, dates.replace('a: b', '{a: b}') + '\nf: True')
	assert.equal(mixed.blockedByReferences!.dateOnly, false)
	// A reference to a key that the document lacks is no partial: nothing that a caller supplies resolves it.
	assert.equal(fixed('flag: True\ns: ${missing}'), 'flag: true\ns: ${missing}')
	// A null inserts nothing in either spelling, so its edit needs no partial.
	const nulls = 'v: [Null, $(p)]\nshow: got ${v}'
	assert.equal(parse<{ show: string }>(nulls, supplied).show, 'got , x')
	const unblocked = new FixVerification()
	assert.equal(yamlFixes(nulls, { verification: unblocked }).text, 'v: [null, $(p)]\nshow: got ${v}')
	assert.equal(unblocked.blockedByReferences, undefined)
})

test('a References failure on a candidate records the document that owns its diagnostic line', () => {
	const compact = '2024-01-01T10:00:00+0100'
	const source = ['k: >', '  a', '', '  b', 'd: ' + compact, 's: ' + 'x'.repeat(16384 - compact.length) + '${d}'].join('\n')
	const verification = new FixVerification()
	const fixed = yamlFixes(source, { verification }).text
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
	assert.deepEqual(yamlFixes(source, { verification }).fixes, [])
	assert.equal(verification.blockedByReferences, undefined)
	assert.equal(verification.unchecked, 2)
})

test('an original References error stops verification before any candidate reads', () => {
	const source = 'x: [a: b]\nm: {x: 1}\ns: on ${m}'
	const verification = new FixVerification()
	assert.deepEqual(yamlFixes(source, { verification }).fixes, [])
	assert.equal(verification.blockedByReferences?.diagnostic.code, 'INVALID_INTERPOLATION')
	assert.equal(verification.remaining, MAX_FIX_READS - 2)
})

test('a pair takes braces only around its item, and only where the reader recovered a member', () => {
	// The members keep what they report: the string 007, the typed key, the wide space at the edge of an item,
	// which Lima reads as part of the key or of the value, as YAML does.
	assert.equal(fixed('x: [\u00a0a: 1]'), 'x: [{\u00a0a: 1}]')
	assert.deepEqual(inspectCore('x: [{\u00a0a: 1}]').diagnostics.map(diagnostic => diagnostic.detail), ['U+00A0 in structural whitespace'])
	const source = 'x: [ "😀": "a, b" , a: 007, 0x10: 1, wide: x\u00a0, -1: 1, ' +
		'c: [a], bare:, empty: , decimal: 1.10, last: 2 ] # note'
	const edited = fixed(source)
	assert.equal(edited, 'x: [ {"😀": "a, b"} , {a: 007}, {0x10: 1}, {wide: x\u00a0}, -1: 1, ' +
		'c: [a], bare:, {empty: null} , {decimal: 1.10}, {last: 2} ] # note')
	const details = (text: string) => inspectCore(text).diagnostics.map(diagnostic => diagnostic.detail)
	const pair = 'implicit mapping in flow sequence'
	assert.deepEqual(details(edited).filter(detail => detail !== pair), details(source).filter(detail => detail !== pair))
	// A string fallback has a colon and no member: these three items stay as they are.
	assert.equal(details(edited).filter(detail => detail === pair).length, 3)
})

test("a scalar of YAML takes Lima's spelling of the value that the reader gave it, in every value position", () => {
	const spellings = [
		['True', 'true'], ['TRUE', 'true'], ['False', 'false'], ['FALSE', 'false'], ['Null', 'null'], ['NULL', 'null'],
		['+3', '3'], ['+0', '0'], ['+10', '10'], ['+9007199254740991', '9007199254740991'],
		['0x10', '16'], ['0x1F', '31'], ['0xff', '255'], ['0x0', '0'], ['0x1fffffffffffff', '9007199254740991'],
		['+1.5', '1.5'], ['+0.5', '0.5'], ['1.', '1.0'], ['-1.', '-1.0'], ['+1.', '1.0'], ['0.', '0.0'], ['10.', '10.0'],
		// A number keeps its digits: the shortest spelling of the float would change its type or its zero for a YAML
		// reader, as 1e-7, 1e21 and 0.0 would here.
		['+0.0000001', '0.0000001'], ['1000000000000000000000.', '1000000000000000000000.0'], ['-0.', '-0.0'], ['+0.', '0.0'],
		['+0.000001', '0.000001'],
	]
	for (const [spelling, lima] of spellings) {
		for (const frame of ['k: @ # note', 'l:\n  - @\n  - x', 'f: [a, @, b]', 'm: {a: @}', 'l:\n  - k: @']) {
			const source = frame.replace('@', spelling)
			assert.throws(() => parseCore(source), { code: 'UNSUPPORTED_YAML' }, source)
			const edited = fixed(source)
			assert.equal(edited, frame.replace('@', lima))
			// Strict mode reads the edited document, with the kind of number that the spelling had.
			assert.deepEqual(parseCore(edited), parseCore(source, { strict: false }), source)
			assert.deepEqual(inspectCore(edited).scalars.map(scalar => scalar.kind), inspectCore(source).scalars.map(scalar => scalar.kind))
			assert.deepEqual(yamlFixes(source).fixes.map(fix => fix.title), ["Use Lima's spelling"])
		}
	}
	// A spelling that stays a string has no value to write: outside the shared spellings, or outside the number range.
	for (const spelling of ['007', '+007', '0o17', '+.5', '1.e3', '.inf', '-.Inf', '.NaN', '1e3.', '0x20000000000000', '+9007199254740992'])
		assert.deepEqual(yamlFixes('k: ' + spelling).fixes, [], spelling)
})

test('a scalar of YAML that stays a string, a typed key and the first key of an item spend no verification read', () => {
	// One read is the inspection of the document and one the read-back of the single edit. A candidate for a
	// finding without an edit would fail the batch and take a read for each half of it.
	// The strings are a spelling outside the shared production, and a hexadecimal number outside the number range,
	// which has the form of one that takes an edit.
	for (const text of ['007', '0x20000000000000']) {
		const source = `ignored: [${Array(100).fill(text).join(', ')}]\n01: x\ns:\n  - Step one: mix\nflag: True`
		const verification = new FixVerification()
		assert.equal(yamlFixes(source, { verification }).text, source.replace('True', 'true'))
		assert.equal(verification.remaining, MAX_FIX_READS - 2)
		assert.equal(verification.unchecked, 0)
		const separate = new FixVerification()
		assert.deepEqual(separateYamlFixes(source, { verification: separate }).map(fix => fix.title), ["Use Lima's spelling"])
		assert.equal(separate.remaining, MAX_FIX_READS - 2)
		const none = new FixVerification()
		assert.deepEqual(yamlFixes(source.replace('True', 'x'), { verification: none }).fixes, [])
		assert.equal(none.remaining, MAX_FIX_READS - 1)
	}
})

test('a request without a read left has no fix, and a document without a candidate takes one read', () => {
	const spent = new FixVerification()
	spent.remaining = 0
	assert.deepEqual(yamlFixes('x: [a: b]', { verification: spent }), { fixes: [], edits: [], text: 'x: [a: b]' })
	assert.deepEqual(separateYamlFixes('x: [a: b]', { verification: spent }), [])
	assert.equal(spent.unchecked, 0)
	// References are read for a fix. A document without a candidate has none, whatever openers it holds.
	const verification = new FixVerification()
	assert.deepEqual(yamlFixes('a: ${b}\nb: 007', { verification }).fixes, [])
	assert.equal(verification.remaining, MAX_FIX_READS - 1)
})

test('a fix follows the form that the reader names with a diagnostic, and no message', () => {
	const source = 'x: [a b: True]'
	const inspection = inspectForms(source)
	assert.deepEqual(inspection.diagnostics.map(diagnostic => diagnostic.form), ['pair', 'key', 'scalar'])
	// The three keep their fixes under any message, and a message of a form makes no fix where the reader named none.
	const retold = inspection.diagnostics.map(diagnostic => ({ ...diagnostic, detail: 'another text', message: 'Lima: another text' }))
	assert.equal(yamlFixes(source, { reading: { inspection: { ...inspection, diagnostics: retold } } }).text, 'x: [{"a b": true}]')
	const unnamed = inspection.diagnostics.map(diagnostic => ({ ...diagnostic, form: undefined }))
	assert.deepEqual(yamlFixes(source, { reading: { inspection: { ...inspection, diagnostics: unnamed } } }).fixes, [])
	assert.deepEqual(separateYamlFixes(source, { reading: { inspection: { ...inspection, diagnostics: unnamed } } }), [])
})

test('a float whose digits the number does not keep leaves its spelling to the author', () => {
	// The float rule warns at each of these, as it does at 1.50: the fix would end that warning with its own.
	for (const spelling of ['+1.50', '+1.0', '+0.10', '+1.0000000000000001', '9007199254740993.', '+100000000000000000000.5']) {
		assert.equal(typeof parseCore('k: ' + spelling, { strict: false }).k, 'number')
		assert.deepEqual(yamlFixes('k: ' + spelling).fixes, [], spelling)
	}
})

test('a scalar of YAML that a reference inserts into text keeps its spelling', () => {
	// Interpolation inserts the spelling of the source (§9.3), so the text would change with it.
	const source = 'flag: True\nsays: "is ${flag}"'
	assert.equal(parse<{ says: string }>(source, { strict: false }).says, 'is True')
	assert.deepEqual(yamlFixes(source).fixes, [])
	// A reference that is the whole value copies the boolean.
	assert.equal(fixed('flag: True\ncopy: ${flag}'), 'flag: true\ncopy: ${flag}')
})

test('a plain key of a mapping takes the quotes of the canonical text', () => {
	for (const [source, expected] of [
		['long name: x', '"long name": x'],
		['/docs/a/: 1\na.b: 2\nAutor+in: 3', '"/docs/a/": 1\n"a.b": 2\n"Autor+in": 3'],
		['-a: 1\n?b: 2\n:c: 3', '"-a": 1\n"?b": 2\n":c": 3'],
		['say "hi" \\now: 1', '"say \\"hi\\" \\\\now": 1'],
		['wide\u00a0inside: 1', '"wide\\u00A0inside": 1'],
		['long name  : x # note', '"long name"  : x # note'],
		['outer:\r\n  long name:\r\n    - x\r\n', 'outer:\r\n  "long name":\r\n    - x\r\n'],
		['long name: |\n  body\n', '"long name": |\n  body\n'],
		['m: {a b: 1, c d: , e: 2}', 'm: {"a b": 1, "c d": , e: 2}'],
		['key ${k}: 1\nk: v', '"key ${k}": 1\nk: v'],
	]) {
		assert.throws(() => parseCore(source), { code: 'UNSUPPORTED_YAML' }, source)
		const edited = fixed(source)
		assert.equal(edited, expected)
		assert.deepEqual(parseCore(edited), parseCore(source, { strict: false }), source)
		assert.deepEqual(parse(edited), parse(source, { strict: false }), source)
		assert.deepEqual(new Set(yamlFixes(source).fixes.map(fix => fix.title)), new Set(['Quote the key']))
	}
})

test('the first key of a sequence item has no fix, and its later keys have one', () => {
	const source = 'steps:\n  - Step one: mix\n    Step two: bake\n  - Step three: serve'
	const [first, later, third] = inspectForms(source).diagnostics
	assert.deepEqual([first, later, third].map(diagnostic => diagnostic.form), ['item key', 'key', 'item key'])
	assert.equal(fixed(source), source.replace('Step two', '"Step two"'))
	assert.deepEqual(yamlFixes('steps:\n  - Step one: mix').fixes, [])
})

test('a key that requires quotes for another reason, or that the value does not hold, keeps its finding', () => {
	// A typed key, a candidate with wide whitespace at an edge, and one whose quotes would end a second warning.
	for (const source of ['01: x', '0x10: x', '\u00a0a b: 1', 'a b\u00a0: 1', 'k\u00a0#h: 1'])
		assert.deepEqual(yamlFixes(source).fixes, [], source)
	// The later of two duplicates is the member, and what the earlier one holds is not read.
	assert.equal(fixed('a b: True\na b: 2'), 'a b: True\n"a b": 2')
})

test('a pair takes its braces in the pass that quotes its key and respells its value', () => {
	const source = 'x: [a b: 1, c: True, d e: NULL, f: 2]'
	const verification = new FixVerification()
	const patch = yamlFixes(source, { verification })
	assert.equal(patch.text, 'x: [{"a b": 1}, {c: true}, {"d e": null}, {f: 2}]')
	assert.equal(fixed(source), patch.text)
	// One read for the text and one for the patch. Nothing is left for a second pass, which reads nothing.
	assert.equal(verification.remaining, MAX_FIX_READS - 2)
	assert.deepEqual(yamlFixes(patch.text, { verification, reading: patch.reading }).fixes, [])
	assert.equal(verification.remaining, MAX_FIX_READS - 2)
	assert.deepEqual(parseCore(patch.text), parseCore(source, { strict: false }))
})

test('each diagnostic of a pair proposes its own edits, and the braces are the pair\'s alone', () => {
	const source = 'x: [True, a b: 1, c: FALSE, d e: +1.50, f: g, h: 1.0, i: ]\nlong name: Null'
	const edits = (title: string) => yamlFixes(source).fixes.filter(fix => fix.title === title)
		.map(fix => fix.edits.map(({ start, end, replacement }) => [source.slice(start, end), replacement]))
	// Two insertions for each recovered pair, around the item as it is. The value that no text spells is written out.
	assert.deepEqual(edits('Write the item as a flow mapping'),
		[...Array<string[][]>(5).fill([['', '{'], ['', '}']]), [['', '{'], ['', ' null}']]])
	assert.deepEqual(edits('Quote the key'), [[['a b', '"a b"']], [['d e', '"d e"']], [['long name', '"long name"']]])
	assert.deepEqual(edits("Use Lima's spelling"), [[['True', 'true']], [['FALSE', 'false']], [['Null', 'null']]])
	assert.equal(fixed(source), 'x: [true, {"a b": 1}, {c: false}, {"d e": +1.50}, {f: g}, {h: 1.0}, {i: null} ]\n"long name": null')
	// Each of them is an action by itself, the braces at the diagnostic of the pair.
	assert.deepEqual(separateYamlFixes(source, { select: fix => fix.diagnostic.form === 'pair' })
		.map(fix => applyEdits(source, fix.edits).split('\n')[0]), [
		'x: [True, {a b: 1}, c: FALSE, d e: +1.50, f: g, h: 1.0, i: ]', 'x: [True, a b: 1, {c: FALSE}, d e: +1.50, f: g, h: 1.0, i: ]',
		'x: [True, a b: 1, c: FALSE, {d e: +1.50}, f: g, h: 1.0, i: ]', 'x: [True, a b: 1, c: FALSE, d e: +1.50, {f: g}, h: 1.0, i: ]',
		'x: [True, a b: 1, c: FALSE, d e: +1.50, f: g, {h: 1.0}, i: ]', 'x: [True, a b: 1, c: FALSE, d e: +1.50, f: g, h: 1.0, {i: null} ]',
	])
})

test('the braces of a pair change the turn of the diagnostics inside it, and each of them is still an action', () => {
	// The reader warns at the space before it reports the pair and its key. In braces it reports the key first.
	const source = 'x: [a b: 1\u00a0, \u00a0c: True]'
	const details = (text: string) => inspectCore(text).diagnostics.map(({ detail }) => detail.replace(/:.*/, ''))
	assert.deepEqual(details(source).slice(0, 3), ['U+00A0 in structural whitespace', 'implicit mapping in flow sequence', 'plain YAML key'])
	assert.deepEqual(details(source.replace('a b: 1\u00a0', '{a b: 1\u00a0}')).slice(0, 2), ['plain YAML key', 'U+00A0 in structural whitespace'])
	assert.deepEqual(separateYamlFixes(source).map(fix => applyEdits(source, fix.edits)), [
		'x: [{a b: 1\u00a0}, \u00a0c: True]', 'x: ["a b": 1\u00a0, \u00a0c: True]', 'x: [a b: 1\u00a0, {\u00a0c: True}]',
		'x: [a b: 1\u00a0, \u00a0c: true]',
	])
	assert.equal(fixed(source), 'x: [{"a b": 1\u00a0}, {\u00a0c: true}]')
})

test('a pair takes its braces whatever the float rule says of its value', () => {
	// The fix of 1. writes 1.0, where the float rule warns as at every 1.0. The pair is fixed with it and reads in strict mode.
	assert.equal(fixed('x: [a: 1.]'), 'x: [{a: 1.0}]')
	assert.deepEqual(parseCore('x: [{a: 1.0}]'), parseCore('x: [a: 1.]', { strict: false }))
	assert.equal(fixed('x: [a b: 1.0]'), 'x: [{"a b": 1.0}]')
	// The float rule withholds the respelling of +1.50, which stays with its warning inside the braces.
	const kept = fixed('x: [a: +1.50]')
	assert.equal(kept, 'x: [{a: +1.50}]')
	assert.deepEqual(inspectCore(kept).diagnostics.map(diagnostic => diagnostic.detail), ['unsupported YAML scalar: "+1.50"'])
	assert.deepEqual(yamlFixes(kept).fixes, [])
})

test('a quoted key that a YAML reader would refuse for its length keeps its finding', () => {
	// YAML bounds an implicit key and the padding before its colon at 1024 characters. The quotes add two, and
	// each escape five.
	const key = 'a' + '\u00a0'.repeat(126) + 'b'
	const quoted = `"a${'\\u00A0'.repeat(126)}b"`
	assert.equal(quoted.length, 760)
	const atBound = `${key}${' '.repeat(1024 - 760)}: 1`
	assert.equal(fixed(atBound), atBound.replace(key, quoted))
	assert.equal(fixed(atBound).indexOf(':'), 1024)
	const verification = new FixVerification()
	assert.deepEqual(yamlFixes(atBound.replace(' :', '  :'), { verification }).fixes, [])
	assert.equal(verification.remaining, MAX_FIX_READS - 1)
	// The bound of the fix is in UTF-16 code units, as the `yaml` of the syntax rule counts it: a character outside
	// the Basic Multilingual Plane counts twice. The reader counts it once (§3 step 4.7), so the key that the quotes
	// would move past the bound of `yaml` is read with its warning and keeps it.
	const astral = (padding: number) => `😀😀 a${' '.repeat(padding)}: 1`
	assert.equal(fixed(astral(1016)), `"😀😀 a"${' '.repeat(1016)}: 1`)
	assert.equal(fixed(astral(1016)).indexOf(':'), 1024)
	for (const padding of [1017, 1018]) {
		assert.deepEqual(inspectCore(astral(padding)).diagnostics.map(({ detail }) => detail), ['plain YAML key: "😀😀 a"'])
		assert.deepEqual(yamlFixes(astral(padding)).fixes, [])
	}
})

test('a float member keeps its numeric kind and its spelling inside the braces', () => {
	const source = 'x: [zero: 0e1, half: .5, whole: 1e2, rounded: 1.0000000000000001]'
	assert.equal(fixed(source), 'x: [{zero: 0e1}, {half: .5}, {whole: 1e2}, {rounded: 1.0000000000000001}]')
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
	assert.deepEqual(yamlFixes(source).fixes, [])
})

test('a leading blank line longer than the body indentation prevents a folded body', () => {
	const source = 'x: >\n   \n  x\n'
	assert.equal(parseCore(source, { strict: false }).x, '>')
	assert.deepEqual(yamlFixes(source).fixes, [])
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
	assert.deepEqual(yamlFixes(source).fixes, [])
})

test('leading carets would change the string even in a strictly readable literal', () => {
	const source = 'a: >-\n  ^^carets\nb: [part: one]\n'
	assert.equal(parseCore(source, { strict: false }).a, '^^carets')
	assert.equal(parseCore(source.replace('>-', '|-'), { strict: false }).a, 'carets')
	assert.equal(fixed(source), source.replace('part: one', '{part: one}'))
	assert.deepEqual(yamlFixes(source, { select: fix => fix.diagnostic.line === 1 }).fixes, [])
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
	assert.deepEqual(yamlFixes(text, { reading: { inspection: inspectForms(text) }, inspect: edited =>
		inspectForms(edited.replace(members, reversed)) }).fixes, [])
})

test('fixes beside other findings need a value for the whole document', () => {
	for (const other of ['flag: 007', 'key: a\nkey: b']) {
		const source = other + '\nx: [a: b]\n'
		assert.equal(fixed(source), source.replace('a: b', '{a: b}'))
	}
	assert.deepEqual(yamlFixes('x: [a: b]\ninvalid: [[b]]').fixes, [])
})

test('a folded body cannot introduce a literal-body warning even if the value stays the same', () => {
	// The folded body ends before the unindented tab. The literal body consumes that line and warns about it.
	const source = 'x: >\n  folded\n\t\nnext: 1'
	const literal = source.replace('>', '|')
	assert.deepEqual(parseCore(literal, { strict: false }), parseCore(source, { strict: false }))
	assert.throws(() => parseCore(literal), /tab on an empty block scalar line/)
	assert.deepEqual(yamlFixes(source).fixes, [])
})

test('the verified batch fits the document byte limit even when only one pair can take braces', () => {
	const header = 'x: [a: 1, b: 2]\n#'
	const source = header.padEnd(65534, ' ')
	const { fixes, text: result } = yamlFixes(source)
	assert.equal(fixes.length, 1)
	assert.equal(result, source.replace('a: 1', '{a: 1}'))
	assert.deepEqual(yamlFixes(result).fixes, [])
	assert.deepEqual(parseCore(result, { strict: false }), parseCore(source, { strict: false }))
})

test('a fix that fits the byte limit only with another is part of the patch and no fix by itself', () => {
	// The braces add two bytes to a full document. The date and the literal body make room for them.
	const source = 'd: 2024-01-01 10:00:00 +01:00\nk: >-\n  a\n\n\n  b\nx: [a: b]\n#'.padEnd(65536, ' ')
	assert.equal(yamlFixes(source).fixes.length, 3)
	assert.deepEqual(separateYamlFixes(source).map(fix => fix.diagnostic.code), ['INVALID_DATE', 'UNSUPPORTED_YAML'])
})

test('two thousand folded scalars holding a tab-only line need only the original read', () => {
	const source = 'items:\n' + '  - k: >\n      a\n      \t\n'.repeat(2000)
	let reads = 0
	const { fixes } = yamlFixes(source, { inspect(text) {
		reads++
		return inspectForms(text)
	} })
	assert.deepEqual(fixes, [])
	assert.equal(reads, 1)
})

test('two thousand folded scalars ending before a tab-only line need only the original read', () => {
	const source = 'items:\n' + '  - k: >\n      a\n\t\n'.repeat(2000)
	let reads = 0
	const { fixes } = yamlFixes(source, { inspect(text) {
		reads++
		const result = inspectForms(text)
		assert.equal(result.scalars.length, 2000)
		return result
	} })
	assert.deepEqual(fixes, [])
	assert.equal(reads, 1)
})

test('three thousand pairs are one patch with one read-back', () => {
	const source = 'x: [' + Array(3000).fill('k: v').join(', ') + ']'
	let reads = 0
	const { fixes, edits, text } = yamlFixes(source, { inspect(text) {
		reads++
		return inspectForms(text)
	} })
	assert.equal(fixes.length, 3000)
	assert.equal(edits.length, 6000)
	assert.equal(reads, 2)
	assert.deepEqual(parseCore(text), parseCore(source, { strict: false }))
})

test('four lists of 500 interpolated dates share one Core and References read budget with the fixable items', () => {
	const dates = Array(500).fill('2024-01-01 10:00:00Z').join(', ')
	const lists = Array.from({ length: 4 }, (_, i) => 'd' + i + ': [' + dates + ']\ns' + i + ': on ${d' + i + '}')
	const source = ['first: [a: b]', ...lists, 'last: [p: q]'].join('\n')
	for (const select of [undefined, () => true]) {
		let coreReads = 0, referenceReads = 0
		const seen = new Set<string>()
		const { text: edited } = yamlFixes(source, { select,
			inspect(text) { coreReads++; return inspectForms(text) },
			references(text) { referenceReads++; seen.add(text); return readReferences(text) },
		})
		assert.ok(coreReads > 1 && referenceReads > 1)
		assert.ok(coreReads + referenceReads <= MAX_FIX_READS)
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
		assert.equal(yamlFixes(source, { verification }).fixes.length, complete ? 1 : 0)
		assert.equal(verification.remaining, 0)
		assert.equal(verification.unchecked, complete ? 0 : 1)
	}
	// The last read can also finish a refusal, leaving no unverified candidates.
	const verification = new FixVerification()
	verification.remaining = 4
	assert.deepEqual(yamlFixes('d: 2024-01-01 10:00:00Z\ns: on ${d}', { verification }).fixes, [])
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 0)
})

test('exact exhaustion after a fix and a final verified refusal needs no budget notice', () => {
	const source = 'x: [a: b]\nd: 2024-01-01 10:00:00Z\ns: on ${d}'
	const verification = new FixVerification()
	verification.remaining = 8 // original, whole batch and both halves, with references evaluated each time
	assert.equal(yamlFixes(source, { verification }).text, source.replace('a: b', '{a: b}'))
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 0)
})

test('a date blocked by a missing partial is excluded from the unchecked count after a pair is fixed', () => {
	const source = 'd: 2024-01-01 10:00:00Z\nx: [a: b]\ns: $(missing)'
	const verification = new FixVerification()
	verification.remaining = 4
	assert.equal(yamlFixes(source, { verification }).text, source.replace('a: b', '{a: b}'))
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 0)
	assert.equal(verification.blockedByReferences?.diagnostic.code, 'UNRESOLVED_REFERENCE')
})

test('a refusal before an accepted edit is unchecked against the new text', () => {
	const source = ['x: [a: b]', 'k: >', '  a', ' ', '  b', 'd: 2024-01-01 10:00:00Z', 's: on ${d}', '#'].join('\n').padEnd(65536, ' ')
	const verification = new FixVerification()
	verification.remaining = 11
	const folded = yamlFixes(source, { verification }).text
	assert.equal(folded, source.replace('>', '|').replace('\n \n', '\n'))
	// The pair was refused at the byte limit. The fold has now made room for it. The date was refused afterward.
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 1)
	assert.equal(yamlFixes(folded).text, folded.replace('a: b', '{a: b}'))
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
	assert.equal(yamlFixes(source).text,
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
	assert.equal(yamlFixes(source, { verification }).text, source.replace('\n\n  ', '\\n'))
	assert.equal(verification.blockedByReferences, undefined)
})

test('the fallback for a refused block needs a read from the same budget', () => {
	const source = 'intro: "First paragraph.\n\n  Second paragraph."\n  # a note'
	const verification = new FixVerification()
	verification.remaining = 2 // Inspect the original and the block that takes the comment into its body.
	assert.deepEqual(yamlFixes(source, { verification }).fixes, [])
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 1)
})

test('a line break in a keyed value selects the block action', () => {
	assert.equal(fixed("k: 'one\n  two'"), "k: 'one two'")
	assert.equal(fixed("k: 'one\n\n  two'"), 'k: |-\n  one\n  two')
	for (const source of ['k: "one\n  two"', 'list:\n  - "one\n\n    two"'])
		assert.deepEqual(yamlFixes(source).fixes.map(fix => fix.title), ['Write the value on one line'])
	assert.deepEqual(yamlFixes('k: "one\n\n  two"').fixes.map(fix => fix.title), ['Use a literal block scalar'])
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
		inspect: text => inspectForms(alternative(text)),
		references: text => readReferences(alternative(text)),
	}).fixes, [])
	// A string is the same text copied and inserted. The reference is another all the same: it is no part of a text,
	// and a copy takes what an edit or a partial makes of its target tomorrow.
	const text = (spelling: string) => 's: two\nk: ' + spelling
	assert.deepEqual(readReferences(text('|-\n  ${s}')).value, readReferences(text('"\\\n  ${s}"')).value)
	assert.deepEqual(readReferences(text('"${s}"')).strings, [{ path: ['k'], copies: false, tokens: [['document', 0, 4]] }])
	assert.deepEqual(readReferences(text('|-\n  ${s}')).strings, [{ path: ['k'], copies: true, tokens: [['document', 0, 4]] }])
	const copied = (edited: string) => edited === text('"${s}"') ? text('|-\n  ${s}') : edited
	assert.deepEqual(yamlFixes(text('"\\\n  ${s}"'), {
		inspect: edited => inspectForms(copied(edited)),
		references: edited => readReferences(copied(edited)),
	}).fixes, [])
	assert.equal(fixed(text('"\\\n  ${s}"')), text('"${s}"'))
})

test('a joined quote that moves a reference keeps its lines, whatever its value is today', () => {
	const references = (partials?: Record<string, unknown>) => ({ references: (text: string) => readReferences(text, partials) })
	const k = (text: string, partials?: Record<string, unknown>) => parse<{ k: string }>(text, { strict: false, partials }).k
	// The two edits cancel each other: on one line the dollar opens a reference to x, whose plus stands for the one
	// that the number loses. Either of them alone changes k, so neither is a fix, and together they are no patch.
	const cancelling = 'n: +3\nx: "\\u0024{x}+"\nk: "$\\\n  {x}${n}"'
	const joined = cancelling.replace('$\\\n  {x}', '${x}')
	assert.equal(k(cancelling), '${x}+3')
	assert.equal(k(joined.replace('+3', '3')), '${x}+3')
	assert.equal(k(joined), '${x}++3')
	assert.equal(k(cancelling.replace('+3', '3')), '${x}3')
	// On one line the first `$$` is the escape and the first `$(p)` the reference, where the last one was. Without the
	// partial both documents have one value. With it the text of p stands on the other side.
	const moving = 'x: "\\u0024{x}$"\nk: "$\\\n  $$(p) | $\\\n  {x}$\\\n  $(p)"'
	const moved = 'x: "\\u0024{x}$"\nk: "$$$(p) | ${x}$$(p)"'
	assert.equal(k(moved), k(moving))
	assert.equal(k(moving, { p: 'yes' }), '$$(p) | ${x}$yes')
	assert.equal(k(moved, { p: 'yes' }), '$yes | ${x}$$(p)')
	assert.deepEqual(readReferences(moving).strings, [{ path: ['k'], copies: false, tokens: [['escape', 1, 3], ['partial', 14, 18]] }])
	assert.deepEqual(readReferences(moved).strings.map(string => string.tokens.map(([kind]) => kind)), [['escape', 'partial', 'document', 'escape']])
	for (const source of [cancelling, moving]) for (const partials of [undefined, { p: 'yes' }]) {
		assert.deepEqual(yamlFixes(source, references(partials)).fixes, [])
		assert.deepEqual(separateYamlFixes(source, references(partials)), [])
	}
	// A reference that the quote holds on one of its lines goes onto the one line with it.
	assert.equal(fixed('n: +3\nk: "is\n  ${n} $(p)"'), 'n: +3\nk: "is ${n} $(p)"')
})

test('a read-back that ends another recovery than that of the fix is refused', () => {
	const source = 'x: [a: b]\nf: True'
	const braces = { select: (fix: { title: string }) => fix.title === 'Write the item as a flow mapping' }
	assert.equal(yamlFixes(source, braces).text, 'x: [{a: b}]\nf: True')
	// As many recoveries fewer as there are fixes, and the same value: but the pair is still there, and the spelling
	// of the boolean is gone.
	const other = 'x: [a: b]\nf: true'
	assert.equal(sameCoreValue(inspectCore(other), inspectCore(source)), true)
	assert.equal(inspectCore(other).diagnostics.length, inspectCore(source).diagnostics.length - 1)
	assert.deepEqual(yamlFixes(source, { ...braces, inspect: text => inspectForms(text === source ? text : other) }).fixes, [])
	// Of two recoveries of one kind, the one that remains is known by its place: here the first pair is still there,
	// and the braces stand around the second.
	const pairs = 'x: [a: b, c: d]'
	const inspected = inspectForms(pairs)
	const firstPair = { select: (fix: { diagnostic: unknown }) => fix.diagnostic === inspected.diagnostics[0] }
	assert.equal(yamlFixes(pairs, { ...firstPair, reading: { inspection: inspected } }).text, 'x: [{a: b}, c: d]')
	assert.deepEqual(yamlFixes(pairs, { ...firstPair, reading: { inspection: inspected },
		inspect: () => inspectForms('x: [a: b, {c: d}]') }).fixes, [])
	// Each recovery that remains is counted once: the same one twice is not two of them.
	const two = 'x: [a: b]\nf: True\ng: True'
	const edited = inspectForms('x: [{a: b}]\nf: True\ng: True')
	assert.equal(yamlFixes(two, braces).text, 'x: [{a: b}]\nf: True\ng: True')
	assert.deepEqual(yamlFixes(two, { ...braces, inspect: text => text === two ? inspectForms(text)
		: { ...edited, diagnostics: [edited.diagnostics[0], edited.diagnostics[0]] } }).fixes, [])
	// One more of them is as much a refusal as one fewer, and so is another spelling under the same code.
	for (const after of ['x: [{a: b}]\nf: True\ng: True', 'x: [{a: b}]', 'x: [{a: b}]\nf: False'])
		assert.deepEqual(yamlFixes(source, { ...braces, inspect: text => text === source ? inspectForms(text)
			: { ...inspectForms('x: [{a: b}]\nf: True'), diagnostics: inspectForms(after).diagnostics } }).fixes, [])
	// And so is the one that remains under another code, with all that it says.
	const recoded = inspectForms('x: [{a: b}]\nf: True')
	assert.deepEqual(yamlFixes(source, { ...braces, inspect: text => text === source ? inspectForms(text)
		: { ...recoded, diagnostics: recoded.diagnostics.map(diagnostic => ({ ...diagnostic, code: 'INVALID_QUOTE' as const })) } }).fixes, [])
})

test('a recovery inside rewritten text is none that a read-back knows again', () => {
	const source = 'k: "\\q A\n  \\\\q"'
	const escapes = (text: string) => inspectCore(text).diagnostics.flatMap(({ code, position }) =>
		code === 'INVALID_ESCAPE' && position !== 'document' ? [position.offset] : [])
	// The writer leaves the text of both lines as it is, and with it the escape that Lima refuses.
	assert.equal(fixed(source), 'k: "\\q A \\\\q"')
	assert.deepEqual([escapes(source), escapes(fixed(source))], [[4], [4]])
	// A faulty writer moves the backslash from the second line to the first. The value is the same, and so is the
	// number of refused escapes: the one of the first line is gone, and the second line has one.
	const moved = 'k: "\\\\q A \\q"'
	assert.deepEqual(parseCore(moved, { strict: false }), parseCore(source, { strict: false }))
	assert.deepEqual(escapes(moved), [10])
	const whole = (replacement: string): typeof quotedWriters.oneLine => ({ span }) => [{ start: span.start.offset, end: span.end.offset, replacement }]
	for (const oneLine of [whole(moved.slice(3)),
		// The same in two edits, each at the place of one escape: the first ends one where it starts, the second starts one.
		() => [{ start: 4, end: 11, replacement: '\\\\q A ' }, { start: 11, end: 14, replacement: '\\q' }]]) {
		const patch = yamlFixes(source, { writers: { ...quotedWriters, oneLine } })
		assert.deepEqual([patch.fixes, patch.text], [[], source])
	}
	// A writer that writes the whole quote anew, as it was but on one line, is refused as well: what stands inside a
	// replaced span has no place in the new text, even where the new text has its like.
	assert.deepEqual(yamlFixes(source, { writers: { ...quotedWriters, oneLine: whole('"\\q A \\\\q"') } }).fixes, [])
	// Nor has it the place of the span's first character. This writer leaves the text that the stock writer leaves,
	// and writes the escape anew, at the start of its replacement, where the stock writer keeps the one that is there.
	const continued = 'k: "\\\n  \\q"'
	assert.deepEqual([fixed(continued), escapes(continued), escapes(fixed(continued))], ['k: "\\q"', [8], [4]])
	const anew: typeof quotedWriters.oneLine = () => [{ start: 4, end: 10, replacement: '\\q' }]
	assert.deepEqual(yamlFixes(continued, { writers: { ...quotedWriters, oneLine: anew } }).fixes, [])
	// So is a writer that deletes the escape of the first line and writes one like it in front of what is left: the
	// character after a deletion is not what was deleted. The escape that Lima refuses is then the one of the second
	// line, and the value is the same.
	const deleted = 'k: "\\q\\\n  \\\\q"'
	const moving: typeof quotedWriters.oneLine = () => [{ start: 4, end: 4, replacement: '\\\\q' }, { start: 4, end: 11, replacement: '' }]
	assert.equal(fixed(deleted), 'k: "\\q\\\\q"')
	assert.deepEqual([escapes(deleted), escapes(fixed(deleted)), escapes('k: "\\\\q\\q"')], [[4], [4], [7]])
	assert.deepEqual(parseCore('k: "\\\\q\\q"', { strict: false }), parseCore(deleted, { strict: false }))
	assert.deepEqual(yamlFixes(deleted, { writers: { ...quotedWriters, oneLine: moving } }).fixes, [])
})

test('a fix that ends the recovery of another value of the same spelling is refused', () => {
	// Two values that are spelled alike. The writer of this test joins the lines of the second for the diagnostic of
	// the first: the value is the same, and so are the code and the detail of the recovery that is left, but not its
	// offset.
	const source = 'a: "one\n  two"\nb: "one\n  two"'
	const inspection = inspectForms(source)
	const { diagnostics, scalars } = inspection
	assert.deepEqual(diagnostics.map(({ code, detail }) => [code, detail]), Array(2).fill(['INVALID_QUOTE', 'quoted value over several lines: "\\"one"']))
	const first = { select: (fix: { diagnostic: unknown }) => fix.diagnostic === diagnostics[0], reading: { inspection } }
	assert.equal(yamlFixes(source, first).text, 'a: "one two"\nb: "one\n  two"')
	const other = yamlFixes(source, { ...first, writers: { ...quotedWriters, oneLine: () => quotedWriters.oneLine(scalars[1]) } })
	assert.deepEqual([other.fixes, other.text], [[], source])
})

test('each of the six writers changes the text of its own diagnostic alone', () => {
	// The read-back does not tell which text a writer changed, so this does: the scalar or the key at the place of the
	// diagnostic, to the end of its line for a block, and for a pair the gap before its key and the gap after its value.
	const source = ['# c', 'date: 2024-01-01 10:00:00 +0100 # c', 'long name: True # c', 'fold: >-', '  a  ', '', '  b', 'x: [a b: +3, c: 0x10] # c',
		'q: "one', '  two" # c', 'block: "one', '', "  it's two\"  ", 'items:', "  - 'one", "    two'", "  - 'one", '', "    two' # keep this",
		'n: 1. # c', ''].join('\n')
	const inspection = inspectForms(source)
	const ends = new Map([...inspection.keys, ...inspection.scalars].map(({ span }) => [span.start.offset, span.end.offset]))
	const values = new Map(inspection.scalars.map(({ path, span }) => [JSON.stringify(path), span.end.offset]))
	const pairs = new Map(inspection.keys.map(({ path, span }) => [span.start.offset, values.get(JSON.stringify(path))!]))
	const fixes = separateYamlFixes(source, { reading: { inspection } })
	assert.deepEqual(fixes.map(fix => fix.title).sort(), ['Quote the key', 'Quote the key', "Use Lima's spelling", "Use Lima's spelling",
		"Use Lima's spelling", "Use Lima's spelling", 'Use a literal block scalar', 'Use a literal block scalar', 'Use the ISO date-time',
		'Write the item as a flow mapping', 'Write the item as a flow mapping', 'Write the value on one line', 'Write the value on one line',
		'Write the value on one line'])
	for (const { diagnostic, title, edits } of fixes) {
		assert.ok(diagnostic.position !== 'document')
		const start = diagnostic.position.offset
		if (diagnostic.form === 'pair') {
			assert.deepEqual(edits.map(edit => [edit.start, edit.end]), [[start, start], [pairs.get(start), pairs.get(start)]], title)
			continue
		}
		const end = title === 'Use a literal block scalar' ? source.indexOf('\n', ends.get(start)! - 1) : ends.get(start)!
		for (const edit of edits) assert.ok(start <= edit.start && edit.end <= end, `${title}: ${JSON.stringify(edit)} in ${start}–${end}`)
	}
	// The second item has a line break, which single quotes cannot spell on one line: its writer is the one that writes
	// the whole quote anew, from its opening mark to its closing one. The comment after it stays.
	const item = "'one\n\n    two'"
	const anew = fixes.find(({ diagnostic }) => diagnostic.position !== 'document' && diagnostic.position.offset === source.indexOf(item))!
	assert.deepEqual(anew.edits.map(edit => edit.replacement), ['"one\\ntwo"'])
	assert.equal(applyEdits(source, anew.edits), source.replace(item + ' # keep this', '"one\\ntwo" # keep this'))
})

test('a joined quote that moves a dollar escape keeps its lines', () => {
	// The dollar of the first line and the escape of the second: `$` and then `$$`. On one line the escape would be the
	// first two dollars, and the third would be text. The value is two dollars either way.
	const source = 'k: "$\\\n  $$"'
	const joined = 'k: "$$$"'
	assert.deepEqual([parse(source, { strict: false }).k, parse(joined).k], ['$$', '$$'])
	assert.deepEqual([readReferences(source).strings, readReferences(joined).strings],
		[[{ path: ['k'], copies: false, tokens: [['escape', 1, 3]] }], [{ path: ['k'], copies: false, tokens: [['escape', 0, 2]] }]])
	assert.deepEqual([yamlFixes(source).fixes, separateYamlFixes(source)], [[], []])
	assert.equal(fixed(source), source)
})

test('a quoted value that a later duplicate of its key replaces has its diagnostic and no fix', () => {
	const source = 'a: "a\n  b"\na: 2'
	const { value, diagnostics, scalars } = inspectForms(source)
	assert.deepEqual([value?.a, diagnostics.map(diagnostic => diagnostic.form), scalars.map(scalar => scalar.spelling)], [2, ['quoted', undefined], ['2']])
	assert.deepEqual([yamlFixes(source).fixes, separateYamlFixes(source)], [[], []])
})

test('a writer that writes into the text of another fix is a fault, and no patch is made', () => {
	// The writer of this test gives the fix of `a` a second edit, which writes the boolean as it is: the text of the
	// fix of `flag`. Each fix by itself keeps the reading, and neither is put off for the other.
	const source = 'a: "one\n  two"\nflag: True'
	const flag = source.indexOf('True')
	const oneLine: typeof quotedWriters.oneLine = scalar => [...quotedWriters.oneLine(scalar), { start: flag, end: flag + 4, replacement: 'True' }]
	const writers = { ...quotedWriters, oneLine }
	assert.throws(() => yamlFixes(source, { writers }), /Expected fixes that do not overlap/)
	assert.deepEqual(separateYamlFixes(source, { writers }).map(fix => fix.title), ['Write the value on one line', "Use Lima's spelling"])
	assert.equal(fixed(source), 'a: "one two"\nflag: true')
})

test('separate fixes count what the reads do not reach, the read of the first inspection among them', () => {
	const flags = (count: number) => Array.from({ length: count }, (_, i) => `f${i}: True\n`).join('')
	// A join that References refuses, then a boolean: two reads for the text and two for each of them.
	const refused = 'k: "$\\\n  $$"\nflag: True'
	for (const [source, reads, offered, unchecked] of [['flag: True', 1, 0, 1], ['flag: True', 2, 1, 0], [flags(40), MAX_FIX_READS, 31, 9],
		[flags(3), 3, 2, 1], [flags(3), 4, 3, 0],
		// A fix that is refused is decided, and one whose read-back lacks its second read is not. Nor is any where the
		// text lacks its own second read, that of References.
		[refused, 6, 1, 0], [refused, 4, 0, 1], [refused, 3, 0, 2], [refused, 1, 0, 2]] as const) {
		const verification = new FixVerification()
		verification.remaining = reads
		assert.equal(separateYamlFixes(source, { verification }).length, offered)
		assert.deepEqual([verification.remaining, verification.unchecked], [0, unchecked])
	}
	// Without a read for the text there is nothing to count, and with the reading given all reads are for the fixes.
	const none = new FixVerification()
	none.remaining = 0
	assert.deepEqual([separateYamlFixes('flag: True', { verification: none }), none.unchecked], [[], 0])
	const given = new FixVerification()
	given.remaining = 1
	assert.equal(separateYamlFixes('flag: True', { verification: given, reading: { inspection: inspectForms('flag: True') } }).length, 1)
	assert.equal(given.unchecked, 0)
})

test('a reading lists the tokens of each string under its path, in a mapping and in a sequence', () => {
	const source = 'a:\n  - x\n  - k: $(p)\n    t: "${b} $(p)"\n  - $$\nb: "\\u0024{b} ${"\n'
	const { strings, value } = readReferences(source, { p: 1 })
	assert.deepEqual(strings, [
		{ path: ['a', '1', 'k'], copies: true, tokens: [['partial', 0, 4]] },
		{ path: ['a', '1', 't'], copies: false, tokens: [['document', 0, 4], ['partial', 5, 9]] },
		{ path: ['a', '2'], copies: false, tokens: [['escape', 0, 2]] },
		{ path: ['b'], copies: false, tokens: [['invalid', 5, 7]] },
	])
	assert.deepEqual(value, parse(source, { strict: false, partials: { p: 1 } }))
	assert.equal(JSON.stringify(value), JSON.stringify({ a: ['x', { k: 1, t: '${b} ${ 1' }, '$'], b: '${b} ${' }))
	// A document that is not read has an error and no value. One that is read and not evaluated has its strings.
	const refused = readReferences('k: ' + 'x'.repeat(65536))
	assert.deepEqual([refused.error?.code, refused.value, refused.strings], ['RESOURCE_LIMIT', undefined, []])
	const unevaluated = readReferences('m: {x: 1}\ns: on ${m}')
	assert.deepEqual([unevaluated.error?.code, unevaluated.value, unevaluated.strings.length], ['INVALID_INTERPOLATION', undefined, 1])
})

test('joining physical source spans cannot introduce a reference, a dollar escape or a complete escape', () => {
	for (const source of [
		'k: "$\\\n  {missing}"', 'k: "$\\\n  $"', 'k: "$\\\n  (missing)"', 'k: "$\\\n  {"',
		// In a sequence item, whose one spelling is the one line.
		'items:\n  - "$\\\n    {missing}"',
		// With a paragraph break both the literal block and its one-line fallback would introduce the opener.
		'k: "$\\\n  {\n\n  end"',
		// The incomplete escape reads as text. On one line it would read as A, and a literal body drops its warning.
		'k: "\\x4\\\n  1"', 'k: "\\x4\\\n  1\n\n  end"',
	]) assert.deepEqual(yamlFixes(source).fixes, [])
})

test('a joined quote cannot exchange one malformed opener for another', () => {
	// Joining completes the reference to keep, which evaluates to its own spelling, and creates a malformed $(.
	const source = 'keep: "\\u0024{keep}"\nk: "${keep\\\n  } $\\\n  ("'
	assert.deepEqual(yamlFixes(source).fixes, [])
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
		assert.deepEqual(yamlFixes(source).fixes, [], source)
	}
})

test('a trailing comment takes only the original read and the one-line read-back', () => {
	const source = 'k: "one\n\n  two" # note'
	const verification = new FixVerification()
	assert.equal(yamlFixes(source, { verification }).text, 'k: "one\\ntwo" # note')
	assert.equal(MAX_FIX_READS - verification.remaining, 2)
})

test('three thousand quoted values are one patch with one read-back', () => {
	const source = 'items:\n' + '  - "a\n    b"\n  - k: "a\n\n      b"\n  - "a\n\n    b"\n'.repeat(1000)
	let reads = 0
	const { fixes, text } = yamlFixes(source, { inspect(text) {
		reads++
		return inspectForms(text)
	} })
	assert.equal(fixes.length, 3000)
	assert.equal(reads, 2)
	assert.deepEqual(parseCore(text), parseCore(source, { strict: false }))
})

test('one selected scalar among a thousand pairs, and among seven thousand, takes steps in proportion to the pairs', () => {
	for (const pairs of [1000, 7000]) {
		const source = 'x: [' + Array<string>(pairs).fill('a: True').join(', ') + ']'
		const steps = { places: 0 }
		const inspection = counted(inspectForms(source), steps)
		// Two diagnostics for each pair. The selected one is the boolean of the pair in the middle.
		assert.equal(inspection.diagnostics.length, 2 * pairs)
		const selected = inspection.diagnostics[pairs + 1]
		assert.equal(selected.detail, 'unsupported YAML scalar: "True"')
		const verification = new FixVerification()
		const fixes = separateYamlFixes(source, { verification, reading: { inspection }, select: fix => fix.diagnostic === selected })
		const start = 4 + 9 * (pairs / 2) + 3
		assert.deepEqual(fixes.map(fix => fix.edits), [[{ start, end: start + 4, replacement: 'true' }]])
		assert.equal(MAX_FIX_READS - verification.remaining, 1)
		// Thirteen places for each pair: eleven where its key, its value and its two diagnostics propose their edits,
		// and two where the read-back looks for the diagnostics that remain. A scan of every fix against every pair
		// compares half a million of them for the thousand, and twenty-four million for the seven thousand.
		assert.equal(steps.places, 13 * pairs)
	}
})

test('a short quoted value under a deep key builds no block more than twice its length', () => {
	// Every line of a literal body takes the indentation of its key: 202 lines under a key at column 301.
	const indent = ' '.repeat(300)
	const source = 'a:\n' + indent + 'k: "' + 'x\\n'.repeat(200) + 'end\n\n' + indent + '  end"\n'
	// What is built: every block as its writer returns it, and every text that is given to a read-back.
	const built = { blocks: 0, trials: 0 }
	const counting = { verification: new FixVerification(),
		writers: { ...quotedWriters, block(...lines: Parameters<typeof quotedWriters.block>) {
			const block = quotedWriters.block(...lines)
			built.blocks += Buffer.byteLength(block)
			return block
		} },
		inspect(trial: string) {
			if (trial !== source) built.trials += Buffer.byteLength(trial)
			return inspectForms(trial)
		} }
	const { fixes, text } = yamlFixes(source, counting)
	assert.deepEqual(fixes.map(fix => fix.title), ['Write the value on one line'])
	assert.equal(text, 'a:\n' + indent + 'k: "' + 'x\\n'.repeat(200) + 'end\\nend"\n')
	// One trial, of the one line, and no block. The document with the block is fifty times the one with the quote.
	// The byte limit of a document allows it and a read-back accepts it, so nothing but its length keeps it from
	// being built.
	const block = 'a:\n' + indent + 'k: |-\n' + (indent + '  x\n').repeat(200) + (indent + '  end\n').repeat(2)
	assert.deepEqual(parseCore(block), parseCore(text))
	assert.deepEqual([Buffer.byteLength(source), Buffer.byteLength(block)], [1219, 61721])
	assert.equal(MAX_FIX_READS - counting.verification.remaining, 2)
	assert.deepEqual(built, { blocks: 0, trials: Buffer.byteLength(text) })
	// A block twice as long as its quote is built, and one a byte longer is not: a letter more in the quote is a
	// letter more in the block. The quote alone is measured, so the padding after it does not decide. The measure is
	// the bytes of UTF-8: a letter of two bytes is a byte more in the quote and in the block, as a second letter is.
	for (const [first, padding, title] of [['xx', '', 'Use a literal block scalar'], ['x', '', 'Write the value on one line'],
		['x', ' ', 'Write the value on one line'], ['xx', '  ', 'Use a literal block scalar'], ['é', '', 'Use a literal block scalar']]) {
		const quote = '"' + first + '\\nx\\nx\\nx\n\n       end"'
		const body = '\n       ' + first + '\n' + '       x\n'.repeat(3) + '       end'
		const line = title.endsWith('line')
		assert.equal(Buffer.byteLength('|-' + body) - 2 * Buffer.byteLength(quote), Number(line))
		const document = 'a:\n     k: ' + quote + padding + '\n'
		built.blocks = 0
		assert.deepEqual(yamlFixes(document, { writers: counting.writers }).fixes.map(fix => fix.title), [title])
		assert.deepEqual(parseCore(fixed(document)), parseCore(document, { strict: false }))
		assert.equal(built.blocks, line ? 0 : Buffer.byteLength('|-' + padding + body))
		if (!line) assert.equal(fixed(document), 'a:\n     k: |-' + padding + body + '\n')
	}
	// The lines of the block are measured as the quote is. The letter that an escape spells is two bytes in the block:
	// with one it would be twice the quote, and built.
	const escaped = '"\\u00e9' + '\\nx'.repeat(6) + '\n\n       end"'
	assert.equal(Buffer.byteLength('|-\n       é\n' + '       x\n'.repeat(6) + '       end') - 2 * Buffer.byteLength(escaped), 1)
	assert.deepEqual(yamlFixes('a:\n     k: ' + escaped + '\n').fixes.map(fix => fix.title), ['Write the value on one line'])
	// Several quotes of one document have their blocks together, each within twice its own length.
	const two = 'a: "one\n\n  two"\nb: "three\n\n  four"\n'
	assert.equal(fixed(two), 'a: |-\n  one\n  two\nb: |-\n  three\n  four\n')
})

test('an offset is followed through the edits of a text, and back', () => {
	const text = 'a: "one\n  two"\nb: [k: v]\nc: 1\n'
	const { edits, text: edited } = yamlFixes(text)
	assert.equal(applyEdits(text, edits), edited)
	assert.equal(edited, 'a: "one two"\nb: [{k: v}]\nc: 1\n')
	// The text of the two lines stays, and what stands between them is replaced.
	const joined = edits[0]
	assert.deepEqual(joined, { start: 7, end: 10, replacement: ' ' })
	for (let offset = 0; offset <= text.length; offset++) {
		const forward = throughEdits(offset, edits)
		if (joined.start <= offset && offset < joined.end) {
			// An offset inside a replaced span is the start of its replacement.
			assert.equal(forward, joined.start)
		} else {
			assert.equal(edited[forward], text[offset])
			assert.equal(throughEdits(forward, edits, true), offset)
		}
	}
	// And an offset inside a replacement stood at the start of the span that it replaced.
	const escaped = yamlFixes('a: "one\n\n  two" # c')
	assert.deepEqual([escaped.text, escaped.edits], ['a: "one\\ntwo" # c', [{ start: 7, end: 11, replacement: '\\n' }]])
	assert.equal(throughEdits(8, escaped.edits, true), 7)
})
