import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { accessSync, chmodSync, closeSync, constants, openSync, readFileSync, truncateSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { Writable } from 'node:stream'
import { HELP } from '../src/arguments.ts'
import { problemLines, run } from '../src/lima.ts'
import { reporters } from '../src/report.ts'
import { COMMAND, findingsOf, inTree, lima, namesNothing, native, NO_FILE, page } from './run.ts'

const fine = page('title: Fine')
const warned = page('version: 1.10')
const refused = page('a: [[1]]')
const rulesOf = (stdout: string) => findingsOf({ status: null, stdout, stderr: '' }).map(finding => [finding.file, finding.ruleId])

describe('the exit status', () => {
	test('0 for a run without findings, and for a directory without files to check', () => {
		inTree({ 'a.md': fine, 'empty/notes.txt': refused }, root => {
			assert.deepStrictEqual(lima(root, 'check'), { status: 0, stdout: '', stderr: '' })
			assert.deepStrictEqual(lima(root, 'check', 'empty'), { status: 0, stdout: '', stderr: NO_FILE })
		})
	})

	// The decision: a run that checks no file says so, and its status is as it would be without the line. A set of
	// paths that leaves out everything shows, and it fails no run.
	test('a run that checks no file says so in one line on standard error, and the line changes no status', () => {
		inTree({ 'a.md': warned, 'empty/notes.txt': refused, 'broken.md': new Uint8Array([0x80]) }, root => {
			// No Markdown where the paths lead, and every file excluded.
			for (const paths of [['empty'], ['empty', '--fail-on-warnings'], ['--exclude', '.'], ['a.md', '--exclude=a.md', '--fail-on-warnings']]) {
				assert.deepStrictEqual(lima(root, 'check', ...paths), { status: 0, stdout: '', stderr: NO_FILE }, paths.join(' '))
			}
			// A report of no finding is still written where a format has one.
			assert.deepStrictEqual(lima(root, 'check', '--format', 'json', 'empty'),
				{ status: 0, stdout: '{\n  "version": 1,\n  "findings": []\n}\n', stderr: NO_FILE })
			// A file that could not be read is not checked: the run is incomplete, and says both.
			assert.deepStrictEqual(lima(root, 'check', 'broken.md'), { status: 2, stdout: '', stderr: `lima: broken.md: is not valid UTF-8\n${NO_FILE}` })
			// A run that checks a file does not say it, whatever else it leaves out.
			assert.deepStrictEqual(lima(root, 'check', 'a.md', 'empty', '--exclude', 'broken.md', '--fail-on-warnings').stderr, '')
		})
	})

	// The decision: warnings are advisory. They are shown, and they fail a run only on request.
	test('0 for a file with only warnings, which are shown, and 1 with --fail-on-warnings', () => {
		inTree({ 'a.md': warned, 'b.md': fine }, root => {
			const shown = 'a.md:2:10: warning lint/float-spelling 1.10 reads as the number 1.1. Quote the value if its spelling matters: "1.10"\n'
			assert.deepStrictEqual(lima(root, 'check'), { status: 0, stdout: shown, stderr: '' })
			assert.deepStrictEqual(lima(root, 'check', '--fail-on-warnings'), { status: 1, stdout: shown, stderr: '' })
			assert.deepStrictEqual(lima(root, 'check', '--fail-on-warnings', 'b.md'), { status: 0, stdout: '', stderr: '' })
		})
	})

	test('1 for an error, with or without --fail-on-warnings', () => {
		inTree({ 'a.md': warned, 'b.md': refused }, root => {
			for (const options of [[], ['--fail-on-warnings']]) {
				const run = lima(root, 'check', '--format', 'json', ...options)
				assert.deepStrictEqual(rulesOf(run.stdout), [['a.md', 'lint/float-spelling'], ['b.md', 'INVALID_FLOW_SYNTAX']])
				assert.deepStrictEqual([run.status, run.stderr], [1, ''])
			}
		})
	})

	test('2 for a file that is not UTF-8, also when another file has an error, which is still reported', () => {
		// A lone continuation byte, a truncated sequence, an overlong form and a surrogate are no UTF-8.
		for (const bytes of [[0x80], [0x2d, 0x2d, 0x2d, 0x0a, 0xe2, 0x82], [0xc0, 0xaf], [0xed, 0xa0, 0x80]]) {
			inTree({ 'a.md': new Uint8Array(bytes), 'b.md': refused, 'c.md': warned }, root => {
				for (const format of ['text', 'github', 'json']) {
					const run = lima(root, 'check', '--format', format)
					assert.deepStrictEqual([run.status, run.stderr], [2, 'lima: a.md: is not valid UTF-8\n'], format)
				}
				assert.deepStrictEqual(rulesOf(lima(root, 'check', '--format', 'json').stdout),
					[['b.md', 'INVALID_FLOW_SYNTAX'], ['c.md', 'lint/float-spelling']])
				assert.strictEqual(lima(root, 'check', 'c.md', 'a.md').status, 2)
				assert.strictEqual(lima(root, 'check', 'b.md', 'c.md').status, 1)
			})
		}
	})

	test('2 for a file over 128 MiB, which is not read, and 0 for a file of 128 MiB', () => {
		inTree({ 'large.md': fine, 'largest.md': fine, 'b.md': refused }, root => {
			// A file that is extended has no bytes written: the two cost a moment, and on most systems no space.
			truncateSync(join(root, 'large.md'), 128 * 1024 * 1024 + 1)
			truncateSync(join(root, 'largest.md'), 128 * 1024 * 1024)
			const run = lima(root, 'check', '--format', 'json')
			assert.deepStrictEqual([run.status, run.stderr], [2, 'lima: large.md: is larger than 128 MiB\n'])
			assert.deepStrictEqual(rulesOf(run.stdout), [['b.md', 'INVALID_FLOW_SYNTAX']])
			assert.deepStrictEqual(lima(root, 'check', 'largest.md'), { status: 0, stdout: '', stderr: '' })
		})
	})

	// An administrator reads a file whatever its mode says, and Windows has no such mode.
	const readable = inTree({ 'a.md': fine }, root => {
		chmodSync(join(root, 'a.md'), 0o000)
		try {
			accessSync(join(root, 'a.md'), constants.R_OK)
			return 'this system lets the test read a file that it has made unreadable'
		} catch {
			return false
		}
	})
	test('2 for a file or a directory that cannot be read, also when another file has an error', { skip: readable }, () => {
		inTree({ 'a.md': fine, 'b.md': refused, 'closed/c.md': refused, 'd.md': fine }, root => {
			chmodSync(join(root, 'a.md'), 0o000)
			chmodSync(join(root, 'd.md'), 0o000)
			chmodSync(join(root, 'closed'), 0o000)
			try {
				// What could not be checked is said in the order of the paths: a directory that the walk could not read
				// stands between two files that could not be read, whatever the order of the arguments. It is said once,
				// also of what two arguments reach.
				for (const paths of [[], ['d.md', 'closed', 'b.md', 'a.md'], ['closed', '.', 'd.md']]) {
					const run = lima(root, 'check', '--format', 'json', ...paths)
					assert.strictEqual(run.status, 2)
					assert.match(run.stderr, /^lima: a\.md: EACCES: [^\n]+\nlima: closed: EACCES: [^\n]+\nlima: d\.md: EACCES: [^\n]+\n$/)
					assert.deepStrictEqual(rulesOf(run.stdout), [['b.md', 'INVALID_FLOW_SYNTAX']])
				}
				// A path of the command line that cannot be reached is no usage error, and a usage error is all that a run says.
				const below = lima(root, 'check', '--format', 'json', native('closed/c.md'), 'b.md')
				assert.strictEqual(below.status, 2)
				assert.match(below.stderr, /^lima: closed[\\/]c\.md: EACCES: [^\n]+\n$/)
				assert.deepStrictEqual(rulesOf(below.stdout), [['b.md', 'INVALID_FLOW_SYNTAX']])
				assert.deepStrictEqual(lima(root, 'check', native('closed/c.md'), 'absent.md', 'a.md'), { status: 2, stdout: '', stderr: namesNothing('absent.md') })
			} finally {
				chmodSync(join(root, 'closed'), 0o700)
			}
		})
	})

	// A directory that lists its entries and opens none of them. A path of the command line into it is refused where
	// its real path is asked, and the walk of another path finds the file and cannot open it.
	test('2 with one line for a path for which two steps fail', { skip: readable }, () => {
		inTree({ 'half/x.md': fine, 'b.md': refused }, root => {
			chmodSync(join(root, 'half'), 0o400)
			try {
				for (const paths of [[native('half/x.md'), '.'], ['.', native('half/x.md')]]) {
					const run = lima(root, 'check', '--format', 'json', ...paths)
					assert.strictEqual(run.status, 2)
					assert.match(run.stderr, /^lima: half[\\/]x\.md: EACCES: [^\n]+\n$/)
					assert.deepStrictEqual(rulesOf(run.stdout), [['b.md', 'INVALID_FLOW_SYNTAX']])
				}
			} finally {
				chmodSync(join(root, 'half'), 0o700)
			}
		})
	})

	// Which steps fail for a path is up to the system. These are the reasons of macOS for a file and a directory that
	// may not be read, each both a path of the command line and found by a walk. Linux has the second of each alone.
	test('a path has one line whatever steps fail for it, the first of its reasons, and a name that is not text keeps its own', () => {
		const denied = (step: string) => `EACCES: permission denied, ${step}`
		assert.deepStrictEqual(problemLines([
			{ path: 'd.md', reason: denied("realpath 'd.md'") },
			{ path: 'd.md', reason: denied("open '/tree/d.md'") },
			{ path: 'closed', reason: denied("realpath 'closed'") },
			{ path: 'closed', reason: denied("scandir '/tree/closed'") },
			{ path: 'closed', reason: denied("scandir '/tree/closed'") },
			{ path: 'a.md', reason: denied("open '/tree/a.md'") },
		]), [`a.md: ${denied("open '/tree/a.md'")}`, `closed: ${denied("realpath 'closed'")}`, `d.md: ${denied("open '/tree/d.md'")}`])
		// Two names that show as one path are two entries, and a file can have the text of that path as its name.
		const shown = 'c\uFFFD.md'
		const named = (byte: number) => ({
			path: shown,
			reason: `has a name that is not valid UTF-8: bytes 63 ${byte.toString(16)} 2e 6d 64`,
			name: Buffer.from([0x63, byte, 0x2e, 0x6d, 0x64]),
		})
		const unread = (reason: string) => ({ path: shown, reason })
		assert.deepStrictEqual(problemLines([named(0xff), unread('is not valid UTF-8'), named(0xe9), named(0xff), unread('is larger than 128 MiB')]), [
			`${shown}: has a name that is not valid UTF-8: bytes 63 e9 2e 6d 64`,
			`${shown}: has a name that is not valid UTF-8: bytes 63 ff 2e 6d 64`,
			`${shown}: is larger than 128 MiB`,
		])
	})

	test('2 for a command line that lima does not take, which checks nothing', () => {
		inTree({ 'a.md': refused }, root => {
			for (const [args, message] of [
				[[], 'expected the command check'],
				[['a.md'], 'unknown command "a.md"'],
				[['fmt', 'a.md'], 'unknown command "fmt"'],
				[['check', '--format', 'sarif'], '--format takes text|github|json, not "sarif"'],
				[['check', '--reader', 'auto'], '--reader takes yaml|lima, not "auto"'],
				[['check', '--profile', 'auto'], '--profile takes skills|none, not "auto"'],
				[['check', ''], 'a path must not be empty'],
				[['check', '--exclude', ''], 'an excluded path must not be empty'],
				[['check', '--exclude=', 'a.md'], 'an excluded path must not be empty'],
			] as const) {
				assert.deepStrictEqual(lima(root, ...args), { status: 2, stdout: '', stderr: `lima: ${message}\nSee lima --help\n` }, args.join(' '))
			}
			// Node and Bun word what parseArgs refuses for themselves.
			// An excluded path that starts with a hyphen is written with `=`, as the action writes each of its own.
			for (const args of [['check', '--strict'], ['check', '-x'], ['check', '--format'], ['check', '--fail-on-warnings=yes'], ['check', '--help=all'],
				['check', '--reader'], ['check', '--exclude'], ['check', '--exclude', '-a.md'], ['check', '--exclude', '--', 'a.md']]) {
				const run = lima(root, ...args)
				assert.deepStrictEqual([run.status, run.stdout], [2, ''], args.join(' '))
				assert.match(run.stderr, /^lima: [^\n]+\nSee lima --help\n$/, args.join(' '))
			}
		})
	})
})

describe('what a run cannot write, and what it does not expect', () => {
	const fails = (code: string) => new Writable({
		write(_chunk, _encoding, callback) { callback(Object.assign(new Error(`${code}: the stream fails`), { code })) },
	})
	function collected() {
		const chunks: string[] = []
		return { stream: new Writable({ write(chunk, _encoding, callback) { chunks.push(String(chunk)); callback() } }), text: () => chunks.join('') }
	}
	const program = { version: '1.2.3', reporters }

	test('invalid UTF-8 during the content check leaves the next file available for fixing', async () => {
		const text = page('k: [a: b]')
		await inTree({ 'a.md': text, 'b.md': text }, async root => {
			const first = join(root, 'a.md'), second = join(root, 'b.md')
			const [stdout, stderr] = [collected(), collected()]
			const invalid = Buffer.from([0x80])
			const status = await run(['check', '--fix', root], {
				...program, stdout: stdout.stream, stderr: stderr.stream,
				openForWrite(path, flags) {
					if (path === first) writeFileSync(first, invalid)
					return open(path, flags)
				},
			})
			assert.equal(status, 2)
			assert.equal(stdout.text(), '')
			assert.equal(stderr.text(), `lima: ${relative(process.cwd(), first)}: is not valid UTF-8\n`)
			assert.deepEqual(readFileSync(first), invalid)
			assert.equal(readFileSync(second, 'utf8'), page('k: [{a: b}]'))
		})
	})

	test('2 where standard output fails, for the report, the usage and the version, with the reason on standard error', async () => {
		await inTree({ 'a.md': warned }, async root => {
			for (const args of [['check', join(root, 'a.md')], ['check', '--format', 'json', join(root, 'a.md')], ['--help'], ['--version']]) {
				// A device that is full, and a pipe that its reader has closed.
				for (const code of ['ENOSPC', 'EPIPE']) {
					const stderr = collected()
					assert.strictEqual(await run(args, { ...program, stdout: fails(code), stderr: stderr.stream }), 2, args[0])
					assert.strictEqual(stderr.text(), `lima: cannot write to standard output: ${code}: the stream fails\n`)
				}
				// A stream that is closed already says so to the write alone, in no event.
				const [closed, stderr] = [collected(), collected()]
				closed.stream.destroy()
				assert.strictEqual(await run(args, { ...program, stdout: closed.stream, stderr: stderr.stream }), 2, args[0])
				assert.match(stderr.text(), /^lima: cannot write to standard output: [^\n]+\n$/)
				// Where standard error fails too, the status is all that is left.
				assert.strictEqual(await run(args, { ...program, stdout: fails('ENOSPC'), stderr: fails('ENOSPC') }), 2, args[0])
			}
		})
	})

	test('the status of a run that writes is the status of its findings, and a report without text is not written', async () => {
		await inTree({ 'a.md': warned, 'b.md': fine, 'c.md': refused }, async root => {
			const [stdout, stderr] = [collected(), collected()]
			assert.strictEqual(await run(['check', join(root, 'a.md'), '--fail-on-warnings'], { ...program, stdout: stdout.stream, stderr: stderr.stream }), 1)
			assert.match(stdout.text(), /a\.md:2:10: warning lint\/float-spelling [^\n]+\n$/)
			assert.strictEqual(await run(['--version'], { ...program, stdout: stdout.stream, stderr: stderr.stream }), 0)
			assert.ok(stdout.text().endsWith('\n1.2.3\n'))
			assert.strictEqual(stderr.text(), '')
			// Nothing was found, so nothing is written to a stream that would fail. A problem still goes to standard error.
			assert.strictEqual(await run(['check', join(root, 'b.md')], { ...program, stdout: fails('ENOSPC'), stderr: stderr.stream }), 0)
			assert.strictEqual(stderr.text(), '')
			assert.strictEqual(await run(['check', join(root, 'c.md')], { ...program, stdout: fails('ENOSPC'), stderr: fails('ENOSPC') }), 2)
		})
	})

	// The command as a process, whose standard output is a file that was opened for reading.
	test('2 where the standard output of the process cannot be written', () => {
		inTree({ 'a.md': warned, 'read-only.txt': '' }, root => {
			const readOnly = openSync(join(root, 'read-only.txt'), 'r')
			try {
				for (const args of [['check'], ['check', '--format', 'github'], ['check', '--format', 'json'], ['--help'], ['--version']]) {
					const { error, status, stderr } = spawnSync(process.execPath, [COMMAND, ...args],
						{ cwd: root, stdio: ['ignore', readOnly, 'pipe'], encoding: 'utf8', timeout: 120_000 })
					if (error) throw error
					assert.strictEqual(status, 2, args.join(' '))
					assert.match(stderr, /^lima: cannot write to standard output: [^\n]+\n$/, args.join(' '))
				}
			} finally {
				closeSync(readOnly)
			}
		})
	})

	// The command with reporters that throw: what the program does not expect is no finding and no usage error.
	test('2 for an error of the program itself, with nothing on standard output and the error on standard error', () => {
		inTree({ 'a.md': warned }, root => {
			for (const format of ['text', 'github', 'json']) {
				const { error, status, stdout, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, 'throwing-reporter.ts'), 'check', '--format', format],
					{ cwd: root, encoding: 'utf8', timeout: 120_000 })
				if (error) throw error
				assert.deepStrictEqual([status, stdout], [2, ''], format)
				assert.match(stderr, /^lima: internal error: Error: the reporter threw\n/, format)
			}
		})
	})
})

describe('the command line', () => {
	test('--help and -h write the usage, with or without a command, and --version the version of the package', () => {
		inTree({ 'a.md': refused }, root => {
			for (const args of [['--help'], ['-h'], ['check', '--help'], ['--help', 'check', 'a.md'], ['--help', '--version']])
				assert.deepStrictEqual(lima(root, ...args), { status: 0, stdout: HELP, stderr: '' }, args.join(' '))
			const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
			for (const args of [['--version'], ['check', '--version']])
				assert.deepStrictEqual(lima(root, ...args), { status: 0, stdout: `${version}\n`, stderr: '' }, args.join(' '))
		})
	})

	test('the usage names every option and every exit status, in lines of at most 80 characters', () => {
		for (const part of ['lima check', '--exclude <path>', '--format text|github|json', '--reader yaml|lima', '--profile skills|none', '--fail-on-warnings', '--help', '--version',
			'  0  ', '  1  ', '  2  '])
			assert.ok(HELP.includes(part), part)
		for (const line of HELP.split('\n')) assert.ok(line.length <= 80, line)
	})

	test('options stand before or after the paths, and a path after -- may start with a hyphen', () => {
		inTree({ '-a.md': warned, '--format': warned, 'docs/b.md': refused }, root => {
			assert.deepStrictEqual(rulesOf(lima(root, 'check', 'docs', '--format', 'json').stdout), [[native('docs/b.md'), 'INVALID_FLOW_SYNTAX']])
			assert.deepStrictEqual(rulesOf(lima(root, '--format=json', 'check', 'docs').stdout), [[native('docs/b.md'), 'INVALID_FLOW_SYNTAX']])
			assert.deepStrictEqual(rulesOf(lima(root, 'check', '--format', 'json', '--', '-a.md', '--format').stdout),
				[['--format', 'lint/float-spelling'], ['-a.md', 'lint/float-spelling']])
			// An option excludes a path before --. After it, --exclude is a path like another, here one that names nothing.
			assert.deepStrictEqual(rulesOf(lima(root, 'check', '--format', 'json', '--exclude=-a.md', '--', '-a.md', '--format').stdout),
				[['--format', 'lint/float-spelling']])
			assert.deepStrictEqual(lima(root, 'check', '--', '--exclude', 'docs'), { status: 2, stdout: '', stderr: namesNothing('--exclude') })
		})
	})
})
