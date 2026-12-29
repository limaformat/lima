import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { splitFrontMatter, type FrontMatterSplit } from '../../../js/src/index.ts'
import { compareSplits, CONTEXTS, GATE_FILES, markdownFiles, SHAPES, SLOT_PERIOD, type Context } from '../src/front-matter-differential.ts'
import { loadFrontMatterCase, loadFrontMatterSuite, utf16Offset, type FrontMatterCase } from '../src/front-matter.ts'
import { differentialArguments, GATE_SEEDS, TYPESCRIPT_PROBE } from '../src/lima-2/differential.ts'
import {
	caseCalls, requirements, runFrontMatterCorpus, runSplits, splitRequirements, validResponse, wireRequest, type Request, type SplitRequest,
} from '../src/lima-2/protocol.ts'
import { readSpec } from '../src/lima-2/spec.ts'
import { intTag, type Tagged } from '../src/lima-2/wire.ts'
import { FAULTS } from './split-probe.ts'

const runner = join(import.meta.dirname, '..')
const { cases } = loadFrontMatterSuite(join(runner, '..'))
const faulty = (mode = '') => [process.execPath, join(import.meta.dirname, 'protocol-probe.ts'), mode]
// The TypeScript probe with one fault of its split.
const splits = (fault: string) => [process.execPath, join(import.meta.dirname, 'split-probe.ts'), fault]

const s = (value: string): Tagged => ({ type: 'string', value })
const at = (line: number, column: number) => ({ line: intTag(line), column: intTag(column) })
const request: SplitRequest = { id: 'x', entry: 'splitFrontMatter', text: '---\na: 1\n---\n' }
const present = { kind: s('present'), document: s('a: 1\n'), body: s(''), documentStart: at(2, 1), documentEnd: at(3, 1), bodyStart: at(4, 1) }
const malformed = { kind: s('malformed'), finding: { id: s('frontmatter/unclosed'), ...at(1, 2) } }

// The failures of a run of the suite, each by the call it names.
const names = (failures: string[]) => failures.map(failure => failure.slice(0, failure.indexOf(': ')))
const failed = (probe: string[]) => names(runFrontMatterCorpus(cases, probe).failures)
const withDocument = cases.filter(c => c.expect.kind === 'present')
// The calls of the reading of each case that has one, as the runner makes them: of the document that the case expects,
// or of another. How many modes a reading has, and which calls need which feature, is the runner's to say.
const readings = cases.filter(c => c.parseCore)
const readingCalls = (document = (c: FrontMatterCase) => c.parseCore!.input) =>
	readings.flatMap(c => caseCalls({ ...c.parseCore!, input: document(c) }))
const asBytes = readingCalls().filter(call => requirements(call.request).includes('bytes'))
// The files on which a probe differs from the reference, of 1,000 generated ones. A difference names its file by its number.
const generated = [...markdownFiles(3, 1000)].map(file => file.text)
const differing = (probe: string[]) => compareSplits(probe, [3], 1000).differences.map(difference => generated[Number(/^3\/([0-9]+), /.exec(difference)![1])])
const LINE_BREAK = /\r\n|\r|\n/

test('the TypeScript reference passes the fences suite through the protocol, and reads each document its split gives', () => {
	const { calls, failures, inexpressible } = runFrontMatterCorpus(cases, TYPESCRIPT_PROBE)
	assert.deepEqual(failures, [])
	// Each case is one split. The calls of the readings are asked too, except those with the document as bytes.
	assert.ok(asBytes.length > 0 && asBytes.length < readingCalls().length)
	assert.equal(calls, cases.length + readingCalls().length - asBytes.length)
	assert.deepEqual(inexpressible.map(({ feature, ids }) => [feature, ids]), [['bytes', asBytes.map(call => call.request.id)]])
})

test('a split request holds its id, its entry and the file, and needs the split', () => {
	// A probe that answers each request with the line it read.
	const echo = [process.execPath, '-e', "process.stdout.write(require('node:fs').readFileSync(0, 'utf8').split('\\n').filter(Boolean)"
		+ ".map(line => JSON.stringify({ id: JSON.parse(line).id, exception: line }) + '\\n').join(''))"]
	const sent = (text: string) => {
		const [response] = runSplits(echo, [{ ...request, text }])
		return 'exception' in response && JSON.parse(response.exception)
	}
	assert.deepEqual(sent('\uFEFF---\r\n😀\u0000'), { id: 'x', entry: 'splitFrontMatter', text: s('\uFEFF---\r\n😀\u0000') })
	assert.deepEqual(sent('---\n\ud800'), { id: 'x', entry: 'splitFrontMatter', text: { type: 'code-units', value: '002d002d002d000ad800' } })
	// A batch without a request starts no process: this probe exits with 3 whenever it is started.
	const neverStarted = [process.execPath, '-e', 'process.exit(3)']
	assert.deepEqual(runSplits(neverStarted, []), [])
	assert.throws(() => runSplits(neverStarted, [request]), /probe exited with 3/)
	assert.deepEqual(splitRequirements(request), ['splitFrontMatter'])
	assert.deepEqual(splitRequirements({ ...request, text: '\ud800' }), ['splitFrontMatter', 'lone-surrogate'])
})

test('a split has the members of its kind, each tagged, and answers a split request only', () => {
	assert.deepEqual(validResponse({ id: 'x', split: { kind: s('none'), body: s('text') } }, request), { id: 'x', split: { kind: 'none', body: 'text' } })
	assert.deepEqual(validResponse({ id: 'x', split: present }, request), { id: 'x', split: { kind: 'present', document: 'a: 1\n', body: '',
		documentStart: { line: 2, column: 1 }, documentEnd: { line: 3, column: 1 }, bodyStart: { line: 4, column: 1 } } })
	assert.deepEqual(validResponse({ id: 'x', split: malformed }, request),
		{ id: 'x', split: { kind: 'malformed', finding: { id: 'frontmatter/unclosed', line: 1, column: 2 } } })
	assert.deepEqual(validResponse({ id: 'x', split: { kind: s('none'), body: { type: 'code-units', value: 'd800' } } }, request),
		{ id: 'x', split: { kind: 'none', body: '\ud800' } })
	assert.deepEqual(validResponse({ id: 'x', exception: 'raised' }, request), { id: 'x', exception: 'raised' })
	const refused: [unknown, RegExp][] = [
		['present', /expected a split/],
		[{ kind: 'none', body: s('') }, /split for "x"\.kind: expected a tagged value/],
		[{ kind: s('absent'), body: s('') }, /unknown kind "absent"/],
		[{ kind: s('none') }, /a none split has exactly body, kind/],
		[{ kind: s('none'), body: s(''), document: s('') }, /a none split has exactly body, kind/],
		[{ kind: s('none'), body: '' }, /split for "x"\.body: expected a tagged value/],
		[{ kind: s('none'), body: intTag(1) }, /split for "x"\.body is not a string/],
		[{ ...present, documentStartLine: intTag(2) }, /a present split has exactly body, bodyStart, document, documentEnd, documentStart, kind/],
		[{ ...present, bodyStart: { line: 4, column: 1 } }, /split for "x"\.bodyStart\.line: expected a tagged value/],
		[{ ...present, bodyStart: at(4, 0) }, /split for "x"\.bodyStart\.column is not an integer from 1/],
		[{ ...present, documentEnd: { line: s('3'), column: intTag(1) } }, /split for "x"\.documentEnd\.line is not an integer from 1/],
		[{ ...present, documentEnd: { ...at(3, 1), offset: intTag(9) } }, /documentEnd of a split has exactly column, line/],
		[{ ...present, documentEnd: intTag(9) }, /documentEnd of a split has exactly column, line/],
		[{ ...malformed, finding: at(1, 1) }, /the finding of a split has exactly column, id, line/],
		[{ ...malformed, finding: { ...malformed.finding, hint: s('Close it') } }, /the finding of a split has exactly column, id, line/],
		[{ ...malformed, body: s('') }, /a malformed split has exactly finding, kind/],
	]
	for (const [split, problem] of refused) assert.throws(() => validResponse({ id: 'x', split }, request), problem, JSON.stringify(split))
	// Neither a result answers a split request nor a split a call of the reader.
	const result = { id: 'x', result: { type: 'mapping', value: [] }, warnings: [] }
	assert.throws(() => validResponse(result, request), /^Error: malformed response for "x"/)
	assert.throws(() => validResponse({ id: 'x', split: present, warnings: [] }, request), /^Error: malformed response for "x"/)
	const reading: Request = { id: 'x', entry: 'parseCore', text: 'a: 1\n' }
	assert.throws(() => validResponse({ id: 'x', split: present }, reading), /^Error: malformed response for "x"/)
})

// Each fault of a fence line or a line break is one rule of a splitter that otherwise splits as the reference does,
// so each difference is that rule's. The cases that witness the rule fail, and of the generated files only those
// that hold what the fault is about.
test('a splitter of its own that keeps every rule passes the suite and splits each generated file as the reference does', () => {
	assert.deepEqual(failed(splits('no-fault')), [])
	assert.deepEqual(compareSplits(splits('no-fault'), [3, 4], 5000).differences, [])
})

const some = (line: RegExp, from = 0) => (lines: string[]) => lines.slice(from).some(text => line.test(text))
const fenceFaults: Record<string, { cases: string[]; file: (lines: string[], file: string) => boolean }> = {
	'dots-close': { cases: ['closer-dots-stay-in-document'], file: some(/^\.\.\.[ \t]*$/, 1) },
	'short-fences': { cases: ['opener-two-hyphens', 'shorter-hyphen-runs-stay-in-document'], file: some(/^\uFEFF?--?[ \t]*$/) },
	'hyphens-apart': { cases: ['interrupted-hyphens-stay-in-document', 'opener-hyphens-apart'], file: some(/^\uFEFF?(?!---)-[ \t]*-[ \t]*-[ \t]*$/) },
	'any-third-character': { cases: ['interrupted-hyphens-stay-in-document', 'opener-third-character-is-no-hyphen'], file: some(/^\uFEFF?--[^- \t][ \t]*$/) },
	'spaces-pad-no-closer': { cases: ['fences-padded-with-spaces-alone'], file: some(/^--- +$/, 1) },
	'padding-up-to-three': { cases: ['closer-long-mixed-padding', 'opener-long-mixed-padding'], file: some(/^\uFEFF?---[ \t]{4,}$/) },
	'more-line-breaks': { cases: ['only-cr-and-lf-end-a-line'], file: (_, file) => /[\u0085\u2029]/.test(file) },
	'lone-cr-only-without-line-feed': { cases: ['lone-cr-ends-fences-beside-line-feeds'], file: (_, file) => /\r(?!\n)/.test(file) && file.includes('\n') },
	'drops-unterminated-last-line': { cases: ['closer-at-end-of-input', 'lone-opener-without-line-break', 'padded-closer-at-end-of-input'],
		file: (_, file) => /[^\r\n]$/.test(file) },
	'tagged-opener': { cases: ['opener-text-after-hyphens'], file: lines => /^\uFEFF?---[a-z]+[ \t]*$/.test(lines[0]) },
	'form-feed-pads': { cases: ['control-characters-after-closer-stay-in-document', 'form-feed-after-opener'], file: some(/^\uFEFF?---[ \t\f\v]*[\f\v][ \t\f\v]*$/) },
	'other-markers': { cases: ['opener-asterisks', 'opener-plus-signs', 'other-markers-stay-in-document'], file: some(/^\uFEFF?(?:\*\*\*|\+\+\+)[ \t]*$/) },
	'indented-fence-closes-in-block-scalar': { cases: ['indented-fence-in-block-scalar', 'indented-fence-in-folded-block-scalar'],
		file: lines => lines.some((line, n) => n > 1 && /^[ \t]+---[ \t]*$/.test(line) && /[>|]$/.test(lines[n - 1])) },
	normalizes: { cases: ['decomposed-character-stays-decomposed'], file: (_, file) => file !== file.normalize('NFC') },
}
for (const [fault, expected] of Object.entries(fenceFaults)) test(`a probe with the fault ${fault} fails its cases, and the differential run on files that hold what it misreads`, () => {
	assert.deepEqual(failed(splits(fault)), expected.cases.map(id => `${id} (split)`))
	const files = differing(splits(fault))
	assert.ok(files.length > 0)
	for (const file of files) assert.ok(expected.file(file.split(LINE_BREAK), file), JSON.stringify(file))
})

test('a probe that counts the column after a byte order mark as 1 fails the unclosed case after one, and the differential run', () => {
	assert.deepEqual(failed(splits('column-one-after-byte-order-mark')), ['unclosed-after-byte-order-mark (split)'])
	const files = differing(splits('column-one-after-byte-order-mark'))
	assert.ok(files.length > 0)
	for (const file of files) assert.ok(file.startsWith('\uFEFF---'), JSON.stringify(file))
})

// The reading is of the document that the probe returned. Read from the case instead, the folded body would keep its
// line break whatever the split gave, and only the split of each case would fail.
test('a probe that keeps the line break before the closer out of the document fails its split and the reading of its folded body', () => {
	const { failures } = runFrontMatterCorpus(cases, splits('no-line-break-before-closer'))
	const shortened = withDocument.filter(c => c.expect.kind === 'present' && c.expect.document !== '').map(c => `${c.id} (split)`)
	const ofSplits = failures.filter(failure => failure.includes(' (split): '))
	assert.deepEqual(names(ofSplits), shortened)
	// Every other failure is a reading of a case whose document lost its line break. The folded body is one of them,
	// and a case that is added with such a reading is another.
	const ofReadings = failures.filter(failure => !ofSplits.includes(failure))
	assert.ok(ofReadings.includes('folded-after-split (non-strict): returned ["mapping",[["text",["string","a"]]]], '
		+ 'expected ["mapping",[["text",["string","a\\n"]]]]'))
	for (const failure of ofReadings) assert.ok(readings.some(c => failure.startsWith(`${c.id} (`) && shortened.includes(`${c.id} (split)`)), failure)
	// A stripped literal scalar reads the same without that line break, so its reading still agrees (protocol.md).
	assert.ok(shortened.includes('literal-strip-after-split (split)'))
	assert.deepEqual(ofReadings.filter(failure => failure.startsWith('literal-strip-after-split (')), [])
	assert.ok(differing(splits('no-line-break-before-closer')).length > 0)
})

// A probe that reads bytes answers each call of the reader with the request it read. Its split leaves the last line
// break out of the document, so the document it returned is not the one of the case.
test('each reading is a call of parseCore with the document the probe returned, as text and as its UTF-8 bytes', () => {
	const { failures, inexpressible } = runFrontMatterCorpus(cases, splits('echoes-readings'))
	assert.deepEqual(inexpressible, [])
	const echoed = failures.flatMap(failure => {
		const [, id, request] = /^(.*?): exception: (\{.*\})$/.exec(failure) ?? []
		return request ? [{ id, request: JSON.parse(request) as Record<string, unknown> }] : []
	})
	const sent = (c: FrontMatterCase) => c.expect.kind === 'present' ? c.expect.document.replace(/(?:\r\n|\r|\n)$/, '') : assert.fail()
	assert.deepEqual(echoed, readingCalls(sent).map(({ request }) => ({ id: request.id, request: JSON.parse(JSON.stringify(wireRequest(request))) })))
	// Two of them as they stand on the wire. The folded body of the case has lost its line break.
	const folded = (id: string) => echoed.find(call => call.id === id)?.request
	assert.deepEqual(folded('folded-after-split (strict)'), { id: 'folded-after-split (strict)', entry: 'parseCore', text: s('text: >\n  a'), strict: true })
	assert.deepEqual(folded('folded-after-split (as called, bytes)'),
		{ id: 'folded-after-split (as called, bytes)', entry: 'parseCore', bytes: Buffer.from('text: >\n  a', 'utf8').toString('hex') })
})

// The reading of a case is decoded with the document the case expects, before a probe starts. It is then asked of
// whatever document came back: a diagnostic of the reading that lies beyond that document is no fault of the case.
test('a wrong document fails its split and its reading, and is not taken for a fault of the case', () => {
	const limaRules = readSpec(readFileSync(join(runner, '..', '..', 'docs', 'lima-spec.md'), 'utf8')).rules
	const unrecognized = { code: 'UNRECOGNIZED_LINE', line: '2' }
	const c = loadFrontMatterCase({
		id: 'second-line', specVersion: '1.0', rules: ['2/step-4/on-a-closer-the'], input: '---\na: 1\nbad\n---\n',
		expect: { kind: 'present', document: 'a: 1\nbad\n', body: '', documentStart: { line: '2', column: '1' },
			documentEnd: { line: '4', column: '1' }, bodyStart: { line: '5', column: '1' } },
		parseCore: { rules: ['5.1/step-5.2/an-other-line-or'], expect: { strict: { error: unrecognized },
			nonStrict: { result: { a: { $type: 'int', value: '1' } }, warnings: [unrecognized] } } },
	}, limaRules)
	assert.deepEqual(runFrontMatterCorpus([c], TYPESCRIPT_PROBE).failures, [])
	const { failures } = runFrontMatterCorpus([c], splits('empty-document'))
	assert.deepEqual(names(failures), ['second-line (split)', 'second-line (strict)', 'second-line (non-strict)', 'second-line (as called)'])
	assert.match(failures[0], /^second-line \(split\): split \{"kind":"present","document":"",/)
})

// A probe computes each position from the offset its binding gives, and from nothing else. An offset that is wrong
// converts to a wrong position, or is refused where it would convert to the position of another offset.
test('a wrong offset of a boundary fails the case, whatever document start line the result names', () => {
	const every = withDocument.map(c => `${c.id} (split)`)
	const run = (fault: string) => runFrontMatterCorpus(cases, splits(fault)).failures.filter(failure => failure.includes(' (split): '))
	// The start of the input lies on line 1, and the result names line 2.
	const zero = run('document-start-zero')
	assert.deepEqual(names(zero), every)
	for (const failure of zero) assert.match(failure, /exception: Error: the result names 2 as its document start line, and its document starts on line 1\n/)
	// A named line that is not the line of the offset, and none.
	for (const [fault, named] of [['document-start-line-one', '1'], ['no-document-start-line', 'undefined']]) {
		const failures = run(fault)
		assert.deepEqual(names(failures), every, fault)
		for (const failure of failures) assert.match(failure, new RegExp(`exception: Error: the result names ${named} as its document start line, and its document starts on line 2\n`))
	}
	// A boundary between a CR and its LF would count the CR as the line break and convert as the offset after the LF.
	const boundaries = (c: FrontMatterCase) => c.expect.kind !== 'present' ? []
		: [c.expect.documentStart, c.expect.documentEnd, c.expect.bodyStart].map(position => utf16Offset(c.input, position))
	const afterCrlf = cases.filter(c => boundaries(c).some(offset => c.input.slice(offset - 2, offset) === '\r\n'))
	const inside = run('boundaries-before-line-feed')
	assert.ok(afterCrlf.length > 0)
	assert.deepEqual(names(inside), afterCrlf.map(c => `${c.id} (split)`))
	for (const failure of inside) assert.match(failure, /exception: Error: documentStart [0-9]+ lies between a CR and its LF\n/)
	// A boundary beyond the input would convert as the end of the input.
	const atEnd = cases.filter(c => boundaries(c)[2] === c.input.length)
	const beyond = run('body-start-beyond-input')
	assert.ok(atEnd.length > 0)
	assert.deepEqual(names(beyond), atEnd.map(c => `${c.id} (split)`))
	for (const failure of beyond) assert.match(failure, /exception: Error: bodyStart [0-9]+ is no offset of an input of [0-9]+ code units\n/)
	// A boundary between the two code units of a character would convert as the offset after the character.
	const supplementary = withDocument.filter(c => c.expect.kind === 'present' && /[\ud800-\udbff][\udc00-\udfff]/.test(c.expect.document))
	const split = run('document-end-inside-character')
	assert.ok(supplementary.length > 0)
	assert.deepEqual(names(split), supplementary.map(c => `${c.id} (split)`))
	for (const failure of split) assert.match(failure, /exception: Error: documentEnd [0-9]+ lies inside a character\n/)
})

// The faulty probe answers every request with an empty mapping, which is no split. What it declares decides whether
// it is asked at all.
test('a probe that declares nothing about the split stops both runs, and one that declares it cannot split is asked nothing', () => {
	assert.throws(() => runFrontMatterCorpus(cases, faulty()), /^Error: the probe declares nothing about splitFrontMatter \(adjacent-fences \(split\)\)$/)
	assert.throws(() => compareSplits(faulty(), [3], 10), /^Error: the probe declares nothing about splitFrontMatter \(3\/0\)$/)
	const run = runFrontMatterCorpus(cases, faulty('cannot-split'))
	assert.deepEqual({ calls: run.calls, failures: run.failures }, { calls: 0, failures: [] })
	assert.deepEqual(run.inexpressible.map(({ feature, reason, ids }) => [feature, reason, ids.length]),
		[['splitFrontMatter', 'this probe splits no file', cases.length]])
	const tally = compareSplits(faulty('cannot-split'), [3, 4], 10)
	assert.deepEqual({ files: tally.files, differences: tally.differences, kinds: [...tally.kinds] }, { files: 0, differences: [], kinds: [] })
	assert.deepEqual(tally.inexpressible.map(({ feature, ids }) => [feature, ids.length]), [['splitFrontMatter', 20]])
})

test('a file that is not well-formed goes to a probe that declares lone surrogates, and to no other', () => {
	const illFormed = generated.filter(file => !file.isWellFormed())
	assert.ok(illFormed.length > 50)
	// A probe that declares them and raises for each differs on each, and on no other file.
	assert.deepEqual(differing(splits('ill-formed-raises')), illFormed)
	// The same probe is asked for none of them once it declares that it reads none.
	const tally = compareSplits(splits('declines-lone-surrogates'), [3], 1000)
	assert.deepEqual({ files: tally.files, differences: tally.differences }, { files: 1000 - illFormed.length, differences: [] })
	assert.deepEqual(tally.inexpressible.map(({ feature, reason, ids }) => [feature, reason, ids.length]),
		[['lone-surrogate', 'this probe reads well-formed text only', illFormed.length]])
})

test('the differential run of the split has no difference for the reference, and checks each response on its own', () => {
	const tally = compareSplits(TYPESCRIPT_PROBE, [3, 4], 300)
	assert.deepEqual({ files: tally.files, differences: tally.differences, inexpressible: tally.inexpressible }, { files: 600, differences: [], inexpressible: [] })
	assert.deepEqual([...tally.kinds.keys()].sort(), ['malformed', 'none', 'present'])
	assert.equal([...tally.kinds.values()].reduce((sum, count) => sum + count), 600)
	// An exception is a failure of the suite and a difference, also where the reference raises the same one.
	const raised = runFrontMatterCorpus(cases, faulty('split-exception')).failures
	assert.deepEqual(raised, cases.map(c => `${c.id} (split): exception: raised`))
	assert.equal(compareSplits(faulty('split-exception'), [3], 10).differences.length, 10)
	assert.equal(compareSplits(faulty('split-exception'), [3], 10, faulty('split-exception')).differences.length, 10)
	// Text that is not well-formed comes back only from a file that held some, also where both sides return the same.
	// This probe answers that no file has front matter, so every other difference is a file of another shape.
	const wellFormed = [...markdownFiles(3, 100)].filter(file => file.text.isWellFormed()).length
	const { differences } = compareSplits(faulty('ill-formed-split'), [3], 100, faulty('ill-formed-split'))
	const unsupplied = differences.filter(difference => difference.includes('\n  text that is not well-formed, from a call that supplied none\n'))
	assert.ok(wellFormed > 50 && wellFormed < 100)
	assert.equal(unsupplied.length, wellFormed)
	for (const difference of differences) if (!unsupplied.includes(difference)) assert.match(difference, /\n {2}the file is built as [a-z ]+, which splits as (?:present|malformed)\n/)
	assert.deepEqual(runFrontMatterCorpus(cases, faulty('ill-formed-split')).failures,
		cases.map(c => `${c.id} (split): text that is not well-formed, from a call that supplied none`))
})

// The wire has one spelling for an integer and none for a member that is absent, so a result that is wrong in its
// native form could come out right. The probe checks the result before it writes any of it.
test('the probe checks the result as the binding returned it, before it projects it onto the wire', () => {
	const refused: [fault: string, kinds: string, problem: RegExp][] = [
		['finding-line-as-text', 'malformed', /exception: Error: finding\.line is not an integer from 1: "1"\n/],
		['finding-column-as-text', 'malformed', /exception: Error: finding\.column is not an integer from 1: "[12]"\n/],
		['finding-without-hint', 'malformed', /exception: Error: a finding holds column id line, not exactly column hint id line\n/],
		['finding-with-empty-hint', 'malformed', /exception: Error: the finding has the hint ""\n/],
		['malformed-with-document', 'malformed', /exception: Error: a malformed result holds body document finding kind, not exactly finding kind\n/],
		['none-with-offsets', 'none', /exception: Error: a none result holds body bodyStart documentEnd documentStart kind, not exactly body kind\n/],
		['boxed-body', 'none present', /exception: Error: body is not text: its type is object\n/],
		['boxed-document', 'present', /exception: Error: document is not text: its type is object\n/],
		['boxed-finding-id', 'malformed', /exception: Error: finding\.id is not text: its type is object\n/],
		['document-end-as-text', 'present', /exception: Error: documentEnd is not an integer: "[0-9]+"\n/],
	]
	for (const [fault, kinds, problem] of refused) {
		const { failures } = runFrontMatterCorpus(cases, splits(fault))
		assert.deepEqual(names(failures), cases.filter(c => kinds.split(' ').includes(c.expect.kind)).map(c => `${c.id} (split)`), fault)
		for (const failure of failures) assert.match(failure, problem)
	}
})

// The reference is a splitter too. The generator places the fence lines of each file itself, so it knows the kind of
// the split without one: a reference and a probe that agree on another kind differ from the file.
test('a file whose split is not of the kind of its shape is a difference, also where the reference and the probe agree', () => {
	const { differences } = compareSplits(splits('dots-close'), [3], 1000, splits('dots-close'))
	assert.ok(differences.length > 0)
	for (const difference of differences) assert.match(difference, /\n {2}the file is built as unclosed, which splits as malformed\n {2}reference \{"id":"[^"]+","split":\{"kind":"present"/)
})

// One test for each faulty probe, so a failure names the probe. A fault that the suite lets pass is one that no case
// can show: the companion says nothing of text that is not well-formed, and a case file holds none.
test('the faulty probes hold each fault that a test above names', () => {
	for (const fault of Object.keys(fenceFaults)) assert.ok(FAULTS.includes(fault), fault)
})
for (const fault of FAULTS) test(`the gate rejects a probe with the fault ${fault}: the differential run, and the suite where a case can show it`, () => {
	assert.ok(compareSplits(splits(fault), [GATE_SEEDS[0]], GATE_FILES).differences.length > 0)
	assert.equal(failed(splits(fault)).length > 0, fault !== 'ill-formed-raises')
})

// The gate reads the exit status of each command, so a failure and a difference end it with one that is not zero.
test('the commands of both runs exit with 1 on a failure or a difference, and with 0 without one', () => {
	const run = (script: string, options: string[], probe: string[]) => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [join(runner, 'src', script), ...options, '--probe', ...probe],
			{ encoding: 'utf8', timeout: 1_200_000 })
		return { status, stdout, stderr }
	}
	// The command prints what the run counts: the calls it asked, and those with bytes, which this probe does not read.
	const { calls } = runFrontMatterCorpus(cases, TYPESCRIPT_PROBE)
	const suite = run('front-matter.ts', [], TYPESCRIPT_PROBE.slice())
	assert.equal(suite.status, 0, suite.stderr)
	assert.ok(suite.stdout.endsWith(`: ${calls} calls, 0 failed, ${asBytes.length} not expressible\n`), suite.stdout)
	const failing = run('front-matter.ts', [], splits('dots-close'))
	assert.equal(failing.status, 1)
	assert.ok(failing.stdout.endsWith(`: ${calls} calls, 1 failed, ${asBytes.length} not expressible\n`), failing.stdout)
	assert.match(failing.stderr, /^closer-dots-stay-in-document \(split\): split /)
	const same = run('front-matter-differential.ts', ['--seeds', '3', '--files', '300'], TYPESCRIPT_PROBE.slice())
	assert.equal(same.status, 0, same.stderr)
	assert.match(same.stdout, /^300 files, 0 not expressible, malformed [0-9]+, none [0-9]+, present [0-9]+\n0 differences from the TypeScript reference\n$/)
	const differs = run('front-matter-differential.ts', ['--seeds', '3', '--files', '300'], splits('dots-close'))
	assert.equal(differs.status, 1)
	assert.match(differs.stdout, /\n[1-9][0-9]* differences from the TypeScript reference\n$/)
	assert.match(differs.stderr, /^3\/[0-9]+, file "/)
	// A probe that cannot split fails neither.
	assert.equal(run('front-matter.ts', [], faulty('cannot-split')).status, 0)
	assert.equal(run('front-matter-differential.ts', ['--seeds', '3', '--files', '300'], faulty('cannot-split')).status, 0)
})

test('a differential run takes distinct seeds of 32 bits and a positive safe count, and nothing it does not know', () => {
	const read = (...args: string[]) => differentialArguments(args, 'src/x.ts', '--files', 5000, false)
	assert.deepEqual(read('--probe', 'p', '--seeds', '1'), { seeds: [13, 37, 61, 97], count: 5000, probe: ['p', '--seeds', '1'] })
	assert.deepEqual(read('--seeds', '0,4294967295', '--files', '9007199254740991', '--probe', 'p'), { seeds: [0, 4294967295], count: 9007199254740991, probe: ['p'] })
	assert.deepEqual(read('--files', '1', '--probe', 'p').count, 1)
	const usage = { message: 'usage: bun src/x.ts [--seeds 13,37] [--files N] --probe <command> [arguments...]' }
	for (const seeds of ['', 'x', '1,,2', '1,', '-1', '013', '1.5', '1e3', ' 1', '4294967296'])
		assert.throws(() => read('--seeds', seeds, '--probe', 'p'), usage, seeds)
	for (const count of ['', '0', '-1', '1.5', '1e3', '01', '9007199254740992', '9'.repeat(310)])
		assert.throws(() => read('--files', count, '--probe', 'p'), usage, count)
	assert.throws(() => read('--seeds', '--probe', 'p'), usage)
	assert.throws(() => read('--documents', '5', '--probe', 'p'), usage)
	assert.throws(() => read('extra', '--probe', 'p'), usage)
	// A seed names its files in each request id, which is unique in a run.
	assert.throws(() => read('--seeds', '13,37,13', '--probe', 'p'), { message: '--seeds names a seed twice: 13,37,13' })
	assert.throws(() => read('--seeds', '5'), { message: '--probe needs a command' })
	assert.throws(() => read('--probe'), { message: '--probe needs a command' })
	const options = ['--explore', '--seeds', '3', '--probe', 'p']
	assert.throws(() => differentialArguments(options, 'src/x.ts', '--documents', 2, false), /usage/)
	assert.equal(differentialArguments(options, 'src/x.ts', '--files', 2, true).explore, true)
	// The reader's differential reads its command line with the same rules, under its own option.
	assert.deepEqual(differentialArguments(['--documents', '7', '--probe', 'p'], 'src/x.ts', '--documents', 2000, true), { seeds: [13, 37, 61, 97], count: 7, probe: ['p'] })
})

// What the files of the gate reach, each as a test of a file and its split. A fence line is three hyphens and padding.
const breaks = (text: string) => [...new Set(text.match(/\r\n|\r|\n/g))].sort().join('')
const lines = (text: string) => text.split(LINE_BREAK)
type Present = Extract<FrontMatterSplit, { kind: 'present' }>
type Row = (file: string, split: FrontMatterSplit) => boolean
const whenPresent = (row: (file: string, split: Present) => boolean): Row => (file, split) => split.kind === 'present' && row(file, split)
// A first line that opens nothing, without the byte order mark it may follow; a line that stays in the document; and
// a line of the body.
const first = (line: RegExp): Row => (file, split) => split.kind === 'none' && line.test(lines(file)[0].replace(/^\uFEFF/, ''))
const enclosed = (line: RegExp) => whenPresent((_, split) => lines(split.document).some(text => line.test(text)))
const inBody = (line: RegExp) => whenPresent((_, split) => lines(split.body).some(text => line.test(text)))
const opener = (file: string) => lines(file)[0]
const closer = (file: string, split: Present) => lines(file.slice(split.documentEnd))[0]

// A near-fence is a fence line with one condition changed. Each by the pattern of its line, after ^ and before $:
// another marker, another count of hyphens, hyphens that do not stand in a row, a character in the padding that is
// none, an indent, a prefix, and text after the hyphens.
const NEAR_FENCES: Record<string, string> = {
	'***': '\\*{3}[ \\t]*', '+++': '\\+{3}[ \\t]*', '...': '\\.{3}[ \\t]*', '___': '_{3}[ \\t]*', '===': '={3}[ \\t]*', '~~~': '~{3}[ \\t]*',
	'one hyphen': '-[ \\t]*', 'two hyphens': '--[ \\t]*', 'four hyphens': '----[ \\t]*', 'five hyphens': '-----[ \\t]*',
	'the first hyphen replaced': '[^-]+--[ \\t]*', 'the second hyphen replaced': '-[^-]+-[ \\t]*',
	'the third hyphen replaced by a character that is no padding': '--[^- \\t]+[ \\t]*',
	'a character after the first hyphen': '-[^-]+--[ \\t]*', 'a character after the second hyphen': '--[^-]+-[ \\t]*',
	'a character after the first and after the second hyphen': '-[^-]+-[^-]+-[ \\t]*',
	'three hyphens with only spaces and tabs between them': '(?!---)-[ \\t]*-[ \\t]*-[ \\t]*',
	...Object.fromEntries(Object.entries({
		'a form feed': '\\f', 'a vertical tab': '\\v', 'U+00A0': '\\u00a0', 'U+3000': '\\u3000', 'U+0085': '\\u0085', 'U+2028': '\\u2028',
		'U+2029': '\\u2029', 'U+0000': '\\0', 'a byte order mark': '\\uFEFF',
	}).map(([name, character]) => [`${name} in the padding`, `---[ \\t]*${character}[ \\t]*`])),
	'an indent of spaces': ' +---[ \\t]*', 'an indent of a tab': '\\t---[ \\t]*',
	'a byte order mark before the hyphens': '\\uFEFF+---[ \\t]*', 'a letter before the hyphens': 'a---[ \\t]*',
	'a block quote marker before the hyphens': '> ---[ \\t]*', 'U+2028 before the hyphens': '\\u2028---[ \\t]*',
	'U+0085 before the hyphens': '\\u0085---[ \\t]*', 'U+00A0 before the hyphens': '\\u00a0---[ \\t]*',
	'a tag attached to the hyphens': '---[ \\t]*(?:lima|yaml)', 'text after the padding': '---[ \\t]+(?: text| #|x)',
	'U+2028 and hyphens after the hyphens': '---[ \\t]*\\u2028---', 'U+2029 and hyphens after the hyphens': '---[ \\t]*\\u2029---',
	'U+0085 and hyphens after the hyphens': '---[ \\t]*\\u0085---', 'a lone surrogate after the hyphens': '---[ \\t]*[\\ud800\\udc00]',
}
// The characters of ordinary text beyond letters, digits and punctuation.
const CHARACTERS: Record<string, string> = {
	'a decomposed character': 'e\u0301', 'a precomposed character': '\u00e9', 'a combining mark at the start of a line': '\n\u0301',
	'a form feed': '\f', 'a vertical tab': '\v', 'U+0000': '\u0000', 'U+001C': '\u001c', 'U+007F': '\u007f', 'U+0085': '\u0085',
	'U+2028': '\u2028', 'U+2029': '\u2029', 'U+00A0': '\u00a0', 'U+3000': '\u3000', 'a byte order mark': '\uFEFF',
	'a supplementary character': '😀', 'a lone high surrogate': '\ud800a', 'a lone low surrogate': 'a\udc00',
}
const rows: Record<string, Row> = {
	'a byte order mark before the opener': whenPresent(file => file.startsWith('\uFEFF---')),
	'LF alone': whenPresent(file => breaks(file) === '\n'),
	'CRLF alone': whenPresent(file => breaks(file) === '\r\n'),
	'CR alone': whenPresent(file => breaks(file) === '\r'),
	'the three line breaks mixed': whenPresent(file => breaks(file) === '\n\r\r\n'),
	'an opener padded with spaces alone': whenPresent(file => /^\uFEFF?--- +$/.test(opener(file))),
	'an opener padded with tabs alone': whenPresent(file => /^\uFEFF?---\t+$/.test(opener(file))),
	'an opener with more than three characters of padding, mixed': whenPresent(file => /^\uFEFF?---(?=[ \t]{4,}$)\t* [ \t]*\t[ \t]*$/.test(opener(file))),
	'a closer padded with spaces alone': whenPresent((file, split) => /^--- +$/.test(closer(file, split))),
	'a closer padded with tabs alone': whenPresent((file, split) => /^---\t+$/.test(closer(file, split))),
	'a closer with more than three characters of padding, mixed': whenPresent((file, split) => /^---(?=[ \t]{4,}$)\t* [ \t]*\t[ \t]*$/.test(closer(file, split))),
	...Object.fromEntries(Object.entries(NEAR_FENCES).flatMap(([name, line]): [string, Row][] => [
		[`${name}, on the first line`, first(new RegExp(`^${line}$`))],
		[`${name}, in the document`, enclosed(new RegExp(`^${line}$`))],
		[`${name}, in the body`, inBody(new RegExp(`^${line}$`))],
	])),
	...Object.fromEntries(Object.entries(CHARACTERS).flatMap(([name, text]): [string, Row][] => [
		[`${name} in the document`, whenPresent((_, split) => split.document.includes(text))],
		[`${name} in the body`, whenPresent((_, split) => split.body.includes(text))],
	])),
	'a near-fence and no closer': (file, split) => split.kind === 'malformed' && lines(file).slice(1).some(line => /^\.\.\.[ \t]*$/.test(line)),
	'a blank line before a fence line': (file, split) => split.kind === 'none' && /^(?:\r\n|\r|\n)---[ \t]*(?:\r\n|\r|\n)/.test(file),
	'prose before a fence line': (file, split) => split.kind === 'none' && /^[abk1: ]+(?:\r\n|\r|\n)---[ \t]*(?:\r\n|\r|\n)/.test(file),
	'adjacent fences': whenPresent((_, split) => split.document === ''),
	'a fence line in the body': inBody(/^---[ \t]*$/),
	'a near-fence before the closer and a fence line after it': whenPresent((_, split) =>
		lines(split.document).some(line => /^ +---[ \t]*$/.test(line)) && lines(split.body).some(line => /^---[ \t]*$/.test(line))),
	'an opener without a closer': (file, split) => split.kind === 'malformed' && lines(file).length > 2,
	'an unclosed opener after a byte order mark': (_, split) => split.kind === 'malformed' && split.finding.column === 2,
}

const gateFiles = GATE_SEEDS.map(seed => [...markdownFiles(seed, GATE_FILES)])

test('the generated files are reproducible, each splits as its shape says, and the files of the gate reach every row, several in one file', () => {
	assert.deepEqual([...markdownFiles(GATE_SEEDS[0], GATE_FILES)], gateFiles[0])
	assert.notDeepEqual(gateFiles[1], gateFiles[0])
	const reached = gateFiles.flat().map(({ text, shape }) => {
		const split = splitFrontMatter(text)
		assert.equal(split.kind, SHAPES[shape], JSON.stringify(text))
		return Object.keys(rows).filter(row => rows[row](text, split))
	})
	for (const row of Object.keys(rows)) assert.ok(reached.some(names => names.includes(row)), row)
	// Rows meet in one file: here a byte order mark, the three line breaks and a supplementary character in the document.
	const mixed = ['a byte order mark before the opener', 'the three line breaks mixed', 'a supplementary character in the document']
	assert.ok(reached.some(names => mixed.every(row => names.includes(row))))
	for (const files of gateFiles) {
		// Each shape is a fourth of the files that have no context, and about one file in eight is not well-formed.
		for (const shape of Object.keys(SHAPES)) assert.ok(files.filter(file => file.shape === shape).length > GATE_FILES / 8, shape)
		const illFormed = files.filter(file => !file.text.isWellFormed()).length
		assert.ok(illFormed > GATE_FILES / 20 && illFormed < GATE_FILES / 5, String(illFormed))
	}
})

// What each context is, said here on its own: a file of the context holds it, whatever else it holds.
const fenceAfter = (header: string) => whenPresent((_, split) => {
	const document = lines(split.document)
	return document.some((line, n) => line === header && /^[ \t]+---[ \t]*$/.test(document[n + 1] ?? ''))
})
const contexts: Record<Context, Row> = {
	'an indented --- in a folded block scalar': fenceAfter('k: >'),
	'an indented --- in a literal block scalar': fenceAfter('k: |'),
	'a padded closer at the end of the input': whenPresent((file, split) => /^---[ \t]+$/.test(file.slice(split.documentEnd)) && split.bodyStart === file.length),
	'a closer at the end of the input': whenPresent((file, split) => file.slice(split.documentEnd) === '---' && split.bodyStart === file.length),
	'an opener alone': (file, split) => split.kind === 'malformed' && /^\uFEFF?---[ \t]*$/.test(file),
	'an opener and its line break': (file, split) => split.kind === 'malformed' && /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)$/.test(file),
	'an empty input': file => file === '',
}

test('every run holds each context in its place: file n of a seed is of context n modulo the period', () => {
	assert.deepEqual(Object.keys(contexts), [...CONTEXTS])
	assert.ok(CONTEXTS.length <= SLOT_PERIOD && GATE_FILES >= SLOT_PERIOD)
	for (const files of gateFiles) files.forEach(({ text, context }, n) => {
		assert.equal(context, CONTEXTS[n % SLOT_PERIOD], String(n))
		if (context) assert.ok(contexts[context](text, splitFrontMatter(text)), `${context}: ${JSON.stringify(text)}`)
	})
	// A line break after the closer ends no input, and a padded closer is none without padding.
	const closed = (text: string) => contexts['a padded closer at the end of the input'](text, splitFrontMatter(text))
	assert.deepEqual(['--- \n--- \t', '--- \n--- \t\n', '--- \n---', '--- \n--- \tx'].map(closed), [true, false, false, false])
})
