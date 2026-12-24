import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { accessSync, chmodSync, constants, linkSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { splitFrontMatter } from '../../js/src/index.ts'
import { FixVerification, MAX_FIX_READS } from '../../js/tooling/yaml-fixes.ts'
import { fixFrontMatter } from '../src/check.ts'
import { MAXIMUM_FILE_BYTES, readText } from '../src/read.ts'
import { replaceFile } from '../src/write.ts'
import { findingsOf, inTree, lima, page, refusedLink } from './run.ts'

const source = '\uFEFF--- \r\n# note\r\nsummary: >-  \r\n  red  \r\n  kite\r\n\r\n  returns\r\n' +
	"date: 2020-03-01 02:00:00 -0700  # here\r\ntags: ['😀', key: value, a: True]\r\n---\t\r\nbody: [k: v]"
const expected = source.replace('>-', '|-').replace('  kite\r\n\r\n', '  ^^kite\r\n')
	.replace('01 02:00:00 -0700', '01T02:00:00-07:00').replace('key: value', '{key: value}')

test('--diff previews and --fix edits the header spans, with no writes on a second fix run', () => {
	inTree({ 'page.md': source, 'plain.md': '# Heading\n' }, root => {
		const file = join(root, 'page.md')
		const plain = join(root, 'plain.md')
		const stamp = new Date('2001-01-01T00:00:00Z')
		utimesSync(plain, stamp, stamp)
		const preview = lima(root, 'check', '--diff')
		assert.equal(preview.status, 1)
		assert.equal(preview.stderr, '')
		assert.match(preview.stdout, /\+summary: \|-  \r\n   red  \r\n-  kite\r\n/)
		assert.equal(readFileSync(file, 'utf8'), source)
		const first = lima(root, 'check', '--fix', '--format', 'json', '--fail-on-warnings')
		assert.equal(first.status, 1)
		assert.equal(first.stderr, '')
		assert.deepEqual(findingsOf(first).map(f => [f.ruleId, f.line]),
			[['INVALID_FLOW_SYNTAX', 8], ['UNSUPPORTED_YAML', 8]])
		assert.deepEqual(readFileSync(file), Buffer.from(expected))
		utimesSync(file, stamp, stamp)
		assert.equal(lima(root, 'check', '--fix').status, 0)
		for (const path of [file, plain]) assert.equal(statSync(path).mtimeMs, stamp.getTime())
	})
})

test('the selected Skills profile reports its findings and excludes the file from migration', () => {
	const text = page('name: demo', 'description: >', '  a', '  skill')
	inTree({ 'demo/sKiLl.Md': text, 'demo/page.md': text }, root => {
		for (const [file, ...profile] of [['demo/sKiLl.Md'], ['demo/page.md', '--profile', 'skills']]) {
			const check = ['check', file, ...profile, '--format', 'json', '--fail-on-warnings']
			const report = lima(root, ...check)
			assert.equal(report.status, 1)
			assert.deepEqual(lima(root, ...check, '--fix'), report)
			assert.deepEqual(lima(root, ...check, '--diff'), { status: 0, stdout: '', stderr: '' })
			assert.equal(readFileSync(join(root, file), 'utf8'), text)
		}
		assert.equal(lima(root, 'check', '--diff', '--profile', 'none', 'demo/sKiLl.Md').status, 1)
		assert.equal(lima(root, 'check', '--fix', '--profile', 'none', 'demo/sKiLl.Md').status, 0)
		assert.equal(readFileSync(join(root, 'demo/sKiLl.Md'), 'utf8'), text.replace('>', '|').replace('  skill', '  ^^skill'))
	})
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
	const text = page('name: demo', 'description: >', '  a', '  skill')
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
			assert.equal(lima(root, 'check', '--fix', 'docs/page.md').status, 0)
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
	inTree({ 'one.md': header, 'two.md': page('v: True'), 'bad.md': new Uint8Array([0x80]) }, root => {
		const diff = '--- a/one.md\n+++ b/one.md\n@@ -1,3 +1,3 @@\n ---\r\n-x: [a: b]\r\n+x: [{a: b}]\r\n ---\n\\ No newline at end of file\n'
		assert.deepEqual(lima(root, 'check', '--diff', '--exclude', 'bad.md'), { status: 1, stdout: diff, stderr: '' })
		assert.deepEqual(lima(root, 'check', '--diff', '--format', 'json', '--fail-on-warnings', 'one.md'),
			{ status: 1, stdout: diff, stderr: '' })
		assert.equal(readFileSync(join(root, 'one.md'), 'utf8'), header)
		assert.deepEqual(lima(root, 'check', '--diff', '--fail-on-warnings', 'two.md'), { status: 0, stdout: '', stderr: '' })
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 2, stdout: diff, stderr: 'lima: bad.md: is not valid UTF-8\n' })
		assert.equal(lima(root, 'check', '--fix', 'one.md').status, 0)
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
		const diff = lima(root, 'check', '--diff')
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

test('--fix finishes a pair whose value first needs its own fix', () => {
	const text = page('x: [day: 2024-01-01 09:00:00 Z]')
	inTree({ 'a.md': text }, root => {
		assert.deepEqual(lima(root, 'check', '--fix', '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), page('x: [{day: 2024-01-01T09:00:00Z}]'))
	})
})

test('later fix passes use what remains of the same verification budget', () => {
	const document = 'x: [day: 2024-01-01 09:00:00 Z]'
	const verification = new FixVerification()
	verification.remaining = 2 // inspection and read-back for the date, none left for the pair
	const split = splitFrontMatter(page(document))
	assert.ok(split.kind === 'present')
	const edit = fixFrontMatter(split, verification)
	assert.equal(edit?.document, 'x: [day: 2024-01-01T09:00:00Z]\n')
	assert.equal(verification.remaining, 0)
	assert.equal(verification.unchecked, 1)
})

test('a spent verification budget reports only forms unchecked in the final document', () => {
	const dates = Array.from({ length: 8 }, (_, i) => `d${i}: 2024-01-01 10:00:00Z\ns${i}: on \${d${i}}`)
	const pair = 'item: [p: q]'
	const plural = page(...dates, pair) // Seven dates are individually refused before reads run out.
	const singular = page(dates[0], pair, ...dates.slice(1, 7)) // Only the first date was checked before the pair changed.
	for (const [source, fixed, count, findings] of [
		[plural, plural, '2 forms', 9],
		[singular, singular.replace('p: q', '{p: q}'), '1 form', 7],
	] as const) {
		inTree({ 'page.md': source }, root => {
			for (const mode of ['--diff', '--fix']) {
				const run = lima(root, 'check', mode, '--format', 'json')
				assert.equal(run.status, mode === '--diff' && source !== fixed ? 1 : 0)
				assert.equal(run.stderr, `lima: page.md: verification budget spent, ${count} not checked\n`)
				if (mode === '--diff') assert.equal(run.stdout === '', source === fixed)
				else assert.equal(findingsOf(run).length, findings)
				assert.equal(readFileSync(join(root, 'page.md'), 'utf8'), mode === '--diff' ? source : fixed)
			}
		})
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
		assert.deepEqual(lima(root, 'check', '--fix', '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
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
			const run = lima(root, 'check', '--fix', '--fail-on-warnings')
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
	// One byte of headroom. The first and third folds free enough bytes for the second fold to join
	// three lines and remove a blank on the next pass. The fourth would still exceed the limit.
	const fold = (key: string, joins: number, blank: string) =>
		[key + ': >-', '      one', ...Array(joins).fill('      aa'), blank, '      bb'].join('\n')
	const nearLimit = [fold('a', 1, '   '), fold('b', 3, ''), fold('c', 1, '    '), fold('d', 10, ''), '#']
		.join('\n').padEnd(65534, ' ')
	const shifted = page(nearLimit)
	const split = splitFrontMatter(shifted)
	assert.ok(split.kind === 'present')
	assert.deepEqual(fixFrontMatter(split, new FixVerification())?.passes.map(edits => edits.length), [6, 5])
	const files = { 'shifted.md': shifted, 'with space.md': spaced, 'nested/b.md': source, 'old.md': spaced.replaceAll('\n', '\r'),
		'two-passes.md': page('k: >', '  one', '', '  two', 'x: [day: 2024-01-01 09:00:00 Z]'),
		// A quoted value that loses a line, a multiline literal beside a second pass, and a fold that loses one.
		'quoted.md': page("a: 'one", "  two'", ...Array<string>(8).fill('# unchanged'), 'b: "one', '', '  two\\nthree', '  four"',
			'x: [day: 2024-01-01 09:00:00 Z]', ...Array<string>(8).fill('# unchanged'), 'c: >', '  one', '', '  two') }
	inTree(files, root => {
		const diff = lima(root, 'check', '--diff')
		assert.equal(diff.status, 1)
		assert.equal(diff.stdout.match(/^@@ /gm)?.length, 9)
		inTree(files, target => {
			// Git for Windows defaults to core.autocrlf=true and would write the patched lines with CRLF.
			const patch = spawnSync('git', ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '-'], {
				cwd: target, input: diff.stdout, encoding: 'utf8', timeout: 120_000,
			})
			if (patch.error) throw patch.error
			assert.equal(patch.status, 0, patch.stderr)
			assert.equal(lima(root, 'check', '--fix').status, 0)
			for (const name of Object.keys(files)) assert.deepEqual(readFileSync(join(target, name)), readFileSync(join(root, name)))
		})
	})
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

test('References blockers name the physical file line for folded, pair and date fixes', () => {
	const date = 'd: 2024-01-01 10:00:00 +0100'
	inTree({
		'bad.md': page(date, 'm: {x: 1}', 's: on ${m}'),
		'folded.md': page('k: >', '  a', '  b', 'm: {x: 1}', 's: on ${m}'),
		'missing.md': page(date, 'k: >', '  one', '  ', '  two', 's: $(unknown)', 'k2: [a: b]'),
		'pair.md': page('k: [a: b]', 'm: {x: 1}', 's: on ${m}'),
		'partial.md': page('s: $(unknown)', 'k: [a: b]'),
	}, root => {
		const invalid = 'blocked by References INVALID_INTERPOLATION: cannot interpolate this collection: "${m}"'
		for (const mode of ['--diff', '--fix']) {
			const run = lima(root, 'check', mode)
			assert.equal(run.status, mode === '--diff' ? 1 : 0)
			const line = mode === '--diff' ? 7 : 6 // The literal edit removes the blank line above the token.
			assert.deepEqual(run.stderr.trimEnd().split('\n'), [
				'lima: bad.md:4: date fix ' + invalid,
				'lima: folded.md:6: fixes ' + invalid,
				`lima: missing.md:${line}: date fix blocked by References UNRESOLVED_REFERENCE: unresolved reference: "$(unknown)"`,
				'lima: pair.md:4: fixes ' + invalid,
			])
		}
		assert.equal(readFileSync(join(root, 'missing.md'), 'utf8'), page(date, 'k: |', '  one', '  two', 's: $(unknown)', 'k2: [{a: b}]'))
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
		assert.deepEqual(lima(root, 'check', '--fix', '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(file, 'utf8'), fixed)
		assert.deepEqual(lima(root, 'check', '--diff'), { status: 0, stdout: '', stderr: '' })
	})
})

test('--fix keeps a quoted fallback ahead of the next literal block', () => {
	const text = page('intro: "First paragraph.', '', '  Second paragraph."', '  # a note', 'summary: "One.', '', '  Two."')
	inTree({ 'page.md': text }, root => {
		assert.deepEqual(lima(root, 'check', '--fix', '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
		assert.equal(readFileSync(join(root, 'page.md'), 'utf8'),
			page('intro: "First paragraph.\\nSecond paragraph."', '  # a note', 'summary: |-', '  One.', '  Two.'))
	})
})

test('--fix removes the multiline quote finding and preserves a refused escape with or without a dollar', () => {
	const text = page('a: "a \\q b', '', '  c"', 'b: "a \\q $ b', '', '  c"')
	inTree({ 'page.md': text }, root => {
		const run = lima(root, 'check', '--fix', '--format', 'json', '--fail-on-warnings')
		assert.equal(run.status, 1)
		assert.equal(run.stderr, '')
		assert.deepEqual(findingsOf(run).map(f => [f.ruleId, f.line]), [['INVALID_ESCAPE', 2], ['INVALID_ESCAPE', 3]])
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
		assert.deepEqual(lima(root, 'check', '--fix', '--fail-on-warnings'), { status: 0, stdout: '', stderr: '' })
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
			const notices = lima(root, 'check', mode).stderr.trimEnd().split('\n')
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
			const run = lima(root, 'check', mode)
			assert.equal(run.status, 0)
			assert.match(run.stderr, /^lima: limit\.md:3: date fix blocked by References RESOURCE_LIMIT: [^\n]+\n$/)
			assert.equal(readFileSync(join(root, 'limit.md'), 'utf8'), text)
		}
	})
})
