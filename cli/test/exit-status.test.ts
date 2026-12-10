import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { accessSync, chmodSync, constants, readFileSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { HELP } from '../src/arguments.ts'
import { findingsOf, inTree, lima, native, page } from './run.ts'

const fine = page('title: Fine')
const warned = page('version: 1.10')
const refused = page('a: [[1]]')
const rulesOf = (stdout: string) => findingsOf({ status: null, stdout, stderr: '' }).map(finding => [finding.file, finding.ruleId])

describe('the exit status', () => {
	test('0 for a run without findings, and for a directory without files to check', () => {
		inTree({ 'a.md': fine, 'empty/notes.txt': refused }, root => {
			assert.deepStrictEqual(lima(root, 'check'), { status: 0, stdout: '', stderr: '' })
			assert.deepStrictEqual(lima(root, 'check', 'empty'), { status: 0, stdout: '', stderr: '' })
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
		inTree({ 'a.md': fine, 'b.md': refused, 'closed/c.md': refused }, root => {
			chmodSync(join(root, 'a.md'), 0o000)
			chmodSync(join(root, 'closed'), 0o000)
			try {
				const run = lima(root, 'check', '--format', 'json')
				assert.strictEqual(run.status, 2)
				assert.match(run.stderr, /^lima: closed: EACCES: [^\n]+\nlima: a\.md: EACCES: [^\n]+\n$/)
				assert.deepStrictEqual(rulesOf(run.stdout), [['b.md', 'INVALID_FLOW_SYNTAX']])
			} finally {
				chmodSync(join(root, 'closed'), 0o700)
			}
		})
	})

	test('2 for a command line that lima does not take, which checks nothing', () => {
		inTree({ 'a.md': refused }, root => {
			for (const [args, message] of [
				[[], 'expected the command check'],
				[['a.md'], 'unknown command "a.md"'],
				[['fmt', 'a.md'], 'unknown command "fmt"'],
				[['check', '--format', 'sarif'], '--format takes text|github|json, not "sarif"'],
				[['check', '--profile', 'auto'], '--profile takes skills|none, not "auto"'],
				[['check', ''], 'a path must not be empty'],
			] as const) {
				assert.deepStrictEqual(lima(root, ...args), { status: 2, stdout: '', stderr: `lima: ${message}\nSee lima --help\n` }, args.join(' '))
			}
			// Node and Bun word what parseArgs refuses for themselves.
			for (const args of [['check', '--strict'], ['check', '-x'], ['check', '--format'], ['check', '--fail-on-warnings=yes'], ['check', '--help=all']]) {
				const run = lima(root, ...args)
				assert.deepStrictEqual([run.status, run.stdout], [2, ''], args.join(' '))
				assert.match(run.stderr, /^lima: [^\n]+\nSee lima --help\n$/, args.join(' '))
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
		for (const part of ['lima check', '--format text|github|json', '--profile skills|none', '--fail-on-warnings', '--help', '--version', '  0  ', '  1  ', '  2  '])
			assert.ok(HELP.includes(part), part)
		for (const line of HELP.split('\n')) assert.ok(line.length <= 80, line)
	})

	test('options stand before or after the paths, and a path after -- may start with a hyphen', () => {
		inTree({ '-a.md': warned, '--format': warned, 'docs/b.md': refused }, root => {
			assert.deepStrictEqual(rulesOf(lima(root, 'check', 'docs', '--format', 'json').stdout), [[native('docs/b.md'), 'INVALID_FLOW_SYNTAX']])
			assert.deepStrictEqual(rulesOf(lima(root, '--format=json', 'check', 'docs').stdout), [[native('docs/b.md'), 'INVALID_FLOW_SYNTAX']])
			assert.deepStrictEqual(rulesOf(lima(root, 'check', '--format', 'json', '--', '-a.md', '--format').stdout),
				[['--format', 'lint/float-spelling'], ['-a.md', 'lint/float-spelling']])
		})
	})
})
