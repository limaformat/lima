import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { accessSync, chmodSync, constants, linkSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { splitFrontMatter } from '../../js/src/index.ts'
import { FixVerification, MAX_FIX_READS } from '../../js/tooling/yaml-fixes.ts'
import { fixFrontMatter } from '../src/check.ts'
import { MAXIMUM_FILE_BYTES, readText } from '../src/read.ts'
import { replaceFile } from '../src/write.ts'
import { findingsOf, inTree, lima, native, page, refusedLink } from './run.ts'

const source = '\uFEFF--- \r\n# note\r\nsummary: >-  \r\n  red  \r\n  kite\r\n\r\n  returns\r\n' +
	"date: 2020-03-01 02:00:00 -0700  # here\r\ntags: ['😀', key: value, a: 007]\r\n---\t\r\nbody: [k: v]"
const expected = source.replace('>-', '|-').replace('  kite\r\n\r\n', '  ^^kite\r\n')
	.replace('01 02:00:00 -0700', '01T02:00:00-07:00').replace('key: value', '{key: value}').replace('a: 007', '{a: 007}')

// A document with one byte of headroom. The first and third folds free enough bytes for the second fold to join
// three lines and remove a blank on the next pass. The fourth would still exceed the limit.
const fold = (key: string, joins: number, blank: string) =>
	[key + ': >-', '      one', ...Array(joins).fill('      aa'), blank, '      bb'].join('\n')
const nearLimit = page([fold('a', 1, '   '), fold('b', 3, ''), fold('c', 1, '    '), fold('d', 10, ''), '#'].join('\n').padEnd(65534, ' '))

function fixAndCheck(root: string, ...options: string[]) {
	const fix = lima(root, 'check', '--fix', ...options)
	const fresh = lima(root, 'check', ...options)
	assert.deepEqual([fix.status, fix.stdout], [fresh.status, fresh.stdout])
	return fix
}

// What --fix writes into each file of a tree, once Git has applied the preview of --diff to a second tree of the
// same files and both trees hold the same bytes.
function fixedAsPreviewed(files: Record<string, string>, ...options: string[]) {
	return inTree(files, root => inTree(files, target => {
		const diff = lima(root, 'check', '--diff', ...options)
		for (const [name, before] of Object.entries(files)) assert.equal(readFileSync(join(root, name), 'utf8'), before, name)
		if (diff.stdout !== '') {
			// Git reads the preview from a file: a piped input of spawnSync was seen never to end on macOS
			// (corpus/runner/src/lima-2/protocol.ts). Git for Windows defaults to core.autocrlf=true and would write the
			// patched lines with CRLF.
			const directory = mkdtempSync(join(tmpdir(), 'lima-preview-'))
			try {
				// Git runs in the target, so a relative TMPDIR must not reach it as a relative path.
				const file = resolve(directory, 'preview.patch')
				writeFileSync(file, diff.stdout)
				const patch = spawnSync('git', ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', file], {
					cwd: target, encoding: 'utf8', timeout: 120_000,
				})
				if (patch.error) throw patch.error
				assert.equal(patch.status, 0, patch.stderr)
			} finally {
				rmSync(directory, { recursive: true, force: true })
			}
		}
		const fix = fixAndCheck(root, '--format', 'json', ...options)
		for (const name of Object.keys(files)) assert.deepEqual(readFileSync(join(target, name)), readFileSync(join(root, name)), name)
		return { diff, fix, texts: Object.fromEntries(Object.keys(files).map(name => [name, readFileSync(join(root, name), 'utf8')])) }
	}))
}

test('--diff previews and --fix edits the header spans, with no writes on a second fix run', () => {
	inTree({ 'page.md': source, 'plain.md': '# Heading\n' }, root => {
		const file = join(root, 'page.md')
		const plain = join(root, 'plain.md')
		const stamp = new Date('2001-01-01T00:00:00Z')
		utimesSync(plain, stamp, stamp)
		const preview = lima(root, 'check', '--reader', 'lima', '--diff')
		assert.equal(preview.status, 1)
		assert.equal(preview.stderr, '')
		assert.match(preview.stdout, /\+summary: \|-  \r\n   red  \r\n-  kite\r\n/)
		assert.equal(readFileSync(file, 'utf8'), source)
		const first = fixAndCheck(root, '--reader', 'lima', '--format', 'json', '--fail-on-warnings')
		assert.equal(first.status, 1)
		assert.equal(first.stderr, '')
		// The spelling that stays a string keeps its finding inside the braces of its pair.
		assert.deepEqual(findingsOf(first).map(f => [f.ruleId, f.line]), [['UNSUPPORTED_YAML', 8]])
		assert.deepEqual(readFileSync(file), Buffer.from(expected))
		utimesSync(file, stamp, stamp)
		assert.equal(fixAndCheck(root, '--reader', 'lima').status, 0)
		for (const path of [file, plain]) assert.equal(statSync(path).mtimeMs, stamp.getTime())
	})
})

const folded = page('name: demo', 'description: >', '  red', '  kite')
const joined = page('name: demo', 'description: |', '  red', '  ^^kite')
const foldedHint = 'Keep the folded block or quote its folded text to preserve the value for YAML. lima check --fix writes a literal block when it preserves that value'
const compactOffsetHint = 'Keep the compact offset or quote the original text to preserve the YAML string. A colon offset can make YAML read a timestamp'

for (const [file, options, joins] of [
	['demo/page.md', [], false],
	['demo/page.md', ['--reader', 'yaml'], false],
	['demo/page.md', ['--reader', 'lima'], true],
	['demo/SKILL.md', ['--profile', 'none'], false],
	['demo/SKILL.md', ['--profile', 'none', '--reader', 'yaml'], false],
	['demo/SKILL.md', ['--profile', 'none', '--reader', 'lima'], false],
	['demo/SKILL.md', [], false],
	['demo/SKILL.md', ['--reader', 'lima'], false],
	['demo/SKILL.md', ['--profile', 'skills'], false],
	['demo/page.md', ['--profile', 'skills'], false],
] as const) {
	test(`folded block in ${file} with ${options.join(' ') || 'default options'}`, () => {
		const { diff, fix, texts } = fixedAsPreviewed({ [file]: folded }, '--fail-on-warnings', ...options)
		assert.deepEqual([diff.status, diff.stderr, fix.status, fix.stderr], [Number(joins), '', Number(!joins), ''])
		assert.equal(texts[file], joins ? joined : folded)
		if (joins) {
			assert.match(diff.stdout, /^\+  \^\^kite$/m)
			assert.deepEqual(findingsOf(fix), [])
			inTree(texts, root => {
				const yaml = lima(root, 'check', '--format', 'json', '--fail-on-warnings')
				assert.equal(yaml.status, 1)
				assert.deepEqual(findingsOf(yaml).map(({ ruleId }) => ruleId), ['lint/caret-join'])
			})
		} else {
			assert.equal(diff.stdout, '')
			assert.deepEqual(findingsOf(fix).map(({ ruleId, hint }) => [ruleId, hint]), [['UNSUPPORTED_YAML', foldedHint]])
		}
	})
}

test('one run previews and writes a Lima page beside a YAML skill', () => {
	for (const profile of [[], ['--profile', 'none']]) {
		const { diff, fix, texts } = fixedAsPreviewed({ 'page.md': folded, 'demo/SKILL.md': folded },
			'--reader', 'lima', ...profile, '--fail-on-warnings', 'page.md', 'demo')
		assert.deepEqual([diff.status, diff.stderr, fix.status, fix.stderr], [1, '', 1, ''])
		assert.deepEqual(texts, { 'page.md': joined, 'demo/SKILL.md': folded })
		assert.deepEqual(findingsOf(fix).map(({ ruleId }) => ruleId), ['UNSUPPORTED_YAML'])
	}
})

test('a folded block migrated to Lima keeps the library hint before fixing and reports each join to YAML after', () => {
	const before = page('summary: >', '  first', '  second', '  third', '  fourth')
	const after = page('summary: |', '  first', '  ^^second', '  ^^third', '  ^^fourth')
	inTree({ 'page.md': before }, root => {
		const report = lima(root, 'check', '--reader', 'lima', '--format', 'json', '--fail-on-warnings')
		assert.equal(report.status, 1)
		assert.deepEqual(findingsOf(report).map(({ hint }) => hint), [
			'Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line string',
		])
		assert.deepEqual(fixAndCheck(root, '--reader', 'lima', '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(join(root, 'page.md'), 'utf8'), after)
		const yaml = lima(root, 'check', '--format', 'json', '--fail-on-warnings')
		assert.equal(yaml.status, 1)
		assert.deepEqual(findingsOf(yaml).map(({ ruleId, line }) => [ruleId, line]), [
			['lint/caret-join', 4], ['lint/caret-join', 5], ['lint/caret-join', 6],
		])
	})
})

test('unsupported block scalar forms get advice for the selected reader', () => {
	const text = page('a: >+', '  x', 'b: >2', '   y', 'c: | # note', '  z', 'd: [|]')
	const messages = [
		'unsupported YAML spelling: ">+"',
		'unsupported YAML spelling: ">2"',
		'comment after block scalar header',
		'block scalar header in flow collection',
	]
	inTree({ 'page.md': text }, root => {
		for (const [reader, hint] of [
			['yaml', 'Quote the intended text, or use | or |- under a mapping key when a literal block preserves the same value'],
			['lima', 'Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line string'],
		]) {
			const run = lima(root, 'check', '--reader', reader, '--format', 'json', '--fail-on-warnings')
			assert.deepEqual([run.status, run.stderr], [1, ''])
			assert.deepEqual(findingsOf(run).filter(finding => finding.ruleId === 'UNSUPPORTED_YAML')
				.map(finding => [finding.message, finding.hint]), messages.map(message => [message, hint]))
		}
	})
})

test('--profile skills and --reader lima conflict for checking, previewing and fixing', () => {
	inTree({ 'page.md': folded }, root => {
		for (const mode of [[], ['--diff'], ['--fix']]) {
			assert.deepEqual(lima(root, 'check', ...mode, '--profile', 'skills', '--reader', 'lima'), {
				status: 2, stdout: '', stderr: 'lima: --profile skills cannot be used with --reader lima because skills are read as YAML\nSee lima --help\n',
			})
			assert.equal(readFileSync(join(root, 'page.md'), 'utf8'), folded)
		}
	})
})

test('the selected Skills profile reports its findings and excludes the file from migration', () => {
	const singleLine = page('name: demo', 'description: >', '  a skill')
	const files = { 'demo/sKiLl.Md': singleLine, 'demo/page.md': singleLine }
	inTree(files, root => {
		for (const options of [['demo/sKiLl.Md'], ['--profile', 'skills', 'demo']]) {
			const check = ['check', ...options, '--format', 'json', '--fail-on-warnings']
			const report = lima(root, ...check)
			assert.equal(report.status, 1)
			assert.deepEqual(lima(root, ...check, '--fix'), report)
			assert.deepEqual(lima(root, ...check, '--diff'), { status: 0, stdout: '', stderr: '' })
			for (const file of Object.keys(files)) assert.equal(readFileSync(join(root, file), 'utf8'), singleLine, file)
		}
	})
	const literal = singleLine.replace('>', '|')
	for (const [file, ...profile] of [['demo/page.md'], ['demo/sKiLl.Md', '--profile', 'none']]) {
		const { diff, fix, texts } = fixedAsPreviewed({ [file]: singleLine }, '--reader', 'yaml', '--fail-on-warnings', ...profile)
		assert.deepEqual([diff.status, diff.stderr, fix.status, fix.stderr], [1, '', 0, ''])
		assert.deepEqual(findingsOf(fix), [])
		assert.equal(texts[file], literal)
	}
})

test('YAML keeps compact date offsets as text and Lima admits both offset spellings', () => {
	const compact = '2026-01-01 10:00:00 +0800'
	const colon = '2026-01-01 10:00:00 +08:00'
	const negative = '2026-01-01 10:00:00 -0530'
	const source = page(`when: ${compact} # note`, `later: ${colon}`, `extra: {date: ${negative}, note: x}`,
		`k: [${compact}]`, `m: {d: ${negative}}`)
	const yamlText = source.replace(colon, '2026-01-01T10:00:00+08:00')
	const limaText = yamlText.replaceAll(compact, '2026-01-01T10:00:00+08:00').replaceAll(negative, '2026-01-01T10:00:00-05:30')
	const positiveSpelling = "Lima's spelling is 2026-01-01T10:00:00+08:00"
	const negativeSpelling = "Lima's spelling is 2026-01-01T10:00:00-05:30"
	inTree({ 'page.md': source }, root => {
		for (const reader of ['yaml', 'lima']) {
			const run = lima(root, 'check', '--reader', reader, '--format', 'json', '--fail-on-warnings')
			assert.equal(run.status, 1)
			assert.deepEqual(findingsOf(run).map(finding => finding.hint), reader === 'yaml'
				? [compactOffsetHint, positiveSpelling, compactOffsetHint, compactOffsetHint, compactOffsetHint]
				: [positiveSpelling, positiveSpelling, negativeSpelling, positiveSpelling, negativeSpelling])
		}
	})
	for (const [reader, expected] of [['yaml', yamlText], ['lima', limaText]]) {
		const { diff, fix, texts } = fixedAsPreviewed({ 'page.md': source }, '--reader', reader, '--fail-on-warnings')
		assert.deepEqual([diff.status, diff.stderr, fix.status, fix.stderr], [1, '', Number(reader === 'yaml'), ''])
		assert.equal(texts['page.md'], expected)
		assert.deepEqual(findingsOf(fix).map(({ ruleId, hint }) => [ruleId, hint]), reader === 'yaml'
			? Array.from({ length: 4 }, () => ['INVALID_DATE', compactOffsetHint]) : [])
	}
})

test('YAML replaces compact-offset date advice only when Lima gives a colon spelling', () => {
	const source = page('fraction: 2026-01-01 10:00:00.5 +0800', 'hour: 2026-01-01 25:00:00 +0800',
		'minutes: 2026-01-01 10:00 +0800')
	const sameHints = [
		'A component of the date, time or offset is out of range. Correct it, or quote the value',
		'Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value',
	]
	for (const [reader, hint] of [
		['yaml', compactOffsetHint],
		['lima', "Lima's spelling is 2026-01-01T10:00:00+08:00, in whole seconds: the fraction is dropped"],
	]) {
		const { diff, fix, texts } = fixedAsPreviewed({ 'page.md': source }, '--reader', reader, '--fail-on-warnings')
		assert.deepEqual(diff, { status: 0, stdout: '', stderr: '' })
		assert.deepEqual([fix.status, fix.stderr], [1, ''])
		assert.deepEqual(findingsOf(fix).map(finding => finding.hint), [hint, ...sameHints])
		assert.equal(texts['page.md'], source)
	}
})

test('the fixed file must fit the byte limit even when the original fits', () => {
	const header = page('x: ["😀", k: v]')
	inTree({ 'page.md': header }, root => {
		const file = join(root, 'page.md')
		truncateSync(file, MAXIMUM_FILE_BYTES)
		for (const mode of ['--fix', '--diff']) {
			assert.deepEqual(lima(root, 'check', mode), {
				status: 2, stdout: '', stderr: 'lima: page.md: the fixed file would exceed 128 MiB\n',
			})
			assert.equal(statSync(file).size, MAXIMUM_FILE_BYTES)
		}
	})
})

test('a selected skill also protects its contents when a hard link has an ordinary Markdown name', () => {
	// This fold can be fixed for YAML, so the hard-link protection still has work to do.
	const text = page('name: demo', 'description: >', '  a skill')
	inTree({ 'demo/SKILL.md': text }, root => {
		const skill = join(root, 'demo/SKILL.md')
		linkSync(skill, join(root, 'alias.md'))
		const check = ['check', '--fail-on-warnings']
		const report = lima(root, ...check)
		assert.deepEqual(lima(root, ...check, '--diff'), { status: 0, stdout: '', stderr: '' })
		assert.deepEqual(lima(root, ...check, '--fix'), report)
		assert.equal(readFileSync(skill, 'utf8'), text)
	})
})

test('a hard link to a selected skill uses the YAML reader even with the profile disabled', () => {
	inTree({ 'demo/SKILL.md': folded }, root => {
		const skill = join(root, 'demo/SKILL.md')
		const alias = join(root, 'page.md')
		linkSync(skill, alias)
		const options = ['--profile', 'none', '--format', 'json', '--fail-on-warnings']
		const yaml = lima(root, 'check', ...options, '--reader', 'yaml')
		assert.deepEqual([yaml.status, yaml.stderr], [1, ''])
		assert.deepEqual(findingsOf(yaml).map(({ file, ruleId }) => [file, ruleId]), [
			[native('demo/SKILL.md'), 'UNSUPPORTED_YAML'], ['page.md', 'UNSUPPORTED_YAML'],
		])
		const limaReader = [...options, '--reader', 'lima']
		assert.deepEqual(lima(root, 'check', ...limaReader), yaml)
		assert.deepEqual(lima(root, 'check', '--diff', ...limaReader), { status: 0, stdout: '', stderr: '' })
		assert.deepEqual(fixAndCheck(root, ...limaReader), yaml)
		for (const path of [skill, alias]) assert.equal(readFileSync(path, 'utf8'), folded)
	})
})

test('--profile none allows a YAML-preserving edit through a skill and its hard link', () => {
	const before = page('name: zdemo', 'description: >', '  a skill')
	const after = page('name: zdemo', 'description: |', '  a skill')
	inTree({ 'zdemo/SKILL.md': before }, root => {
		const skill = join(root, 'zdemo/SKILL.md')
		const alias = join(root, 'a.md')
		linkSync(skill, alias)
		const options = ['--profile', 'none', '--reader', 'lima', '--fail-on-warnings']
		const diff = lima(root, 'check', '--diff', ...options)
		assert.deepEqual([diff.status, diff.stderr], [1, ''])
		assert.deepEqual(diff.stdout.match(/^--- a\/.*$/gm), ['--- a/a.md', '--- a/zdemo/SKILL.md'])
		for (const path of [skill, alias]) assert.equal(readFileSync(path, 'utf8'), before)
		// The alias sorts first. If it cannot write, it reports a warning before the skill fixes the shared file.
		assert.deepEqual(fixAndCheck(root, ...options), { status: 0, stdout: '', stderr: '' })
		for (const path of [skill, alias]) assert.equal(readFileSync(path, 'utf8'), after)
	})
})

test('--fix writes through hard links in a read-only directory as an ordinary file write does', () => {
	const shorter = page('k: >', '  a', '', '', '  b')
	const literal = shorter.replace('>', '|').replace('\n\n\n', '\n\n')
	inTree({ 'docs/page.md': shorter, 'control': shorter }, root => {
		const file = join(root, 'docs/page.md'), other = join(root, 'linked'), control = join(root, 'control')
		linkSync(file, other)
		// POSIX decides which mode bits an ordinary write keeps, including setgid.
		if (process.platform !== 'win32') {
			for (const path of [file, control]) chmodSync(path, 0o2640)
			chmodSync(join(root, 'docs'), 0o555)
		}
		try {
			const original = statSync(file)
			writeFileSync(control, literal)
			assert.equal(fixAndCheck(root, 'docs/page.md').status, 0)
			assert.equal(readFileSync(other, 'utf8'), literal)
			const written = statSync(file)
			assert.deepEqual([written.ino, written.uid, written.gid, written.mode],
				[original.ino, original.uid, original.gid, statSync(control).mode])
		} finally {
			if (process.platform !== 'win32') chmodSync(join(root, 'docs'), 0o755)
		}
	})
})

test('--diff prints a patch, preserves CRLF and missing final newline, and uses change status regardless of findings', () => {
	const header = '---\r\nx: [a: b]\r\n---'
	inTree({ 'one.md': header, 'two.md': page('v: 007'), 'bad.md': new Uint8Array([0x80]) }, root => {
		const diff = '--- a/one.md\n+++ b/one.md\n@@ -1,3 +1,3 @@\n ---\r\n-x: [a: b]\r\n+x: [{a: b}]\r\n ---\n\\ No newline at end of file\n'
		assert.deepEqual(lima(root, 'check', '--diff', '--exclude', 'bad.md'), { status: 1, stdout: diff, stderr: '' })
		assert.deepEqual(lima(root, 'check', '--diff', '--format', 'json', '--fail-on-warnings', 'one.md'),
			{ status: 1, stdout: diff, stderr: '' })
		assert.equal(readFileSync(join(root, 'one.md'), 'utf8'), header)
		assert.deepEqual(lima(root, 'check', '--diff', '--fail-on-warnings', 'two.md'), { status: 0, stdout: '', stderr: '' })
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 2, stdout: diff, stderr: 'lima: bad.md: is not valid UTF-8\n' })
		assert.equal(fixAndCheck(root, 'one.md').status, 0)
		assert.equal(readFileSync(join(root, 'one.md'), 'utf8'), header.replace('a: b', '{a: b}'))
		assert.equal(lima(root, 'check', '--diff', 'one.md').status, 0)
	})
})

test('--diff and --fix together are a usage error before writing', () => {
	inTree({ 'a.md': source }, root => {
		const run = lima(root, 'check', '--fix', '--diff')
		assert.equal(run.status, 2)
		assert.match(run.stderr, /--diff and --fix/)
		assert.equal(run.stdout, '')
		assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), source)
	})
})

test('hunks keep duplicate text at its edited occurrence and delimit a spaced path with a tab', () => {
	const text = page('a: >', '  one', '  two', 'b: |', '  two')
	inTree({ 'with space.md': text }, root => {
		const diff = lima(root, 'check', '--reader', 'lima', '--diff')
		assert.equal(diff.stdout, '--- a/with space.md\t\n+++ b/with space.md\t\n@@ -1,7 +1,7 @@\n' +
			' ---\n-a: >\n+a: |\n   one\n-  two\n+  ^^two\n b: |\n   two\n ---\n')
	})
})

test('a diff outside the working directory names the relative path directly', () => {
	inTree({ 'inside/empty.md': '', 'page.md': source }, root => {
		const run = lima(join(root, 'inside'), 'check', '--diff', '../page.md')
		assert.equal(run.status, 1)
		assert.ok(run.stdout.startsWith('--- ../page.md\n+++ ../page.md\n'))
	})
})

test('--fix writes the braces of a pair with the fix of its value', () => {
	const text = page('x: [day: 2024-01-01 09:00:00 Z]')
	inTree({ 'a.md': text }, root => {
		assert.deepEqual(fixAndCheck(root, '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), page('x: [{day: 2024-01-01T09:00:00Z}]'))
	})
})

test('later fix passes use what remains of the same verification budget', () => {
	const split = splitFrontMatter(nearLimit)
	assert.ok(split.kind === 'present')
	const whole = new FixVerification()
	assert.deepEqual(fixFrontMatter(split, whole, 'lima')?.passes.map(edits => edits.length), [6, 5])
	// The first pass reads the document, then the four folds, their halves and each of them: eight reads. The second
	// starts from the reading of the first and tries the two folds that are left, together and one by one. The third
	// tries the fourth fold in the text that the second left.
	assert.equal(MAX_FIX_READS - whole.remaining, 8 + 3 + 1)
	assert.equal(whole.unchecked, 0)
	// With the reads of the first pass alone, the second fold is left as it is: it was refused before the third made
	// room, so nothing has checked it in the text that is written. The fourth was refused in that text.
	const spent = new FixVerification()
	spent.remaining = 8
	assert.deepEqual(fixFrontMatter(split, spent, 'lima')?.passes.map(edits => edits.length), [6])
	assert.equal(spent.remaining, 0)
	assert.equal(spent.unchecked, 1)
})

test('a spent verification budget reports only admitted forms unchecked in the final document', () => {
	const dates = Array.from({ length: 8 }, (_, i) => `d${i}: 2024-01-01 10:00:00Z\ns${i}: on \${d${i}}`)
	const pair = 'item: [p: q]'
	for (const reader of ['yaml', 'lima']) {
		// Only Lima can try these forms. In YAML mode the count, and the reads to get there, are the same without them.
		const withheld = reader === 'yaml' ? ['compact: 2026-01-01 10:00:00 +0800', 'summary: >', '  a', '  b'] : []
		const plural = page(...dates, pair, ...withheld) // Seven dates are individually refused before reads run out.
		const singular = page(dates[0], pair, ...dates.slice(1, 7), ...withheld) // The pair changes after the first date is refused.
		for (const [source, fixed, count, findings] of [
			[plural, plural, '2 forms', 9],
			[singular, singular.replace('p: q', '{p: q}'), '1 form', 7],
		] as const) {
			const { diff, fix, texts } = fixedAsPreviewed({ 'page.md': source }, '--reader', reader)
			const notice = `lima: page.md: verification budget spent, ${count} not checked\n`
			assert.deepEqual([diff.status, diff.stderr, fix.status, fix.stderr], [Number(source !== fixed), notice, 0, notice])
			assert.equal(diff.stdout === '', source === fixed)
			assert.equal(findingsOf(fix).length, findings + (withheld.length ? 2 : 0))
			assert.equal(texts['page.md'], fixed)
		}
	}
})

test('each document receives its own budget for previewing and writing', () => {
	const names = Array.from({ length: MAX_FIX_READS }, (_, i) => `${i}.md`)
	const files = Object.fromEntries(names.map(name => [name, page('last: [p: q]')]))
	inTree(files, root => {
		const diff = lima(root, 'check', '--diff')
		assert.equal(diff.status, 1)
		assert.equal(diff.stderr, '')
		assert.equal(diff.stdout.match(/^@@ /gm)?.length, names.length)
		assert.deepEqual(fixAndCheck(root, '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		for (const name of names) assert.equal(readFileSync(join(root, name), 'utf8'), page('last: [{p: q}]'))
	})
})

test('--fix reports an unwritable file, continues with other files and exits incomplete', t => {
	inTree({ 'a.md': source, 'b.md': source }, root => {
		const path = join(root, 'a.md')
		chmodSync(path, 0o444)
		try {
			let writable = true
			try { accessSync(path, constants.W_OK) } catch { writable = false }
			if (writable) return t.skip('this system lets the test write a read-only file')
			const run = lima(root, 'check', '--reader', 'lima', '--fix', '--fail-on-warnings')
			assert.equal(run.status, 2)
			assert.match(run.stderr, /^lima: a\.md: [^\n]+\n$/)
			assert.doesNotMatch(run.stderr, /partly written/)
			assert.deepEqual(readdirSync(root).sort(), ['a.md', 'b.md'])
			assert.deepEqual(readFileSync(path), Buffer.from(source))
			assert.deepEqual(readFileSync(join(root, 'b.md')), Buffer.from(expected))
		} finally { chmodSync(path, 0o600) }
	})
})

test('Git applies a multi-file, multi-hunk preview to the exact bytes that --fix writes', () => {
	const spaced = '---\nk: [a: x]\n' + '# unchanged\n'.repeat(12) + 'd: >\n  aa\n  bb\n---\nend'
	// The document near the limit takes two passes, whose edits the preview shows as one.
	const files = { 'shifted.md': nearLimit, 'with space.md': spaced, 'nested/b.md': source,
		'old.md': spaced.replaceAll('\n', '\r'),
		// A fold that loses a line above a pair with a date, whose braces and whose spelling are one hunk.
		'pair.md': page('k: >', '  one', '', '  two', 'x: [day: 2024-01-01 09:00:00 Z]'),
		// A quoted value that loses a line, a multiline literal beside such a pair, and a fold that loses a line.
		'quoted.md': page("a: 'one", "  two'", ...Array<string>(8).fill('# unchanged'), 'b: "one', '', '  two\\nthree', '  four"',
			'x: [day: 2024-01-01 09:00:00 Z]', ...Array<string>(8).fill('# unchanged'), 'c: >', '  one', '', '  two') }
	for (const [reader, hunks] of [['lima', 9], ['yaml', 7]] as const) {
		const { diff, fix } = fixedAsPreviewed(files, '--reader', reader)
		assert.equal(diff.status, 1)
		assert.equal(diff.stdout.match(/^@@ /gm)?.length, hunks)
		assert.equal(fix.status, 0)
	}
})

test('a write compares the open file with the original text, whatever its identity or modification time', async () => {
	await inTree({ 'page.md': 'old', 'new.md': 'old' }, async root => {
		const file = join(root, 'page.md')
		const original = readFileSync(file, 'utf8')
		writeFileSync(file, 'new')
		// The path still names the expected text, but the handle we would write contains the newer text.
		await assert.rejects(replaceFile(join(root, 'new.md'), expected, original, () => open(file, 'r+')),
			{ message: 'file changed while fixing it' })
		assert.equal(readFileSync(file, 'utf8'), 'new')
		renameSync(join(root, 'new.md'), file)
		await replaceFile(file, expected, original)
		assert.equal(readFileSync(file, 'utf8'), expected)
	})
})

test('a decoding error leaves the borrowed handle open and usable by its owner', async () => {
	await inTree({ 'page.md': Uint8Array.of(0x80) }, async root => {
		const file = await open(join(root, 'page.md'), 'r+')
		try {
			await assert.rejects(readText(file), { message: 'is not valid UTF-8' })
			await file.writeFile('updated')
			assert.equal(await readText(file), 'updated')
		} finally {
			await file.close()
		}
	})
})

test('only a failure after writing bytes advises restoring the file', async () => {
	for (const [failure, contents] of [['first write', 'original'], ['second write', 'nriginal'], ['truncate', 'newginal']]) {
		await inTree({ 'page.md': 'original' }, async root => {
			const path = join(root, 'page.md')
			await assert.rejects(replaceFile(path, 'new', 'original', async () => {
				const file = await open(path, 'r+')
				const write = file.write.bind(file)
				return Object.assign(file, {
					write(bytes: Buffer, offset: number, length: number) {
						if (failure === 'first write' || failure === 'second write' && offset > 0) throw new Error(failure)
						return write(bytes, offset, Math.min(1, length))
					},
					truncate() { throw new Error(failure) },
				})
			}), { message: failure + (failure === 'first write' ? '' :
				'. The file may now be partly written and should be restored from version control') })
			assert.equal(readFileSync(path, 'utf8'), contents)
		})
	}
})

test('a zero-byte write stops with its reason before retrying or truncating the file', async () => {
	await inTree({ 'page.md': 'original' }, async root => {
		const path = join(root, 'page.md')
		await assert.rejects(replaceFile(path, 'new', 'original', async () => {
			const file = await open(path, 'r+')
			let attempts = 0
			return Object.assign(file, {
				async write(buffer: Buffer) {
					assert.equal(++attempts, 1, 'retried a zero-byte write')
					return { buffer, bytesWritten: 0 }
				},
			})
		}), { message: 'file write made no progress' })
		assert.equal(readFileSync(path, 'utf8'), 'original')
	})
})

test('migration protects the real skill name and every reached name before choosing the reporting path',
	{ skip: refusedLink('file') }, () => {
	inTree({ 'demo/sKiLl.Md': source, 'regular.md': source, 'z/other.md': '' }, root => {
		symlinkSync(join(root, 'demo/sKiLl.Md'), join(root, 'alias.md'), 'file')
		symlinkSync(join(root, 'regular.md'), join(root, 'z/SKILL.md'), 'file')
		for (const paths of [['alias.md'], ['regular.md', 'z/SKILL.md'], ['z/SKILL.md', 'regular.md']]) {
			assert.deepEqual(lima(root, 'check', '--diff', ...paths), { status: 0, stdout: '', stderr: '' })
			assert.deepEqual(lima(root, 'check', '--fix', ...paths), lima(root, 'check', ...paths))
			assert.equal(readFileSync(join(root, paths[0]), 'utf8'), source)
		}
	})
})

test('References blockers name the physical file line for folded, pair, scalar and date fixes', () => {
	const date = 'd: 2024-01-01 10:00:00 +0100'
	inTree({
		'bad.md': page(date, 'm: {x: 1}', 's: on ${m}'),
		// A reference to a value that holds the missing partial stays text, so the boolean keeps its spelling.
		'flag.md': page('v: [True, $(unknown)]', 'n: Null', 's: got ${v}'),
		'folded.md': page('k: >', '  a', '  b', 'm: {x: 1}', 's: on ${m}'),
		'missing.md': page(date, 'k: >', '  one', '  ', '  two', 's: $(unknown)', 'k2: [a: b]'),
		'pair.md': page('k: [a: b]', 'm: {x: 1}', 's: on ${m}'),
		'partial.md': page('s: $(unknown)', 'k: [a: b]'),
	}, root => {
		const invalid = 'blocked by References INVALID_INTERPOLATION: cannot interpolate this collection: "${m}"'
		for (const mode of ['--diff', '--fix']) {
			const run = mode === '--diff' ? lima(root, 'check', '--reader', 'lima', mode) : fixAndCheck(root, '--reader', 'lima')
			assert.equal(run.status, mode === '--diff' ? 1 : 0)
			const line = mode === '--diff' ? 7 : 6 // The literal edit removes the blank line above the token.
			assert.deepEqual(run.stderr.trimEnd().split('\n'), [
				'lima: bad.md:4: date fix ' + invalid,
				'lima: flag.md:2: fixes blocked by References UNRESOLVED_REFERENCE: unresolved reference: "$(unknown)"',
				'lima: folded.md:6: fixes ' + invalid,
				`lima: missing.md:${line}: date fix blocked by References UNRESOLVED_REFERENCE: unresolved reference: "$(unknown)"`,
				'lima: pair.md:4: fixes ' + invalid,
			])
		}
		assert.equal(readFileSync(join(root, 'missing.md'), 'utf8'), page(date, 'k: |', '  one', '  two', 's: $(unknown)', 'k2: [{a: b}]'))
		assert.equal(readFileSync(join(root, 'flag.md'), 'utf8'), page('v: [True, $(unknown)]', 'n: null', 's: got ${v}'))
		assert.equal(lima(root, 'check').stderr, '')
	})
})

test('quoted values become folded sentences or literal paragraphs, in the preview as in the file', () => {
	const text = "---\r\nintro: 'A sentence that its author\r\n  wrapped by hand.' # note\r\nsteps:\r\n  - \"one \\\r\n    two\"\r\n" +
		'about: "First line\r\n  second line.\r\n\r\n  Second paragraph."\r\n---\r\nBody\r\n'
	const fixed = "---\r\nintro: 'A sentence that its author wrapped by hand.' # note\r\nsteps:\r\n  - \"one two\"\r\n" +
		'about: |-\r\n  First line second line.\r\n  Second paragraph.\r\n---\r\nBody\r\n'
	inTree({ 'page.md': text }, root => {
		const file = join(root, 'page.md')
		assert.deepEqual(findingsOf(lima(root, 'check', '--format', 'json')).map(f => [f.ruleId, f.line, f.column]),
			[['INVALID_QUOTE', 2, 8], ['INVALID_QUOTE', 5, 5], ['INVALID_QUOTE', 7, 8]])
		const preview = lima(root, 'check', '--diff')
		assert.deepEqual([preview.status, preview.stderr], [1, ''])
		assert.equal(preview.stdout, '--- a/page.md\n+++ b/page.md\n@@ -1,11 +1,8 @@\n ---\r\n' +
			"-intro: 'A sentence that its author\r\n-  wrapped by hand.' # note\r\n+intro: 'A sentence that its author wrapped by hand.' # note\r\n" +
			' steps:\r\n-  - "one \\\r\n-    two"\r\n-about: "First line\r\n-  second line.\r\n-\r\n-  Second paragraph."\r\n' +
			'+  - "one two"\r\n+about: |-\r\n+  First line second line.\r\n+  Second paragraph.\r\n ---\r\n')
		assert.equal(readFileSync(file, 'utf8'), text)
		assert.deepEqual(fixAndCheck(root, '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(file, 'utf8'), fixed)
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 0, stdout: '', stderr: '' })
	})
})

test('--fix keeps a quoted fallback ahead of the next literal block', () => {
	const text = page('intro: "First paragraph.', '', '  Second paragraph."', '  # a note', 'summary: "One.', '', '  Two."')
	inTree({ 'page.md': text }, root => {
		assert.deepEqual(fixAndCheck(root, '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(join(root, 'page.md'), 'utf8'),
			page('intro: "First paragraph.\\nSecond paragraph."', '  # a note', 'summary: |-', '  One.', '  Two.'))
	})
})

test('--fix removes the multiline quote finding and preserves a refused escape with or without a dollar', () => {
	const text = page('a: "a \\q b', '', '  c"', 'b: "a \\q $ b', '', '  c"')
	inTree({ 'page.md': text }, root => {
		const run = fixAndCheck(root, '--format', 'json', '--fail-on-warnings')
		assert.equal(run.status, 1)
		assert.equal(run.stderr, '')
		assert.deepEqual(findingsOf(run).map(f => [f.ruleId, f.line]), [
			['INVALID_ESCAPE', 2], ['INVALID_ESCAPE', 3], ['yaml/syntax', 2], ['yaml/syntax', 3],
		])
		assert.equal(readFileSync(join(root, 'page.md'), 'utf8'), page('a: "a \\q b\\nc"', 'b: "a \\q $ b\\nc"'))
	})
})

test('multiline quote fixes preserve escape spellings, comments and references', () => {
	const fixes = {
		'unicode.md': [['k: "caf\\u00e9\\', '  teria', '', '  menu" # note', 'copy: ${k}'],
			['k: "caf\\u00e9teria\\nmenu" # note', 'copy: ${k}']],
		'single.md': [["k: 'it''s", '', "  here' # note"], ['k: "it\'s\\nhere" # note']],
		'comment.md': [['intro: "First paragraph.', '', '  Second paragraph."', '  # a note', 'title: Page'],
			['intro: "First paragraph.\\nSecond paragraph."', '  # a note', 'title: Page']],
		'price.md': [['price: "Costs $\\x7Bamount}.', '', '  Second paragraph."', 'title: Page'],
			['price: "Costs $\\x7Bamount}.\\nSecond paragraph."', 'title: Page']],
		'copy.md': [['x: 7', 'k: "${x}', '', '  b"'], ['x: 7', 'k: |-', '  ${x}', '  b']],
		'escaped.md': [['x: 7', 'k: "\\u0024{x}', '', '  b"'], ['x: 7', 'k: "\\u0024{x}\\nb"']],
		'dollars.md': [['k: "a $$', '', '  b"'], ['k: |-', '  a $$', '  b']],
		'missing.md': [['k: "a ${missing}', '', '  b"'], ['k: |-', '  a ${missing}', '  b']],
		'partial.md': [['other: $(absent)', 'k: "a $(p)', '', '  b"'], ['other: $(absent)', 'k: |-', '  a $(p)', '  b']],
	}
	inTree(Object.fromEntries(Object.entries(fixes).map(([name, [before]]) => [name, page(...before)])), root => {
		assert.deepEqual(fixAndCheck(root, '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		for (const [name, [, after]] of Object.entries(fixes)) assert.equal(readFileSync(join(root, name), 'utf8'), page(...after), name)
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 0, stdout: '', stderr: '' })
	})
})

test('a References blocker keeps its line where a fix above it joins lines', () => {
	const date = 'd: 2024-01-01 10:00:00 +0100'
	const compact = '2024-01-01T10:00:00+0100'
	const long = 's: ' + 'a'.repeat(16384 - compact.length) + '${d}'
	inTree({
		// The fix of the quoted value takes two lines away above the token.
		'joined.md': page(date, 'k: "a', '  b', '  c"', 's: $(unknown)'),
		// The date fix is read back, and refused, in a document that holds the joined value.
		'limit.md': page('k: "a', '  b"', 'd: ' + compact, long),
	}, root => {
		for (const [mode, joined, limit] of [['--diff', 6, 5], ['--fix', 4, 4]] as const) {
			const run = mode === '--diff' ? lima(root, 'check', '--reader', 'lima', mode) : fixAndCheck(root, '--reader', 'lima')
			const notices = run.stderr.trimEnd().split('\n')
			assert.equal(notices.length, 2)
			assert.equal(notices[0],
				`lima: joined.md:${joined}: date fix blocked by References UNRESOLVED_REFERENCE: unresolved reference: "$(unknown)"`)
			assert.ok(notices[1].startsWith(`lima: limit.md:${limit}: date fix blocked by References RESOURCE_LIMIT: `), notices[1])
		}
		assert.equal(readFileSync(join(root, 'joined.md'), 'utf8'), page(date, 'k: "a b c"', 's: $(unknown)'))
		assert.equal(readFileSync(join(root, 'limit.md'), 'utf8'), page('k: "a b"', 'd: ' + compact, long))
	})
})

test('a References error on the proposed date spelling also explains its refusal', () => {
	const date = '2024-01-01T10:00:00+0100'
	const text = page('d: ' + date, 's: ' + 'a'.repeat(16384 - date.length) + '${d}')
	inTree({ 'limit.md': text }, root => {
		for (const mode of ['--diff', '--fix']) {
			const run = lima(root, 'check', '--reader', 'lima', mode)
			assert.equal(run.status, 0)
			assert.match(run.stderr, /^lima: limit\.md:3: date fix blocked by References RESOURCE_LIMIT: [^\n]+\n$/)
			assert.equal(readFileSync(join(root, 'limit.md'), 'utf8'), text)
		}
	})
})

// §6 step 6 and §3 step 4. A scalar of YAML takes Lima's spelling of its value, and a plain key of a mapping its
// quotes. The first key of a sequence item keeps its finding: the author chooses between a mapping and a string.
test('--fix writes Lima\'s spelling of a scalar of YAML and quotes a plain key, but not the first key of an item', () => {
	const before = page('draft: True', 'parent: Null', 'count: +3', 'mask: 0x10', 'ratio: +1.5', 'whole: 1.', 'octal: 007',
		'long name: x', '/docs/a/: {seo.title: y}', 'steps:', '  - Step one: mix', '    Step two: bake', 'tiny: +0.0000001', '-a1: z')
	const after = page('draft: true', 'parent: null', 'count: 3', 'mask: 16', 'ratio: 1.5', 'whole: 1.0', 'octal: 007',
		'"long name": x', '"/docs/a/": {"seo.title": y}', 'steps:', '  - Step one: mix', '    "Step two": bake', 'tiny: 0.0000001', '"-a1": z')
	inTree({ 'page.md': before }, root => {
		const file = join(root, 'page.md')
		const diff = lima(root, 'check', '--diff')
		assert.deepEqual([diff.status, diff.stderr], [1, ''])
		for (const line of ['-draft: True', '+draft: true', '-whole: 1.', '+whole: 1.0', '-long name: x', '+"long name": x',
			'-/docs/a/: {seo.title: y}', '+"/docs/a/": {"seo.title": y}', '-    Step two: bake', '+    "Step two": bake'])
			assert.ok(diff.stdout.split('\n').includes(line), line)
		assert.equal(readFileSync(file, 'utf8'), before)
		const fix = fixAndCheck(root, '--format', 'json')
		assert.deepEqual([fix.status, fix.stderr], [0, ''])
		assert.equal(readFileSync(file, 'utf8'), after)
		// What remains: the spelling that stays a string, the first key of the item with both ways in its hint, and
		// the float rule at the zero written after the point, as at every 1.0. A float keeps its other digits.
		assert.deepEqual(findingsOf(fix).map(({ line, column, ruleId, message, hint }) => [line, column, ruleId, message, hint]), [
			[8, 8, 'UNSUPPORTED_YAML', 'unsupported YAML scalar: "007"', "Quote the value or use Lima's spelling"],
			[12, 5, 'UNSUPPORTED_YAML', 'plain YAML key in sequence item: "Step one"',
				'Quote the key for a mapping, or quote the whole item for a string'],
			[7, 8, 'lint/float-spelling', '1.0 reads as the number 1', 'Quote the value if its spelling matters: "1.0"'],
		])
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 0, stdout: '', stderr: '' })
	})
})

// YAML 1.2.2 §7.4.2 bounds a key on one line and the padding before its colon at 1024 characters, which the `yaml` of
// the syntax rule counts in UTF-16 code units and the reader in code points (§3 step 4.7). Each of these characters
// is two code units, so the quotes fit the bound of `yaml` before 1016 spaces and pass it before 1018, where the
// reader still counts 1024. The second key keeps its finding, and no fix writes what the syntax rule refuses.
test('--fix quotes a plain key only where the quoted key fits the bound of a YAML reader in UTF-16 code units', () => {
	const keyed = (padding: number) => page(`😀😀 a${' '.repeat(padding)}: 1`)
	inTree({ 'fits.md': keyed(1016), 'page.md': keyed(1018) }, root => {
		const finding = (file: string) => [file, 2, 1, 'UNSUPPORTED_YAML', 'plain YAML key: "😀😀 a"', 'Quote the key to keep its spelling']
		const found = (run: ReturnType<typeof lima>) =>
			findingsOf(run).map(({ file, line, column, ruleId, message, hint }) => [file, line, column, ruleId, message, hint])
		assert.deepEqual(found(lima(root, 'check', '--format', 'json')), [finding('fits.md'), finding('page.md')])
		const fix = fixAndCheck(root, '--format', 'json')
		assert.deepEqual([fix.status, fix.stderr], [0, ''])
		assert.deepEqual(found(fix), [finding('page.md')])
		assert.equal(readFileSync(join(root, 'fits.md'), 'utf8'), keyed(1016).replace('😀😀 a', '"😀😀 a"'))
		assert.equal(readFileSync(join(root, 'page.md'), 'utf8'), keyed(1018))
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 0, stdout: '', stderr: '' })
	})
})

test('a pair takes its braces in the pass that quotes its key and respells its value', () => {
	const before = page('x: [a b: 1, c: True]')
	const after = page('x: [{"a b": 1}, {c: true}]')
	inTree({ 'page.md': before }, root => {
		// One pass, whose edits stand in the order of the text: a brace before the quotes of the key that starts where
		// it opens, and after the spelling of the value that ends where it closes.
		const verification = new FixVerification()
		const split = splitFrontMatter(before)
		assert.equal(split.kind, 'present')
		const edit = split.kind === 'present' ? fixFrontMatter(split, verification, 'yaml') : undefined
		assert.deepEqual(edit?.passes.map(pass => pass.map(({ replacement }) => replacement)), [['{', '"a b"', '}', '{', 'true', '}']])
		// One read of the document and one of the text with the six edits. The reading of that text shows that nothing
		// is left to fix.
		assert.equal(MAX_FIX_READS - verification.remaining, 2)
		const diff = '--- a/page.md\n+++ b/page.md\n@@ -1,3 +1,3 @@\n ---\n-x: [a b: 1, c: True]\n+x: [{"a b": 1}, {c: true}]\n ---\n'
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 1, stdout: diff, stderr: '' })
		assert.deepEqual(fixAndCheck(root, '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(join(root, 'page.md'), 'utf8'), after)
	})
})

// What the fixer writes for the documents that its design is held to, each the front matter of a page: the text, and
// the rules of the findings that the fixed file still has. The preview is the bytes that --fix writes.
test('a pair takes its braces whatever its key and its value take, and a reference keeps what it reads', () => {
	const many = (spelling: string) => `ignored: [${Array<string>(100).fill(spelling).join(', ')}]`
	const strings = Array<string>(100).fill('UNSUPPORTED_YAML')
	const documents: Record<string, [before: string[], after: string[], findings: string[]]> = {
		'pair.md': [['x: [a b: True]'], ['x: [{"a b": true}]'], []],
		// The float rule warns at the zero that the fix writes, and withholds the fix of a spelling that it flags.
		'point.md': [['x: [a: 1.]'], ['x: [{a: 1.0}]'], ['lint/float-spelling']],
		'digits.md': [['x: [a: +1.50]'], ['x: [{a: +1.50}]'], ['UNSUPPORTED_YAML', 'lint/float-spelling']],
		// Only the member that the reader recovered is a pair. The other two items are strings.
		'empty.md': [['x: [a: , bare:, c: [v]]'], ['x: [{a: null} , bare:, c: [v]]'], ['INVALID_FLOW_SYNTAX', 'INVALID_FLOW_SYNTAX']],
		'bracket.md': [['x: [a: "]"]'], ['x: [{a: "]"}]'], []],
		// The text of a reference to a list with a missing partial is not known, so the boolean keeps its spelling. A
		// null inserts nothing, however it is spelled.
		'partial.md': [['v: [True, $(p)]', 'show: got ${v}'], ['v: [True, $(p)]', 'show: got ${v}'], ['UNSUPPORTED_YAML']],
		'null.md': [['v: [Null, $(p)]', 'show: got ${v}'], ['v: [null, $(p)]', 'show: got ${v}'], []],
		// A reference that is a whole value copies the boolean. One inside a text inserts its spelling, also through the copy.
		'copy.md': [['flag: True', 'copy: ${flag}'], ['flag: true', 'copy: ${flag}'], []],
		'inserted.md': [['flag: True', 'copy: ${flag}', 'says: is ${copy}'], ['flag: True', 'copy: ${flag}', 'says: is ${copy}'], ['UNSUPPORTED_YAML']],
		'numbers.md': [['x: [+0.0000001, 1000000000000000000000., -0.]'], ['x: [0.0000001, 1000000000000000000000.0, -0.0]'],
			['lint/float-spelling', 'lint/float-spelling']],
		// A spelling that stays a string has no fix and takes no read from the one that has.
		'octal.md': [[many('007'), 'flag: True'], [many('007'), 'flag: true'], strings],
		'hexadecimal.md': [[many('0x20000000000000'), 'flag: True'], [many('0x20000000000000'), 'flag: true'], strings],
		// On one line the quote would hold another reference. In the first the number is one more that keeps its spelling.
		'cancelling.md': [['n: +3', 'x: "\\u0024{x}+"', 'k: "$\\', '  {x}${n}"'], ['n: +3', 'x: "\\u0024{x}+"', 'k: "$\\', '  {x}${n}"'],
			['UNSUPPORTED_YAML', 'INVALID_QUOTE']],
		'moving.md': [['x: "\\u0024{x}$"', 'k: "$\\', '  $$(p) | $\\', '  {x}$\\', '  $(p)"'],
			['x: "\\u0024{x}$"', 'k: "$\\', '  $$(p) | $\\', '  {x}$\\', '  $(p)"'], ['INVALID_QUOTE']],
	}
	const files = Object.fromEntries(Object.entries(documents).map(([name, [before]]) => [name, page(...before)]))
	for (const reader of ['yaml', 'lima']) {
		const { diff, fix, texts } = fixedAsPreviewed(files, '--reader', reader)
		assert.equal(diff.status, 1)
		assert.equal(fix.status, 0)
		// The one notice is that of the partial. No document spends its reads.
		assert.equal(fix.stderr, 'lima: partial.md:2: fixes blocked by References UNRESOLVED_REFERENCE: unresolved reference: "$(p)"\n')
		assert.equal(diff.stderr, fix.stderr)
		for (const [name, [, after, findings]] of Object.entries(documents)) {
			assert.equal(texts[name], page(...after), name)
			assert.deepEqual(findingsOf(fix).filter(finding => finding.file === name).map(finding => finding.ruleId), findings, name)
		}
	}
})
