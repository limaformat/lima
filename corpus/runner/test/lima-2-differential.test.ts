import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { corpusDirectory, openCapture, type Difference, type Group } from '../src/lima-2/capture.ts'
import {
	compareBatches, compareProbes, differentialArguments, differentialDocuments, GATE_SEEDS, groupDifference, groupReports,
	mutations, reduceGroup, schedule, TYPESCRIPT_PROBE,
} from '../src/lima-2/differential.ts'
import { runModes } from '../src/lima-2/execute.ts'
import { wireRequest, type Response } from '../src/lima-2/protocol.ts'
import { compareReplies, reduceDocument } from '../src/lima-2/reduction.ts'
import { loadFile } from '../src/lima-2/suite.ts'
import * as typescript from '../src/lima-2/typescript.ts'

const altered = (mode: string) => [process.execPath, join(import.meta.dirname, 'altered-probe.ts'), mode]
const probe = altered('added-key')
const script = join(import.meta.dirname, '../src/lima-2/differential.ts')

test('capture every path, group by kind and keep that kind as the path changes during reduction', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const documents = ['#first\r\n# second\n# third\n', '#next comment\n', '#first repeated\n', '#third comment\n', '#fourth comment\n', 'x: 0\nx: 25.0\n']
		const batch = documents.flatMap((document, i) => schedule(1, i, { document, partials: { p: 'saved' } }))
		const tally = compareBatches(probe, [batch], directory)
		assert.equal(tally.requests, documents.length * 4)
		assert.equal(tally.differences, documents.length)
		const groups = [...tally.groups.values()]
		assert.deepEqual(groups.map(g => [g.signature.kind, g.count]), [['result/missing/bool', 5], ['result/missing/string', 1]])
		assert.deepEqual(groups[0].paths, [['result', 'first'], ['result', 'next'], ['result', 'third']])
		assert.equal(groups[0].shortest.request.text, documents[1])
		const capture = tally.capture!
		const records = readFileSync(join(capture.run, 'differences.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line))
		assert.equal(records.length, documents.length)
		records.forEach((record, i) => {
			const call = batch.find(call => call.origin.index === i && call.request.entry === 'parse' && !call.request.strict)!
			assert.deepEqual(record.request, wireRequest(call.request))
			assert.deepEqual(record.origin, { seed: 1, index: i })
			assert.deepEqual(record.path, ['result', ['first', 'next', 'first', 'third', 'fourth', 'space'][i]])
			assert.deepEqual(record.partials, { p: 'saved' })
			assert.ok(record.commit === null || /^[\da-f]{40,64}$/.test(record.commit))
			assert.equal(record.reference.id, call.request.id)
			assert.equal(record.actual.id, call.request.id)
		})
		for (const [i, group] of groups.entries()) {
			const reduced = reduceGroup(group)
			assert.equal(reduced.limited, false)
			assert.equal(reduced.document, i === 0 ? '#\n' : ' ')
			const id = `candidate-${i + 1}`
			capture.candidate(id, group, reduced.shortest, TYPESCRIPT_PROBE, reduced)
			const candidate = loadFile(capture.run, id + '.json')
			assert.equal(candidate.input, reduced.document)
			assert.deepEqual(runModes(candidate, typescript), [])
			const replies = JSON.parse(readFileSync(join(capture.run, id + '-replies.json'), 'utf8'))
			assert.deepEqual(replies.signature, group.signature)
			assert.deepEqual(replies.reference, reduced.shortest.reference)
			assert.deepEqual(replies.actual, reduced.shortest.actual)
			assert.deepEqual(replies.path, ['result', i === 0 ? 'flag' : 'space'])
			assert.equal(replies.request.text.value, candidate.input)
		}
		// If the reference itself raises, a draft may take the other reading only with its source named.
		const group = groups[1]
		const raised = { ...group.shortest, reference: { id: group.shortest.request.id, exception: 'raised' } }
		capture.candidate('raised', group, raised, TYPESCRIPT_PROBE, { attempts: 0, limited: true, failed: 0 })
		const alternate = loadFile(capture.run, 'raised.json')
		assert.match(alternate.notes!, /nonStrict uses the probe reading/)
		assert.ok('nonStrict' in alternate.expect)
		assert.deepEqual(alternate.expect.nonStrict.result, { x: { $type: 'float', value: '2.5e+1' }, space: 'seen' })
		assert.deepEqual(alternate.expect.nonStrict.warnings, [{ code: 'DUPLICATE_KEY', line: '2', key: 'x' }])
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('the candidate directory is always outside the corpus', () => {
	assert.throws(() => openCapture(join(corpusDirectory, 'new', 'directory')), /outside corpus\/lima-2/)
})

test('argument parsing refuses the corpus and a directory junction into it before invoking a probe', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const link = join(directory, 'corpus')
		symlinkSync(corpusDirectory, link, 'junction')
		const outputs = [corpusDirectory, join(link, 'new')]
		const upper = join(dirname(corpusDirectory), 'LIMA-2')
		if (existsSync(upper)) outputs.push(join(upper, 'new'))
		for (const output of outputs) {
			const args = ['--documents', '1', '--seeds', '3', '--output', output, '--probe', ...TYPESCRIPT_PROBE]
			assert.throws(() => differentialArguments(args, script, '--documents', 1, true), /outside corpus\/lima-2/)
			const run = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120_000 })
			assert.equal(run.status, 1)
			assert.match(run.stderr, /outside corpus\/lima-2/)
			assert.equal(run.stdout, '')
		}
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('--output creates the directory before any probe starts, and a clean run leaves it empty', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const requests = join(directory, 'requests')
		const run = (output: string) => spawnSync(process.execPath, [script, '--documents', '1', '--seeds', '3',
			'--output', output, '--probe', ...altered('record'), requests], { encoding: 'utf8', timeout: 120_000 })
		const blocked = run(join(script, 'records')) // A regular file cannot be a directory's parent.
		assert.equal(blocked.status, 1)
		assert.match(blocked.stderr, /ENOTDIR|EEXIST|ENOENT/)
		assert.equal(blocked.stdout, '')
		assert.equal(existsSync(requests), false)
		const output = join(directory, 'records')
		const clean = run(output)
		assert.equal(clean.status, 0, clean.stderr)
		assert.equal(existsSync(requests), true)
		assert.deepEqual(readdirSync(output), [])
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('a budget counts tested deletions and preserves every surviving byte, including BOM and CRLF', () => {
	const text = '\ufeff山\r\n'
	const attempts: string[] = []
	const reduced = reduceDocument(text, candidate => {
		attempts.push(candidate)
		return candidate === text
	}, 3)
	assert.deepEqual(reduced, { document: text, attempts: 3, limited: true })
	assert.equal(attempts.length, 3)
	const exact = (text: string) => reduceDocument('some text' + text, candidate => candidate.endsWith(text)).document
	for (const suffix of ['\ufeff', '山', '\r', '\r\n', '\n']) assert.equal(exact(suffix), suffix)
})

test('the exploratory seeds replay the generated documents and byte and line edits of portable corpus inputs', () => {
	const read = (...options: string[]) => differentialArguments([...options, '--probe', 'probe'], 'differential.ts', '--documents', 2, true)
	const fresh = read('--explore')
	assert.equal(new Set(fresh.seeds).size, 4)
	assert.notDeepEqual(fresh.seeds, GATE_SEEDS)
	assert.deepEqual(fresh, read('--explore', '--seeds', fresh.seeds.join(',')))
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const run = (file: string, seeds: string) => {
			const result = spawnSync(process.execPath, [script,
				'--explore', '--documents', '2', '--seeds', seeds, '--probe', ...altered('record'), join(directory, file)],
			{ encoding: 'utf8', timeout: 120_000 })
			assert.equal(result.status, 0, result.stderr)
			return result.stdout
		}
		const printed = /^--seeds ([0-9,]+)$/m.exec(run('first', '3'))![1]
		run('replay', printed)
		const captured = readFileSync(join(directory, 'first'), 'utf8')
		assert.equal(captured, readFileSync(join(directory, 'replay'), 'utf8'))
		const texts = captured.trimEnd().split('\n').map(line => JSON.parse(line).text.value)
		const corpus = [...mutations(3)]
		const ids = corpus.map(doc => doc.corpusCase!)
		assert.deepEqual(ids, [...ids].sort())
		assert.ok(ids.includes('references-limits-resolution-copy-budget')) // inputFile
		assert.equal(corpus.find(doc => doc.corpusCase === 'references-limits-partial-count-allowed')!.partials.p127, 'v')
		assert.ok(!ids.includes('core-lone-surrogate-key') && !ids.includes('partial-array-accessor'))
		assert.deepEqual(texts, [...differentialDocuments(3, 2), ...corpus].flatMap(doc => Array(4).fill(doc.document)))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
	const inputs = Array.from({ length: 60 }, (_, i) => ({ id: String(i), input: 'a: 山\r\nb: b\n', partials: {} }))
	const edits = [...mutations(1, inputs)]
	assert.notDeepEqual(edits, [...mutations(2, inputs)])
	assert.deepEqual(edits.map(doc => doc.corpusCase), inputs.map(c => c.id))
	assert.ok(edits.every(doc => doc.document !== inputs[0].input))
	assert.ok(edits.some(doc => Buffer.byteLength(doc.document) === Buffer.byteLength(inputs[0].input) + 1))
	assert.ok(edits.some(doc => doc.document === 'b: b\n'))
	const [unterminated] = mutations(0, [{ id: 'lines', input: 'a\nb', partials: {} }])
	assert.equal(unterminated.document, 'b')
})

test('byte edits preserve complete UTF-8 characters during mutation and reduction', () => {
	for (let seed = 0; seed < 100; seed++) {
		const [edited] = [...mutations(seed, [{ id: 'text', input: '山山山山', partials: {} }])]
		assert.ok(!edited.document.includes('\ufffd'))
	}
	const reduced = reduceDocument('山#\n', text => {
		assert.ok(!text.includes('\ufffd'))
		return text.includes('#')
	})
	assert.equal(reduced.document, '#')
	const batch = schedule(1, 0, { document: '山#\n', partials: {} }).filter(c => c.request.entry === 'parse' && !c.request.strict)
	const tally = compareBatches(altered('contains-hash'), [batch])
	assert.equal(tally.groups.size, 1)
	assert.equal(reduceGroup([...tally.groups.values()][0]).document, '#')
})

test('line sweeps keep CRLF and an unterminated last line exactly as supplied', () => {
	const tried: string[] = []
	const reduced = reduceDocument('first\r\nkeep\r\nthird\r\nlast', text => {
		tried.push(text)
		return text.includes('keep\r\n') && text.endsWith('last')
	})
	assert.deepEqual(tried.slice(0, 10), ['', 'third\r\nlast', 'first\r\nkeep\r\n', 'keep\r\nthird\r\nlast',
		'third\r\nlast', 'keep\r\nlast', 'keep\r\n', 'last', 'keep\r\n', ''])
	assert.equal(reduced.document, 'keep\r\nlast')
})

test('a kept byte deletion tests the next range at the same width, then sweeps again', () => {
	const tried: string[] = []
	const reduced = reduceDocument('abcdefgh', text => {
		tried.push(text)
		return text.includes('a') && text.includes('h')
	})
	assert.deepEqual(tried.slice(0, 10), ['', '', 'efgh', 'abcd', 'cdefgh', 'abefgh', 'abgh', 'ab', 'gh', 'ab'])
	assert.equal(reduced.document, 'ah')
	// The default budget allows 512 replays and stops before the next one.
	const stopped = reduceDocument('x'.repeat(1024), () => false)
	assert.equal(stopped.attempts, 512)
	assert.equal(stopped.limited, true)
})

test('a probe reading true as false gives one result/bool/bool group per entry and mode', () => {
	const tally = compareProbes(altered('true-to-false'), [...GATE_SEEDS], 40)
	const signatures = [...tally.groups.values()].map(g => g.signature)
	assert.ok(tally.differences > signatures.length)
	assert.ok(signatures.every(s => s.kind === 'result/bool/bool' && s.reference === 'result' && s.actual === 'result'))
	assert.equal(new Set(signatures.map(s => s.entry + '/' + s.strict)).size, signatures.length)
	assert.ok(signatures.length <= 4)
})

test('each signature field on its own separates two groups', () => {
	const error = (code: string, line = 1, column = 1): Response => ({ id: 'x', error: { code, line, column, message: '' }, warnings: [] })
	const request: Difference['request'] = { id: 'x', text: '', entry: 'parse', strict: true }
	const base = { probe, request, reference: error('X'), actual: error('Y') }
	const separate = (a: typeof base, b: typeof base, field: keyof Group['signature']) => {
		const groups = new Map<string, Group>()
		for (const { probe, request, reference, actual } of [a, b]) {
			const { signature, path } = compareReplies(probe, request, reference, actual)!
			groupDifference(groups, signature, { request, reference, actual, path, origin: { seed: 1, index: 0 }, partials: {} })
		}
		assert.equal(groups.size, 2, field)
		const [left, right] = [...groups.values()].map(g => g.signature)
		assert.deepEqual({ ...left, [field]: right[field] }, right)
	}
	separate(base, { ...base, probe: ['other'] }, 'probe')
	separate(base, { ...base, request: { ...request, entry: 'parseCore' } }, 'entry')
	separate(base, { ...base, request: { ...request, strict: false } }, 'strict')
	separate(base, { ...base, reference: error('Z') }, 'reference')
	separate(base, { ...base, actual: error('Z') }, 'actual')
	separate({ ...base, actual: error('X', 2) }, { ...base, actual: error('X', 1, 2) }, 'kind')
})

test('all eleven groups are reported and only the ten largest, ties by signature, get candidates', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const batch = [...'KJIHGFEDCBAK'].map((id, i) => {
			const [item] = schedule(1, i, { document: '##', partials: {} })
			return { ...item, request: { ...item.request, id: `${id} ${item.request.id}` } }
		})
		const tally = compareBatches(altered('error-by-id'), [batch], directory)
		const lines = [...groupReports(tally)]
		assert.equal(lines.length, 11)
		const expected = [...'KABCDEFGHI']
		const codes = lines.map(line => JSON.parse(line.slice(0, line.indexOf('} ') + 1)).actual)
		assert.deepEqual(codes, [...expected, 'J'].map(code => 'error/' + code))
		assert.ok(lines.slice(0, 10).every(line => line.endsWith('(single-byte minimal), document ""')))
		assert.match(lines[10], /1 difference, paths \[\["outcome"\]\], not reduced, document "##"/)
		const run = tally.capture!.run
		assert.equal(readdirSync(run).length, 21)
		assert.deepEqual(expected.map((_, i) => JSON.parse(readFileSync(join(run, `candidate-${i + 1}-replies.json`), 'utf8')).actual.error.code), expected)
		assert.equal(readdirSync(run).filter(name => /^candidate-\d+\.json$/.test(name)).length, 10)
		assert.equal(readFileSync(join(run, 'differences.jsonl'), 'utf8').trimEnd().split('\n').length, 12)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('a probe exit rejects a deletion and the command still reports every group and its capture', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const probe = altered('fails-on-short')
		assert.throws(() => compareBatches(probe, [schedule(1, 0, { document: 'short', partials: {} })]), /probe exited with 1/)
		const run = spawnSync(process.execPath, [script, '--documents', '1', '--seeds', '4', '--output', directory,
			'--probe', ...probe], { encoding: 'utf8', timeout: 300_000 })
		assert.equal(run.status, 1, run.stderr)
		const groups = run.stderr.trimEnd().split('\n')
		for (const line of groups) {
			assert.match(line, /[1-9]\d* replays? failed, first: probe exited with 1 \(probe\)/)
			const document = JSON.parse(/, document (.+)$/s.exec(line)![1])
			assert.ok(Buffer.byteLength(document) >= 6, line)
		}
		assert.match(run.stdout, /^12 differences from the TypeScript reference$/m)
		const capture = /^Capture: (.+)$/m.exec(run.stdout)![1]
		assert.equal(readdirSync(capture).filter(name => name.endsWith('-replies.json')).length, groups.length)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('a probe that answers only batches leaves the original and reports the first replay failure', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const probe = altered('batch-only')
		const batch = ['x: true', 'x: false'].map((document, i) => schedule(1, i, { document, partials: {} })[0])
		const tally = compareBatches(probe, [batch], directory)
		const [line] = [...groupReports(tally)]
		assert.match(line, /12 replay pairs, 12 replays failed, first: probe exited with 1 \(probe\), document "x: true"$/)
		assert.doesNotMatch(line, /single-byte minimal/)
		const capture = tally.capture!
		const replies = JSON.parse(readFileSync(join(capture.run, 'candidate-1-replies.json'), 'utf8'))
		assert.equal(replies.failed, 12)
		assert.deepEqual(replies.firstFailure, { side: 'probe', message: 'probe exited with 1' })

		// If neither probe answers the other mode, the draft still holds the observed mode and names both failures.
		const [group] = tally.groups.values()
		capture.candidate('open-mode', group, group.shortest, probe, replies)
		const draft = JSON.parse(readFileSync(join(capture.run, 'open-mode.json'), 'utf8'))
		assert.deepEqual(draft.expect, { strict: { result: { x: true } } })
		assert.match(draft.notes, /nonStrict TypeScript: probe exited with 1/)
		assert.match(draft.notes, /nonStrict probe: probe exited with 1/)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test('a replay timeout names the side and first message line, including when the pair limit stops reduction', () => {
	const document = 'x: true' + ' '.repeat(512)
	const [item] = schedule(1, 0, { document, partials: {} })
	const tally = compareBatches(altered('true-to-false'), [[item]])
	let attempts = 0
	const [line] = [...groupReports(tally, () => {
		attempts++
		throw new Error(attempts === 1 ? 'probe timed out after 60000 ms\nsecond line' : 'later failure')
	})]
	assert.equal(attempts, 512)
	assert.match(line, /512 replays failed, first: probe timed out after 60000 ms \(TypeScript\) \(limit reached\)/)
	assert.ok(line.endsWith(', document ' + JSON.stringify(document)))
	assert.doesNotMatch(line, /single-byte minimal|second line|later failure/)
})

test('each side gets 60 seconds for its single request in a replay pair', () => {
	const document = 'x: true'
	const [item] = schedule(1, 0, { document, partials: {} })
	const probe = altered('true-to-false')
	const [group] = compareBatches(probe, [[item]]).groups.values()
	const calls: { command: readonly string[]; requests: number; timeout?: number }[] = []
	const stopped = reduceGroup(group, 1, (command, requests, timeout) => {
		calls.push({ command, requests: requests.length, timeout })
		return [group.shortest.reference]
	})
	assert.deepEqual(calls, [TYPESCRIPT_PROBE, probe].map(command => ({ command, requests: 1, timeout: 60_000 })))
	assert.equal(stopped.attempts, 1)
	assert.equal(stopped.limited, true)
	assert.equal(stopped.document, document)
})

test('captured and reduced replies retain the sign of a floating-point zero', () => {
	const directory = mkdtempSync(join(tmpdir(), 'lima-'))
	try {
		const item = schedule(1, 0, { document: 'x: 0.0', partials: {} }).find(c => c.request.entry === 'parseCore')!
		const tally = compareBatches(altered('negative-zero'), [[item]], directory)
		assert.equal(tally.differences, 1)
		assert.equal([...groupReports(tally)].length, 1)
		const capture = tally.capture!.run
		// parseCore receives no options. The in-memory draft must pass the same schema check as the file.
		const candidate = loadFile(capture, 'candidate-1.json')
		assert.equal(candidate.api, 'parseCore')
		assert.equal(Object.hasOwn(candidate, 'options'), false)
		assert.deepEqual(runModes(candidate, typescript), [])
		for (const name of ['differences.jsonl', 'candidate-1-replies.json']) {
			const record = JSON.parse(readFileSync(join(capture, name), 'utf8'))
			assert.equal(record.signature.kind, 'result/float/float')
			assert.ok(Object.is(record.reference.result.value[0][1].value, 0))
			assert.ok(Object.is(record.actual.result.value[0][1].value, -0))
		}
		// Put the negative zero on the preferred side. The expectation decoder must see its exact spelling.
		const [group] = tally.groups.values()
		const { shortest } = group
		tally.capture!.candidate('negative', group, { ...shortest, reference: shortest.actual, actual: shortest.reference },
			TYPESCRIPT_PROBE, { attempts: 0, limited: false, failed: 0 })
		const negative = loadFile(capture, 'negative.json')
		assert.match(negative.notes!, /"-0\.0" is negative zero/)
		assert.match(negative.notes!, /strict uses the probe reading/)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})
